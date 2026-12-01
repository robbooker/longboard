import type { ShortSellingReport } from "./parse";

// The first two reports were posted before the writer added a headline and summary line to each
// report (Marketing HQ D-579). These are theirs; every later report carries its own.
const FIRST_REPORT_HEADLINES: Record<string, { headline: string; summary: string }> = {
  "2026-11-30": {
    headline: "IndiGo draws a sell report, and Viceroy says Blue Moon's Norway permits were revoked",
    summary: "Also: NINGI presses Deutz for answers, Taiwan tightens its short-sale rules, and five executive exits.",
  },
  "2026-12-01": {
    headline: "Nine new short reports in a catch-up week, from Nvidia to IndiGo",
    summary: "Plus Viceroy's latest on Blue Moon's Norway permits, Taiwan's new limits on short sales, and nine executive exits.",
  },
};

export function withFirstReportHeadline(report: ShortSellingReport): ShortSellingReport {
  const own = FIRST_REPORT_HEADLINES[report.dateKey];
  return own && !report.hasOwnHeadline ? { ...report, ...own } : report;
}
