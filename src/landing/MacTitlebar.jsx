import { LuChevronLeft, LuChevronRight, LuPanelLeft, LuSearch, LuShare } from 'react-icons/lu';

/**
 * macOS window title bar (traffic lights + toolbar), shared by the hero's
 * Live Monitor and the "How it works" window. Styles: .lp-mac-* in landing.css.
 * `titleKey` re-mounts the title so it fades when the window content changes.
 */
export default function MacTitlebar({ title, subtitle = 'Examlytic', titleKey }) {
  return (
    <div className="lp-mac-titlebar" aria-hidden="true">
      <span className="lp-mac-lights">
        <i className="is-close" />
        <i className="is-min" />
        <i className="is-max" />
      </span>
      <span className="lp-mac-titlebar__tools">
        <LuPanelLeft />
        <LuChevronLeft />
        <LuChevronRight className="is-dim" />
      </span>
      <span key={titleKey} className="lp-mac-titlebar__title">
        <strong>{title}</strong>
        <small>{subtitle}</small>
      </span>
      <span className="lp-mac-titlebar__tools lp-mac-titlebar__tools--right">
        <LuSearch />
        <LuShare />
      </span>
    </div>
  );
}
