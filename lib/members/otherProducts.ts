import type { SupabaseClient } from "@supabase/supabase-js";
import { selectIn } from "./admin";

export const OTHER_PRODUCTS = ["Longboard", "Mastermind", "IC Short Sellers", "Rockwell"] as const;
export type OtherProduct = (typeof OTHER_PRODUCTS)[number];

const BY_PRODUCT: Record<string, OtherProduct> = {
  "longboard-boardroom": "Longboard", "ss-mastermind": "Mastermind", ic: "IC Short Sellers", rockwell: "Rockwell",
};

export async function otherProducts(db: SupabaseClient, people: readonly { id: string }[]): Promise<Map<string, OtherProduct[]>> {
  const found = new Map(people.map(({ id }) => [id, new Set<OtherProduct>()]));
  const read = await selectIn(db, "member_directory_products", "person_id,product_key", "person_id", people.map(p => p.id));
  if (read.error || !read.data) throw new Error("members_unavailable");
  for (const row of read.data as { person_id: string; product_key: string }[]) {
    const label = BY_PRODUCT[row.product_key];
    if (label) found.get(row.person_id)?.add(label);
  }
  return new Map([...found].map(([id, labels]) => [id, OTHER_PRODUCTS.filter(label => labels.has(label))]));
}
