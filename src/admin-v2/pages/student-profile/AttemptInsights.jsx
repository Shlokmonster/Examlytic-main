import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  LuArrowUpRight,
  LuCamera,
  LuChevronDown,
  LuClipboardPaste,
  LuEyeOff,
  LuFileCheck,
  LuInfo,
  LuKeyboard,
  LuMic,
  LuMonitorSmartphone,
  LuOctagonAlert,
  LuShieldAlert,
  LuShieldCheck,
  LuTimerOff,
  LuTriangleAlert,
  LuWebcam,
} from 'react-icons/lu';
import { ErrorState, Skeleton } from '../../components/ui';
import { useData } from '../../data/useData';
import { getAttemptInsights } from '../../data/insights';
import { ADMIN_V2_BASE } from '../../layout/navItems';
import './AttemptInsights.css';

const STAT_ICON = { away: LuEyeOff, webcam: LuWebcam, paste: LuClipboardPaste, typing: LuKeyboard, blocked: LuTimerOff };
const SIGNAL_ICON = { danger: LuOctagonAlert, warning: LuTriangleAlert, neutral: LuInfo };

const fmtWhen = (iso) =>
  new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * "Attempt insights": what the browser saw besides the camera (Phase 6).
 * Five headline numbers, the signals worth a look, then Device & network and
 * Pasted text on demand. Used in the Review queue case and the Student
 * profile attempt review.
 */
export default function AttemptInsights({ attemptId }) {
  const { data, loading, error, refetch } = useData(getAttemptInsights, attemptId);
  const [open, setOpen] = useState(null); // 'device' | 'paste' | null

  if (loading) {
    return (
      <section className="v2-insights" aria-busy="true">
        <Skeleton height={18} width="40%" />
        <div className="v2-insights__stats">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} height={84} />
          ))}
        </div>
      </section>
    );
  }
  if (error) {
    return (
      <section className="v2-insights">
        <ErrorState compact error={error} onRetry={refetch} />
      </section>
    );
  }
  if (!data) return null;

  if (!data.available) {
    return (
      <section className="v2-insights v2-insights--empty">
        <LuInfo aria-hidden="true" />
        <p>
          <strong>No device or typing data.</strong> This attempt was taken before these checks were added, or the
          page never reached them.
        </p>
      </section>
    );
  }

  const toggle = (key) => setOpen((cur) => (cur === key ? null : key));
  const clear = data.concerns === 0;

  return (
    <section className="v2-insights" aria-labelledby="v2-insights-title">
      <header className="v2-insights__head">
        <div>
          <h3 id="v2-insights-title" className="v2-insights__title">
            Attempt insights
          </h3>
          <p className="v2-insights__sub">Device, typing and integrity checks collected during the exam</p>
        </div>
        <span className={`v2-insights__badge v2-insights__badge--${clear ? 'success' : 'danger'}`}>
          {clear ? <LuShieldCheck aria-hidden="true" /> : <LuShieldAlert aria-hidden="true" />}
          {clear ? 'All clear' : `${data.concerns} to check`}
        </span>
      </header>

      <ul className="v2-insights__stats">
        {data.stats.map((s) => {
          const Icon = STAT_ICON[s.key];
          return (
            <li key={s.key} className={`v2-insights__stat v2-insights__stat--${s.tone}`}>
              <span className="v2-insights__stat-label">
                <Icon aria-hidden="true" />
                {s.label}
              </span>
              <strong className="v2-insights__stat-value">{s.value}</strong>
              <span className="v2-insights__stat-hint">{s.hint}</span>
            </li>
          );
        })}
      </ul>

      {data.signals.length > 0 && (
        <ul className="v2-insights__signals">
          {data.signals.map((sig) => {
            const Icon = SIGNAL_ICON[sig.severity];
            return (
              <li key={sig.id} className={`v2-insights__signal v2-insights__signal--${sig.severity}`}>
                <span className="v2-insights__signal-icon">
                  <Icon aria-hidden="true" />
                </span>
                <div>
                  <p className="v2-insights__signal-title">{sig.title}</p>
                  <p className="v2-insights__signal-detail">{sig.detail}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="v2-insights__toggles">
        <button
          type="button"
          className={`v2-insights__toggle ${open === 'device' ? 'is-open' : ''}`}
          aria-expanded={open === 'device'}
          aria-controls="v2-insights-device"
          onClick={() => toggle('device')}
        >
          <LuMonitorSmartphone aria-hidden="true" />
          Device &amp; network
          {data.links.length > 0 && <span className="v2-insights__count v2-insights__count--danger">{data.links.length}</span>}
          <LuChevronDown className="v2-insights__chevron" aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`v2-insights__toggle ${open === 'paste' ? 'is-open' : ''}`}
          aria-expanded={open === 'paste'}
          aria-controls="v2-insights-paste"
          onClick={() => toggle('paste')}
          disabled={data.pastes.length === 0}
        >
          <LuClipboardPaste aria-hidden="true" />
          Pasted text
          <span className="v2-insights__count">{data.pastes.length}</span>
          <LuChevronDown className="v2-insights__chevron" aria-hidden="true" />
        </button>
      </div>

      {open === 'device' && (
        <div id="v2-insights-device" className="v2-insights__panel">
          {data.links.length > 0 && (
            <ul className="v2-insights__links">
              {data.links.map((l) => (
                <li key={l.student_id} className={`v2-insights__link v2-insights__link--${l.severity}`}>
                  <span>
                    <strong>{l.reason}</strong> as {l.name} <span className="v2-insights__muted">· {l.scope}</span>
                  </span>
                  <Link to={`${ADMIN_V2_BASE}/students/${l.student_id}`} className="v2-insights__open">
                    Profile <LuArrowUpRight aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <dl className="v2-insights__facts">
            {data.device.rows.map((r) => (
              <div key={r.label} className={`v2-insights__fact ${r.tone ? `is-${r.tone}` : ''}`}>
                <dt>{r.label}</dt>
                <dd className={r.mono ? 'is-mono' : ''} title={r.value}>
                  {r.value}
                </dd>
              </div>
            ))}
          </dl>
          {(data.device.cameras.length > 0 || data.device.mics.length > 0) && (
            <div className="v2-insights__media">
              {data.device.cameras.map((c) => (
                <span key={`c-${c}`} className="v2-insights__chip">
                  <LuCamera aria-hidden="true" /> {c}
                </span>
              ))}
              {data.device.mics.map((m) => (
                <span key={`m-${m}`} className="v2-insights__chip">
                  <LuMic aria-hidden="true" /> {m}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {open === 'paste' && (
        <ol id="v2-insights-paste" className="v2-insights__panel v2-insights__pastes">
          {data.pastes.map((p) => (
            <li key={p.id}>
              <div className="v2-insights__paste-meta">
                <span>{fmtTime(p.at)}</span>
                <span>{p.length ? `${p.length.toLocaleString()} characters` : 'Length unknown'}</span>
              </div>
              {p.text ? (
                <blockquote className="v2-insights__paste">{p.text}</blockquote>
              ) : (
                <p className="v2-insights__muted">The text wasn't kept (an older attempt, or the clipboard held no text).</p>
              )}
            </li>
          ))}
        </ol>
      )}

      <footer className="v2-insights__foot">
        <LuFileCheck aria-hidden="true" />
        {data.consent
          ? `Consent ${data.consent.version} accepted ${fmtWhen(data.consent.at)}`
          : 'No consent on record for this exam'}
      </footer>
    </section>
  );
}
