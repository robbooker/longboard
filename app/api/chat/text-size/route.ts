import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { parseChatTextSize } from "@/lib/chatTextSize";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * The member's chat text size, kept on their account so it follows them to any device, on the
 * pattern of the theme route beside this one. GET returns {textSize} (null when never chosen);
 * POST {textSize} saves it. The account always comes from the verified sign-in, never from the
 * request. Until the `text_size` column exists (the migration lands a little after the code) both
 * answer "unavailable": the page keeps the choice on the device and carries on.
 */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const db = createChatAdminClient();
  if (!db) return json({ error: "text_size_unavailable" }, 503);
  try {
    const { data, error } = await db
      .from("chat_activity_preferences")
      .select("text_size")
      .eq("account_id", auth.user.id)
      .maybeSingle();
    if (error) return json({ error: "text_size_unavailable" }, 503);
    // A value that is not a size any more reads as not chosen.
    return json({ textSize: parseChatTextSize(data?.text_size) });
  } catch {
    return json({ error: "text_size_unavailable" }, 503);
  }
}

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const payload = await req.json().catch(() => null);
  const textSize = parseChatTextSize(payload?.textSize);
  if (!textSize) return json({ error: "invalid_text_size" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "text_size_unavailable" }, 503);
  try {
    // Only this column: the member's other preferences (theme, reply alerts) are left as they are.
    const { error } = await db
      .from("chat_activity_preferences")
      .upsert({ account_id: auth.user.id, text_size: textSize }, { onConflict: "account_id" });
    if (error) return json({ error: "text_size_unavailable" }, 503);
    return json({ textSize });
  } catch {
    return json({ error: "text_size_unavailable" }, 503);
  }
}
