import type { NextRequest } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { chooseNews, humanViewer, newsAction } from "@/lib/chatBigNews";
import { readShowing, showingNews } from "@/lib/chatBigNewsServer";

export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const empty = () => json({ item: null });

export async function GET(req: NextRequest) {
  try {
    const auth = await requireChatUser(req);
    if (!auth.ok) return json({ error: auth.error }, auth.status);
    if (!humanViewer(auth)) return empty();
    const db = createChatAdminClient();
    if (!db) return empty();
    const row = await showingNews(db);
    if (!chooseNews(row, auth, false) || !row) return empty();
    const { data, error } = await db
      .from("chat_big_news_seen")
      .select("news_id")
      .eq("account_id", auth.user.id)
      .eq("news_id", row.id)
      .limit(1);
    return error || !data ? empty() : json({ item: chooseNews(row, auth, data.length > 0) });
  } catch {
    return empty();
  }
}
export async function POST(req: NextRequest) {
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!humanViewer(auth)) return empty();
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const parsed = newsAction.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const db = createChatAdminClient();
  if (!db) return empty();
  const { id, action } = parsed.data;
  const row = await readShowing(db).catch(() => undefined);
  if (row === undefined) return json({ item: null }, 503);
  if (chooseNews(row, auth, false)?.id !== id) return empty();
  const { error } = await db.from("chat_big_news_seen").upsert(
    {
      news_id: id,
      account_id: auth.user.id,
      [action === "open" ? "opened_at" : "closed_at"]: new Date().toISOString(),
    },
    { onConflict: "news_id,account_id", ignoreDuplicates: true },
  );
  return error ? json({ item: null }, 503) : json({ ok: true });
}
