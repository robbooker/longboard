import { after, NextRequest, NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { easternDay } from "@/lib/chatGainersFacts";
import { ChatTimingRateLimit } from "@/lib/chatTimings";
import { GainersTableUnavailable, onSharedGainersTable } from "@/lib/chatGainersTableShared";
import { parseGainersLevelsTicker } from "@/lib/gainersLevels";
import { loadGainersLevels } from "@/lib/gainersLevelsServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const RATE_LIMIT_MAX = 20;
const RATE_LIMIT_WINDOW_MS = 60_000;
const limiter = new ChatTimingRateLimit(RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);

function keepAlive(work: Promise<unknown>) {
  const safe = () => work.catch(() => undefined);
  try {
    after(safe);
  } catch {
    void safe();
  }
}

/**
 * Gainers Table: two resistance levels above the current price and two support levels below it
 * for one clicked stock. Restricted to members who can access the Gainers room and to tickers on
 * today's Gainers Table, rate-limited per account, with a 60-second shared server cache per ticker.
 */
export async function GET(request: NextRequest) {
  const auth = await requireChatUser(request);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  if (!canAccessChatRoom(auth.access, "gainers")) return json({ ok: false, error: "room_access_required" }, 403);

  const ticker = parseGainersLevelsTicker(request.nextUrl.searchParams.get("ticker"));
  if (!ticker) return json({ ok: false, error: "invalid_ticker" }, 400);

  if (!limiter.allow(auth.user.id)) return json({ ok: false, error: "rate_limited" }, 429);

  const db = createChatAdminClient();
  if (!db) return json({ ok: false }, 503);

  try {
    // The rows the table itself just read answer "yes"; a "no" always comes from a new read.
    if (!(await onSharedGainersTable(db, easternDay(), ticker))) return json({ ok: false }, 404);
  } catch (error) {
    if (error instanceof GainersTableUnavailable) return json({ ok: false }, 503);
    console.error(
      "[gainers/levels] gainers table membership check failed for",
      ticker,
      error instanceof Error ? error.message : String(error),
    );
    return json({ ok: false }, 503);
  }

  try {
    const result = await loadGainersLevels(ticker, { onBackground: keepAlive });
    if (!result.ok) return json({ ok: false }, 502);
    return json(result, 200);
  } catch (error) {
    console.error(
      "[gainers/levels] route error for",
      ticker,
      error instanceof Error ? error.message : String(error),
    );
    return json({ ok: false }, 502);
  }
}
