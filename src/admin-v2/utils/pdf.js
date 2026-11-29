/**
 * PDF exports for the admin v2 Student Profile, generated in the browser with jsPDF.
 * jsPDF is loaded lazily so it only downloads when someone exports.
 * Colors are the design-system palette (teal / grays / status colors).
 */
import { alertInfo } from './alerts';
import { rosterLabel } from './roster';
import { answerText, questionOutcome } from '../data/mappers/students';
import { currentInstitution, currentTimezone } from '../data/settings';

const TEAL = [23, 78, 79];
const BLACK = [0, 0, 0];
const GRAY = [106, 114, 130];
const LIGHT = [243, 244, 246];
const BORDER = [229, 231, 235];
const SUCCESS = [0, 166, 62];
const DANGER = [231, 0, 11];

const REVIEW_LABEL = { none: 'Not reviewed', clean: 'Clean', suspicious: 'Suspicious', cheating: 'Cheating confirmed' };
const RESULT_LABEL = { passed: 'Passed', failed: 'Not passed', pending: 'Grading' };
const OUTCOME = {
  correct: { text: 'Correct', color: SUCCESS },
  partial: { text: 'Partial', color: BLACK },
  wrong: { text: 'Wrong', color: DANGER },
  skipped: { text: 'Skipped', color: GRAY },
  pending: { text: 'Pending', color: GRAY },
};

// Dates use Settings → Timezone (an unknown zone falls back to the browser's).
function fmtDate(iso) {
  const opts = { day: 'numeric', month: 'short', year: 'numeric' };
  try {
    return new Date(iso).toLocaleDateString([], { ...opts, timeZone: currentTimezone() });
  } catch {
    return new Date(iso).toLocaleDateString([], opts);
  }
}
const fmtClock = (s) => {
  const h = Math.floor(s / 3600);
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const sec = String(Math.floor(s % 60)).padStart(2, '0');
  return h ? `${h}:${m}:${sec}` : `${m}:${sec}`;
};
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const fmtNum = (n) => String(Math.round(Number(n) * 100) / 100);
const pct = (score) => (score === null || score === undefined ? '—' : `${score}%`);
const subtitle = (...parts) => parts.filter(Boolean).join(' · ');

async function newDoc() {
  const { jsPDF } = await import('jspdf');
  return new jsPDF({ unit: 'pt', format: 'a4' });
}

function header(doc, title, subtitle) {
  const w = doc.internal.pageSize.getWidth();
  doc.setFillColor(...TEAL);
  doc.rect(0, 0, w, 84, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(title, 40, 42);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(subtitle, 40, 62);
  doc.text(currentInstitution() || 'Examlytic', w - 40, 42, { align: 'right' });
  doc.text(`Generated ${fmtDate(new Date().toISOString())}`, w - 40, 62, { align: 'right' });
  return 112;
}

function ensureSpace(doc, y, needed) {
  if (y + needed > doc.internal.pageSize.getHeight() - 40) {
    doc.addPage();
    return 48;
  }
  return y;
}

function factBoxes(doc, y, facts) {
  const w = doc.internal.pageSize.getWidth() - 80;
  const boxW = (w - (facts.length - 1) * 10) / facts.length;
  facts.forEach(([label, value, color], i) => {
    const x = 40 + i * (boxW + 10);
    doc.setFillColor(...LIGHT);
    doc.roundedRect(x, y, boxW, 52, 6, 6, 'F');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(...GRAY);
    doc.text(label, x + 12, y + 18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(...(color || BLACK));
    doc.text(String(value), x + 12, y + 40);
  });
  return y + 72;
}

function sectionTitle(doc, y, text) {
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(...BLACK);
  doc.text(text, 40, y);
  return y + 14;
}

/**
 * Simple table. A cell is a value or { text, color }. Long text wraps inside its
 * column (up to maxLines, then "…"), and each row grows to its tallest cell.
 */
function table(doc, y, columns, rows, { maxLines = 4 } = {}) {
  const w = doc.internal.pageSize.getWidth() - 80;
  const total = columns.reduce((s, c) => s + c.width, 0);
  const widths = columns.map((c) => (c.width / total) * w);
  const xs = widths.map((_, i) => 40 + widths.slice(0, i).reduce((s, v) => s + v, 0));

  doc.setFillColor(...LIGHT);
  doc.rect(40, y, w, 22, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...GRAY);
  columns.forEach((c, i) => doc.text(c.label, xs[i] + 6, y + 14));
  y += 22;

  doc.setFont('helvetica', 'normal');
  const lineH = doc.getFontSize() * doc.getLineHeightFactor();
  rows.forEach((row) => {
    const cells = columns.map((c, i) => {
      const cell = row[c.key];
      const rich = typeof cell === 'object' && cell !== null;
      let lines = doc.splitTextToSize(String(rich ? cell.text : (cell ?? '')), widths[i] - 12);
      if (lines.length > maxLines) {
        lines = lines.slice(0, maxLines);
        lines[maxLines - 1] = `${lines[maxLines - 1].replace(/\s*\S?$/, '')}…`;
      }
      return { lines, color: rich ? cell.color : null };
    });
    const h = Math.max(1, ...cells.map((c) => c.lines.length)) * lineH + 12;
    y = ensureSpace(doc, y, h);
    cells.forEach((c, i) => {
      doc.setTextColor(...(c.color || BLACK));
      doc.text(c.lines, xs[i] + 6, y + 14);
    });
    doc.setDrawColor(...BORDER);
    doc.line(40, y + h, 40 + w, y + h);
    y += h;
  });
  return y + 16;
}

/** Answer sheet for one attempt: every question, the student's answer, the key and the marks. */
export async function downloadAnswerSheet(student, attempt, detail) {
  const doc = await newDoc();
  let y = header(doc, `${attempt.exam_title} — Answer Sheet`, subtitle(student.user_name, rosterLabel(student), fmtDate(attempt.started_at)));

  const outcomes = detail.questions.map(questionOutcome);
  const tally = (o) => outcomes.filter((x) => x === o).length;
  const pending = tally('pending');
  y = factBoxes(doc, y, [
    ['Score', pct(attempt.score), TEAL],
    ['Marks', `${fmtNum(detail.marks_obtained)}/${fmtNum(detail.marks_total)}`],
    ['Correct', tally('correct'), SUCCESS],
    ['Wrong', tally('wrong') + tally('partial'), DANGER],
    ['Skipped', tally('skipped')],
    ...(pending ? [['Pending', pending]] : []),
    ['Integrity', `${attempt.integrity_score}/100`],
  ]);

  y = sectionTitle(doc, y, 'Answers');
  if (!detail.questions.length) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(...GRAY);
    doc.text('This exam has no saved questions.', 40, y + 4);
  } else {
    table(
      doc,
      y,
      [
        { key: 'q', label: 'Q', width: 0.45 },
        { key: 'question', label: 'Question', width: 2.4 },
        { key: 'given', label: 'Student answer', width: 2 },
        { key: 'correct', label: 'Correct answer', width: 2 },
        { key: 'marks', label: 'Marks', width: 0.8 },
        { key: 'result', label: 'Result', width: 0.9 },
      ],
      detail.questions.map((q, i) => ({
        q: q.index + 1,
        question: q.question,
        given: answerText(q, q.student_answer) || '—',
        correct: answerText(q, q.correct_answer) || '—',
        marks: `${q.awarded === null ? '–' : fmtNum(q.awarded)} / ${fmtNum(q.max_marks)}`,
        result: OUTCOME[outcomes[i]],
      })),
    );
  }

  doc.save(`${slug(student.user_name)}-${slug(attempt.exam_title)}-answers.pdf`);
}

/** One-file summary of a student across all exams. */
export async function downloadStudentReport(student, attempts, summary) {
  const doc = await newDoc();
  let y = header(doc, `${student.user_name} — Student Report`, subtitle(rosterLabel(student), student.email));

  y = factBoxes(doc, y, [
    ['Exams taken', attempts.length],
    ['Average score', pct(summary.avgScore), TEAL],
    ['Integrity', `${summary.integrity}/100`],
    ['Total flags', summary.totalFlags, summary.totalFlags ? DANGER : SUCCESS],
  ]);

  y = sectionTitle(doc, y, `Integrity: ${summary.verdict}`);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(...GRAY);
  const lines = doc.splitTextToSize(summary.sentence, doc.internal.pageSize.getWidth() - 80);
  doc.text(lines, 40, y + 4);
  y += lines.length * 13 + 20;

  y = sectionTitle(doc, y, 'Exam history');
  y = table(
    doc,
    y,
    [
      { key: 'exam', label: 'Exam', width: 2.2 },
      { key: 'date', label: 'Date', width: 1.3 },
      { key: 'score', label: 'Score', width: 0.9 },
      { key: 'result', label: 'Result', width: 1.1 },
      { key: 'integrity', label: 'Integrity', width: 1 },
      { key: 'flags', label: 'Flags', width: 0.7 },
      { key: 'review', label: 'Review', width: 1.6 },
    ],
    attempts.map((a) => ({
      exam: a.exam_title,
      date: fmtDate(a.started_at),
      score: pct(a.score),
      result: RESULT_LABEL[a.result] || '—',
      integrity: a.integrity_score,
      flags: { text: a.events.length, color: a.events.length ? DANGER : SUCCESS },
      review: REVIEW_LABEL[a.review.status],
    })),
  );

  const flagged = attempts.filter((a) => a.events.length);
  if (flagged.length) {
    y = ensureSpace(doc, y, 60);
    y = sectionTitle(doc, y, 'Flagged moments');
    const rows = flagged.flatMap((a) =>
      a.events.map((e) => ({
        exam: a.exam_title,
        at: fmtClock(e.offset_seconds),
        event: { text: alertInfo(e.type).label, color: alertInfo(e.type).severity === 'danger' ? DANGER : BLACK },
      })),
    );
    table(
      doc,
      y,
      [
        { key: 'exam', label: 'Exam', width: 2 },
        { key: 'at', label: 'Time in exam', width: 1 },
        { key: 'event', label: 'Event', width: 2 },
      ],
      rows,
    );
  }

  doc.save(`${slug(student.user_name)}-report.pdf`);
}
