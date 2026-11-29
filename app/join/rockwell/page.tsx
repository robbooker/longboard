import type { Metadata } from "next";
import { redirect } from "next/navigation";
import JoinClub from "@/components/members/JoinClub";
import { requireChatUser } from "@/lib/chatAuth";
import { normalizeEmail } from "@/lib/memberAccess";
import { JOIN_DOORS, doorLandingPath, parseJoinStage } from "@/lib/members/doors";
import { doorHasSessionAccess } from "@/lib/members/join";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
export const dynamic = "force-dynamic";

const door = JOIN_DOORS.rockwell;

export const metadata: Metadata = {
  title: door.pageTitle,
  description: door.pageDescription,
  robots: { index: false },
};

/**
 * #545: email-code sign-in for Rockwell Team members:
 *   /join/rockwell
 *   /join/rockwell?stage=1
 *   /join/rockwell?email=member@example.com
 */
export default async function JoinRockwellPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string | string[]; stage?: string | string[] }>;
}) {
  const params = await searchParams;
  const stage = parseJoinStage(params.stage);
  const auth = await requireChatUser();
  if (auth.ok && doorHasSessionAccess("rockwell", auth.access)) redirect(doorLandingPath("rockwell", stage));
  const email = normalizeEmail(typeof params.email === "string" ? params.email : null);
  return <JoinClub door="rockwell" stage={stage} sessionId={null} initialEmail={email} fontClass={`${gainersHead.variable} ${gainersBody.variable}`} />;
}
