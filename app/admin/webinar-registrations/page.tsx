import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { bookerTitle } from "@/lib/bookerTitle";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { createClient } from "@/lib/supabase/server";
import {
  loadWebinarAdminData,
  toClientPayload,
  type WebinarAdminClientPayload,
} from "@/lib/webinar/adminStats";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";
import WebinarRegistrationsAdmin from "./WebinarRegistrationsAdmin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Webinar Registrations"),
  robots: { index: false, follow: false },
};

export default async function AdminWebinarRegistrationsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (!profile || profile.role !== "admin") {
    redirect("/");
  }

  const db = createChatAdminClient();
  let initialData: WebinarAdminClientPayload | null = null;
  if (db) {
    try {
      const fullData = await loadWebinarAdminData(db, SECOND_PAYCHECK_WEBINAR, {
        offerAtSeconds: SECOND_PAYCHECK_MEDIA.offerAtSeconds,
      });
      initialData = toClientPayload(fullData);
    } catch (err) {
      console.error(
        "[admin/webinar-registrations] load failed:",
        err instanceof Error ? err.message : "unknown_error",
      );
      initialData = null;
    }
  }

  if (!initialData) {
    return (
      <main style={{ padding: 32, fontFamily: "system-ui, sans-serif" }}>
        <h1>Webinar Registrations</h1>
        <p>Registration data is temporarily unavailable. Please refresh to try again.</p>
      </main>
    );
  }

  return <WebinarRegistrationsAdmin initialData={initialData} />;
}
