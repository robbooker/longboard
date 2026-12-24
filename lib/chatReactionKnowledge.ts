// Speed: which messages' reactions this window already knows, so a row need not ask the server.
//
// Before this, every message row read its reactions each time it came on screen: a message that
// had just arrived live (it cannot have reactions yet) and a row scrolled away and back alike.
// Reactions reads were the second-busiest chat route.
//
// A known answer is only ever relied on while the room's numbered event stream is in step with
// reactions numbered (docs/chat-event-stream.md, step 3): then every reaction change reaches this
// window as a signal naming its message, live or through a catch-up. The rules, each one erring
// toward reading again:
//   - A signal for a message forgets what is known about it, on screen or not, and spoils any read
//     of it still on its way (that read may have been answered before the change).
//   - A new message is taken as "no reactions" only when it arrives live and in step, and no
//     reaction signal for it has been heard (a reaction can overtake its message: the sender
//     reacts while the message is still being published). The row's first read is then skipped;
//     the signal brings every later reaction.
//   - Whenever a signal may have been missed, everything known is forgotten: the tab was hidden or
//     offline (live events are not applied then), the stream left step or changed in any way (a
//     new "era"), a full reload of the reactions on screen ran (reconnect, catch-up too long,
//     the five-minute confirm), or a signal came that names no message.
// Direct messages and page links are never known this way: their reactions are not pushed live.

/** A row that has just come on screen is read after this long (rows arriving together share a read). */
export const REACTION_READ_DELAY_MS = 50;
/**
 * A read that every window showing the message makes at the same moment (someone reacted, or a
 * new message arrived in a window whose stream is not in step) waits a random extra time up to
 * this long, so a busy room's windows do not all ask in the same instant. Signals that arrive
 * while one such read waits join it.
 */
export const REACTION_READ_SPREAD_MS = 700;
/** How long a reaction signal is remembered against a message that has not arrived yet. */
export const REACTION_SIGNAL_MEMORY_MS = 15 * 60 * 1000;
/** A live "new message" older than this by its own timestamp is read like any other row. */
export const REACTION_NEW_MESSAGE_MAX_AGE_MS = 2 * 60 * 1000;
/** How long a message counts as "just arrived" for spreading its first read. */
export const REACTION_ARRIVAL_MEMORY_MS = 10 * 1000;

export type ReactionRead = { keys: ReadonlySet<string>; spoiled: Set<string>; tick: number; era: number };

export class ReactionKnowledge {
  /** Moves on whenever everything known is forgotten; a read begun before that settles nothing. */
  private tick = 0;
  /** Message key -> the stream era in which its reactions were read (or taken as none). */
  private known = new Map<string, number>();
  /** Message key -> when a reaction signal for it was last heard. */
  private signalled = new Map<string, number>();
  /** Message key -> when it arrived as a new message. */
  private arrived = new Map<string, number>();
  private reads = new Set<ReactionRead>();
  constructor(private now: () => number = () => Date.now()) {}

  /** A signal may have been missed: nothing known is relied on, and no read under way settles anything. */
  forgetAll() {
    this.tick++;
    this.known.clear();
  }
  /** This message's reactions changed (a live or caught-up signal). */
  signal(key: string) {
    this.known.delete(key);
    for (const read of this.reads) if (read.keys.has(key)) read.spoiled.add(key);
    this.remember(this.signalled, key, REACTION_SIGNAL_MEMORY_MS);
  }
  /** A read of these messages is being sent. `era`: the stream's era now. */
  readStarted(keys: Iterable<string>, era: number): ReactionRead {
    const read: ReactionRead = { keys: new Set(keys), spoiled: new Set(), tick: this.tick, era };
    this.reads.add(read);
    return read;
  }
  /**
   * The read was answered and its answer put on screen for `keys` (the caller passes only messages
   * of rooms the stream covers now). Each becomes known unless a signal for it came meanwhile,
   * anything was forgotten meanwhile, or the stream's era moved.
   */
  readAnswered(read: ReactionRead, keys: Iterable<string>, era: number) {
    if (read.tick !== this.tick || read.era !== era) return;
    for (const key of keys) if (read.keys.has(key) && !read.spoiled.has(key)) this.known.set(key, era);
  }
  readEnded(read: ReactionRead) {
    this.reads.delete(read);
  }
  /**
   * A new message arrived. True when it may be taken as "no reactions" with no read: it came
   * live with its room's stream in step (`inStep`), it is recent by its own timestamp, and no
   * reaction signal for it has been heard. Otherwise it is only remembered as just arrived.
   */
  newMessage(key: string, era: number, inStep: boolean, createdAt: number) {
    this.remember(this.arrived, key, REACTION_ARRIVAL_MEMORY_MS);
    const age = this.now() - createdAt;
    if (!inStep || this.signalled.has(key) || this.known.has(key)) return false;
    if (!Number.isFinite(age) || age > REACTION_NEW_MESSAGE_MAX_AGE_MS) return false;
    this.known.set(key, era);
    return true;
  }
  /** Whether what is on screen for this message can stand with no read (see the rules above). */
  knows(key: string, era: number, covered: boolean) {
    return covered && this.known.get(key) === era;
  }
  /** Whether this message arrived as new a moment ago (its first read is one every window makes). */
  justArrived(key: string) {
    const at = this.arrived.get(key);
    return at !== undefined && this.now() - at <= REACTION_ARRIVAL_MEMORY_MS;
  }
  private remember(map: Map<string, number>, key: string, keepMs: number) {
    const now = this.now();
    map.delete(key); // re-inserted last, so the map stays oldest first
    map.set(key, now);
    if (map.size <= 256) return;
    for (const [old, at] of map) {
      if (now - at <= keepMs) break;
      map.delete(old);
    }
  }
}

/** How long a read waits: the usual short delay, plus a random spread for reads every window makes. */
export function reactionReadDelay(spread: boolean, random: () => number = Math.random) {
  return REACTION_READ_DELAY_MS + (spread ? Math.floor(random() * REACTION_READ_SPREAD_MS) : 0);
}
