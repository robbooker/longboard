// Dry run of the Booker Stock Club member access reminders (lib/members/accessReminders.ts): who
// WOULD get Reminder 01 and Reminder 02 if the cron ran now. Nothing is sent or written. Works
// whether MEMBER_ACCESS_REMINDERS is on or off. Admins only (needs the service-role key).
//
//   node --env-file-if-exists=.env.local --import tsx scripts/members/access-reminders-dry-run.ts [--list]
//
//   (no flag)  counts only.
//   --list     also one line per member due: reminder, email, hours since the purchase.
//
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (from .env.local when present).
// The same counts are at GET /api/cron/member-access-reminders?dry=1 (with the CRON_SECRET).
import { createChatAdminClient } from "@/lib/chatAdmin";
import { listDueAccessReminders, supabaseAccessReminderStore } from "@/lib/members/accessReminders";
import { isFollowupQuietHours } from "@/lib/webinar/followupEngine";

async function main() {
  const list = process.argv.includes("--list");
  const db = createChatAdminClient();
  if (!db) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed");
  const now = new Date();
  const { due, visited } = await listDueAccessReminders(supabaseAccessReminderStore(db), now);
  const first = due.filter((d) => d.key === "access_1");
  const second = due.filter((d) => d.key === "access_2");
  console.log(`Reminder 01 due now: ${first.length}`);
  console.log(`Reminder 02 due now: ${second.length}`);
  console.log(`Recent buyers who opened the club after buying (no reminder): ${visited}`);
  if (isFollowupQuietHours(now.getTime())) console.log("Quiet hours (9 PM to 8 AM Eastern): the cron would hold these until 8 AM.");
  if (list) {
    for (const d of due) {
      const hours = Math.floor((now.getTime() - Date.parse(d.candidate.purchasedAt)) / 3_600_000);
      console.log(`${d.key === "access_1" ? "01" : "02"}  ${d.candidate.person.email}  ${hours}h since purchase`);
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
