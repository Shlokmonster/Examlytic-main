import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { LuPause, LuPlay } from 'react-icons/lu';
import './live-monitor/LiveMonitor.css';
import PageHeader from '../components/PageHeader';
import Drawer from '../components/Drawer';
import { Button, Card, ErrorState, SelectPill } from '../components/ui';
import { useNow } from '../components/useNow';
import { useData } from '../data/useData';
import { listAlerts, listLiveExams, listSessions, toLiveAlert } from '../data/liveMonitor';
import { getSettings } from '../data/settings';
import { alertInfo } from '../utils/alerts';
import { playAlertTone } from '../utils/sound';
import { useExamActivity } from '../../context/ExamActivityProvider';
import LiveStats from './live-monitor/LiveStats';
import StudentWall from './live-monitor/StudentWall';
import AlertsRail from './live-monitor/AlertsRail';
import FocusPanel from './live-monitor/FocusPanel';
import { useLiveKitViewer } from './live-monitor/useLiveKitViewer';
import { connectionOf, isFinished, secondsLeft, withCooldown } from './live-monitor/helpers';
import NotificationBell from '../components/notifications/NotificationBell';

const SESSIONS_POLL_MS = 10_000;
// Alert history is only re-read while the Realtime channel is down.
const ALERTS_FALLBACK_POLL_MS = 15_000;

// The wall only ever contains students taking the exam right now (finished
// students are filtered out by admin_live_sessions_v1 and shown in Students / Results).
const TAB_TESTS = {
  all: () => true,
  flagged: (s) => s.flags_count > 0 && !isFinished(s),
  reconnecting: (s) => connectionOf(s) === 'reconnecting',
};

const isFlagged = (s) => TAB_TESTS.flagged(s);

/** Realtime channel status -> header badge. */
function ConnectionBadge({ realtime, video }) {
  const live = realtime === 'SUBSCRIBED';
  const offline = ['CHANNEL_ERROR', 'CLOSED', 'DISABLED'].includes(realtime);
  const tone = live ? 'live' : offline ? 'offline' : 'reconnecting';
  const label = live ? 'Live' : offline ? 'Offline' : 'Reconnecting';
  const videoNote = video === 'error' ? ' · video unavailable' : video === 'reconnecting' ? ' · video reconnecting' : '';
  return (
    <span className={`v2-conn-badge v2-conn-badge--${tone}`} role="status" title="Realtime alerts connection">
      <span className="v2-conn-badge__dot" aria-hidden="true" />
      {label}
      {videoNote}
    </span>
  );
}

function LiveMonitorPage({ requestedExamId }) {
  const now = useNow(1000);
  const exams = useData(listLiveExams, requestedExamId || null);

  // "Monitor live" from the Exams page links here with ?exam=<id>
  const [, setSearchParams] = useSearchParams();
  const defaultExamId = exams.data?.[0]?.id ?? null; // sorted by active students
  const activeExamId = exams.data?.some((e) => e.id === requestedExamId) ? requestedExamId : defaultExamId;
  const exam = exams.data?.find((e) => e.id === activeExamId);

  const sessionsQ = useData(listSessions, activeExamId, exam?.class_name || '');
  const alertsQ = useData(listAlerts, activeExamId);
  const { refetch: refetchSessions } = sessionsQ;
  const { refetch: refetchAlerts } = alertsQ;

  // Sessions (status, heartbeat, flags) are re-polled; alerts arrive in realtime.
  useEffect(() => {
    if (!activeExamId) return undefined;
    const t = setInterval(() => refetchSessions(), SESSIONS_POLL_MS);
    return () => clearInterval(t);
  }, [activeExamId, refetchSessions]);

  const activity = useExamActivity();
  // Settings → Alerts: cooldown groups repeats, sound plays for new serious alerts.
  const alertSettings = useData(getSettings).data?.alerts;
  const cooldown = alertSettings?.cooldown_seconds ?? 0;
  const soundOn = Boolean(alertSettings?.sound);
  const video = useLiveKitViewer(activeExamId);

  const [search, setSearch] = useState('');
  const [tab, setTab] = useState('all');
  const [sort, setSort] = useState('flags');
  const [cols, setCols] = useState(3);
  const [page, setPage] = useState(1);
  const [focusId, setFocusId] = useState(null);
  // While paused, alerts newer than this moment wait in a queue.
  const [pausedAt, setPausedAt] = useState(null);
  const [releasedAt, setReleasedAt] = useState(null);

  const sessions = useMemo(() => sessionsQ.data || [], [sessionsQ.data]);
  const sessionsByAttempt = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);

  // Live alerts for this exam from the shared Realtime channel (newest first).
  const liveAlerts = useMemo(() => {
    const out = [];
    for (const e of activity.events || []) {
      const a = toLiveAlert(e, activeExamId, sessionsByAttempt);
      if (a) out.push(a);
    }
    return out;
  }, [activity.events, activeExamId, sessionsByAttempt]);

  // An alert from a student who isn't in the sessions list yet (just started):
  // reload the sessions now instead of waiting for the next poll.
  const askedFor = useRef(new Set());
  useEffect(() => {
    const missing = liveAlerts.filter((a) => a.unknown_session && !askedFor.current.has(a.attempt_id));
    if (!missing.length) return;
    missing.forEach((a) => askedFor.current.add(a.attempt_id));
    refetchSessions();
  }, [liveAlerts, refetchSessions]);

  // Realtime down (offline / reconnecting): poll the alert history instead.
  const realtimeLive = activity.connectionStatus === 'SUBSCRIBED';
  useEffect(() => {
    if (!activeExamId || realtimeLive) return undefined;
    const t = setInterval(() => refetchAlerts(), ALERTS_FALLBACK_POLL_MS);
    return () => clearInterval(t);
  }, [activeExamId, realtimeLive, refetchAlerts]);

  const isQueued = (a) => pausedAt && new Date(a.created_at).getTime() > pausedAt && !(releasedAt && releasedAt >= pausedAt);
  const queued = liveAlerts.filter(isQueued);

  const alerts = useMemo(() => {
    const seen = new Set();
    const merged = [];
    for (const a of [...liveAlerts.filter((x) => !isQueued(x)), ...(alertsQ.data || [])]) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      merged.push(a);
    }
    return withCooldown(
      merged.sort((x, y) => new Date(y.created_at) - new Date(x.created_at)),
      cooldown,
    );
    // isQueued reads pausedAt/releasedAt, listed below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveAlerts, alertsQ.data, pausedAt, releasedAt, cooldown]);

  // One tone per batch of new serious alerts that arrived after this page opened.
  const openedAt = useRef(Date.now());
  const heard = useRef(new Set());
  useEffect(() => {
    if (!soundOn) return;
    const fresh = liveAlerts.filter(
      (a) => !heard.current.has(a.id) && new Date(a.created_at).getTime() >= openedAt.current && alertInfo(a.type).severity === 'danger',
    );
    fresh.forEach((a) => heard.current.add(a.id));
    if (fresh.length) playAlertTone();
  }, [liveAlerts, soundOn]);

  // A tile pulses when a new live alert arrives for it (the key changes).
  const pulses = useMemo(() => {
    const historyIds = new Set((alertsQ.data || []).map((a) => a.id));
    const out = {};
    for (const a of liveAlerts) if (!historyIds.has(a.id)) out[a.attempt_id] = (out[a.attempt_id] || 0) + 1;
    return out;
  }, [liveAlerts, alertsQ.data]);

  const togglePause = () => {
    if (pausedAt) {
      setReleasedAt(Date.now());
      setPausedAt(null);
    } else {
      setPausedAt(Date.now());
    }
  };
  const releaseQueued = () => setReleasedAt(Date.now());

  const changeExam = (id) => {
    setSearchParams({ exam: id }, { replace: true });
  };

  const searched = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? sessions.filter((s) => s.user_name.toLowerCase().includes(q) || s.email.toLowerCase().includes(q)) : sessions;
  }, [sessions, search]);

  const counts = useMemo(
    () => Object.fromEntries(Object.entries(TAB_TESTS).map(([k, test]) => [k, searched.filter(test).length])),
    [searched],
  );

  const wall = useMemo(() => {
    const list = searched.filter(TAB_TESTS[tab]);
    const left = (s) => secondsLeft(s, exam, Date.now());
    return list.sort((a, b) => {
      if (sort === 'name') return a.user_name.localeCompare(b.user_name);
      if (sort === 'time') return left(a) - left(b);
      return b.flags_count - a.flags_count || a.user_name.localeCompare(b.user_name);
    });
  }, [searched, tab, sort, exam]);

  const focusSession = sessions.find((s) => s.id === focusId) || null;
  const focusIndex = wall.findIndex((s) => s.id === focusId);
  const nextFlagged = useMemo(() => {
    if (!wall.length) return null;
    for (let step = 1; step <= wall.length; step += 1) {
      const s = wall[(Math.max(focusIndex, -1) + step) % wall.length];
      if (s.id !== focusId && isFlagged(s)) return s;
    }
    return null;
  }, [wall, focusIndex, focusId]);

  const goPrev = () => {
    if (!wall.length) return;
    const i = focusIndex <= 0 ? wall.length - 1 : focusIndex - 1;
    setFocusId(wall[i].id);
  };

  const resetPage = (setter) => (v) => {
    setter(v);
    setPage(1);
  };

  const noLiveExams = exams.data && exams.data.length === 0;

  return (
    <div className="v2-live-page">
      <PageHeader title="Live Monitor" search={search} onSearch={resetPage(setSearch)} searchPlaceholder="Search student name or email...">
        <ConnectionBadge realtime={activity.connectionStatus} video={video.status} />
        {exams.data && activeExamId && (
          <SelectPill
            label="Live exam"
            value={activeExamId}
            options={exams.data.map((e) => ({
              value: e.id,
              label: `${e.title}${e.class_name ? ` · ${e.class_name}` : ''}${e.active ? ` · ${e.active} live` : ''}`,
            }))}
            onChange={changeExam}
          />
        )}
        <NotificationBell />
        <Button variant="outline" onClick={togglePause} aria-pressed={Boolean(pausedAt)}>
          {pausedAt ? <LuPlay aria-hidden="true" /> : <LuPause aria-hidden="true" />}
          {pausedAt ? 'Resume alerts' : 'Pause alerts'}
        </Button>
      </PageHeader>

      {exams.error ? (
        <ErrorState error={exams.error} onRetry={exams.refetch} />
      ) : noLiveExams ? (
        <Card style={{ padding: 'var(--space-8)', textAlign: 'center' }}>
          <h2 className="h3">No exams are running right now</h2>
          <p style={{ color: 'var(--text-secondary)', margin: '8px 0 0' }}>
            An exam appears here while at least one student is taking it. Finished attempts are in Students and Results.
          </p>
        </Card>
      ) : (
        <>
          <LiveStats exam={exam} sessions={sessionsQ.data ? sessions : null} now={now} />

          {sessionsQ.error && !sessionsQ.data ? (
            <ErrorState error={sessionsQ.error} onRetry={sessionsQ.refetch} />
          ) : (
            <div className="v2-live-page__grid">
              <StudentWall
                exam={exam}
                sessions={wall}
                counts={counts}
                tab={tab}
                onTab={resetPage(setTab)}
                sort={sort}
                onSort={setSort}
                cols={cols}
                onCols={setCols}
                page={page}
                onPage={setPage}
                now={now}
                pulses={pulses}
                onOpen={setFocusId}
                loading={sessionsQ.loading || exams.loading}
                feedsFor={video.feedsFor}
              />
              <AlertsRail
                alerts={alerts}
                queued={queued.length}
                paused={Boolean(pausedAt)}
                onShowQueued={releaseQueued}
                onOpen={setFocusId}
              />
            </div>
          )}
        </>
      )}

      <Drawer open={Boolean(focusSession)} onClose={() => setFocusId(null)} label="Student details">
        <FocusPanel
          key={focusId}
          session={focusSession}
          alerts={alerts}
          feeds={video.feedsFor(focusSession)}
          secondsLeft={focusSession ? secondsLeft(focusSession, exam, now) : 0}
          onClose={() => setFocusId(null)}
          onPrev={goPrev}
          onNextFlagged={() => nextFlagged && setFocusId(nextFlagged.id)}
          hasNextFlagged={Boolean(nextFlagged)}
          onChanged={() => {
            refetchSessions();
            alertsQ.refetch();
          }}
        />
      </Drawer>
    </div>
  );
}

/** Remount per exam so live state never leaks between exams. */
export default function LiveMonitor() {
  const [searchParams] = useSearchParams();
  const exam = searchParams.get('exam');
  return <LiveMonitorPage key={exam || 'default'} requestedExamId={exam} />;
}
