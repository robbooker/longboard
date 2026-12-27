import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { newsDay, newsWrite } from "@/lib/chatBigNews";
import { forgetNews } from "@/lib/chatBigNewsServer";

export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const unavailable = () => json({ error: "Big news is unavailable. Please try again." }, 503);

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const db = createChatAdminClient();
  if (!db) return unavailable();
  const { data, error } = await db
    .from("chat_big_news_totals")
    .select("*")
    .order("created_at", { ascending: false });
  return error ? unavailable() : json({ items: data });
}
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const result = newsWrite.safeParse(await req.json().catch(() => null));
  if (!result.success)
    return json({ error: "Check the text, chat link, picture or clip path, audience and date." }, 400);
  const input = result.data;
  if (input.action === "show" && input.fields.last_day < newsDay())
    return json({ error: "Choose today or a later date." }, 400);
  const db = createChatAdminClient();
  if (!db) return unavailable();
  const { data, error } = await db.rpc("chat_big_news_write", {
    target: input.id,
    operation: input.action,
    fields: input.action === "stop" ? null : input.fields,
  });
  if (error) return unavailable();
  forgetNews();
  return json({ id: data });
}
