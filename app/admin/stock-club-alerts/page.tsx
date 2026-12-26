import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import StockClubJournal from "@/components/chat/StockClubJournal";
import { bookerTitle } from "@/lib/bookerTitle";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { groupClubAlerts, readClubAlerts, type ClubAlertDay } from "@/lib/club/stockClubAlerts";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Stock Club Journal"),
  robots: { index: false, follow: false },
};

/** The Booker Stock Club journal: every alert by day, the time it was posted and its chart. Admins only. */
export default async function AdminStockClubAlertsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (!profile || profile.role !== "admin") redirect("/");

  const db = createChatAdminClient();
  let days: ClubAlertDay[] | null = null;
  if (db) {
    try {
      days = groupClubAlerts(await readClubAlerts(db));
    } catch (err) {
      console.error("[admin/stock-club-alerts] load failed:", err instanceof Error ? err.message : "unknown_error");
    }
  }

  return (
    <StockClubJournal
      crumbs={
        <>
          <Link href="/admin">Admin</Link> / Stock Club Journal
        </>
      }
      title="Stock Club Journal"
      sub="Every Booker Stock Club alert, day by day: the symbol, the time it was posted and its chart."
      days={days}
      unavailable="The alerts are temporarily unavailable. Please refresh to try again."
      empty="No alerts yet."
    />
  );
}
