import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { findJournalEntry, journalChartFile } from "@/lib/club/stockClubJournal";
import { clubJournalAccess } from "@/lib/club/stockClubJournalAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = { webp: "image/webp", png: "image/png" };
const nothing = () => new Response(null, { status: 404, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" } });

/**
 * One Stock Club journal chart, for whoever can open the Booker Stock Club room (clubJournalAccess:
 * the chat's own room rule). This route asks that itself on every request; it does not lean on the
 * page. Anyone else (signed out, or signed in without the room) gets an empty 404, the same as for
 * a chart that does not exist. The file sent is the one the journal's list names for that day and
 * symbol; the request never supplies a path. Sent with a private cache header: the member's own
 * browser may keep it, a shared cache may not.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ day: string; ticker: string }> }) {
  const access = await clubJournalAccess(request);
  if (!access.ok) return nothing();
  const { day, ticker } = await params;
  const file = journalChartFile(findJournalEntry(day, ticker));
  if (!file) return nothing();
  try {
    // The folder is spelled out here (it is JOURNAL_DIR) so the build can see exactly which folder this
    // route reads, as in the admin chart route.
    const body = await readFile(join(process.cwd(), "content/club-journal", file));
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": TYPES[file.split(".").pop() ?? ""] ?? "application/octet-stream",
        "Content-Length": String(body.byteLength),
        "Cache-Control": "private, max-age=3600",
        Vary: "Cookie",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex",
      },
    });
  } catch {
    console.error("[api/chat/club/journal/chart] file missing for", day, ticker);
    return nothing();
  }
}
