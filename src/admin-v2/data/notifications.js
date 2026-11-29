/**
 * Notification kinds and their look. The inbox itself is built from real data
 * in ./mappers/notifications (flags, exams starting, submissions, reviews).
 * Tones map to the palette (danger / warning / primary / success / neutral).
 */
export const NOTIFICATION_KINDS = {
  flag: { tone: 'danger' },
  disconnect: { tone: 'warning' },
  starting: { tone: 'primary' },
  submitted: { tone: 'success' },
  review: { tone: 'neutral' },
};
