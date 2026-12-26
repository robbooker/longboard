import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { designVoteCsv } from "@/lib/designVote/csv";
import { designVoteContent } from "@/lib/designVote/flags";
import { designVoteInsights } from "@/lib/designVote/insights";
import { designVoteResults } from "@/lib/designVote/results";
import { readAllEntries, readAllPicks } from "@/lib/designVote/store";
export const dynamic = "force-dynamic";

// The design vote's totals as a CSV file. Admins only, signed in as a person (others get "not
// found"). The same counts and rates as the results page: no emails, no voter ids, no written answers.

const refuse = (status: number) => NextResponse.json({ error: status === 404 ? "not_found" : "unavailable" }, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: NextRequest) {
  const auth = await requireChatUser(req, undefined, { fresh: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: { "Cache-Control": "no-store" } });
  if (auth.apiToken || auth.agent || !isChatAdmin(auth)) return refuse(404);
  const db = createChatAdminClient();
  if (!db) return refuse(503);
  try {
    const content = designVoteContent();
    const [picks, entries] = await Promise.all([readAllPicks(db), readAllEntries(db)]);
    const csv = designVoteCsv(designVoteResults(content, picks), designVoteInsights(content, picks, entries.length));
    return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="design-vote-results.csv"', "Cache-Control": "no-store" } });
  } catch {
    return refuse(503);
  }
}
