import type { Metadata } from "next";
import { redirect } from "next/navigation";
import MembersAdmin from "@/components/members/MembersAdmin";
import { bookerTitle } from "@/lib/bookerTitle";
import { requireMemberManager } from "@/lib/memberManagerAuth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Members"),
  robots: { index: false },
};

/** #574: Member Management dashboard. Named member managers only (API routes check again). */
export default async function AdminMembersPage() {
  const auth = await requireMemberManager();
  if (!auth.ok) {
    if (auth.status === 401) redirect(`/login?next=${encodeURIComponent("/admin/members")}`);
    redirect("/");
  }
  return <MembersAdmin />;
}
