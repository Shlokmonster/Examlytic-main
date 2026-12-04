import { FaLock } from 'react-icons/fa';
import './LockOverlay.css';

/**
 * Covers the exam (questions included) while something must be fixed:
 * fullscreen left, a device check set to "Block", DevTools open, the whole
 * screen not shared. The timer keeps running and the webcam checks continue
 * underneath, so fixing it quickly is in the student's interest.
 *
 * items: [{ key, label, fix, action?: { label, onClick } }]
 */
export default function LockOverlay({ items, onRecheck }) {
  if (!items?.length) return null;
  const needsRecheck = items.some((i) => !i.action);
  return (
    <div className="lock-overlay" role="alertdialog" aria-modal="true" aria-labelledby="lock-overlay-title">
      <div className="lock-overlay__card">
        <span className="lock-overlay__icon" aria-hidden="true">
          <FaLock />
        </span>
        <h2 id="lock-overlay-title" className="lock-overlay__title">
          The exam is paused
        </h2>
        <p className="lock-overlay__lead">
          The questions are hidden until this is fixed. Your timer keeps running, and this is recorded for your proctor.
        </p>
        <ul className="lock-overlay__list">
          {items.map((i) => (
            <li key={i.key} className="lock-overlay__item">
              <strong>{i.label}</strong>
              <span>{i.fix}</span>
              {i.action && (
                <button type="button" className="lock-overlay__btn" onClick={i.action.onClick}>
                  {i.action.label}
                </button>
              )}
            </li>
          ))}
        </ul>
        {needsRecheck && onRecheck && (
          <button type="button" className="lock-overlay__btn lock-overlay__btn--secondary" onClick={onRecheck}>
            Check again
          </button>
        )}
      </div>
    </div>
  );
}
