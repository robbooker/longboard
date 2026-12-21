// Rob 12-21: each Booker Stock Club "#1 Stock of the Day" post is also posted once in the LB room
// (room "main") by Rob Booker Bot (bot_slug 'longboard', the announcements bot; never a person),
// with a line saying what the alert is. Called by postPick (lib/stockClubServer.ts) right after the
// club post succeeds, so the 15-minute run, the morning report hook and an admin's pick all do it.
//
//  * Switch: LB_CLUB_ALERT_REPOST=on. Anything else, unset included, is off: nothing is posted and
//    nothing else changes.
//  * Once per pick: the LB message's id is derived from the club post's id, and
//    public.post_chat_longboard_announcement posts nothing when that id exists already. No table or
//    column is needed, so there is no migration.
//  * Never in the club's way: this never throws. A failure is logged and the club post stands.
//  * No phone push, no mentions: an announcement post queues neither.
//  * Wording: content/lbClubAlertCopy.ts, and nowhere else.
import type { SupabaseClient } from "@supabase/supabase-js";
import { LB_CLUB_ALERT_COPY } from "@/content/lbClubAlertCopy";
import { borrowLabel } from "@/lib/chatGainersBorrow";
import { changeLabel, priceLabel, volumeLabel } from "@/lib/chatGainersFacts";
import { uuidFrom } from "@/lib/chatLongboardBot";
import { cardLevels, instOwnText, levelPrice, type ClubPick } from "@/lib/stockClub";

export const LB_CLUB_ALERT_REPOST_ENV = "LB_CLUB_ALERT_REPOST";
export const LB_CLUB_ALERT_ROOM = "main" as const;

/** On only when LB_CLUB_ALERT_REPOST is "on" (any letter case, spaces or a trailing newline ignored). */
export function lbClubAlertRepostOn(env: Record<string, string | undefined> = process.env): boolean {
  return env[LB_CLUB_ALERT_REPOST_ENV]?.trim().toLowerCase() === "on";
}

/** The LB message's id for one club post: the same club post always gives the same id. */
export function lbClubAlertMessageId(clubMessageId: string): string {
  return uuidFrom(`lb-club-alert:${clubMessageId.toLowerCase()}`);
}

/** The club's formatting helpers mark a missing value with a long dash; here it is the copy's mark. */
const plain = (text: string) => text.replace(/—/g, LB_CLUB_ALERT_COPY.missing);

/** The message as members read it: the ticker, the club alert's facts, a blank line, the explainer. */
export function lbClubAlertBody(pick: ClubPick): string {
  const copy = LB_CLUB_ALERT_COPY;
  const quote = { price: pick.price, changePct: pick.changePct, volume: pick.volume };
  const lines = [
    copy.headline.replace("TICKER", () => pick.ticker),
    `${priceLabel(quote)} · ${changeLabel(quote)} ${copy.today} · ${copy.volume} ${volumeLabel(quote)}`,
    `${copy.country}: ${pick.country ?? copy.missing} · ${copy.instOwn}: ${instOwnText(pick.instOwnPct)} · ${copy.borrow}: ${pick.borrow ? borrowLabel(pick.borrow) : copy.missing}`,
  ];
  if (pick.levels.length)
    lines.push(`${copy.levels}: ${cardLevels(pick.levels).map((level) => `${levelPrice(level.price)} ${level.label}`).join(" · ")}`);
  lines.push("", copy.explainer);
  return plain(lines.join("\n"));
}

export type LbClubAlertResult = { status: "off" | "posted" | "duplicate" | "failed"; messageId?: string };

/** The longest the LB step may hold up the club's own work (the cron, an admin's pick, the report save). */
export const LB_CLUB_ALERT_TIMEOUT_MS = 5_000;

/**
 * Posts one club pick in the LB room, once. Call it only after the club post succeeded, with that
 * post's id. Never throws, and never takes longer than `timeoutMs`: a call that hangs is logged as
 * a timeout and left behind (if it lands later, the id still keeps it to one post).
 */
export async function repostClubPickToLb(
  db: SupabaseClient,
  pick: ClubPick,
  clubMessageId: string,
  env: Record<string, string | undefined> = process.env,
  timeoutMs = LB_CLUB_ALERT_TIMEOUT_MS,
): Promise<LbClubAlertResult> {
  if (!lbClubAlertRepostOn(env)) return { status: "off" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<LbClubAlertResult>((resolve) => {
    timer = setTimeout(() => {
      console.error("stock-club LB repost failed: timeout");
      resolve({ status: "failed" });
    }, timeoutMs);
  });
  try {
    return await Promise.race([postToLb(db, pick, clubMessageId), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function postToLb(db: SupabaseClient, pick: ClubPick, clubMessageId: string): Promise<LbClubAlertResult> {
  try {
    const messageId = lbClubAlertMessageId(clubMessageId);
    const { data, error } = await db.rpc("post_chat_longboard_announcement", {
      p_id: messageId,
      p_room: LB_CLUB_ALERT_ROOM,
      p_body: lbClubAlertBody(pick),
    });
    if (error) {
      console.error("stock-club LB repost failed:", error.message);
      return { status: "failed", messageId };
    }
    if (!(data as { posted?: boolean } | null)?.posted) return { status: "duplicate", messageId };
    try {
      // Loaded here, not at the top: lib/stockClubServer.ts imports this file, and the room-event
      // publisher brings the Ably server client with it. Only a post that just landed needs it.
      const { publishRoomEventAfterResponse } = await import("@/lib/chatRealtimePublish");
      publishRoomEventAfterResponse(LB_CLUB_ALERT_ROOM, { kind: "changed", topics: ["history"] });
    } catch (e) {
      console.error("stock-club LB repost live update failed:", e instanceof Error ? e.message : "unknown");
    }
    return { status: "posted", messageId };
  } catch (e) {
    console.error("stock-club LB repost failed:", e instanceof Error ? e.message : "unknown");
    return { status: "failed" };
  }
}
