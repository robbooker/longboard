import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { bookerTitle } from "@/lib/bookerTitle";
import { createClient } from "@/lib/supabase/server";
import {
  DEFAULT_WEBINAR_TIMEZONE,
  formatDateStr,
  utcToLocalParts,
} from "@/lib/webinarCalendar/ics";
import { loadAllWebinarSchedule } from "@/lib/webinarCalendar/load";
import { STAGE_ROOM_OPTIONS } from "@/lib/webinarCalendar/validate";
import WebinarScheduleAdmin from "./WebinarScheduleAdmin";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Webinar Schedule"),
  robots: { index: false, follow: false },
};

export default async function AdminWebinarSchedulePage() {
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

  const loaded = await loadAllWebinarSchedule();
  if (!loaded.ok) {
    return (
      <main style={{ padding: 32, fontFamily: "system-ui, sans-serif" }}>
        <h1>Webinar Schedule</h1>
        <p>The schedule is temporarily unavailable. Please refresh to try again.</p>
      </main>
    );
  }

  const nowParts = utcToLocalParts(new Date(), DEFAULT_WEBINAR_TIMEZONE);
  const todayCentral = formatDateStr(nowParts.year, nowParts.month, nowParts.day);

  return (
    <WebinarScheduleAdmin
      initialSeries={loaded.data.series}
      initialDates={loaded.data.dates}
      rooms={STAGE_ROOM_OPTIONS}
      todayCentral={todayCentral}
    />
  );
}
