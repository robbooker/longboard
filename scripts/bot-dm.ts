// Send a direct message as "Booker Bot" from the command line (the ops session), using the
// service role and public.send_chat_bot_dm. Members are addressed by member id only.
//
//   node --env-file=<file> --import tsx scripts/bot-dm.ts --to <member id>[,<member id>...] --file note.txt [--id <uuid>] [--dry-run]
//
// --id names the batch: a uuid, or a short label such as signups-2027-01-04T15. Each recipient's
// message id is derived from it, so running the same command again sends nothing new (each
// recipient answers "duplicate"). Without --id the text itself names the batch, so the SAME text
// is sent only once ever: a scheduled note whose text can repeat (an hourly count that did not
// change) must pass a new --id for each run. Never prints keys or email addresses.
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (not for --dry-run).
// Exit code: 0 all sent/duplicate/blocked, 1 a recipient was not found or failed, 2 bad arguments.
import { readFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { findBookerBotMemberId, parseBotDmRequest, sendBotDms } from "@/lib/chatBotDm";
import { processChatPushJobs } from "@/lib/chatPush";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const toArg = arg("to") ?? "";
  const file = arg("file");
  const body = file ? await readFile(file, "utf8") : arg("body");
  const parsed = parseBotDmRequest({
    recipients: toArg
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    body,
    clientId: arg("id"),
  });
  if (!parsed.ok) {
    console.error(`bot-dm: ${parsed.error}`);
    console.error("usage: node --env-file=<file> --import tsx scripts/bot-dm.ts --to <member id>[,<member id>...] --file note.txt [--id <uuid or label>] [--dry-run]");
    process.exit(2);
  }
  const { recipients, clientId } = parsed.value;
  console.log(`Booker Bot DM ${clientId}`);
  console.log(`recipients (${recipients.length}): ${recipients.join(", ")}`);
  if (dryRun) {
    console.log("---");
    console.log(parsed.value.body);
    console.log("--- dry run: nothing sent");
    return;
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("bot-dm: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
    process.exit(2);
  }
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const botMemberId = await findBookerBotMemberId(db);
  if (!botMemberId) {
    console.error("bot-dm: Booker Bot account not found. Run scripts/chat-bots/create-booker-bot.mjs first.");
    process.exit(1);
  }
  const results = await sendBotDms(db, botMemberId, parsed.value);
  for (const result of results) {
    const detail = result.messageId
      ? ` ${result.messageId}`
      : (result.status === "failed" || result.status === "not found") && result.error
        ? ` (${result.error})`
        : "";
    console.log(`${result.recipient}  ${result.status}${detail}`);
  }
  if (results.some((result) => result.status === "sent")) {
    await processChatPushJobs().catch(() => {});
  }
  if (results.some((result) => result.status === "duplicate"))
    console.log("duplicate: this batch was already sent to that member. Pass a new --id to send it again.");
  if (results.some((result) => result.status === "failed" || result.status === "not found")) process.exit(1);
}

main().catch((error) => {
  console.error("bot-dm: failed", error instanceof Error ? error.message : "unknown_error");
  process.exit(1);
});
