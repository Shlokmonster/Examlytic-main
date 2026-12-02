/**
 * Examlytic logo: the "Sealed E" mark (a solid block with two slots cut in,
 * forming an E) + the wordmark. Same artwork as public/logo.svg; the wordmark
 * stays live text here so it renders in the page's Inter Tight.
 */
const MARK_PATH =
  'M30.11 0C36.37 0 39.51 0 41.9 1.22C44 2.29 45.72 4 46.79 6.11C47.66 7.81 47.91 9.89 47.98 13.2H20.5C18.84 13.2 17.5 14.54 17.5 16.2C17.5 17.86 18.84 19.2 20.5 19.2H48L48 28.8H20.5C18.84 28.8 17.5 30.14 17.5 31.8C17.5 33.46 18.84 34.8 20.5 34.8H47.97C47.9 38.12 47.65 40.2 46.78 41.9C45.71 44 44 45.72 41.89 46.79C39.5 48 36.37 48 30.1 48L17.89 48C11.63 48 8.49 48 6.1 46.78C4 45.71 2.28 44 1.21 41.89C0 39.5 0 36.37 0 30.1L0 17.89C0 11.63 0 8.49 1.22 6.1C2.29 4 4 2.28 6.11 1.21C8.5 0 11.63 0 17.9 0Z';

export default function Logo({ size = 34 }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: Math.round(size * 0.23) }}>
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" style={{ flex: 'none' }}>
        <path d={MARK_PATH} fill="var(--color-primary)" />
      </svg>
      <span
        style={{
          // Same proportions as public/logo.svg: text = 0.69 x mark, gap = 0.23 x mark
          fontSize: Math.round(size * 0.69),
          fontWeight: 'var(--fw-semibold)',
          letterSpacing: 'var(--ls-heading)',
          color: 'var(--color-black)',
          lineHeight: 1,
        }}
      >
        Examlytic
      </span>
    </span>
  );
}
