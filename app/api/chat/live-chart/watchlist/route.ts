import { NextResponse, type NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canUseLiveChart } from "@/lib/liveChart/access";
import { watchable } from "@/lib/liveChart/quotes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** The member's own watchlist: {symbols}, empty when they never made one. The account always comes from the sign-in. Anyone who may not open the live chart: 404. */
export async function GET() {
  const auth = await requireChatUser();
  if (!auth.ok || !canUseLiveChart(auth)) return json({ error: "not_found" }, 404);
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  const { data, error } = await db.from("chat_activity_preferences").select("chart_watchlist").eq("account_id", auth.user.id).maybeSingle();
  if (error) return json({ error: "unavailable" }, 503);
  return json({ symbols: watchable(data?.chart_watchlist) ?? [] });
}

/** Keeps the whole list as it is now: {symbols}. Only that column: the member's other preferences stay as they are. */
export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser();
  if (!auth.ok || !canUseLiveChart(auth)) return json({ error: "not_found" }, 404);
  const payload = (await req.json().catch(() => null)) as { symbols?: unknown } | null;
  const symbols = watchable(payload?.symbols);
  if (!symbols) return json({ error: "bad_symbols" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  const { error } = await db.from("chat_activity_preferences").upsert({ account_id: auth.user.id, chart_watchlist: symbols }, { onConflict: "account_id" });
  return error ? json({ error: "unavailable" }, 503) : json({ symbols });
}
