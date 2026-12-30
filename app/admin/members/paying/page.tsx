import { redirect } from "next/navigation";
import PayingMembers from "@/components/members/PayingMembers";
import { bookerTitle } from "@/lib/bookerTitle";
import { requireMemberManager } from "@/lib/memberManagerAuth";

export const dynamic = "force-dynamic";
export const metadata = { title: bookerTitle("Paying members"), robots: { index: false } };

export default async function PayingMembersPage() {
  const auth = await requireMemberManager();
  if (!auth.ok) {
    if (auth.status === 401) redirect("/login?next=%2Fadmin%2Fmembers%2Fpaying");
    redirect("/");
  }
  return <PayingMembers />;
}
