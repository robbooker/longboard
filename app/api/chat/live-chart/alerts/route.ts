import { after, NextResponse, type NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { CHAT_UUID } from "@/lib/chatMembers";
import { canUseLiveChart } from "@/lib/liveChart/access";
import { LIMIT, sideOf, validPrice, type Alert } from "@/lib/liveChart/alerts";
import { table, watchAlerts, type Db } from "@/lib/liveChart/alerts.server";
import { symbolOf } from "@/lib/liveChart/bars";
import { loadQuotes } from "@/lib/liveChart/quotes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const missing = () => json({ error: "not_found" }, 404);
const full = () => json({ error: "full" }, 409);
const uuid = (id: unknown): id is string => typeof id === "string" && CHAT_UUID.test(id);

async function signed(run: (db: Db, me: string) => Promise<Response>, req?: NextRequest) {
  if (req && !requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser();
  if (!auth.ok || !canUseLiveChart(auth)) return missing();
  const me = auth.user.id, db = createChatAdminClient();
  if (db) {
    try { return await run(db, me); } catch { /* No database details leave this route. */ }
  }
  return json({ error: "unavailable", me }, 503);
}

export function GET() {
  return signed(async (db, me) => {
    const [waiting, fired] = await Promise.all([
      db.from(table).select("id,symbol,price").eq("account_id", me).is("fired_at", null),
      db.from(table).select("id,symbol,price,fired_price,fired_at").eq("account_id", me)
        .is("seen_at", null).gte("fired_at", new Date(Date.now() - 86400000).toISOString()).order("fired_at", { ascending: false }).limit(10),
    ]);
    if (waiting.error || fired.error) throw new Error();
    const lines = waiting.data.map(({ id, symbol, price }) => ({ id, symbol, price: Number(price) }));
    const recent = fired.data.map(({ id, symbol, price, fired_price, fired_at }) => ({
      id, symbol, price: Number(price), firedPrice: Number(fired_price), firedAt: fired_at,
    }));
    // A claim between the two reads wins over the earlier waiting row.
    const ids = new Set(recent.map((one) => one.id));
    return json({ me, waiting: lines.filter((one) => !ids.has(one.id)), fired: recent });
  });
}

async function save(db: Db, me: string, alert: Alert, until: number) {
  const { id, symbol, price } = alert;
  const existing = await db.from(table).select("account_id,symbol,price,fired_at").eq("id", id).maybeSingle();
  if (existing.error) throw existing.error;
  const row = existing.data;
  if (row && row.account_id !== me) return missing();
  // A retry, even after a crossing, must never restart the clock.
  if (row && row.symbol === symbol && Number(row.price) === price) return json({ me });
  if (row?.fired_at) return missing();
  const waiting = () => db.from(table).select("id").eq("account_id", me).is("fired_at", null).order("created_at").order("id").limit(LIMIT);
  if (!row) {
    const before = await waiting();
    if (before.error) throw before.error;
    if (before.data.length >= LIMIT) return full();
  }
  const quote = await loadQuotes([symbol]).catch(() => null);
  const values = { symbol, price, side: sideOf(price, quote?.[symbol]?.price), armed_at: new Date().toISOString() };
  if (row) {
    const moved = await db.from(table).update(values).eq("account_id", me).eq("id", id).is("fired_at", null).select("id");
    if (moved.error) throw moved.error;
    return moved.data.length ? json({ me }) : missing();
  }
  const added = await db.from(table).insert({ id, account_id: me, ...values });
  if (added.error?.code === "23505") {
    const other = await db.from(table).select("symbol,price").eq("id", id).eq("account_id", me).maybeSingle();
    return other.data?.symbol === symbol && Number(other.data.price) === price ? json({ me }) : missing();
  }
  if (added.error) throw added.error;
  // Two windows may both have seen the last free place.
  const kept = await waiting();
  if (kept.error) throw kept.error;
  if (kept.data.length === LIMIT && !kept.data.some((one) => one.id === id)) {
    const removed = await db.from(table).delete().eq("id", id).eq("account_id", me).is("fired_at", null);
    if (removed.error) throw removed.error;
    return full();
  }
  if (kept.data.length === 1) {
    const others = await db.from(table).select("id").is("fired_at", null).neq("id", id).limit(1);
    if (!others.data?.length) after(() => watchAlerts(until));
  }
  return json({ me });
}

export function POST(req: NextRequest) {
  const until = Date.now() + 57000;
  return signed(async (db, me) => {
    const body = await req.json().catch(() => null);
    if (body?.me !== undefined && body.me !== me) return json({ error: "another_account", me }, 409);
    const symbol = typeof body?.symbol === "string" && symbolOf(body.symbol);
    if (!uuid(body?.id) || !symbol || !validPrice(body.price)) return json({ error: "bad_alert" }, 400);
    return save(db, me, { id: body.id.toLowerCase(), symbol, price: body.price }, until);
  }, req);
}

export function DELETE(req: NextRequest) {
  return signed(async (db, me) => {
    const id = req.nextUrl.searchParams.get("id");
    if (!uuid(id)) return json({ error: "bad_alert" }, 400);
    const { error, data } = await db.from(table).delete().eq("account_id", me).eq("id", id).is("fired_at", null).select("id");
    if (error) throw error;
    return data.length ? json({ me }) : missing();
  }, req);
}

export function PATCH(req: NextRequest) {
  return signed(async (db, me) => {
    const body = await req.json().catch(() => null);
    if (body?.me !== undefined && body.me !== me) return json({ error: "another_account", me }, 409);
    const ids = body?.seen;
    if (!Array.isArray(ids) || !ids.length || ids.length > LIMIT || !ids.every(uuid)) return json({ error: "bad_alert" }, 400);
    const { error } = await db.from(table).update({ seen_at: new Date().toISOString() }).eq("account_id", me).in("id", ids).gte("fired_at", new Date(0).toISOString());
    if (error) throw error;
    return json({ me });
  }, req);
}
