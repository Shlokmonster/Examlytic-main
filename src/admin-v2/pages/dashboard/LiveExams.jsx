import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  LuArrowUpRight,
  LuAtom,
  LuBookOpen,
  LuCalculator,
  LuChevronLeft,
  LuChevronRight,
  LuClock,
  LuCode,
  LuDna,
  LuFlaskConical,
  LuUserRound,
} from 'react-icons/lu';
import { listExams } from '../../data/exams';
import { liveExamCards } from '../../data/mappers/dashboard';
import { useData } from '../../data/useData';
import { useNow } from '../../components/useNow';
import { Card, ErrorState, IconButton, ProgressRing, Skeleton } from '../../components/ui';
import { useElementWidth } from '../../components/useElementWidth';
import { ADMIN_V2_BASE } from '../../layout/navItems';

const MIN_CARD_W = 292;
const MAX_CARD_W = 360;
const GAP = 16;
const REFRESH_MS = 60_000; // students in the exam

const SUBJECT_ICONS = [
  [/phys/, LuAtom],
  [/chem/, LuFlaskConical],
  [/math|algebra/, LuCalculator],
  [/bio/, LuDna],
  [/english|grammar|language/, LuBookOpen],
  [/computer|program|react|c\+\+|dsa|code|system design/, LuCode],
];
const iconFor = (subject) => SUBJECT_ICONS.find(([re]) => re.test(subject))?.[1] || LuAtom;

/** "9.00 AM" in the admin's local time */
function clock(iso) {
  const d = new Date(iso);
  const h = d.getHours();
  return `${((h + 11) % 12) + 1}.${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

function LiveExamCard({ exam, active, onSelect, onOpen, width }) {
  const Icon = iconFor(exam.subject);
  const windowed = exam.minutesLeft !== null;
  return (
    <article className={`v2-live-card ${active ? 'is-active' : ''}`} style={{ width }} onClick={onSelect}>
      <div className="v2-live-card__top">
        <span className="v2-live-card__icon">
          <Icon aria-hidden="true" />
        </span>
        <IconButton
          label={`Open ${exam.title} in the Live Monitor`}
          variant={active ? 'white' : undefined}
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
        >
          <LuArrowUpRight />
        </IconButton>
      </div>

      <h3 className="v2-live-card__title">{exam.title}</h3>
      <p className="v2-live-card__status">
        <span className="v2-dot" /> Live Now
      </p>

      <div className="v2-live-card__bottom">
        <ul className="v2-live-card__meta">
          <li>
            <LuClock aria-hidden="true" /> {windowed ? `${clock(exam.start_at)} - ${clock(exam.end_at)}` : 'Open anytime'}
          </li>
          <li>
            <LuUserRound aria-hidden="true" /> {exam.students} {exam.students === 1 ? 'Student' : 'Students'} in exam
          </li>
        </ul>
        <ProgressRing
          size={width >= 330 ? 104 : 96}
          stroke={7}
          value={windowed ? exam.minutesLeft / exam.totalMinutes : 1}
          trackColor={active ? 'var(--color-white)' : 'var(--color-primary)'}
          color="var(--color-success)"
        >
          {windowed ? (
            <>
              <span className="v2-live-card__ring-num">
                {exam.minutesLeft} <small>min</small>
              </span>
              <span className="v2-live-card__ring-label">Left</span>
            </>
          ) : (
            <span className="v2-live-card__ring-label">Open</span>
          )}
        </ProgressRing>
      </div>
    </article>
  );
}

/** Exams live right now: scheduled windows covering now, or anytime exams with students in them. */
export default function LiveExams() {
  const navigate = useNavigate();
  const { data, loading, error, refetch } = useData(listExams);
  const now = useNow(30_000);
  const cards = useMemo(() => liveExamCards(data || [], now), [data, now]);
  const [picked, setIndex] = useState(0);
  const count = cards.length;
  const index = Math.min(picked, Math.max(0, count - 1));
  const [viewportRef, viewportW] = useElementWidth();
  // The active card takes about 60% of the row so the next card peeks in.
  const cardW = Math.round(Math.min(MAX_CARD_W, Math.max(MIN_CARD_W, viewportW * 0.6)));

  useEffect(() => {
    const t = setInterval(() => refetch(), REFRESH_MS);
    return () => clearInterval(t);
  }, [refetch]);

  const openMonitor = (id) => navigate(`${ADMIN_V2_BASE}/live-monitor?exam=${id}`);

  let body;
  if (error && !data) body = <ErrorState error={error} onRetry={refetch} />;
  else if (loading) body = <Skeleton height={257} width={MIN_CARD_W} style={{ borderRadius: 20 }} />;
  else if (!count) body = <p className="v2-dash-empty">No exams are live right now.</p>;
  else {
    body = (
      <div className="v2-live__track" style={{ gap: GAP, transform: `translateX(-${index * (cardW + GAP)}px)` }}>
        {cards.map((exam, i) => (
          <LiveExamCard
            key={exam.id}
            exam={exam}
            active={i === index}
            onSelect={() => setIndex(i)}
            onOpen={() => openMonitor(exam.id)}
            width={cardW}
          />
        ))}
      </div>
    );
  }

  return (
    <Card className="v2-live">
      <div className="v2-card-head">
        <h2 className="h2">Live Exams Monitoring</h2>
        <div className="v2-live__nav">
          <IconButton label="Previous exam" variant="ghost" disabled={index === 0} onClick={() => setIndex(Math.max(0, index - 1))}>
            <LuChevronLeft />
          </IconButton>
          <IconButton
            label="Next exam"
            variant="primary"
            disabled={index >= count - 1}
            onClick={() => setIndex(Math.min(count - 1, index + 1))}
          >
            <LuChevronRight />
          </IconButton>
        </div>
      </div>

      <div className="v2-live__viewport" ref={viewportRef}>
        {body}
      </div>
    </Card>
  );
}
