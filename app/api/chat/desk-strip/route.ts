import { NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatOwner } from "@/lib/chatOwner";
import { loadDeskStrip } from "@/lib/deskStripServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * NEON-589 Desk Strip: GET only, read-only, owner only.
 * Guarded identically to /api/chat/trading-desk: signed-out, members, other admins, bots,
 * personal API tokens and agent tokens all receive the same 404 { error: "not_found" }.
 */
export async function GET() {
  const auth = await requireChatUser();
  if (!auth.ok || !isChatOwner(auth)) return json({ error: "not_found" }, 404);
  const payload = await loadDeskStrip();
  return json(payload, 200);
}
