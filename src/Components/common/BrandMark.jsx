import { useBranding } from '../../hooks/useBranding';

const LOGO_STYLE = { height: 26, width: 'auto', maxWidth: 120, objectFit: 'contain', display: 'block' };

/**
 * "Examlytic | <institution logo> <institution name>" for the student pages.
 * Without settings it shows `fallback` (e.g. "SECURE PORTAL"), as before.
 */
export default function BrandMark({ fallback }) {
  const { institution, logo_url: logo } = useBranding();
  return (
    <div className="brand-logo">
      <span className="brand-passed">Examlytic</span>
      <span className="brand-divider">|</span>
      {logo && <img src={logo} alt={institution ? `${institution} logo` : 'Institution logo'} style={LOGO_STYLE} />}
      <span className="brand-subtext">{institution || fallback}</span>
    </div>
  );
}
