import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { findJournalEntry, journalChartFile } from "@/lib/club/stockClubJournal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = { webp: "image/webp", png: "image/png" };
const nothing = () => new Response(null, { status: 404, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" } });

/**
 * One Stock Club journal chart, for admins only. Anyone else (signed out, or not an admin) gets an
 * empty 404, the same as for a chart that does not exist. The file sent is the one the journal's
 * list names for that day and symbol; the request never supplies a path.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ day: string; ticker: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return nothing();
  const { day, ticker } = await params;
  const file = journalChartFile(findJournalEntry(day, ticker));
  if (!file) return nothing();
  try {
    // The folder is spelled out here (it is JOURNAL_DIR) so the build can see exactly which folder this
    // route reads. With a variable there, the build packed the whole project into this function.
    const body = await readFile(join(process.cwd(), "content/club-journal", file));
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": TYPES[file.split(".").pop() ?? ""] ?? "application/octet-stream",
        "Content-Length": String(body.byteLength),
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex",
      },
    });
  } catch {
    console.error("[api/admin/stock-club-alerts/chart] file missing for", day, ticker);
    return nothing();
  }
}
