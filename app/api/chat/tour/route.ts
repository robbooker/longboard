import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { tourResult } from "@/lib/chatTour";
import { hasNonPublicMembership } from "@/lib/chatAccess";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (auth.agent || auth.apiToken || !hasNonPublicMembership(auth.access)) return json({ error: "forbidden" }, 403);
  const payload = await req.json().catch(() => null);
  const result = payload?.result === "shown" ? "shown" : tourResult(payload?.result);
  if (!result) return json({ error: "invalid_tour" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "tour_unavailable" }, 503);
  try {
    const { data, error } = await db.rpc("save_chat_tour", { p_account: auth.user.id, p_result: result });
    if (error || !data) return json({ error: "tour_unavailable" }, 503);
    return json(data);
  } catch {
    return json({ error: "tour_unavailable" }, 503);
  }
}
