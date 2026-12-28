import type { NextRequest } from "next/server";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { visibleReports } from "./reports";
import { clubJournalAccess } from "./stockClubJournalAccess";

/** Whether this person may open the report: nothing is read before the club's rule has passed. */
export async function reportAccess(slug: string, request?: NextRequest) {
  const access = await clubJournalAccess(request);
  if (!access.ok) return access.reason;
  return visibleReports(access.admin).some((report) => report.slug === slug) ? "ok" : "missing";
}

export async function loadReport(slug: string, request?: NextRequest) {
  const status = await reportAccess(slug, request);
  if (status !== "ok") return { status } as const;
  const directory = join(process.cwd(), "content/club-reports", slug);
  const [markdown, charts] = await Promise.all(
    ["report.md", "charts.json"].map((file) => readFile(join(directory, file), "utf8")),
  );
  const data = JSON.parse(charts);
  if (data.video) data.video.captions = await readFile(join(directory, "captions.vtt"), "utf8");
  return { status, markdown, charts: data } as const;
}
