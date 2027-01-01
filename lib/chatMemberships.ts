const levels = ["mastermind", "boardroom", "inner", "ic", "rockwell", "club"] as const;
export type MemberBadge = (typeof levels)[number] | "founding" | "triple";
export type ChatMembership = MemberBadge | "LB" | "SS" | "bot";
/** Canonical display order, independent of provider order; reject unknown labels. */
export function membershipLabels(value: unknown): ChatMembership[] {
  if (!Array.isArray(value)) return [];
  return (["LB", "SS", "bot"] as const).filter((label) => value.includes(label));
}

/** Only the database can confirm a founding purchase. Count distinct levels, never extra badges. */
export function memberBadges(value: unknown): MemberBadge[] {
  if (!Array.isArray(value) || value.includes("bot")) return [];
  const badges: MemberBadge[] = levels.filter(key => value.includes(key));
  const triple = badges.length >= 3;
  if (badges.includes("club") && value.includes("founding")) badges.push("founding");
  if (triple) badges.push("triple");
  return badges;
}
