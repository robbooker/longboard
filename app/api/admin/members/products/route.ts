import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { requireMemberManager } from "@/lib/memberManagerAuth";
import { normalizeEmail } from "@/lib/memberAccess";
import { isBotTarget } from "@/lib/members/admin";
import { TAG_PRODUCTS } from "@/lib/members/products";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireMemberManager(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const db = createChatAdminClient();
  if (!db) return json({ error: "server_not_configured" }, 503);
  const body = await request.json().catch(() => null);
  const email = normalizeEmail(body?.email);
  if (!email || !TAG_PRODUCTS.includes(body.product) || !["add", "remove"].includes(body.action)) {
    return json({ error: "invalid_product_change" }, 400);
  }
  try {
    if (await isBotTarget(db, { email })) return json({ error: "bot_account_readonly" }, 403);
    const { data, error } = await db.rpc("member_set_product", {
      p_email: email, p_product: body.product, p_add: body.action === "add",
      p_actor: auth.user.id, p_actor_email: auth.user.email ?? null,
    });
    if (!error) return json({ personId: data });
  } catch {
    // Keep database details and personal data out of responses.
  }
  return json({ error: "product_change_failed" }, 503);
}
