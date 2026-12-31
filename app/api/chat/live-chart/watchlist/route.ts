import { NextResponse, type NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canUseLiveChart } from "@/lib/liveChart/access";
import { changeOf, MOST_CHANGES, watchable, withChanges, type Change } from "@/lib/liveChart/quotes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** Whose list it is goes with every answer, so a browser never shows or sends what another account left on it. */
type Db = NonNullable<ReturnType<typeof createChatAdminClient>>;
async function read(db: Db, me: string) {
  const { data, error } = await db.from("chat_activity_preferences").select("chart_watchlist").eq("account_id", me).maybeSingle();
  return { error, row: !!data, kept: (data?.chart_watchlist ?? null) as string[] | null };
}

/** The member's own watchlist: {me, symbols}, empty when they never made one. The account always comes from the sign-in. Anyone who may not open the live chart: 404. */
export async function GET() {
  const auth = await requireChatUser();
  if (!auth.ok || !canUseLiveChart(auth)) return json({ error: "not_found" }, 404);
  const me = auth.user.id, db = createChatAdminClient();
  if (!db) return json({ error: "unavailable", me }, 503);
  const { error, kept } = await read(db, me);
  return error ? json({ error: "unavailable", me }, 503) : json({ me, symbols: watchable(kept) ?? [] });
}

const TRIES = 4;
/**
 * Stocks added and removed: {me, changes: [{symbol, add}]}. They are applied to the list as the account has it, and written only
 * if it is still that list, so what another device did at the same moment stays. Only that column: the other preferences stay as they are.
 */
export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser();
  if (!auth.ok || !canUseLiveChart(auth)) return json({ error: "not_found" }, 404);
  const me = auth.user.id;
  const payload = (await req.json().catch(() => null)) as { me?: unknown; changes?: unknown } | null;
  // Made by someone who was signed in here before.
  if (payload?.me !== me) return json({ error: "another_account", me }, 409);
  const changes = Array.isArray(payload.changes) && payload.changes.length <= MOST_CHANGES ? payload.changes.map(changeOf) : [null];
  if (!changes.every((one): one is Change => !!one)) return json({ error: "bad_changes" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable", me }, 503);
  for (let turn = 0; turn < TRIES; turn++) {
    const { error, row, kept } = await read(db, me);
    if (error) break;
    const symbols = withChanges(watchable(kept) ?? [], changes), table = db.from("chat_activity_preferences");
    if (row) {
      const update = table.update({ chart_watchlist: symbols }).eq("account_id", me);
      const { data, error: refused } = await (kept ? update.eq("chart_watchlist", `{${kept.map((one) => `"${one}"`).join()}}`) : update.is("chart_watchlist", null)).select("account_id");
      if (refused) break;
      if (data?.length) return json({ me, symbols });
    } else {
      const { data, error: refused } = await table.upsert({ account_id: me, chart_watchlist: symbols }, { onConflict: "account_id", ignoreDuplicates: true }).select("account_id");
      if (refused) break;
      if (data?.length) return json({ me, symbols });
    }
  }
  return json({ error: "unavailable", me }, 503);
}
