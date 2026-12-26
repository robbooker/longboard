import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { bookerTitle } from "@/lib/bookerTitle";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { loadMondayAdminView, type MondayAdminView } from "@/lib/club/mondayReminderAdmin";
import { supabaseMondayStore } from "@/lib/club/mondayReminderStore";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
import { createClient } from "@/lib/supabase/server";
import ClubMondayRemindersAdmin from "./ClubMondayRemindersAdmin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Monday Session Reminders"),
  robots: { index: false, follow: false },
};

/** Liz's weekly approval of the Booker Stock Club Monday session reminders. Admins only. */
export default async function AdminClubMondayRemindersPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (!profile || profile.role !== "admin") redirect("/");

  const db = createChatAdminClient();
  let view: MondayAdminView | null = null;
  if (db) {
    try {
      view = await loadMondayAdminView(supabaseMondayStore(db));
    } catch (err) {
      console.error("[admin/club-monday-reminders] load failed:", err instanceof Error ? err.message : "unknown_error");
    }
  }
  if (!view) {
    return (
      <main style={{ padding: 32, fontFamily: "system-ui, sans-serif" }}>
        <h1>Monday Session Reminders</h1>
        <p>The reminders are temporarily unavailable. Please refresh to try again.</p>
      </main>
    );
  }
  return <ClubMondayRemindersAdmin initialView={view} fontClassName={`${gainersHead.variable} ${gainersBody.variable}`} />;
}
