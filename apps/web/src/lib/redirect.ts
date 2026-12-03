/** Leaves the app for another site (e.g. Stripe's hosted pages). Its own module so tests can mock it. */
export function goTo(url: string): void {
  window.location.assign(url);
}
