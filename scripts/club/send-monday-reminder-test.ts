// Send a TEST copy of one Booker Stock Club Monday session reminder (lib/club/mondayReminders.ts)
// to one address, for review on desktop and phone. Run by hand only. Nothing in the database is
// read or written: the session is the default one for the week given (Monday 8 AM Eastern, Liz's
// standing copy), and the button opens the Booker Stock Club room (no sign-in token, no click
// tracking). The email is otherwise the real one: same words, design, sender name and footer.
//
//   node --env-file-if-exists=.env.local --import tsx scripts/club/send-monday-reminder-test.ts <to> <day_before|morning_of> [session date YYYY-MM-DD] [session time HH:MM]
//
//   session date  default: the next session's Monday (Eastern)
//   session time  default 08:00 (the send times and the copy's times follow it)
//
// Needs RESEND_API_KEY and MEMBERS_FROM_EMAIL (from .env.local when present). The subject starts
// with "[TEST] ".
import { buildMondayEmail, defaultSendTimes, validDate, validTime, weekOfFor, type MondayEmailKey } from "@/lib/club/mondayReminders";
import { chatUrl, resendMailer } from "@/lib/members/welcome";

async function main() {
  const [to, key = "", dateArg, timeArg] = process.argv.slice(2);
  const usage = "usage: send-monday-reminder-test.ts <to> <day_before|morning_of> [session date YYYY-MM-DD] [session time HH:MM]";
  if (!to || !/^[^@\s]+@[^@\s]+$/.test(to)) throw new Error(usage);
  if (key !== "day_before" && key !== "morning_of") throw new Error(`unknown email "${key}". ${usage}`);
  const sessionDate = dateArg ?? weekOfFor(new Date());
  const sessionTime = timeArg ?? "08:00";
  if (!validDate(sessionDate) || !validTime(sessionTime)) throw new Error(usage);
  const session = { session_date: sessionDate, session_time: sessionTime, copy: {}, ...defaultSendTimes(sessionDate, sessionTime) };
  const mail = buildMondayEmail(session, key as MondayEmailKey, { link: `${chatUrl()}/chat?room=club` });
  const sent = await resendMailer({ ...mail, to, subject: `[TEST] ${mail.subject}`, tag: `${mail.tag}-test` });
  if (!sent.ok) throw new Error(`not sent: ${sent.error ?? "failed"}`);
  console.log(`sent: ${key} ("${mail.subject}", session ${sessionDate} ${sessionTime} Eastern) -> ${to}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
