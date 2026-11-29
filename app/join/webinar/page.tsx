import type { Metadata } from "next";
import { redirect } from "next/navigation";
import JoinClub from "@/components/members/JoinClub";
import { requireChatUser } from "@/lib/chatAuth";
import { normalizeEmail } from "@/lib/memberAccess";
import { JOIN_DOORS, doorLandingPath, parseJoinStage } from "@/lib/members/doors";
import { doorHasSessionAccess } from "@/lib/members/join";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
export const dynamic = "force-dynamic";

const door = JOIN_DOORS.public;

export const metadata: Metadata = {
  title: door.pageTitle,
  description: door.pageDescription,
  robots: { index: false },
};

/**
 * #549: open name-and-email code sign-in for the Public Webinar room:
 *   /join/webinar
 *   /join/webinar?stage=1
 *   /join/webinar?email=guest@example.com
 */
export default async function JoinWebinarPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string | string[]; stage?: string | string[] }>;
}) {
  const params = await searchParams;
  const stage = parseJoinStage(params.stage);
  const auth = await requireChatUser();
  if (auth.ok && doorHasSessionAccess("public", auth.access)) redirect(doorLandingPath("public", stage));
  const email = normalizeEmail(typeof params.email === "string" ? params.email : null);
  return <JoinClub door="public" stage={stage} sessionId={null} initialEmail={email} fontClass={`${gainersHead.variable} ${gainersBody.variable}`} />;
}
