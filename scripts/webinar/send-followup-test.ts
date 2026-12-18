// Send a TEST copy of one after-webinar follow-up email (lib/webinar/followups.ts) to one address,
// for review on desktop and phone. Run by hand only. Nothing in the database is read or written:
// the personal briefing link and the unsubscribe link are fake (made for nobody), so clicking them
// counts nothing and unsubscribes nobody. The email is otherwise the real one: same words, design,
// sender name, risk text and footer.
//
//   node --env-file-if-exists=.env.local --import tsx scripts/webinar/send-followup-test.ts <to> <email key> [first name]
//
//   email key  for example no_show_1, left_early_1, reached_offer_1, clicked_offer_1 (run with no
//              key to see the list).
//   name       default "Liz".
//
// Needs RESEND_API_KEY and MEMBERS_FROM_EMAIL (from .env.local when present). The subject starts
// with "[TEST] ".
import { resendMailer } from "@/lib/members/welcome";
import { buildWebinarFollowupEmail, getFollowupDefinition } from "@/lib/webinar/followupEngine";
import { WEBINAR_FOLLOWUPS } from "@/lib/webinar/followups";
import { SECOND_PAYCHECK_WEBINAR, safeHttpsUrl } from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";

/** Not a real person's link: the briefing page shows its "link not found" state. */
const TEST_WATCH_TOKEN = "0".repeat(64);
/** Looks like a real unsubscribe token but is made for nobody, so it never works. */
const TEST_UNSUBSCRIBE_TOKEN = `00000000-0000-4000-8000-000000000000.${"A".repeat(43)}`;

async function main() {
  const [to, key = "", nameArg] = process.argv.slice(2);
  const keys = WEBINAR_FOLLOWUPS.map((d) => d.key).join(", ");
  if (!to || !/^[^@\s]+@[^@\s]+$/.test(to)) throw new Error(`usage: send-followup-test.ts <to> <email key> [first name]\nemail keys: ${keys}`);
  const definition = getFollowupDefinition(key);
  if (!definition) throw new Error(`unknown email key "${key}". email keys: ${keys}`);
  const mail = buildWebinarFollowupEmail(definition, {
    firstName: nameArg ?? "Liz",
    watchToken: TEST_WATCH_TOKEN,
    unsubscribeToken: TEST_UNSUBSCRIBE_TOKEN,
    config: SECOND_PAYCHECK_WEBINAR,
    offerUrl: safeHttpsUrl(SECOND_PAYCHECK_MEDIA.offerUrl),
  });
  const sent = await resendMailer({ ...mail, to, subject: `[TEST] ${mail.subject}`, tag: `${mail.tag}-test` });
  if (!sent.ok) throw new Error(`not sent: ${sent.error ?? "failed"}`);
  console.log(`sent: ${definition.key} ("${mail.subject}") -> ${to}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
