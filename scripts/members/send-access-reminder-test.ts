// Send a TEST copy of a Booker Stock Club member access reminder (Liz's Reminder 01 or 02,
// lib/members/accessReminders.ts) to one address, for review on desktop and phone. Run by hand
// only. Nothing in the database is read or written; the sign-in link is fake (made for nobody), so
// the page it opens shows its "link not found" state. Otherwise it is the real email: same words,
// design, sender name ("Booker Stock Club") and footer.
//
//   node --env-file-if-exists=.env.local --import tsx scripts/members/send-access-reminder-test.ts <to> [1|2]
//
//   reminder  1 (default): "Here's your key to the Booker Stock Club." 2: "Need a little help getting in?"
//
// Needs RESEND_API_KEY and MEMBERS_FROM_EMAIL (from .env.local when present). The subject starts
// with "[TEST] ".
import { accessReminderEmail, type AccessReminderKey } from "@/lib/members/accessReminders";
import { resendMailer, welcomeLink } from "@/lib/members/welcome";

/** Looks like a one-tap token but is made for nobody, so it never signs anyone in. */
const TEST_TOKEN = "A".repeat(43);

async function main() {
  const [to, which = "1"] = process.argv.slice(2);
  if (!to || !/^[^@\s]+@[^@\s]+$/.test(to)) throw new Error("usage: send-access-reminder-test.ts <to> [1|2]");
  if (which !== "1" && which !== "2") throw new Error("reminder must be 1 or 2");
  const key: AccessReminderKey = which === "1" ? "access_1" : "access_2";
  const mail = accessReminderEmail(key, welcomeLink(TEST_TOKEN));
  const sent = await resendMailer({ ...mail, to, subject: `[TEST] ${mail.subject}`, tag: `${mail.tag}-test` });
  if (!sent.ok) throw new Error(`not sent: ${sent.error ?? "failed"}`);
  console.log(`sent: access reminder ${which} ("${mail.subject}") -> ${to}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
