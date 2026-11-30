import type { Metadata } from "next";
import { redirect } from "next/navigation";
import JoinClub from "@/components/members/JoinClub";
import { requireChatUser } from "@/lib/chatAuth";
import { normalizeEmail } from "@/lib/memberAccess";
import { JOIN_DOORS, doorLandingPath, parseJoinStage } from "@/lib/members/doors";
import { doorHasSessionAccess } from "@/lib/members/join";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
export const dynamic = "force-dynamic";

const door = JOIN_DOORS.ic;

export const metadata: Metadata = {
  title: door.pageTitle,
  description: door.pageDescription,
  robots: { index: false },
};

/**
 * #550/#546: email-code sign-in for IC Short Sellers (Inner Circle) members:
 *   /join/ic
 *   /join/ic?room=ic-chat&stage=1 (legacy ?room=ic-webinar&stage=1 also lands in ic-chat&stage=1)
 *   /join/ic?email=member@example.com
 */
export default async function JoinIcPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string | string[]; stage?: string | string[]; room?: string | string[] }>;
}) {
  const params = await searchParams;
  const roomParam = typeof params.room === "string" ? params.room : undefined;
  const stage = parseJoinStage(params.stage) && (!roomParam || roomParam === "ic-chat" || roomParam === "ic-webinar");
  const auth = await requireChatUser();
  if (auth.ok && doorHasSessionAccess("ic", auth.access)) redirect(doorLandingPath("ic", stage));
  const email = normalizeEmail(typeof params.email === "string" ? params.email : null);
  return <JoinClub door="ic" stage={stage} sessionId={null} initialEmail={email} fontClass={`${gainersHead.variable} ${gainersBody.variable}`} />;
}
