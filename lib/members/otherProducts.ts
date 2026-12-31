import type { SupabaseClient } from "@supabase/supabase-js";
import { selectIn, type InRead } from "./admin";
import { BOARDROOM_COHORT_TAGS } from "./labels";

/**
 * Which of Rob's other products each club buyer already has (Liz, 12-30), for the tags on the paying
 * members list. Read only.
 *
 * Longboard: a Boardroom cohort tag on the Rob Booker account with the buyer's email, or on the one
 * their chat account belongs to. Mastermind: given by hand, on the team's own list of Mastermind emails
 * (member_product_lists, for tags only: it gives no access), or a ShortScout login connected to that
 * account. ShortScout tells us a member number, never an email, so someone who bought with an email that
 * is not on the list and never connected ShortScout has no tag here.
 */
export const OTHER_PRODUCTS = ["Longboard", "Mastermind", "IC Short Sellers", "Rockwell"] as const;
export type OtherProduct = (typeof OTHER_PRODUCTS)[number];

const BY_ACCESS: Record<string, OtherProduct> = { "ss-mastermind": "Mastermind", ic: "IC Short Sellers", rockwell: "Rockwell" };

type Person = { id: string; email: string; chat_account_id: string | null };
type Access = { person_id: string; entitlement_key: string; ends_at: string | null; revoked_at: string | null };

function rows<T>(read: InRead): T[] {
  if (read.error || !read.data) throw new Error("members_unavailable");
  return read.data as T[];
}

export async function otherProducts(db: SupabaseClient, people: readonly Person[], access: readonly Access[], now: Date): Promise<Map<string, OtherProduct[]>> {
  const found = new Map<string, Set<OtherProduct>>(people.map((person) => [person.id, new Set()]));
  for (const row of access) {
    const product = BY_ACCESS[row.entitlement_key];
    if (product && !row.revoked_at && (!row.ends_at || Date.parse(row.ends_at) > now.getTime())) found.get(row.person_id)?.add(product);
  }

  const accountIds = people.flatMap((person) => person.chat_account_id ?? []);
  const [listed, byEmail, byAccount] = await Promise.all([
    selectIn(db, "member_product_lists", "email", "email", people.map((person) => person.email), (query) => query.eq("product", "ss-mastermind")).then(rows<{ email: string }>),
    selectIn(db, "profiles", "id,email", "email", people.map((person) => person.email)).then(rows<{ id: string; email: string }>),
    selectIn(db, "chat_accounts", "id,longboard_user_id", "id", accountIds).then(rows<{ id: string; longboard_user_id: string | null }>),
  ]);
  const profileOfEmail = new Map(byEmail.map((row) => [row.email, row.id]));
  const profileOfAccount = new Map(byAccount.map((row) => [row.id, row.longboard_user_id]));
  // A Rob Booker account's chat account has the same id. A buyer can have that one and a separate one from the club.
  const idsOf = (person: Person) =>
    [person.chat_account_id, profileOfEmail.get(person.email), person.chat_account_id && profileOfAccount.get(person.chat_account_id)].filter((id): id is string => Boolean(id));
  const ids = people.flatMap(idsOf);

  const [cohorts, direct, links] = await Promise.all([
    selectIn(db, "user_tags", "user_id", "user_id", ids, (query) => query.in("tag", BOARDROOM_COHORT_TAGS)).then(rows<{ user_id: string }>),
    selectIn(db, "chat_provider_identities", "account_id,subject", "account_id", ids, (query) => query.eq("provider", "shortscout")).then(rows<{ account_id: string; subject: string }>),
    selectIn(db, "chat_shortscout_membership_links", "lb_account_id,subject", "lb_account_id", ids, (query) => query.is("revoked_at", null)).then(rows<{ lb_account_id: string; subject: string }>),
  ]);
  const subjects = new Map([...links.map((row) => [row.lb_account_id, row.subject] as const), ...direct.map((row) => [row.account_id, row.subject] as const)]);
  const allowed = await selectIn(db, "chat_shortscout_authorization", "subject", "subject", [...subjects.values()], (query) => query.eq("decision", "allow").eq("membership_level", "mastermind")).then(rows<{ subject: string }>);
  const inLongboard = new Set(cohorts.map((row) => row.user_id));
  const onMastermindList = new Set(listed.map((row) => row.email));
  const inMastermind = new Set(allowed.map((row) => row.subject));

  return new Map(
    people.map((person) => {
      const has = found.get(person.id)!;
      if (onMastermindList.has(person.email)) has.add("Mastermind");
      for (const id of idsOf(person)) {
        if (inLongboard.has(id)) has.add("Longboard");
        if (inMastermind.has(subjects.get(id) ?? "")) has.add("Mastermind");
      }
      return [person.id, OTHER_PRODUCTS.filter((product) => has.has(product))];
    }),
  );
}
