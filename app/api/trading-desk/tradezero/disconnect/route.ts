// #612 Disconnects the user's TradeZero account by deleting their own connection row.
// Gate: canWindDownTradeZero (the desk's audience, plus any real member winding down).
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canWindDownTradeZero, isTradeZeroConnectConfigured } from "@/lib/tradeZeroConnect";
import { invalidateTradeZeroDeskCache } from "@/lib/tradeZeroDesk";
import { deleteTradeZeroConnection } from "@/lib/tradeZeroStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "forbidden_origin" }, 403);
  if (!isTradeZeroConnectConfigured()) return json({ error: "not_found" }, 404);

  const auth = await requireChatUser(request);
  // Wind-down gate: a member who no longer has the desk can still remove their own connection.
  if (!auth.ok || !canWindDownTradeZero(auth)) return json({ error: "not_found" }, 404);

  const deleted = await deleteTradeZeroConnection(auth.user.id);
  if (deleted !== "deleted") return json({ error: "disconnect_failed" }, 503);

  invalidateTradeZeroDeskCache(auth.user.id);
  return json({ ok: true, disconnected: true }, 200);
}
