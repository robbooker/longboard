import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { canUseFreeWilly } from "@/lib/clubAppsAccess";
import { FREE_WILLY_CODE } from "@/lib/freeWillyCode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * The Free Willy indicator's code, for club buyers, Longboard and SS Mastermind members and admins only
 * (canUseFreeWilly, one rule with the Apps row and the page). Everyone else gets 403 and no code.
 */
export async function GET(request: NextRequest) {
  const auth = await requireChatUser(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!canUseFreeWilly(auth.access)) return json({ error: "club_access_required" }, 403);
  return json({ code: FREE_WILLY_CODE });
}
