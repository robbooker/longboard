import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { clubJournalAccess } from "./stockClubJournalAccess";

/** released: false keeps a report to admins, for a look before it goes to club members. */
export const report = { slug: "tiny-vs-bending-spoons", released: true };
export function visibleTo(admin: boolean) {
  return admin || report.released;
}

export async function loadReport(slug: string) {
  if (slug !== report.slug) return { status: "missing" } as const;
  const access = await clubJournalAccess();
  if (!access.ok) return { status: access.reason } as const;
  if (!visibleTo(access.admin)) return { status: "missing" } as const;
  const directory = join(process.cwd(), "content/club-reports", report.slug);
  const [markdown, charts] = await Promise.all(
    ["report.md", "charts.json"].map((file) => readFile(join(directory, file), "utf8")),
  );
  return { status: "ok", markdown, charts: JSON.parse(charts) } as const;
}
