// #612 Picks which TradeZero account to show on the Trading Desk (validated against /v1/api/accounts).
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import {
  TRADEZERO_ACCOUNT_ID_RE,
  canConnectTradeZero,
  readTradeZeroRelayConfig,
} from "@/lib/tradeZeroConnect";
import { invalidateTradeZeroDeskCache } from "@/lib/tradeZeroDesk";
import { parseTradeZeroAccounts } from "@/lib/tradeZeroMapper";
import { readTradeZeroRelay } from "@/lib/tradeZeroRelay";
import { readTradeZeroConnection, updateTradeZeroConnection } from "@/lib/tradeZeroStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "forbidden_origin" }, 403);

  const config = readTradeZeroRelayConfig();
  if (!config) return json({ error: "not_found" }, 404);

  const auth = await requireChatUser(request);
  if (!auth.ok || !canConnectTradeZero(auth)) return json({ error: "not_found" }, 404);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const accountId =
    body && typeof body === "object" && typeof (body as Record<string, unknown>).accountId === "string"
      ? ((body as Record<string, unknown>).accountId as string).trim()
      : "";

  if (!TRADEZERO_ACCOUNT_ID_RE.test(accountId)) {
    return json({ error: "invalid_account" }, 400);
  }

  const connection = await readTradeZeroConnection(auth.user.id);
  if (!connection || connection.status !== "connected") {
    return json({ error: "not_connected" }, 409);
  }

  // Verify the chosen account belongs to this user's TradeZero sign-in.
  const accountsRes = await readTradeZeroRelay(
    { sealed: connection.sealed, path: "/v1/api/accounts" },
    { config },
  );

  if (!accountsRes.ok && accountsRes.reconnect) {
    console.warn(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_refresh_failed",
        outcome: "account_pick_reconnect",
      }),
    );
    await updateTradeZeroConnection(auth.user.id, { status: "reconnect" });
    invalidateTradeZeroDeskCache(auth.user.id);
    return json({ error: "reconnect_required" }, 401);
  }

  if (!accountsRes.ok || accountsRes.status >= 400) {
    return json({ error: "accounts_unavailable" }, 502);
  }

  const accounts = parseTradeZeroAccounts(accountsRes.data);
  if (!accounts.some((a) => a.accountId === accountId)) {
    return json({ error: "account_not_found" }, 400);
  }

  const saved = await updateTradeZeroConnection(auth.user.id, {
    accountId,
    ...(accountsRes.sealed ? { sealed: accountsRes.sealed } : {}),
    ...(accountsRes.accessExpiresAt !== undefined ? { accessExpiresAtMs: accountsRes.accessExpiresAt } : {}),
  });

  if (saved !== "saved") return json({ error: "save_failed" }, 503);

  invalidateTradeZeroDeskCache(auth.user.id);
  return json({ ok: true, accountId }, 200);
}
