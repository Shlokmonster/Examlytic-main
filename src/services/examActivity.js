/**
 * Issue #4 — Canonical student-side exam activity logging.
 *
 * Single source of truth for writing student proctoring activity into the
 * `exam_logs` table. Every exam event (TAB_SWITCH, WINDOW_BLUR,
 * FULLSCREEN_EXIT, SCREEN_SHARE_STOPPED, RIGHT_CLICK, COPY_CUT_PASTE,
 * KEYBOARD_SHORTCUT, EXAM_STARTED, EXAM_ENDED, ...) must go through
 * `logExamEvent`.
 *
 * Reliability model:
 *   1. insert
 *   2. short retry (2 attempts, small backoff) for transient failures
 *   3. persistent failure -> localStorage queue keyed to the attempt
 *   4. queue is flushed on `online`, on visibility returning, and before the
 *      next event insert.
 *
 * Webcam AI flags (`exam_flags`) go through `logExamFlag`, with the same
 * retry + offline queue (a separate queue key).
 *
 * Logging must never block exam submission or throw into the UI.
 */
import supabase from "../SupabaseClient";

export const EXAM_LOGS_TABLE = "exam_logs";
export const EXAM_FLAGS_TABLE = "exam_flags";
export const QUEUE_STORAGE_KEY = "examlytic.pendingExamEvents.v1";
export const FLAG_QUEUE_STORAGE_KEY = "examlytic.pendingExamFlags.v1";

const MAX_QUEUE = 200;
const MAX_PENDING_ATTEMPT_EVENTS = 50;
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 700;

/**
 * Events detected before the exam attempt row exists are held here (in memory,
 * per browser tab) and flushed with the real `exam_attempt_id` once it is
 * known. We never write a permanent `exam_attempt_id: null` row for normal
 * activity.
 */
let pendingAttemptEvents = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isNonRetryable = (error) => {
  if (!error) return false;
  // 23503 FK violation, 42501 insufficient privilege, 401/403 auth errors
  return ["23503", "42501", "401", "403"].includes(String(error.code));
};

function readQueue(key = QUEUE_STORAGE_KEY) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((row) => row && (row.event_type || row.flag_type)) : [];
  } catch (err) {
    console.warn("[examActivity] Could not read offline queue:", err);
    return [];
  }
}

function writeQueue(rows, key = QUEUE_STORAGE_KEY) {
  try {
    if (!rows.length) {
      localStorage.removeItem(key);
      return;
    }
    localStorage.setItem(key, JSON.stringify(rows.slice(-MAX_QUEUE)));
  } catch (err) {
    console.warn("[examActivity] Could not persist offline queue:", err);
  }
}

export function getQueuedExamEventCount() {
  return readQueue().length;
}

// The table has no queued_at column: record it inside the JSON details so the
// row stays insertable when the queue is replayed.
function queueExamLog(row) {
  const queue = readQueue();
  const queuedAt = new Date().toISOString();
  queue.push({ ...row, event_details: { ...(row.event_details || {}), queued_at: queuedAt } });
  writeQueue(queue);
}

function queueExamFlag(row) {
  const queue = readQueue(FLAG_QUEUE_STORAGE_KEY);
  const queuedAt = new Date().toISOString();
  queue.push({ ...row, metadata: { ...(row.metadata || {}), queued_at: queuedAt } });
  writeQueue(queue, FLAG_QUEUE_STORAGE_KEY);
}

// Rows queued by older builds carry a top-level queued_at the table rejects.
function withoutQueuedAt(row) {
  if (!row || !("queued_at" in row)) return row;
  const { queued_at: _queuedAt, ...rest } = row;
  return rest;
}

/**
 * Insert a single exam_logs row with a bounded retry.
 * Returns { ok, error } and never throws.
 */
export async function insertExamLog(row) {
  return insertWithRetry(EXAM_LOGS_TABLE, row);
}

/** Insert a single exam_flags row with a bounded retry. Never throws. */
export async function insertExamFlag(row) {
  return insertWithRetry(EXAM_FLAGS_TABLE, row);
}

async function insertWithRetry(table, rawRow) {
  const row = withoutQueuedAt(rawRow);
  let lastError = null;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { error } = await supabase.from(table).insert([row]);
      if (!error) return { ok: true, error: null };
      lastError = error;
      if (isNonRetryable(error)) break;
    } catch (err) {
      lastError = err;
    }
    if (attempt < MAX_RETRIES) await sleep(RETRY_BASE_DELAY_MS * (attempt + 1));
  }

  console.error("[examActivity] Failed to insert exam event after retries:", {
    table,
    eventType: row?.event_type || row?.flag_type,
    error: lastError?.message || lastError,
  });
  return { ok: false, error: lastError };
}

function buildRow({ eventType, details, examId, attemptId, studentId }) {
  return {
    exam_attempt_id: attemptId,
    student_id: studentId,
    event_type: eventType,
    event_details: {
      ...(details || {}),
      exam_id: examId ?? details?.exam_id ?? null,
      client_timestamp: new Date().toISOString(),
    },
  };
}

/** Flush in-memory events that were detected before the attempt id existed. */
export async function flushPendingAttemptEvents(ctx = {}) {
  const { attemptId, studentId, examId } = ctx;
  if (!attemptId || !studentId || pendingAttemptEvents.length === 0) return 0;

  const pending = pendingAttemptEvents;
  pendingAttemptEvents = [];

  let flushed = 0;
  for (const ev of pending) {
    const row = buildRow({
      eventType: ev.eventType,
      details: ev.details,
      examId: ev.examId ?? examId,
      attemptId,
      studentId: ev.studentId ?? studentId,
    });
    // Sequential on purpose: the insert ordering matters for the timeline.
    const result = await insertExamLog(row);
    if (result.ok) flushed += 1;
    else queueExamLog(row);
  }
  if (flushed) console.log(`[examActivity] Flushed ${flushed} buffered event(s) with attempt ${attemptId}`);
  return flushed;
}

/**
 * Canonical logger.
 *
 * @param {string} eventType canonical UPPER_SNAKE_CASE event name
 * @param {object} details   event payload (stored in event_details)
 * @param {object} ctx       { attemptId, studentId, examId }
 */
export async function logExamEvent(eventType, details = {}, ctx = {}) {
  const { attemptId = null, studentId = null, examId = null } = ctx || {};

  if (!eventType) return { ok: false, error: new Error("eventType is required") };

  // Exam activity must never be written with a null/foreign attempt id, so we
  // hold events that are detected before the attempt row (and the authenticated
  // student id) are known and flush them once both are available.
  if (!attemptId || !studentId) {
    pendingAttemptEvents.push({ eventType, details, examId, studentId });
    if (pendingAttemptEvents.length > MAX_PENDING_ATTEMPT_EVENTS) pendingAttemptEvents.shift();
    console.log(`[examActivity] Buffered ${eventType} until attempt id + student id are available`);
    return { ok: false, buffered: true, error: null };
  }

  // Opportunistically flush anything buffered before this attempt existed.
  if (pendingAttemptEvents.length) {
    await flushPendingAttemptEvents({ attemptId, studentId, examId });
  }

  const row = buildRow({ eventType, details, examId, attemptId, studentId });
  const result = await insertExamLog(row);
  if (!result.ok) queueExamLog(row);
  return result;
}

/** Try to replay locally-queued events and flags. Safe to call often. */
export async function flushQueuedExamEvents() {
  const logs = await flushQueue(QUEUE_STORAGE_KEY, EXAM_LOGS_TABLE);
  const flags = await flushQueue(FLAG_QUEUE_STORAGE_KEY, EXAM_FLAGS_TABLE);
  return logs + flags;
}

async function flushQueue(key, table) {
  const queue = readQueue(key);
  if (queue.length === 0) return 0;

  const remaining = [];
  let flushed = 0;
  for (const row of queue) {
    // Sequential on purpose: preserve insert order.
    const result = await insertWithRetry(table, row);
    if (result.ok) flushed += 1;
    else remaining.push(row);
  }
  writeQueue(remaining, key);
  if (flushed) console.log(`[examActivity] Flushed ${flushed} queued ${table} row(s) from localStorage`);
  return flushed;
}

/**
 * Webcam AI flag (exam_flags). `occurredAt` is when it really happened (an
 * episode start), stored as the flag's timestamp. Retries, then queues
 * offline; never throws. Needs the attempt + student id (a flag before the
 * attempt exists is not useful and is dropped with a warning).
 *
 * @param {string} flagType  e.g. NO_FACE_DETECTED
 * @param {object} metadata  stored in exam_flags.metadata
 * @param {object} ctx       { attemptId, studentId, examId, occurredAt? }
 */
export async function logExamFlag(flagType, metadata = {}, ctx = {}) {
  const { attemptId = null, studentId = null, examId = null, occurredAt = null } = ctx || {};
  if (!flagType) return { ok: false, error: new Error("flagType is required") };
  if (!studentId || !examId) {
    console.warn(`[examActivity] Dropped ${flagType}: no student or exam id yet`);
    return { ok: false, error: null };
  }
  const timestamp = new Date(occurredAt || Date.now()).toISOString();
  const row = {
    exam_id: examId,
    user_id: studentId,
    exam_attempt_id: attemptId,
    flag_type: flagType,
    timestamp,
    metadata: {
      ...(metadata || {}),
      client_timestamp: new Date().toISOString(),
      user_agent: typeof navigator !== "undefined" ? navigator.userAgent : null,
      screen_resolution: typeof window !== "undefined" ? `${window.screen.width}x${window.screen.height}` : null,
      window_size: typeof window !== "undefined" ? `${window.innerWidth}x${window.innerHeight}` : null,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  };
  const result = await insertExamFlag(row);
  if (!result.ok) queueExamFlag(row);
  return result;
}

/** Test/utility helper — clears the offline queue. */
export function clearQueuedExamEvents() {
  pendingAttemptEvents = [];
  writeQueue([]);
  writeQueue([], FLAG_QUEUE_STORAGE_KEY);
}
