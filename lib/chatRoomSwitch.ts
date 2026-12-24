// Room switch in one request. Opening a room at an unread message used to take two requests in a
// row: where to land (/api/chat/opening), then the page of messages around that spot
// (/api/chat/history?around=). `/api/chat/opening?room=<room>&page=1` answers both.
//
// The page is read by the history reader itself (`readHistory`), with the same sign-in and the
// same query the browser would have sent next, so it is the same answer by construction.
// CHAT_ROOM_SWITCH_ONE_REQUEST=off turns it off: the answer is then the landing spot alone, and
// the browser asks for the page itself, as it did before.
import { NextRequest } from "next/server";
import type { ChatAuthResult } from "@/lib/chatAuth";
import { readHistory } from "@/lib/chatReads/history";
import type { RoomOpening } from "@/lib/chatRoomOpening";
import type { ChatRoom } from "@/lib/publicChat";

/** On unless the environment says "off" (the kill switch). */
export const roomSwitchOneRequest = () => process.env.CHAT_ROOM_SWITCH_ONE_REQUEST !== "off";

export type RoomOpeningWithPage = RoomOpening & {
  /** This server answers a room switch in one request (the browser may start it early). */
  combined: true;
  /** The answer of /api/chat/history?around=<messageId>, when there is a landing message. */
  page?: unknown;
  /** That read's status when it did not succeed (the landing message was deleted meanwhile, ...). */
  pageError?: number;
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
    return { ...opening, combined: true, page: await response.json() };
  } catch {
    return { ...opening, combined: true, pageError: 503 };
  }
}
