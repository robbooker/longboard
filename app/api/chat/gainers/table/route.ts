import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { easternDay } from "@/lib/chatGainersFacts";
import { sharedGainersTable } from "@/lib/chatGainersTableShared";
import { NextRequest, NextResponse } from "next/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * #371 Gainers Table: one row per stock that alerted in the gainers room today (Eastern), newest
 * alert first, with its saved facts. For the members who can open the gainers room, nobody else.
 * #372: each row also carries its price, % today and volume today from Polygon's snapshot (cached
 * 15 seconds for all viewers); without a snapshot the row still comes back, with quote null.
 * #373: and today's TradeZero borrow check, or borrow null before the first one.
 * #376: and Interactive Brokers' latest fee and shares available, or ib null when there's none.
 * #433: a stock that was below yesterday's close when it alerted is left off: one whose only alerts
 * were after hours (up from today's close) at or below yesterday's close, which comes from the same
 * snapshot as the quotes. Without that close, or before the function has the #433 columns, every
 * row stays (gainersRowLeftOff in lib/chatGainersFacts.ts).
 * #442: and its shares outstanding from Polygon's ticker details (cached a day), or null; the table
 * multiplies them by the row's price for Market Cap.
 * #458: and, for a row whose country block is "US", Short Check's word that the company operates
 * overseas (countries, reason, SEC filing, as of), or nexus null (lib/chatGainersNexus.ts: cached a
 * day, and nothing at all without SHORT_CHECK_API_KEY or when Short Check is slow or down).
 * #466: and its float from the DilutionTracker page (saved with the company facts, so it comes in the
 * same database read: no call per row), or floatShares null when not known.
 * The answer is the same for every member who may see it, so it is built once and shared for 5
 * seconds (lib/chatGainersTableShared.ts). The two checks below run on every request, before it.
 */
export async function GET(request: NextRequest) {
  const auth = await requireChatUser(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!canAccessChatRoom(auth.access, "gainers")) return json({ error: "room_access_required" }, 403);
  const db = createChatAdminClient();
  if (!db) return json({ error: "table_unavailable" }, 503);
  try {
    return json(await sharedGainersTable(db, easternDay()));
  } catch {
    return json({ error: "table_unavailable" }, 503);
  }
}
