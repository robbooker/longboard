import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireMemberManager } from "@/lib/memberManagerAuth";
import { selectIn } from "@/lib/members/admin";
import { otherProducts } from "@/lib/members/otherProducts";
import { payingMembers, type Buyer, type Grant, type Product } from "@/lib/members/paying";
import type { MemberPurchase } from "@/lib/members/types";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

async function pages<T>(read: (start: number, end: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>) {
  const rows: T[] = [];
  for (let start = 0; ; start += 1000) {
    const { data, error } = await read(start, start + 999);
    if (error || !data) throw new Error("members_unavailable");
    rows.push(...data as T[]);
    if (data.length < 1000) return rows;
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireMemberManager(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const db = createChatAdminClient();
  if (!db) return json({ error: "server_not_configured" }, 503);
  try {
    const purchases = await pages<MemberPurchase>((start, end) =>
      db.from("member_purchases").select(
        "id,person_id,product_key,kind,status,amount,currency,livemode,created_at,current_period_end,cancel_at_period_end,canceled_at,refunded,dispute_hold,last_event_at"
      ).eq("livemode", true).neq("product_key", "")
        .order("id").range(start, end));
    const [people, products, grants] = await Promise.all([
      selectIn(db, "member_people", "id,name,email,chat_account_id", "id", purchases.map(p => p.person_id)),
      selectIn(db, "member_products", "key,name,access_days", "key", purchases.map(p => p.product_key!)),
      pages<Grant & { person_id: string }>((start, end) =>
        db.from("member_entitlements").select("person_id,purchase_id,entitlement_key,ends_at,revoked_at,revoked_by")
          .order("id").range(start, end)),
    ]);
    if (people.error || products.error) return json({ error: "members_unavailable" }, 503);
    const now = new Date();
    const buyers = people.data as (Buyer & { chat_account_id: string | null })[];
    return json(payingMembers(purchases, buyers, products.data as Product[], grants, now, await otherProducts(db, buyers, grants, now)));
  } catch {
    return json({ error: "members_unavailable" }, 503);
  }
}
