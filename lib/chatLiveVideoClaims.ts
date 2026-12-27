// One live video connection per room for the whole page.
//
// Card stacks let the same "live video" card be on two panes at once. Each card used to make its own
// connection to the room's video, which went wrong three ways: two cards opening together were
// given the same seat, so one threw the other out; two cards took both of the member's seats, so
// their phone or the room's own stage tab pushed one off; and every extra connection is watched
// minutes that are paid for. So the cards showing one room's video take turns: the first one plays
// it, and any other shows a short note until the first has gone, when the next takes over. A page
// never holds more than one video-card connection to a room, whatever is on its panes.

type Claim = { changed: () => void };
const queues = new Map<string, Claim[]>();

/**
 * Asks to play `room`'s live video on this page. `changed` is called whenever the answer to
 * `plays()` may be different. The first card to ask plays; the rest wait their turn, in order.
 */
export function claimLiveVideo(room: string, changed: () => void): { plays: () => boolean; release: () => void } {
  const mine: Claim = { changed };
  const queue = queues.get(room) ?? [];
  queues.set(room, queue);
  queue.push(mine);
  return {
    plays: () => queues.get(room)?.[0] === mine,
    release: () => {
      const now = queues.get(room);
      const at = now ? now.indexOf(mine) : -1;
      if (!now || at < 0) return;
      now.splice(at, 1);
      if (!now.length) queues.delete(room);
      // Only the one at the front plays, so only a change at the front matters to anyone.
      else if (at === 0) now[0].changed();
    },
  };
}

/** For tests: how many cards on this page are asking for `room`'s live video. */
export const liveVideoClaims = (room: string) => queues.get(room)?.length ?? 0;
