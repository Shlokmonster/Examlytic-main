import { useCallback, useEffect, useMemo, useState } from 'react';
import { NotificationsContext } from './notificationsContext';
import { useExamActivity } from '../../../context/ExamActivityProvider';
import { useData } from '../../data/useData';
import { listExams } from '../../data/exams';
import { listResultRows } from '../../data/results';
import { listReviewCases } from '../../data/reviews';
import { getSettings } from '../../data/settings';
import { buildNotifications, isRead } from '../../data/mappers/notifications';
import { SETTINGS_DEFAULTS } from '../../data/mappers/settings';
import { useNow } from '../useNow';
import { ADMIN_V2_BASE } from '../../layout/navItems';

const POLL_MS = 60_000; // exams starting soon + recent submissions
const STORAGE_KEY = 'examlytic.v2.notifications.read';
const MAX_READ_IDS = 300;

const LINKS = {
  liveMonitor: (examId) => `${ADMIN_V2_BASE}/live-monitor${examId ? `?exam=${examId}` : ''}`,
  exams: `${ADMIN_V2_BASE}/exams`,
  student: (id) => `${ADMIN_V2_BASE}/students/${id}`,
  reviews: `${ADMIN_V2_BASE}/reviews`,
};

// Read state lives in this browser only (no backend); storage can be blocked.
function loadReadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && Array.isArray(saved.ids)) return { ids: saved.ids, allBefore: Number(saved.allBefore) || 0 };
  } catch {
    /* fall through */
  }
  return { ids: [], allBefore: 0 };
}

function saveReadState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* read state is a convenience */
  }
}

/** Holds the admin's notifications for every page (one inbox behind every bell). */
export default function NotificationsProvider({ children }) {
  const activity = useExamActivity();
  const exams = useData(listExams);
  const rows = useData(listResultRows, null);
  const cases = useData(listReviewCases);
  const settings = useData(getSettings);
  const now = useNow(POLL_MS);
  const [readState, setReadState] = useState(loadReadState);

  const { refetch: refetchExams } = exams;
  const { refetch: refetchRows } = rows;
  useEffect(() => {
    const t = setInterval(() => {
      refetchExams();
      refetchRows();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [refetchExams, refetchRows]);

  const all = useMemo(
    () =>
      buildNotifications({
        events: activity.events || [],
        exams: exams.data || [],
        rows: rows.data || [],
        cases: cases.data || [],
        alerts: settings.data?.alerts || SETTINGS_DEFAULTS.alerts,
        links: LINKS,
        now,
      }),
    [activity.events, exams.data, rows.data, cases.data, settings.data, now],
  );

  const items = useMemo(() => all.map((n) => ({ ...n, read: isRead(n, readState) })), [all, readState]);

  const updateRead = useCallback((fn) => {
    setReadState((prev) => {
      const next = fn(prev);
      saveReadState(next);
      return next;
    });
  }, []);

  const markRead = useCallback(
    (id) => updateRead((s) => (s.ids.includes(id) ? s : { ...s, ids: [id, ...s.ids].slice(0, MAX_READ_IDS) })),
    [updateRead],
  );
  const markAllRead = useCallback(() => updateRead(() => ({ ids: [], allBefore: Date.now() })), [updateRead]);

  const value = useMemo(
    () => ({ items, unread: items.filter((n) => !n.read).length, markRead, markAllRead }),
    [items, markRead, markAllRead],
  );

  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}
