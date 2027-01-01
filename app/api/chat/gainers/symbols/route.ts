import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { easternDay } from "@/lib/chatGainersFacts";
import { sharedGainersTable } from "@/lib/chatGainersTableShared";
import { NextResponse, type NextRequest } from "next/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** Just the symbols on today's Gainers Table so far, A to Z, and the one with the newest alert (the live chart's symbol box). The same check as the table. */
export async function GET(request: NextRequest) {
  const auth = await requireChatUser(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!canAccessChatRoom(auth.access, "gainers")) return json({ error: "room_access_required" }, 403);
  const db = createChatAdminClient();
  if (!db) return json({ error: "table_unavailable" }, 503);
  try {
    const { rows } = await sharedGainersTable(db, easternDay());
    // The rows come newest alert first, as the table shows them.
    return json({ symbols: [...new Set(rows.map((row) => row.sym))].sort(), latest: rows[0]?.sym ?? null });
  } catch {
    return json({ error: "table_unavailable" }, 503);
  }
}
