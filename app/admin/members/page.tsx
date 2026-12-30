import type { Metadata } from "next";
import { redirect } from "next/navigation";
import MembersAdmin from "@/components/members/MembersAdmin";
import { parseMemberKey } from "@/lib/members/admin";
import { bookerTitle } from "@/lib/bookerTitle";
import { requireMemberManager } from "@/lib/memberManagerAuth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Members"),
  robots: { index: false },
};

/** #574: Member Management dashboard. Named member managers only (API routes check again). */
export default async function AdminMembersPage({ searchParams }: { searchParams: Promise<{ memberKey?: string }> }) {
  const auth = await requireMemberManager();
  if (!auth.ok) {
    if (auth.status === 401) redirect(`/login?next=${encodeURIComponent("/admin/members")}`);
    redirect("/");
  }
  const parsed = parseMemberKey((await searchParams).memberKey);
  return <MembersAdmin initialKey={parsed ? `${parsed.kind}:${parsed.id}` : undefined} />;
}
