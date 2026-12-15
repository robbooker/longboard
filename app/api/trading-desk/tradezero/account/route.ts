// #612 Picks which TradeZero account to show on the Trading Desk (validated against /v1/api/accounts).
import { NextRequest, NextResponse } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { tradingDeskSlowDown } from "@/lib/tradeZeroRateGuard";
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
  // Flood protection (lib/tradeZeroRateGuard.ts): before the connection, the relay or any log write.
  const slowDown = tradingDeskSlowDown(auth.user.id);
  if (slowDown) return slowDown;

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

  const persistRotatedSeal = async (outcome: string) => {
    if (!accountsRes.sealed) return;
    // Compare-and-set: only replace the sealed blob this request read, never a newer one.
    const saved = await updateTradeZeroConnection(auth.user.id, connection.generation, {
      sealed: accountsRes.sealed,
      ...(accountsRes.accessExpiresAt !== undefined ? { accessExpiresAtMs: accountsRes.accessExpiresAt } : {}),
      expectSealed: connection.sealed,
    });
    if (saved === "unavailable") {
      console.warn(
        JSON.stringify({
          time: new Date().toISOString(),
          event: "tradezero_seal_save_failed",
          outcome,
        }),
      );
    }
  };

  if (!accountsRes.ok && accountsRes.reconnect) {
    console.warn(
      JSON.stringify({
        time: new Date().toISOString(),
        event: "tradezero_refresh_failed",
        outcome: "account_pick_reconnect",
      }),
    );
    await persistRotatedSeal("account_pick_reconnect_seal_save");
    await updateTradeZeroConnection(auth.user.id, connection.generation, { status: "reconnect" });
    invalidateTradeZeroDeskCache(auth.user.id);
    return json({ error: "reconnect_required" }, 401);
  }

  if (!accountsRes.ok || accountsRes.status >= 400) {
    // Always persist any newly rotated sealed blob even when the read failed.
    await persistRotatedSeal("account_pick_read_failed_seal_save");
    const retryable =
      (!accountsRes.ok && accountsRes.retry) ||
      (accountsRes.ok && (accountsRes.status === 429 || accountsRes.status >= 500));
    return json({ error: "accounts_unavailable" }, retryable ? 503 : 502);
  }

  const accounts = parseTradeZeroAccounts(accountsRes.data);
  if (!accounts.some((a) => a.accountId === accountId)) {
    // Always persist any newly rotated sealed blob even when the chosen account is invalid.
    await persistRotatedSeal("account_pick_invalid_account_seal_save");
    return json({ error: "account_not_found" }, 400);
  }

  // The account choice and any new sealed blob are saved separately: the choice applies to this
  // connection whatever its tokens, while the sealed blob is compare-and-set (persistRotatedSeal).
  await persistRotatedSeal("account_pick_seal_save");
  const saved = await updateTradeZeroConnection(auth.user.id, connection.generation, { accountId });

  if (saved === "stale") {
    invalidateTradeZeroDeskCache(auth.user.id);
    return json({ error: "connection_changed" }, 409);
  }
  if (saved !== "saved") return json({ error: "save_failed" }, 503);

  invalidateTradeZeroDeskCache(auth.user.id);
  return json({ ok: true, accountId }, 200);
}
