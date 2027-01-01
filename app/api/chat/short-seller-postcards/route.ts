import { NextRequest, NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { CARDS_PER_REQUEST, type Postcard } from "@/lib/postcards/card";
import { postcardReader } from "@/lib/postcards/read";

export const dynamic = "force-dynamic";
const cards = postcardReader<Postcard>("chat_short_seller_postcards");
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export async function GET(request: NextRequest) {
  const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
  const auth = await requireChatUser(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!canAccessChatRoom(auth.access, "shortscout")) return json({ error: "room_access_required" }, 403);
  const ids = [...new Set((request.nextUrl.searchParams.get("messages") ?? "").toLowerCase().split(","))];
  if (ids.length > CARDS_PER_REQUEST || !ids.every((id) => uuid.test(id)))
    return json({ error: "invalid_message" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "postcards_unavailable" }, 503);
  try {
    return json({ postcards: Object.fromEntries(await cards.read(db, ids)) });
  } catch {
    return json({ error: "postcards_unavailable" }, 503);
  }
}
