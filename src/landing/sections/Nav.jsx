import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { LuArrowRight, LuKeyRound, LuMenu, LuX } from 'react-icons/lu';
import Logo from '../../admin-v2/components/Logo';
import { NAV_LINKS, scrollToSection } from '../nav';
import './Nav.css';

/** Highlights the link of the section currently in view. */
function useActiveSection(ids) {
  const [active, setActive] = useState(null);
  useEffect(() => {
    const els = ids.map((id) => document.getElementById(id)).filter(Boolean);
    if (!els.length || !('IntersectionObserver' in window)) return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible) setActive(visible.target.id);
      },
      // A band across the upper-middle of the screen decides the active section.
      { rootMargin: '-30% 0px -55% 0px', threshold: [0, 0.25, 0.5, 1] },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [ids]);
  return active;
}

const SECTION_IDS = NAV_LINKS.map((l) => l.id);

export default function Nav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const active = useActiveSection(SECTION_IDS);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Mobile menu: Esc closes, wide screens close it, page doesn't scroll behind it.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    const onResize = () => window.innerWidth > 960 && setOpen(false);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const go = (e, id) => {
    e.preventDefault();
    setOpen(false);
    scrollToSection(id);
  };

  return (
    <header className={`lp-nav ${scrolled || open ? 'is-scrolled' : ''} ${open ? 'is-open' : ''}`}>
      <div className="lp-container lp-nav__bar">
        <a href="#top" className="lp-nav__logo" onClick={(e) => go(e, 'top')} aria-label="Examlytic home">
          <Logo size={30} />
        </a>

        <nav className="lp-nav__links" aria-label="Main">
          {NAV_LINKS.map((l) => (
            <a
              key={l.id}
              href={`#${l.id}`}
              className={`lp-nav__link ${active === l.id ? 'is-active' : ''}`}
              aria-current={active === l.id ? 'true' : undefined}
              onClick={(e) => go(e, l.id)}
            >
              {l.label}
            </a>
          ))}
        </nav>

        <div className="lp-nav__actions">
          <Link to="/examcode" className="lp-nav__code">
            <LuKeyRound aria-hidden="true" /> Enter exam code
          </Link>
          <Link to="/login" className="lp-nav__signin">
            Sign in
          </Link>
          <a href="#book-demo" className="lp-btn lp-btn--primary lp-nav__cta" onClick={(e) => go(e, 'book-demo')}>
            Book a demo <LuArrowRight aria-hidden="true" />
          </a>
          <button
            type="button"
            className="lp-nav__toggle"
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            aria-controls="lp-mobile-menu"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <LuX /> : <LuMenu />}
          </button>
        </div>
      </div>

      <div id="lp-mobile-menu" className="lp-nav__sheet" aria-hidden={!open}>
        <nav className="lp-container lp-nav__sheet-inner" aria-label="Mobile">
          {NAV_LINKS.map((l, i) => (
            <a key={l.id} href={`#${l.id}`} className="lp-nav__sheet-link" style={{ '--i': i }} tabIndex={open ? 0 : -1} onClick={(e) => go(e, l.id)}>
              {l.label}
            </a>
          ))}
          <div className="lp-nav__sheet-actions" style={{ '--i': NAV_LINKS.length }}>
            <a href="#book-demo" className="lp-btn lp-btn--primary lp-btn--lg" tabIndex={open ? 0 : -1} onClick={(e) => go(e, 'book-demo')}>
              Book a demo <LuArrowRight aria-hidden="true" />
            </a>
            <a href="#pricing" className="lp-btn lp-btn--outline lp-btn--lg" tabIndex={open ? 0 : -1} onClick={(e) => go(e, 'pricing')}>
              Start a free pilot
            </a>
            <div className="lp-nav__sheet-small">
              <Link to="/examcode" tabIndex={open ? 0 : -1}>
                <LuKeyRound aria-hidden="true" /> Enter exam code
              </Link>
              <Link to="/login" tabIndex={open ? 0 : -1}>
                Sign in
              </Link>
            </div>
          </div>
        </nav>
      </div>
    </header>
  );
}
