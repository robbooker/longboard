// Pages whose address carries a one-time secret (an invite link's token is in its path) must not
// be reported to Google Analytics, which records the full address of every page it sees.
//
// Analytics is loaded for the whole site by the root layout. Google's own off switch is a flag on
// the page, window["ga-disable-<measurement id>"]: while it is true, the tag sends nothing. The
// script below sets it. A page puts it in its server-rendered HTML, so the browser runs it while
// reading the page, before the site's analytics tag is added (that happens only after the page
// has started up). It lasts until the next full page load, so the rest of the site is unaffected.

/** The site's Google Analytics measurement id (the one the root layout loads; a test keeps them equal). */
export const GA_MEASUREMENT_ID = "G-3013VH6PVF";

/** The inline script that switches Google Analytics off for the page it is on. */
export function analyticsOptOutScript(measurementId: string = GA_MEASUREMENT_ID): string {
  if (!/^G-[A-Z0-9]+$/.test(measurementId)) throw new Error("not a measurement id");
  return `try{window["ga-disable-${measurementId}"]=true}catch(e){}`;
}
