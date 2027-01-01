import { NextRequest, NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { ChatServerTiming } from "@/lib/chatServerTiming";
import { CLUB_CARDS_PER_REQUEST } from "@/lib/stockClub";
import { readClubCards, readPostcards } from "@/lib/stockClubCards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * #386: Booker Stock Club cards, for the members who can open the room. The saved pick, with the
 * country, inst own and TradeZero borrow read fresh, since the lookup program often fills those in
 * a few minutes after the post. `?messages=a,b,c` answers every card on the page in one request
 * with separate picks and postcards maps keyed by message id. Old tabs ignore postcards
 * and retain the plain message. `?message=a` is the one-card
 * form pages loaded before this change still ask for. Who is asking is checked on every request;
 * the reads behind it are shared between members (lib/stockClubCards.ts).
 */
export async function GET(request: NextRequest) {
  const timing = new ChatServerTiming();
  const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store", "Server-Timing": timing.header() } });
  const auth = await requireChatUser(request, timing);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!canAccessChatRoom(auth.access, "club")) return json({ error: "room_access_required" }, 403);
  const many = request.nextUrl.searchParams.get("messages");
  // Lowercase, as the database gives them back: an id typed in capitals finds its card all the same.
  const asked = many === null ? [request.nextUrl.searchParams.get("message") ?? ""] : many.split(",");
  const ids = [...new Set(asked.map((id) => id.toLowerCase()))];
  if (ids.length > CLUB_CARDS_PER_REQUEST || !ids.every((id) => UUID.test(id))) return json({ error: "invalid_message" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "club_unavailable" }, 503);
  try {
    const cards = await readClubCards(db, ids, (name, run) => timing.time(name, run));
    const mail = await readPostcards(db, ids.filter(id => !cards.has(id))).catch(() => new Map());
    if (many !== null) return json({ picks: Object.fromEntries(cards), ...(mail.size ? { postcards: Object.fromEntries(mail) } : {}) });
    if (mail.has(ids[0])) return json({ postcard: mail.get(ids[0]) });
    const pick = cards.get(ids[0]);
    return pick ? json({ pick }) : json({ error: "not_found" }, 404);
  } catch {
    return json({ error: "club_unavailable" }, 503);
  }
}
