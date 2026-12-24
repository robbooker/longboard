// Room switch in one request. Opening a room at an unread message used to take two requests in a
// row: where to land (/api/chat/opening), then the page of messages around that spot
// (/api/chat/history?around=). `/api/chat/opening?room=<room>&page=1` answers both.
//
// The page is read by the history reader itself (`readHistory`), with the same sign-in and the
// same query the browser would have sent next, so it is the same answer by construction. The
// reply counts of the page's messages ride along too, read by the counts reader itself
// (`readCounts`, /api/chat/thread-counts): the browser draws the page's rows at their full height
// at once, instead of waiting for its own counts read before it measures where the list lands.
// CHAT_ROOM_SWITCH_ONE_REQUEST=off turns it off (no code change; on Vercel a changed variable
// reaches the functions with the next deploy, so: set it and redeploy): the answer is then the landing spot alone, and the
// browser asks for the page itself, as it did before.
import { NextRequest } from "next/server";
import type { ChatAuthResult } from "@/lib/chatAuth";
import { readCounts } from "@/lib/chatReads/counts";
import { readHistory } from "@/lib/chatReads/history";
import { REPLY_COUNT_BATCH_SIZE, replyCountIds } from "@/lib/chatReplyCounts";
import type { RoomOpening } from "@/lib/chatRoomOpening";
import type { ChatRoom } from "@/lib/publicChat";

/** On unless the environment says "off" (the kill switch). */
export const roomSwitchOneRequest = () => process.env.CHAT_ROOM_SWITCH_ONE_REQUEST !== "off";

export type RoomOpeningWithPage = RoomOpening & {
  /** This server answers a room switch in one request. */
  combined: true;
  /** The answer of /api/chat/history?around=<messageId>, when there is a landing message. */
  page?: unknown;
  /** That read's status when it did not succeed (the landing message was deleted meanwhile, ...). */
  pageError?: number;
  /** The answer of /api/chat/thread-counts for the page's messages; left out when that read fails. */
  replies?: unknown;
};

/** The history query the browser sends after a landing spot: the room, the messages it holds, the spot. */
export function openingPageQuery(room: ChatRoom, messageId: string, params: URLSearchParams) {
  const query = new URLSearchParams({ room });
  for (const name of ["known", "ids"]) {
    const value = params.get(name);
    if (value !== null) query.set(name, value);
  }
  query.set("around", messageId);
  return query;
}

/** The landing spot together with the page of messages around it. `params`: the request's query. */
export async function openingWithPage(
  opening: RoomOpening,
  room: ChatRoom,
  params: URLSearchParams,
  auth: ChatAuthResult,
): Promise<RoomOpeningWithPage> {
  if (!opening.messageId) return { ...opening, combined: true };
  try {
    const response = await readHistory(
      new NextRequest(
        `https://chat.internal/api/chat/history?${openingPageQuery(room, opening.messageId, params)}`,
      ),
      auth,
    );
    if (!response.ok) return { ...opening, combined: true, pageError: response.status };
    const page = await response.json();
    const replies = await pageReplies(room, page, auth);
    return { ...opening, combined: true, page, ...(replies === undefined ? {} : { replies }) };
  } catch {
    return { ...opening, combined: true, pageError: 503 };
  }
}

/** The counts queries the browser sends for a page of messages: the room and their ids, in its order and batches. */
export function pageRepliesQueries(room: ChatRoom, ids: string[]) {
  const all = replyCountIds(ids.join(","));
  const queries: URLSearchParams[] = [];
  for (let at = 0; at < all.length; at += REPLY_COUNT_BATCH_SIZE)
    queries.push(new URLSearchParams({ room, ids: all.slice(at, at + REPLY_COUNT_BATCH_SIZE).join(",") }));
  return queries;
}

/** Reply counts for the page's messages; undefined when they can not all be read (the browser reads them itself). */
async function pageReplies(room: ChatRoom, page: unknown, auth: ChatAuthResult): Promise<unknown> {
  try {
    const messages = (page as { messages?: { id?: unknown }[] } | null)?.messages;
    if (!Array.isArray(messages)) return undefined;
    const ids = messages.map((message) => message.id).filter((id): id is string => typeof id === "string");
    if (!ids.length) return undefined;
    const answers = await Promise.all(
      pageRepliesQueries(room, ids).map(async (query) => {
        const response = await readCounts(
          new NextRequest(`https://chat.internal/api/chat/thread-counts?${query}`),
          auth,
        );
        return response.ok ? ((await response.json()) as { counts?: object; threads?: object }) : null;
      }),
    );
    if (answers.some((answer) => !answer?.counts)) return undefined;
    const threads = Object.assign({}, ...answers.map((answer) => answer!.threads ?? {}));
    return {
      counts: Object.assign({}, ...answers.map((answer) => answer!.counts)),
      ...(Object.keys(threads).length ? { threads } : {}),
    };
  } catch {
    return undefined;
  }
}
