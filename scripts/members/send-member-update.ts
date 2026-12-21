// A one-time member update email to every active Booker Stock Club member (lib/members/memberUpdates.ts).
// Run by hand only; there is no cron. The first update: free-willy-2026-12.
//
//   npm run members:send-update -- <key>                              same as --dry-run
//   npm run members:send-update -- <key> --dry-run                    counts only (who would get each
//                                                                     version, who is left out); reads
//                                                                     the database, sends and writes nothing
//   npm run members:send-update -- <key> --test-to-liz                the two test copies (Booker Stock
//                                                                     Club, then Inner Circle) to Liz only;
//                                                                     writes nothing (--test-label v2
//                                                                     marks a later round in the subjects)
//   npm run members:send-update -- <key> --send --confirm-send <key>  sends it (refused unless
//                                                                     --confirm-send names the same update)
//
// Each member gets an update at most once: every send is claimed in member_update_sends before it
// goes, so running --send again only reaches people who have not had it (and retries failed sends).
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (from .env.local when present), and
// RESEND_API_KEY and MEMBERS_FROM_EMAIL to send. Links point at chat.robbooker.com (or
// MEMBERS_CHAT_URL). Prints counts only: never an address or a name.
import { createClient } from "@supabase/supabase-js";
import { parseMemberUpdateArgs, runMemberUpdate, sendMemberUpdateTests, supabaseMemberUpdateLinkMaker, supabaseMemberUpdateStore, testReviewerEmail } from "@/lib/members/memberUpdates";
import { resendMailer } from "@/lib/members/welcome";

async function main() {
  const command = parseMemberUpdateArgs(process.argv.slice(2));
  if (!command.ok) {
    console.error(`send-member-update: ${command.error}`);
    console.error("usage: send-member-update <key> [--dry-run | --test-to-liz [--test-label v2] | --send --confirm-send <key>]");
    process.exit(2);
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("send-member-update: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed");
    process.exit(2);
  }
  if (command.mode !== "dry-run" && (!process.env.RESEND_API_KEY || !process.env.MEMBERS_FROM_EMAIL)) {
    console.error("send-member-update: RESEND_API_KEY and MEMBERS_FROM_EMAIL are needed to send");
    process.exit(2);
  }
  const db = createClient(url, serviceKey, { auth: { persistSession: false } });
  console.log(`member update ${command.key}: ${command.mode}`);

  if (command.mode === "test-to-liz") {
    const to = await testReviewerEmail(db);
    if (!to) throw new Error("the reviewer's address was not found (nothing sent)");
    const results = await sendMemberUpdateTests(command.key, to, resendMailer, command.label);
    for (const r of results) console.log(`test ${r.version}: ${r.ok ? "sent" : `not sent (${r.error})`}`);
    if (results.some((r) => !r.ok)) process.exitCode = 1;
    return;
  }

  const result = await runMemberUpdate({
    key: command.key,
    store: supabaseMemberUpdateStore(db),
    mailer: resendMailer,
    linkFor: supabaseMemberUpdateLinkMaker(db),
    dry: command.mode === "dry-run",
    confirm: command.mode === "send" ? command.confirm : null,
  });
  console.log(`Booker Stock Club version: ${result.club}`);
  console.log(`Inner Circle version: ${result.innerCircle}`);
  console.log(`total (one each): ${result.total}`);
  console.log(`left out: ${result.excluded.optedOut} opted out of promotional email, ${result.excluded.duplicates} duplicate rows folded in, ${result.excluded.noEmail} with no usable address`);
  console.log(`already sent: ${result.alreadySent}; in flight (pending): ${result.pending}; to send: ${result.due}`);
  if (result.dry) {
    console.log(`dry run: nothing sent. To send: ... ${command.key} --send --confirm-send ${command.key}`);
    return;
  }
  console.log(`done: ${result.sent} sent, ${result.failed} failed, ${result.skipped} skipped${result.stopped ? ` (stopped: ${result.stopped}; run again to continue)` : ""}`);
  if (result.pending > 0) console.log("rows still 'pending' from an earlier run are not re-sent: check Resend's log, then set them to 'failed' to retry");
  if (result.failed > 0 || result.stopped) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`send-member-update: ${(error instanceof Error ? error.message : String(error)).replace(/[^\s@]+@[^\s@]+/g, "[email]")}`);
  process.exit(1);
});
