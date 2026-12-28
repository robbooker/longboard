import { NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatOwner } from "@/lib/chatOwner";
import { deskFromTradeZero } from "@/lib/tradingDesk";
import { sampleTradeZeroFeed } from "@/lib/tradingDeskSample";
import { readDeskSnapshot } from "@/lib/tradingDeskStore";
import { canConnectTradeZero, canUseTradeZeroLocates, isTradeZeroConnectConfigured } from "@/lib/tradeZeroConnect";
import { emptyTradeZeroDesk, loadTradeZeroDesk, type DeskTradeZeroMeta } from "@/lib/tradeZeroDesk";
import { tradingDeskSlowDown } from "@/lib/tradeZeroRateGuard";
import { findUnconfirmedTradeZeroOrder, toUnconfirmedOrderSummary } from "@/lib/tradeZeroOrderLog";
import type { TradeZeroUnconfirmedOrder } from "@/lib/tradeZeroOrders";
import { readTradeZeroConnection } from "@/lib/tradeZeroStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * #468/#469/#612 Trading Desk: GET only, read-only.
 * If the user has a connected TradeZero OAuth account (and relay settings are configured), reads
 * accounts / account / positions / pnl / orders through the fixed-IP relay with a short per-user
 * cache. Otherwise the owner falls back to the home computer's latest snapshot, then sample data.
 * Anyone else (an admin or a member) who has no live connection gets an EMPTY desk: never the
 * made-up sample book, which on a real-money screen could be taken for their own account.
 */
export async function GET() {
  const auth = await requireChatUser();
  if (!auth.ok || !canConnectTradeZero(auth)) {
    return json({ error: "not_found" }, 404);
  }
  // Flood protection (lib/tradeZeroRateGuard.ts): before the connection or the relay is touched.
  const slowDown = tradingDeskSlowDown(auth.user.id);
  if (slowDown) return slowDown;

  const now = new Date();
  // #617: the home computer's snapshot is Rob's own account, and the sample book is his mock-up.
  // Only he ever gets either; an admin or a member who has not connected (or needs to reconnect)
  // gets an empty desk with the Connect or Reconnect bar.
  // `owner` goes to the page only so it can leave out what is Rob's alone (the desk strip link, the
  // home computer's bot pill); it opens nothing.
  const owner = isChatOwner(auth);
  const canReadGainers = canAccessChatRoom(auth.access, "gainers");
  const readOwnerSnapshot = async () => (owner ? readDeskSnapshot() : null);
  /** The desk for someone with no live connection, and where it came from. */
  const fallbackDesk = (stored: Awaited<ReturnType<typeof readOwnerSnapshot>>, env: DeskTradeZeroMeta["env"]) =>
    owner
      ? { desk: deskFromTradeZero(stored?.feed ?? sampleTradeZeroFeed(now)), source: (stored ? "home-computer" : "sample") as DeskTradeZeroMeta["source"] }
      : { desk: emptyTradeZeroDesk(env, now.getTime()), source: "none" as const };
  const configured = isTradeZeroConnectConfigured() && canConnectTradeZero(auth);

  const readUnconfirmed = async (): Promise<TradeZeroUnconfirmedOrder | null> => {
    if (!configured) return null;
    const res = await findUnconfirmedTradeZeroOrder(auth.user.id, { quietWhenUnconfigured: true });
    return res.status === "found" ? toUnconfirmedOrderSummary(res.row) : null;
  };

  if (configured) {
    const connection = await readTradeZeroConnection(auth.user.id);
    if (connection && connection.status === "connected") {
      const loaded = await loadTradeZeroDesk(connection, { viewer: owner ? "owner" : "member" });
      const unconfirmedOrder = await readUnconfirmed();
      if (loaded.kind === "ok") {
        const tradezero: DeskTradeZeroMeta = {
          configured: true,
          connected: true,
          status: "connected",
          env: connection.env,
          accountId: loaded.accountId,
          generation: connection.generation,
          accounts: loaded.accounts,
          source: "tradezero",
          canLocate: canUseTradeZeroLocates(auth),
        };
        return json({
          desk: loaded.desk,
          serverNow: new Date().toISOString(),
          owner,
          canReadGainers,
          tradezero,
          unconfirmedOrder,
        });
      }
      // Refresh failed -> connection was marked reconnect; fall back to snapshot/sample while showing Reconnect.
      const { desk, source } = fallbackDesk(await readOwnerSnapshot(), connection.env);
      const tradezero: DeskTradeZeroMeta = {
        configured: true,
        connected: true,
        status: "reconnect",
        env: connection.env,
        accountId: connection.accountId,
        generation: connection.generation,
        accounts: [],
        source,
        canLocate: false,
      };
      return json({
        desk,
        serverNow: now.toISOString(),
        owner,
        canReadGainers,
        tradezero,
        unconfirmedOrder,
      });
    }

    if (connection && connection.status === "reconnect") {
      const [stored, unconfirmedOrder] = await Promise.all([readOwnerSnapshot(), readUnconfirmed()]);
      const { desk, source } = fallbackDesk(stored, connection.env);
      const tradezero: DeskTradeZeroMeta = {
        configured: true,
        connected: true,
        status: "reconnect",
        env: connection.env,
        accountId: connection.accountId,
        generation: connection.generation,
        accounts: [],
        source,
        canLocate: false,
      };
      return json({
        desk,
        serverNow: now.toISOString(),
        owner,
        canReadGainers,
        tradezero,
        unconfirmedOrder,
      });
    }
  }

  const [stored, unconfirmedOrder] = await Promise.all([readOwnerSnapshot(), readUnconfirmed()]);
  const { desk, source } = fallbackDesk(stored, null);
  const tradezero: DeskTradeZeroMeta = {
    configured,
    connected: false,
    status: "disconnected",
    env: null,
    accountId: null,
    generation: null,
    accounts: [],
    source,
    canLocate: false,
  };
  return json({
    desk,
    serverNow: now.toISOString(),
    owner,
    canReadGainers,
    tradezero,
    unconfirmedOrder,
  });
}
