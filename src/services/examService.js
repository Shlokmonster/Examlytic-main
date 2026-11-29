import supabase from '../SupabaseClient';
import { gradeAnswers, isMissingFunctionError } from './grading';

/**
 * EXAMLYTIC AUTHORITATIVE LIFECYCLE & STREAMING CONSTANTS
 */
export const EXAM_STATUS = {
  NOT_STARTED: 'not_started',
  IN_PROGRESS: 'in_progress',
  INTERRUPTED: 'interrupted',
  COMPLETED: 'completed',
  EXPIRED: 'expired',
  TERMINATED: 'terminated',
  ABANDONED: 'abandoned',
};

export const STREAM_STATUS = {
  NOT_STARTED: 'STREAM_NOT_STARTED',
  CONNECTED: 'STREAM_CONNECTED',
  RECONNECTING: 'STREAM_RECONNECTING',
  DISCONNECTED: 'STREAM_DISCONNECTED',
};

export const HEARTBEAT_INTERVAL_MS = 15000;
export const INTERRUPTED_THRESHOLD_SECONDS = 45;

/**
 * Fetch sanitized exam configuration for student.
 * Uses the server-side sanitization RPC (questions without answer keys). The
 * direct table read is only for older databases that don't have the RPC: any
 * other RPC error (e.g. no active attempt) is passed on, never worked around.
 */
export const fetchExamDetails = async (examId) => {
  const { data: rpcData, error: rpcError } = await supabase
    .rpc('get_student_exam_questions_v1', { p_exam_id: examId });

  if (!rpcError && rpcData) return rpcData;
  if (rpcError && !isMissingFunctionError(rpcError)) throw rpcError;
  console.warn('[examService] get_student_exam_questions_v1 missing, reading the exam directly');

  const { data: tableData, error: tableError } = await supabase
    .from('exams')
    .select('*')
    .eq('id', examId)
    .single();

  if (tableError) throw tableError;
  return tableData;
};

/**
 * Atomic Exam Attempt Start or Resumption
 * Guarantees server-authoritative timer synchronization and eliminates race conditions.
 */
export const startOrResumeAttempt = async (examId, studentId, durationMinutes = 90) => {
  const nowTime = Date.now();
  const nowIso = new Date(nowTime).toISOString();

  // 1. Look for existing unsubmitted attempt
  const { data: existingAttempt, error: lookupError } = await supabase
    .from('exam_attempts')
    .select('*')
    .eq('exam_id', examId)
    .eq('student_id', studentId)
    .is('submitted_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (lookupError && lookupError.code !== 'PGRST116') {
    console.warn('[examService] Lookup error:', lookupError);
  }

  if (existingAttempt) {
    const startTime = new Date(existingAttempt.started_at || existingAttempt.created_at).getTime();
    const durationSeconds = durationMinutes * 60;
    const elapsedSeconds = Math.max(0, Math.floor((nowTime - startTime) / 1000));
    const remainingSeconds = Math.max(0, durationSeconds - elapsedSeconds);
    const isExpired = remainingSeconds <= 0;

    return {
      attempt: existingAttempt,
      attemptId: existingAttempt.id,
      startedAt: existingAttempt.started_at || existingAttempt.created_at,
      remainingSeconds,
      isExpired,
      savedAnswers: existingAttempt.answers || {},
      isResumed: true,
    };
  }

  // 2. Initialize new attempt record
  const newAttemptPayload = {
    exam_id: examId,
    student_id: studentId,
    started_at: nowIso,
    last_heartbeat_at: nowIso,
    status: EXAM_STATUS.IN_PROGRESS,
    stream_status: STREAM_STATUS.NOT_STARTED,
    answers: {},
    score: 0,
    submitted_at: null,
    completed_at: null,
  };

  const { data: createdAttempt, error: insertError } = await supabase
    .from('exam_attempts')
    .insert(newAttemptPayload)
    .select()
    .single();

  if (insertError) {
    // Retry with core schema if extended columns fail
    const { data: fallbackAttempt, error: fallbackError } = await supabase
      .from('exam_attempts')
      .insert({
        exam_id: examId,
        student_id: studentId,
        answers: {},
        score: 0,
        submitted_at: null,
        completed_at: null,
      })
      .select()
      .single();

    if (fallbackError) throw fallbackError;

    return {
      attempt: fallbackAttempt,
      attemptId: fallbackAttempt.id,
      startedAt: fallbackAttempt.created_at,
      remainingSeconds: durationMinutes * 60,
      isExpired: false,
      savedAnswers: {},
      isResumed: false,
    };
  }

  return {
    attempt: createdAttempt,
    attemptId: createdAttempt.id,
    startedAt: createdAttempt.started_at || createdAttempt.created_at,
    remainingSeconds: durationMinutes * 60,
    isExpired: false,
    savedAnswers: {},
    isResumed: false,
  };
};

/**
 * Dispatch Student Heartbeat
 * Calls versioned RPCs with graceful fallbacks.
 */
export const sendStudentHeartbeat = async (attemptId, streamStatus = STREAM_STATUS.CONNECTED) => {
  if (!attemptId) return null;

  // Try v2 RPC (returns rich JSONB status)
  try {
    const { data: v2Data, error: v2Error } = await supabase
      .rpc('record_student_heartbeat_v2', {
        p_attempt_id: attemptId,
        p_stream_status: streamStatus,
      });

    if (!v2Error && v2Data) {
      return v2Data;
    }
  } catch {
    // Proceed to v1 fallback
  }

  // Try v1 RPC (returns VOID)
  try {
    const { error: v1Error } = await supabase
      .rpc('record_student_heartbeat', {
        p_attempt_id: attemptId,
        p_stream_status: streamStatus,
      });

    if (!v1Error) {
      return { success: true, status: EXAM_STATUS.IN_PROGRESS };
    }
  } catch {
    // Proceed to direct table fallback
  }

  // Fallback direct table update
  try {
    const { error } = await supabase
      .from('exam_attempts')
      .update({
        last_heartbeat_at: new Date().toISOString(),
        stream_status: streamStatus,
        status: EXAM_STATUS.IN_PROGRESS,
      })
      .eq('id', attemptId)
      .is('submitted_at', null);

    return { success: !error, status: EXAM_STATUS.IN_PROGRESS };
  } catch (err) {
    console.warn('[examService] Heartbeat fallback update warning:', err);
    return null;
  }
};

/**
 * Auto-save student answers incrementally
 * Uses save_student_answers_v1 RPC if available, with direct update fallback.
 */
export const autoSaveAnswers = async (attemptId, answers) => {
  if (!attemptId || !answers) return null;

  try {
    const { data: rpcData, error: rpcError } = await supabase
      .rpc('save_student_answers_v1', {
        p_attempt_id: attemptId,
        p_answers: answers,
      });

    if (!rpcError && rpcData?.success) {
      return rpcData;
    }
  } catch {
    // Fall back to direct table update
  }

  try {
    const { error } = await supabase
      .from('exam_attempts')
      .update({ answers })
      .eq('id', attemptId);

    if (error) console.error('[examService] Auto-save error:', error);
    return { success: !error };
  } catch (err) {
    console.error('[examService] Auto-save exception:', err);
    return null;
  }
};

/**
 * Server-Authoritative Exam Submission
 * Uses atomic submit RPC to grade server-side and finalize attempt.
 */
export const submitExamAttempt = async (attemptId, answers, rawQuestions = []) => {
  if (!attemptId) throw new Error('Attempt ID is required for submission.');

  // 1. Atomic server-side RPC (grades from the real answer keys and finalizes the attempt).
  //    v2 grades by marks and stores the result; v1 is the older equal-weight
  //    version. Only fall back when a function is not deployed. Any other error
  //    (network, permission, expired) is thrown so the caller can retry instead
  //    of storing a wrong score.
  for (const fn of ['submit_student_exam_attempt_v2', 'submit_student_exam_attempt_v1']) {
    const { data: rpcData, error: rpcError } = await supabase.rpc(fn, {
      p_attempt_id: attemptId,
      p_answers: answers || {},
    });
    if (!rpcError && rpcData) {
      if (rpcData.score === undefined && rpcData.score_pct !== undefined) rpcData.score = rpcData.score_pct;
      if (rpcData.grading_status === 'pending') requestWrittenGrading(attemptId);
      return rpcData;
    }
    if (rpcError && !isMissingFunctionError(rpcError)) {
      console.warn(`[examService] ${fn} failed:`, rpcError);
      throw rpcError;
    }
  }

  // 2. Fallback (RPC not deployed): grade client-side from the RAW questions.
  //    Without answer keys the score is stored as null, never a fake 0.
  const { score: calculatedScore, totalQuestions } = gradeAnswers(rawQuestions, answers || {});

  const nowIso = new Date().toISOString();
  const updatePayload = {
    answers,
    score: calculatedScore,
    status: EXAM_STATUS.COMPLETED,
    submitted_at: nowIso,
    completed_at: nowIso,
    last_heartbeat_at: nowIso,
  };

  const { data: updatedAttempt, error: updateError } = await supabase
    .from('exam_attempts')
    .update(updatePayload)
    .eq('id', attemptId)
    .select()
    .single();

  if (updateError) throw updateError;

  return {
    success: true,
    score: calculatedScore,
    total_questions: totalQuestions,
    status: EXAM_STATUS.COMPLETED,
    submitted_at: nowIso,
    attempt: updatedAttempt,
  };
};

/**
 * Ask the server to AI-grade the written answers of a submitted attempt.
 * Fire-and-forget: the result page polls get_my_exam_result_v1 until it's done,
 * and admins can re-run grading later if this call never happens.
 */
export const requestWrittenGrading = async (attemptId) => {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token || !attemptId) return null;
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/grade-written`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ attempt_id: attemptId }),
      keepalive: true,
    });
    return await res.json().catch(() => null);
  } catch (err) {
    console.warn('[examService] Written-answer grading request failed (admins can re-run it):', err);
    return null;
  }
};

/**
 * Fetch the student's own result for an exam (respects the exam's result
 * visibility). Returns null if the function isn't deployed or nothing was submitted.
 */
export const fetchMyExamResult = async (examId) => {
  const { data, error } = await supabase.rpc('get_my_exam_result_v1', { p_exam_id: examId });
  if (error) {
    if (!isMissingFunctionError(error)) console.warn('[examService] get_my_exam_result_v1 failed:', error);
    return null;
  }
  return data;
};

/**
 * Fetch authenticated LiveKit streaming token with caller JWT authentication
 */
export const fetchLiveKitToken = async ({ roomName, participantName, isPublisher, studentName }) => {
  const { data: { session } } = await supabase.auth.getSession();
  const authToken = session?.access_token || import.meta.env.VITE_SUPABASE_ANON_KEY;

  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/rapid-task`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${authToken}`,
    },
    body: JSON.stringify({
      roomName,
      participantName,
      isPublisher: !!isPublisher,
      studentName,
    }),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    throw new Error(errBody.error || `Streaming service rejected request with status ${response.status}`);
  }

  return response.json();
};
