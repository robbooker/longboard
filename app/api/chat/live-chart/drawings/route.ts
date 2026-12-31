import { NextResponse, type NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { canUseLiveChart } from "@/lib/liveChart/access";
import { symbolOf } from "@/lib/liveChart/bars";
import { BATCH, drawing, NOTE_LENGTH, uuid, type Change, type Drawing } from "@/lib/liveChart/drawingTypes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TABLE = "chat_chart_drawings", LIMIT = 500, BYTES = 400_000;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const unavailable = (me: string) => json({ me, error: "unavailable" }, 503);

export async function GET(req: NextRequest) {
  const auth = await requireChatUser();
  // Not being able to tell who it is, is not the same as not being allowed.
  if (!auth.ok && auth.status === 503) return json({ me: null, error: "unavailable" }, 503);
  if (!auth.ok || !canUseLiveChart(auth)) return json({ me: null, error: "not_found" }, 404);
  const me = auth.user.id, symbols = req.nextUrl.searchParams.getAll("symbols").flatMap((s) => s.split(",")).map(symbolOf);
  if (!symbols.length || symbols.length > 2 || !symbols.every((s): s is string => !!s)) return json({ me, error: "bad_symbols" }, 400);
  const db = createChatAdminClient();
  if (!db) return unavailable(me);
  const { data, error } = await db.from(TABLE).select("symbol,drawing").eq("account_id", me).in("symbol", symbols).order("created_at").order("id");
  if (error || !data) return unavailable(me);
  const drawings: Record<string, Drawing[]> = {};
  for (const symbol of symbols) drawings[symbol] = [];
  for (const row of data) drawings[row.symbol].push(row.drawing);
  return json({ me, drawings });
}

// Count the bytes even when the sender left out the length.
async function body(req: NextRequest) {
  const reader = req.body?.getReader();
  if (!reader || Number(req.headers.get("content-length")) > BYTES) return null;
  const decoder = new TextDecoder();
  let size = 0, text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return JSON.parse(text + decoder.decode());
    if ((size += value.length) > BYTES) { void reader.cancel(); return null; }
    text += decoder.decode(value, { stream: true });
  }
}

function change(value: unknown): Change | null {
  const item = value as Change | null;
  const symbol = typeof item?.symbol === "string" && symbolOf(item.symbol);
  if (!symbol || !item || !uuid(item.id)) return null;
  const { id, drawing: d } = item;
  if (d === null) return { symbol, id, drawing: null };
  if (!drawing(d) || d.id !== id) return null;
  // Only store the fields used to draw it.
  if (d.kind === "text") {
    const { kind, text, x, y, w, of, at } = d;
    return text.length > NOTE_LENGTH ? null : { symbol, id, drawing: { id, kind, text, x, y, w, of: of && { w: of.w, h: of.h }, at: at && { t: at.t, price: at.price } } };
  }
  return { symbol, id, drawing: { id, kind: d.kind, a: { t: d.a.t, price: d.a.price }, b: { t: d.b.t, price: d.b.price } } };
}

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ me: null, error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser();
  if (!auth.ok && auth.status === 503) return json({ me: null, error: "unavailable" }, 503);
  if (!auth.ok || !canUseLiveChart(auth)) return json({ me: null, error: "not_found" }, 404);
  const me = auth.user.id, payload = await body(req).catch(() => null);
  const bad = () => json({ me, error: "bad_changes" }, 400);
  if (typeof payload?.me !== "string") return bad();
  if (payload.me !== me) return json({ me, error: "another_account" }, 409);
  if (!Array.isArray(payload.changes) || payload.changes.length > BATCH) return bad();
  const last = new Map<string, Change>();
  for (const value of payload.changes) {
    const one = change(value);
    if (!one) return bad();
    last.set(one.id.toLowerCase(), one);
  }
  const db = createChatAdminClient();
  if (!db) return unavailable(me);
  const changes = [...last.values()], rows = changes.filter((c) => c.drawing).map((c) => ({ ...c, account_id: me }));
  const removed = new Map<string, string[]>();
  for (const { symbol, id, drawing } of changes) if (!drawing) removed.set(symbol, [...(removed.get(symbol) ?? []), id]);
  for (const symbol of new Set(rows.map((row) => row.symbol))) {
    const { data, error } = await db.from(TABLE).select("id").eq("account_id", me).eq("symbol", symbol);
    if (error || !data) return unavailable(me);
    const ids = new Set(data.map(({ id }) => id));
    for (const [id, one] of last) if (one.symbol === symbol) {
      if (one.drawing) ids.add(id);
      else ids.delete(id);
    }
    if (ids.size > LIMIT) return json({ me, error: "full" }, 409);
  }
  // Save first. If a later delete fails the client resends everything. Both operations are safe to repeat.
  if (rows.length && (await db.from(TABLE).upsert(rows, { onConflict: "account_id,id" })).error) return unavailable(me);
  for (const [symbol, ids] of removed) {
    if ((await db.from(TABLE).delete().eq("account_id", me).eq("symbol", symbol).in("id", ids)).error) return unavailable(me);
  }
  return json({ me });
}
