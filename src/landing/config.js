/**
 * Landing page settings the owner still has to fill in.
 * DEMO_LINK: a calendar booking link (Calendly, Cal.com, Google appointment page...).
 * CONTACT_EMAIL: where demo / pilot requests go.
 * While both are empty, the demo buttons scroll to the final call-to-action section.
 */
export const DEMO_LINK = '';
export const CONTACT_EMAIL = '';

/** Where "Book a demo" should go: the booking link, else an email, else the on-page CTA. */
export function demoHref() {
  if (DEMO_LINK) return DEMO_LINK;
  if (CONTACT_EMAIL) return `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Examlytic demo request')}`;
  return '#book-demo';
}
