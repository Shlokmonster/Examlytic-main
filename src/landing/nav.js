/** Landing page anchors. Section ids must match the `id` on each section. */
export const NAV_LINKS = [
  { id: 'how-it-works', label: 'How it works' },
  { id: 'product', label: 'Product' },
  { id: 'security', label: 'Security' },
  { id: 'pricing', label: 'Pricing' },
  { id: 'faq', label: 'FAQ' },
];

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Smooth-scroll to a section (instant for reduced-motion users) and update the URL hash. */
export function scrollToSection(id) {
  if (id === 'top') {
    window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
    history.replaceState(null, '', window.location.pathname);
    return;
  }
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  history.replaceState(null, '', `#${id}`);
}
