// The quiet-hours rule for email: nothing goes out overnight, Eastern time. A time check only: no database,
// no network, nothing sent. Moved unchanged from lib/webinar/followupEngine.ts (which passes it on) so the
// member access reminders, which hold their emails with the same rule, can import it without reaching the
// follow-up sender. The two hour settings stay with the other follow-up settings in lib/webinar/followups.ts.
// This is one of Webinar Sign-up's public files (scripts/area-walls/areas.json).
import { FOLLOWUP_QUIET_END_HOUR_ET, FOLLOWUP_QUIET_START_HOUR_ET } from "@/lib/webinar/followups";

const EASTERN_HOUR_FMT = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });

/** True from 9 PM until 8 AM Eastern (FOLLOWUP_QUIET_START_HOUR_ET / FOLLOWUP_QUIET_END_HOUR_ET). */
export function isFollowupQuietHours(nowMs: number): boolean {
  const hour = Number(EASTERN_HOUR_FMT.format(new Date(nowMs))) % 24;
  return FOLLOWUP_QUIET_START_HOUR_ET > FOLLOWUP_QUIET_END_HOUR_ET
    ? hour >= FOLLOWUP_QUIET_START_HOUR_ET || hour < FOLLOWUP_QUIET_END_HOUR_ET
    : hour >= FOLLOWUP_QUIET_START_HOUR_ET && hour < FOLLOWUP_QUIET_END_HOUR_ET;
}
