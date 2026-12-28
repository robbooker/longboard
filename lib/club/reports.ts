// The Booker Stock Club's Research section: its reports, newest first. Each opens inside the chat as
// a page of its own (/chat?page=research-<slug>); the list is /chat?page=research. The text and the
// chart numbers live in content/club-reports/<slug>/ and are read on the server only (clubReport.ts).
// No database, no network: safe on both sides.
export type ClubReport = { slug: string; title: string; line: string; date: string; released: boolean };

/** released: false keeps a report to admins, for a look before it goes to club members. Its title and line
 * here are still in the site's scripts for anyone who looks; its text and numbers never are. */
export const CLUB_REPORTS: ClubReport[] = [
  {
    slug: "broadwind-vs-power-solutions",
    title: "Broadwind vs. Power Solutions",
    line: "Who gets paid when a data center needs electricity?",
    date: "December 28, 2026",
    released: false,
  },
  {
    slug: "tiny-vs-bending-spoons",
    title: "Tiny vs. Bending Spoons",
    line: "Two companies with the same idea and very different results.",
    date: "December 28, 2026",
    released: true,
  },
];

export const RESEARCH_PAGE = "research";
export const researchPageId = (slug: string) => `${RESEARCH_PAGE}-${slug}`;
/** Every page name of the section, for the address bar and the sign-in's list of known pages. */
export const RESEARCH_PAGES: readonly string[] = [RESEARCH_PAGE, ...CLUB_REPORTS.map((report) => researchPageId(report.slug))];

export function isResearchPage(id: string | null | undefined): id is string {
  return !!id && RESEARCH_PAGES.includes(id);
}
export function visibleReports(admin: boolean) {
  return CLUB_REPORTS.filter((report) => admin || report.released);
}
/** The report a page shows; undefined for the list. */
export function reportOnPage(id: string) {
  return CLUB_REPORTS.find((report) => researchPageId(report.slug) === id);
}
