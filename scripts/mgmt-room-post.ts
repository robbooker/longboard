// Post in the private Mgmt chat room as "Booker Bot" from the command line (the ops session), with
// the service role and public.send_chat_room_message: the same database call a member's own post
// makes, so the room's guards, mentions and phone pushes all apply.
//
//   node --env-file=<file> --import tsx scripts/mgmt-room-post.ts --file note.txt [--reply <message id>] [--id <uuid or label>] [--dry-run]
//   node --env-file=<file> --import tsx scripts/mgmt-room-post.ts --body "Text"
//
// Booker Bot must be listed for the room first (chat_bot_accounts.allowed_rooms contains 'mgmt');
// without that this posts nothing. --id names the post, so running the same command again posts
// nothing new; without it every run is a new post. Never prints keys.
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (not for --dry-run).
// Exit code: 0 posted or duplicate, 1 not posted, 2 bad arguments.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { findBookerBotMemberId } from "@/lib/chatBotDm";
import { uuidFrom } from "@/lib/chatLongboardBot";
import { CHAT_MESSAGE_MAX_LENGTH } from "@/lib/chatMessageLimit";
import { processChatPushJobs } from "@/lib/chatPush";
import { publishRoomEvent } from "@/lib/chatRealtimePublish";

const ROOM = "mgmt";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,99}$/;

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function fail(message: string, code: number): never {
  console.error(`mgmt-room-post: ${message}`);
  process.exit(code);
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const file = arg("file");
  const body = ((file ? await readFile(file, "utf8") : arg("body")) ?? "").trim();
  const reply = arg("reply");
  const id = arg("id");
  if (!body) fail("text is required (--body or --file)", 2);
  if (body.length > CHAT_MESSAGE_MAX_LENGTH) fail(`text is over ${CHAT_MESSAGE_MAX_LENGTH} characters`, 2);
  if (reply !== undefined && !UUID.test(reply)) fail("--reply must be a message id", 2);
  if (id !== undefined && !(UUID.test(id) || LABEL.test(id))) fail("--id must be a uuid or a short label", 2);
  const clientId = id === undefined ? randomUUID() : UUID.test(id) ? id.toLowerCase() : uuidFrom(`mgmt-room-post:${id}`);
  if (dryRun) {
    console.log("---");
    console.log(body);
    console.log("--- dry run: nothing posted");
    return;
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) fail("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required", 2);
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const botMemberId = await findBookerBotMemberId(db);
  if (!botMemberId) fail("Booker Bot account not found", 1);
  const member = await db.from("longboard_chat_members").select("user_id").eq("id", botMemberId).maybeSingle();
  const account = (member.data as { user_id?: string } | null)?.user_id;
  if (member.error || !account) fail("Booker Bot account not found", 1);
  // The send function trusts its caller for the room rule, so ask the database first.
  const allowed = await db.rpc("chat_account_has_room", { p_account: account, p_room: ROOM });
  if (allowed.error) fail("could not check the room", 1);
  if (allowed.data !== true) fail("Booker Bot is not listed for the Mgmt chat room (allowed_rooms)", 1);

  const { data, error } = await db.rpc("send_chat_room_message", {
    p_user: account,
    p_room: ROOM,
    p_body: body,
    p_reply: reply ?? null,
    p_files: [],
    p_client: clientId,
  });
  if (error || !data) fail("send failed", 1);
  const result = data as { status?: string; message?: Record<string, unknown> & { id?: string } };
  if (result.status === "duplicate") {
    console.log(`duplicate ${result.message?.id ?? ""}: this --id was already posted.`);
    return;
  }
  if (result.status !== "sent" || !result.message?.id) fail(`not posted (${result.status ?? "unknown"})`, 1);
  const { memberships: _badges, ...row } = result.message;
  await publishRoomEvent(ROOM, { kind: "message", eventType: "INSERT", row }).catch(() => {});
  await processChatPushJobs().catch(() => {});
  console.log(`posted ${result.message.id}`);
}

main().catch((error) => {
  console.error("mgmt-room-post: failed", error instanceof Error ? error.message : "unknown_error");
  process.exit(1);
});
