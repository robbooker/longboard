// #618: post a status reply under a request in the private Admins room as "Request Updates"
// through public.post_chat_request_update with the service role, then nudge open Admins chats.
//
//   npm run chat:request-update -- --message <uuid> --ticket 618 --status added
//   npm run chat:request-update -- --message <uuid> --ticket 618 --status declined --reason "Needs a data licence we don't have"
//   npm run chat:request-update -- --message <uuid> --ticket 618 --status working --dry-run
//
// The reply id is derived from (message, ticket, status), so running the same command again posts
// nothing new ("duplicate"). Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (read
// from .env.local when present).
import { createClient } from "@supabase/supabase-js";
import {
  parseRequestUpdate,
  postRequestUpdate,
  REQUEST_STATUSES,
} from "@/lib/chatRequestUpdates";
import { publishRoomEvent } from "@/lib/chatRealtimePublish";

const REPLY_EVENT_COLUMNS =
  "id,room_slug,member_id,author_label,body,bot_slug,reply_to_id,answered_id,created_at,edited_at,deleted_at,removed,revision,attachment_ids,buddy_status,unread_seq,event_seq";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const ticketArg = arg("ticket");
  const ticketNumber = ticketArg && /^\d+$/.test(ticketArg) ? Number(ticketArg) : NaN;
  const parsed = parseRequestUpdate({
    messageId: arg("message"),
    ticketNumber,
    status: arg("status"),
    reason: arg("reason"),
  });
  if (!parsed.ok) {
    console.error(`request-update: ${parsed.error}`);
    console.error(
      `usage: npm run chat:request-update -- --message <uuid> --ticket <n> --status <${REQUEST_STATUSES.join("|")}> [--reason "<text>"] [--dry-run]`,
    );
    process.exit(2);
  }
  const { parentMessageId, messageId, ticketNumber: ticket, status, body } = parsed.value;
  console.log(`Request Updates reply ${messageId}`);
  console.log(`room: admins  parent: ${parentMessageId}  ticket: #${ticket}  status: ${status}`);
  console.log(`body: ${body}`);
  if (dryRun) {
    console.log("--- dry run: nothing posted");
    return;
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("request-update: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
    process.exit(2);
  }
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const result = await postRequestUpdate(db, parsed.value);
  console.log(`admins ${result.status}${result.error ? ` (${result.error})` : ""} ${result.messageId}`);
  if (result.status === "failed") process.exit(1);
  if (result.status === "posted") {
    const { data: row } = await db
      .from("longboard_chat_messages")
      .select(REPLY_EVENT_COLUMNS)
      .eq("id", result.messageId)
      .maybeSingle();
    await publishRoomEvent(
      "admins",
      row
        ? { kind: "message", eventType: "INSERT", row }
        : { kind: "changed", topics: ["room"] },
    );
  }
}

main().catch((error) => {
  console.error("request-update: failed", error instanceof Error ? error.message : error);
  process.exit(1);
});
