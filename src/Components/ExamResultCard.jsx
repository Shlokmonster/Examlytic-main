import { useEffect, useState } from 'react';
import { fetchMyExamResult } from '../services/examService';

const POLL_MS = 3000;
const MAX_POLLS = 20; // ~1 minute while written answers are being graded

const fmt = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  return Number.isInteger(v) ? String(v) : v.toFixed(1).replace(/\.0$/, '');
};

/**
 * The student's result on the "Exam Completed" page, from get_my_exam_result_v1
 * (which applies the exam's result-visibility setting). While written answers
 * are being graded by AI it shows "being graded" and checks again.
 */
export default function ExamResultCard({ examId }) {
  const [result, setResult] = useState(undefined); // undefined = loading, null = unavailable

  useEffect(() => {
    if (!examId) return undefined;
    let cancelled = false;
    let polls = 0;
    let timer = null;

    const load = async () => {
      const r = await fetchMyExamResult(examId);
      if (cancelled) return;
      setResult(r);
      polls += 1;
      if (r && !r.result_hidden && r.grading_status === 'pending' && polls < MAX_POLLS) {
        timer = setTimeout(load, POLL_MS);
      }
    };
    load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [examId]);

  if (!result) return null; // loading, older database, or nothing submitted

  const box = {
    margin: '20px auto 0',
    maxWidth: 560,
    padding: '18px 22px',
    borderRadius: 14,
    border: '1px solid #D1D5DB',
    background: '#FFFFFF',
    textAlign: 'left',
    boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
  };

  if (result.result_hidden) {
    return (
      <div style={box}>
        <strong style={{ fontSize: 16 }}>Your answers were submitted.</strong>
        <p style={{ margin: '6px 0 0', color: '#475569', fontSize: 14 }}>
          {result.results_visibility === 'after_release'
            ? 'Your institute will release the results later.'
            : 'Your institute does not show scores for this exam.'}
        </p>
      </div>
    );
  }

  const pending = result.grading_status === 'pending';
  const passed = result.passed;
  const tone =
    passed === true ? { bg: '#ecfdf5', fg: '#047857', label: 'Passed' } :
    passed === false ? { bg: '#fef2f2', fg: '#b91c1c', label: 'Not passed' } : null;

  return (
    <div style={box} aria-live="polite">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.04em', color: '#64748b' }}>
            {pending ? 'SCORE SO FAR' : 'YOUR SCORE'}
          </span>
          <div style={{ fontSize: 32, fontWeight: 700, lineHeight: 1.15, color: '#0f172a' }}>
            {fmt(result.score_pct)}%
          </div>
          <span style={{ fontSize: 14, color: '#475569' }}>
            {fmt(result.marks_obtained)} of {fmt(result.marks_total)} marks
          </span>
        </div>
        {tone && !pending && (
          <span style={{ padding: '6px 14px', borderRadius: 999, background: tone.bg, color: tone.fg, fontWeight: 700, fontSize: 14 }}>
            {tone.label}
          </span>
        )}
      </div>
      {pending && (
        <p style={{ margin: '10px 0 0', color: '#92400e', fontSize: 14 }}>
          Your written answers are being graded. This page updates automatically.
        </p>
      )}
      {!pending && result.pass_percentage !== null && result.pass_percentage !== undefined && (
        <p style={{ margin: '10px 0 0', color: '#64748b', fontSize: 13 }}>Pass mark: {fmt(result.pass_percentage)}%</p>
      )}
    </div>
  );
}
