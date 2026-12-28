import { describe, expect, it } from "vitest";
import type { ChatActivity } from "@/lib/chatActivity";
import { goLiveAlerts, goLiveViewingRooms, publishGoLiveShowing, readGoLiveShowing, subscribeGoLiveShowing } from "@/lib/chatGoLiveAlerts";
import { HIDDEN_BELL, HiddenBellTimer, hiddenBellBackoff, hiddenBellConfig, hiddenBellDelay, type HiddenBellResult } from "@/lib/chatHiddenBell";
import { TabTitleOwner, dottedSvgIcon, hiddenUnreadDms, isPersonalTag, tabCountPrefix, tabWaitingCount, tagListIsBehind, tagsSinceList, unseenPersonalTags } from "@/lib/chatTabCount";

type Mention = ChatActivity["mentions"][number];
let serial = 0;
const mention = (over: Partial<Mention> = {}): Mention => {
  serial += 1;
  return { id: `n${serial}`, seq: serial, messageId: `m${serial}`, room: "main", author: "Bob", preview: "@Alice look at this", createdAt: "2026-12-24T12:00:00Z", category: "mention", read: false, ...over };
};
const LIVE = "🔴 LB is live now. Watch live: https://chat.robbooker.com/chat?room=main&stage=1";

describe("#669 the tab's count", () => {
  it("adds unread DMs, Go Live alerts on screen and unread personal tags", () => {
    expect(tabWaitingCount({ unreadDms: 0, goLiveAlerts: 0, personalTags: 0 })).toBe(0);
    expect(tabWaitingCount({ unreadDms: 2, goLiveAlerts: 0, personalTags: 0 })).toBe(2);
    expect(tabWaitingCount({ unreadDms: 0, goLiveAlerts: 1, personalTags: 0 })).toBe(1);
    expect(tabWaitingCount({ unreadDms: 0, goLiveAlerts: 0, personalTags: 3 })).toBe(3);
    expect(tabWaitingCount({ unreadDms: 2, goLiveAlerts: 1, personalTags: 3 })).toBe(6);
  });
  it("counts nothing for a number that is not a positive number", () => {
    expect(tabWaitingCount({ unreadDms: -4, goLiveAlerts: Number.NaN, personalTags: Infinity })).toBe(0);
    expect(tabWaitingCount({ unreadDms: 1.9, goLiveAlerts: 0, personalTags: 0 })).toBe(1);
  });

  it("a personal tag: a mention entry, not a reply, not the live notice, not an announcement for everyone", () => {
    expect(isPersonalTag(mention(), "Alice")).toBe(true);
    expect(isPersonalTag(mention({ category: undefined }), "Alice")).toBe(true);
    expect(isPersonalTag(mention({ category: "reply" }), "Alice")).toBe(false);
    expect(isPersonalTag(mention({ author: "Rob Booker Bot", preview: LIVE }), "Alice")).toBe(false);
    expect(isPersonalTag(mention({ author: "Longboard Bot", preview: LIVE }), "Alice")).toBe(false);
    // An announcement room writes a bell entry for everyone: a tag only when it names the member.
    expect(isPersonalTag(mention({ room: "lb-announcements", preview: "Webinar at 3pm today" }), "Alice")).toBe(false);
    expect(isPersonalTag(mention({ room: "lb-announcements", preview: "@everyone webinar at 3pm" }), "Alice")).toBe(false);
    expect(isPersonalTag(mention({ room: "lb-recordings", preview: "@here the recording is up" }), "Alice")).toBe(false);
    expect(isPersonalTag(mention({ room: "lb-announcements", preview: "Thanks @Alice for the chart" }), "Alice")).toBe(true);
    expect(isPersonalTag(mention({ room: "lb-announcements", preview: "Thanks @Alicette" }), "Alice")).toBe(false);
    expect(isPersonalTag(mention({ room: "lb-announcements", preview: "Thanks @Alice" }), undefined)).toBe(false);
  });

  it("counts unread personal tags, one per post", () => {
    const mentions = [
      mention({ messageId: "post-1" }),
      mention({ messageId: "post-1" }),
      mention({ messageId: "post-2", room: "social" }),
      mention({ messageId: "post-3", read: true }),
      mention({ messageId: "post-4", category: "reply" }),
      mention({ messageId: "post-5", author: "Rob Booker Bot", preview: LIVE }),
      mention({ messageId: "post-6", room: "ss-announcements", preview: "@everyone new video" }),
    ];
    expect(unseenPersonalTags({ mentions, roomCounts: { main: 4, social: 1, "ss-announcements": 1 } }, "Alice")).toBe(2);
    expect(unseenPersonalTags({ mentions: [], roomCounts: {} }, "Alice")).toBe(0);
  });
  it("ordinary unread room messages never count: only bell entries do", () => {
    const activity = { mentions: [], roomCounts: {}, roomMessageCounts: { main: 12, social: 3 } };
    expect(unseenPersonalTags(activity, "Alice")).toBe(0);
  });
  it("a room never counts more tags than it has unread alerts, so reading lowers it before the list is fresh", () => {
    const mentions = [mention({ messageId: "a" }), mention({ messageId: "b" }), mention({ messageId: "c", room: "social" })];
    expect(unseenPersonalTags({ mentions, roomCounts: { main: 2, social: 1 } }, "Alice")).toBe(3);
    expect(unseenPersonalTags({ mentions, roomCounts: { main: 1, social: 1 } }, "Alice")).toBe(2);
    expect(unseenPersonalTags({ mentions, roomCounts: { social: 1 } }, "Alice")).toBe(1);
    expect(unseenPersonalTags({ mentions, roomCounts: {} }, "Alice")).toBe(0);
  });

  it("the prefix: nothing at zero, the number, and 99+ past 99", () => {
    expect(tabCountPrefix(0)).toBe("");
    expect(tabCountPrefix(-2)).toBe("");
    expect(tabCountPrefix(1)).toBe("(1) ");
    expect(tabCountPrefix(99)).toBe("(99) ");
    expect(tabCountPrefix(100)).toBe("(99+) ");
    expect(tabCountPrefix(4321)).toBe("(99+) ");
  });
});

describe("#669 the tab's title", () => {
  it("adds the count", () => {
    expect(new TabTitleOwner().next("BOOKER · LB", 3)).toBe("(3) BOOKER · LB");
    expect(new TabTitleOwner().next("Booker Chat", 1)).toBe("(1) Booker Chat");
    expect(new TabTitleOwner().next("Booker Chat", 250)).toBe("(99+) Booker Chat");
  });
  it("updates a count that is already there, and removes it at zero", () => {
    const owner = new TabTitleOwner();
    let title = owner.next("BOOKER · LB", 3);
    title = owner.next(title, 4);
    expect(title).toBe("(4) BOOKER · LB");
    title = owner.next(title, 100);
    expect(title).toBe("(99+) BOOKER · LB");
    title = owner.next(title, 7);
    expect(title).toBe("(7) BOOKER · LB");
    title = owner.next(title, 0);
    expect(title).toBe("BOOKER · LB");
    expect(owner.next("BOOKER · LB", 0)).toBe("BOOKER · LB");
  });
  it("is the same however often it is applied: never two counts", () => {
    const owner = new TabTitleOwner();
    let title = owner.next("BOOKER · LB", 2);
    for (let i = 0; i < 5; i++) title = owner.next(title, 2);
    expect(title).toBe("(2) BOOKER · LB");
    expect(owner.base(title)).toBe("BOOKER · LB");
  });
  it("survives the page changing its title", () => {
    const owner = new TabTitleOwner();
    let title = owner.next("BOOKER · LB", 2);
    // The page names the next room, without a count; the owner puts the count back.
    title = "BOOKER · Social";
    expect(owner.base(title)).toBe("BOOKER · Social");
    title = owner.next(title, 2);
    expect(title).toBe("(2) BOOKER · Social");
    // A page that compares its own title sees it without the count.
    expect(owner.base(title)).toBe("BOOKER · Social");
  });
  it("lets go cleanly: the page's own title is put back", () => {
    const owner = new TabTitleOwner();
    const title = owner.next("BOOKER · LB", 5);
    expect(owner.release(title)).toBe("BOOKER · LB");
    expect(owner.base("(5) BOOKER · LB")).toBe("(5) BOOKER · LB");
    expect(owner.release("BOOKER · Social")).toBe("BOOKER · Social");
  });
  it("a page title that itself starts with a count is kept whole", () => {
    const owner = new TabTitleOwner();
    expect(owner.next("(12) Angry Men", 0)).toBe("(12) Angry Men");
    expect(owner.base("(12) Angry Men")).toBe("(12) Angry Men");
    const title = owner.next("(12) Angry Men", 3);
    expect(title).toBe("(3) (12) Angry Men");
    expect(owner.base(title)).toBe("(12) Angry Men");
    expect(owner.next(title, 0)).toBe("(12) Angry Men");
  });
  it("a page that keeps setting such a title and the owner never take turns rewriting it", () => {
    for (const count of [0, 1, 12, 150]) {
      const owner = new TabTitleOwner();
      const pageTitle = "(12) Angry Men";
      let title = "BOOKER · LB", writes = 0;
      // Each side runs when the title changes, as the two MutationObservers do: the page (Booker
      // Tube's rule) sets its title unless the page's own title is already it; the owner adds the count.
      for (let turn = 0; turn < 50; turn++) {
        const before = title;
        if (owner.base(title) !== pageTitle) title = pageTitle;
        const wanted = owner.next(title, count);
        if (title !== wanted) title = wanted;
        if (title === before) break;
        writes += 1;
      }
      expect(writes, `count ${count}`).toBeLessThanOrEqual(1);
      expect(owner.base(title)).toBe(pageTitle);
      expect(title).toBe(tabCountPrefix(count) + pageTitle);
    }
  });
});

describe("#669 the bell's list and the icon", () => {
  it("asks for a fresh list only when a numbers-only read is ahead of it in a room that can hold a tag", () => {
    expect(tagListIsBehind({ roomThrough: { main: 9 } }, { main: 5 })).toBe(false);
    expect(tagListIsBehind({ lists: false, roomThrough: { main: 9 } }, { main: 5 })).toBe(true);
    expect(tagListIsBehind({ lists: false, roomThrough: { main: 5 } }, { main: 5 })).toBe(false);
    expect(tagListIsBehind({ lists: false, roomThrough: { social: 2 } }, {})).toBe(true);
    expect(tagListIsBehind({ lists: false, roomThrough: { "lb-announcements": 20 } }, { main: 5 })).toBe(false);
    expect(tagListIsBehind({ lists: false, roomThrough: {} }, { main: 5 })).toBe(false);
  });
  it("the dotted icon carries the original picture and a red dot", () => {
    const icon = dottedSvgIcon('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32"/></svg>');
    expect(icon.startsWith("data:image/svg+xml,")).toBe(true);
    const svg = decodeURIComponent(icon.slice("data:image/svg+xml,".length));
    expect(svg).toContain("<circle");
    expect(svg).toContain('fill="#d92d20"');
    expect(decodeURIComponent(svg.match(/href="data:image\/svg\+xml,([^"]+)"/)![1])).toContain('<rect width="32" height="32"/>');
  });
  it("Go Live alerts showing: what the drawer says, none when it goes away", () => {
    const a = Symbol("a"), b = Symbol("b");
    let told = 0;
    const stop = subscribeGoLiveShowing(() => { told += 1; });
    expect(readGoLiveShowing()).toBe(0);
    publishGoLiveShowing(a, 2);
    expect(readGoLiveShowing()).toBe(2);
    // A second drawer on the page shows the same alerts: not added twice.
    publishGoLiveShowing(b, 2);
    expect(readGoLiveShowing()).toBe(2);
    publishGoLiveShowing(a, 1);
    publishGoLiveShowing(b, 1);
    expect(readGoLiveShowing()).toBe(1);
    publishGoLiveShowing(a, null);
    publishGoLiveShowing(b, null);
    expect(readGoLiveShowing()).toBe(0);
    expect(told).toBe(3);
    stop();
  });
});

describe("#669 a hidden tab", () => {
  it("counts a room alert that came since the list, never an announcement or the live notice", () => {
    const listed = mention({ messageId: "listed-post" });
    const base = { mentions: [listed], live: [] };
    expect(tagsSinceList({ ...base, roomCounts: { main: 1 } }, { main: 1 })).toBe(0);
    expect(tagsSinceList({ ...base, roomCounts: { main: 2 } }, { main: 1 })).toBe(1);
    expect(tagsSinceList({ ...base, roomCounts: { main: 2, social: 2 } }, { main: 1 })).toBe(3);
    // The member read something elsewhere: never below zero.
    expect(tagsSinceList({ ...base, roomCounts: { main: 0 } }, { main: 1 })).toBe(0);
    // Announcement, recording and news rooms write entries for everyone: never counted.
    expect(tagsSinceList({ ...base, roomCounts: { "lb-announcements": 5, "lb-recordings": 2, "short-selling-news": 3, "options-alerts": 1, "sol-alerts": 1, "whats-new": 1 } }, {})).toBe(0);
    // A webinar that opened since the list wrote a "live now" entry in its room: taken off.
    const id = "30000000-0000-4000-8000-000000000003";
    expect(tagsSinceList({ mentions: [listed], live: [{ id, room: "main" }], roomCounts: { main: 2 } }, { main: 1 })).toBe(0);
    expect(tagsSinceList({ mentions: [listed], live: [{ id, room: "main" }], roomCounts: { main: 3 } }, { main: 1 })).toBe(1);
    // A webinar whose notice the list already has was in the count the list was read with.
    expect(tagsSinceList({ mentions: [listed, mention({ messageId: id, author: "Rob Booker Bot" })], live: [{ id, room: "main" }], roomCounts: { main: 3 } }, { main: 2 })).toBe(1);
    expect(tagsSinceList({ mentions: [], roomCounts: {} }, {})).toBe(0);
  });

  it("waits 55 to 75 seconds, and 4.5 to 5.5 minutes once hidden for 30 minutes", () => {
    expect(hiddenBellDelay(0, 0)).toBe(55_000);
    expect(hiddenBellDelay(0, 1)).toBe(75_000);
    expect(hiddenBellDelay(0, 0.5)).toBe(65_000);
    expect(hiddenBellDelay(30 * 60_000 - 1, 0)).toBe(55_000);
    expect(hiddenBellDelay(30 * 60_000, 0)).toBe(270_000);
    expect(hiddenBellDelay(30 * 60_000, 1)).toBe(330_000);
    expect(hiddenBellDelay(8 * 3_600_000, 0.5)).toBe(300_000);
    for (let i = 0; i <= 20; i++) {
      const early = hiddenBellDelay(0, i / 20), late = hiddenBellDelay(HIDDEN_BELL.slowAfterMs, i / 20);
      expect(early).toBeGreaterThanOrEqual(55_000);
      expect(early).toBeLessThanOrEqual(75_000);
      expect(late).toBeGreaterThanOrEqual(270_000);
      expect(late).toBeLessThanOrEqual(330_000);
    }
    // A random number out of range cannot push the wait out of its bounds.
    expect(hiddenBellDelay(0, -3)).toBe(55_000);
    expect(hiddenBellDelay(0, 9)).toBe(75_000);
    expect(hiddenBellDelay(0, Number.NaN)).toBe(55_000);
  });
  it("a pinned wait can only shorten it: 5 seconds at least, shorter only on the browser tests' harness", () => {
    expect(hiddenBellConfig(null)).toBe(HIDDEN_BELL);
    expect(hiddenBellConfig("")).toBe(HIDDEN_BELL);
    expect(hiddenBellConfig("90000")).toBe(HIDDEN_BELL);
    expect(hiddenBellConfig("90000", true)).toBe(HIDDEN_BELL);
    // Not on the harness (a production build never is): nothing under 5 seconds.
    expect(hiddenBellConfig("1500")).toBe(HIDDEN_BELL);
    expect(hiddenBellConfig("4999")).toBe(HIDDEN_BELL);
    expect(hiddenBellDelay(0, 0.7, hiddenBellConfig("5000"))).toBe(5000);
    // On the harness: down to half a second.
    expect(hiddenBellConfig("100", true)).toBe(HIDDEN_BELL);
    expect(hiddenBellDelay(0, 0.7, hiddenBellConfig("1500", true))).toBe(1500);
    expect(hiddenBellConfig("1500", true).backoffMaxMs).toBe(300_000);
    expect(HIDDEN_BELL).toEqual({ early: [55_000, 75_000], late: [270_000, 330_000], slowAfterMs: 1_800_000, backoffMaxMs: 300_000, readTimeoutMs: 20_000 });
  });
  it("after failed reads the wait doubles, to 5 minutes at most", () => {
    expect(hiddenBellBackoff(65_000, 0)).toBe(65_000);
    expect(hiddenBellBackoff(65_000, 1)).toBe(130_000);
    expect(hiddenBellBackoff(65_000, 2)).toBe(260_000);
    expect(hiddenBellBackoff(65_000, 3)).toBe(300_000);
    expect(hiddenBellBackoff(65_000, 40)).toBe(300_000);
    // Already slower than that (hidden over 30 minutes): never made faster.
    expect(hiddenBellBackoff(320_000, 2)).toBe(320_000);
  });

  const world = () => {
    const state = { hidden: false, online: true, now: 0, random: 0.5, reads: 0, hold: null as null | (() => void), result: "ok" as HiddenBellResult | "throw" | "hang" };
    let timers: Array<{ id: number; at: number; run: () => void }> = [], next = 1;
    const timer = new HiddenBellTimer(
      {
        hidden: () => state.hidden,
        online: () => state.online,
        now: () => state.now,
        random: () => state.random,
        setTimer: (run, ms) => { timers.push({ id: next, at: state.now + ms, run }); return next++; },
        clearTimer: (id) => { timers = timers.filter((t) => t.id !== id); },
      },
      () => { state.reads += 1; if (state.result === "throw") return Promise.reject(new Error("down")); if (state.result === "hang") return new Promise<void>(() => {}); if (state.result !== "ok") return Promise.resolve(state.result); return state.hold ? new Promise<void>((done) => { const release = state.hold!; state.hold = () => { release(); done(); }; }) : Promise.resolve(); },
    );
    // Moves the clock on, running each timer as it comes due, and lets each read settle.
    const pass = async (ms: number) => {
      const end = state.now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((t) => t !== due);
        state.now = due.at;
        due.run();
        for (let i = 0; i < 30; i++) await Promise.resolve();
      }
      state.now = end;
    };
    return { state, timer, pass, waiting: () => timers.length, nextAt: () => timers[0]?.at };
  };

  it("reads nothing while the tab is shown, then about once a minute while hidden", async () => {
    const w = world();
    w.timer.sync();
    await w.pass(10 * 60_000);
    expect(w.state.reads).toBe(0);
    w.state.hidden = true;
    w.timer.sync();
    await w.pass(64_999);
    expect(w.state.reads).toBe(0);
    await w.pass(1);
    expect(w.state.reads).toBe(1);
    await w.pass(10 * 65_000);
    expect(w.state.reads).toBe(11);
    // Told twice about the same state: still one timer.
    w.timer.sync();
    w.timer.sync();
    expect(w.waiting()).toBe(1);
  });
  it("slows to about once every 5 minutes after 30 minutes hidden", async () => {
    const w = world();
    w.state.hidden = true;
    w.timer.sync();
    await w.pass(30 * 60_000);
    const early = w.state.reads;
    expect(early).toBe(27);
    await w.pass(60 * 60_000);
    // The wait already running ends first, then one read every 5 minutes.
    expect(w.state.reads - early).toBe(12);
  });
  it("stops when the tab is shown, and starts the count of hidden time again next time", async () => {
    const w = world();
    w.state.hidden = true;
    w.timer.sync();
    await w.pass(40 * 60_000);
    const before = w.state.reads;
    w.state.hidden = false;
    w.timer.sync();
    expect(w.waiting()).toBe(0);
    await w.pass(60 * 60_000);
    expect(w.state.reads).toBe(before);
    w.state.hidden = true;
    w.timer.sync();
    expect(w.nextAt()).toBe(w.state.now + 65_000);
  });
  it("stops while offline and carries on when the connection is back", async () => {
    const w = world();
    w.state.hidden = true;
    w.timer.sync();
    await w.pass(65_000);
    expect(w.state.reads).toBe(1);
    w.state.online = false;
    w.timer.sync();
    expect(w.waiting()).toBe(0);
    await w.pass(20 * 60_000);
    expect(w.state.reads).toBe(1);
    w.state.online = true;
    w.timer.sync();
    await w.pass(65_000);
    expect(w.state.reads).toBe(2);
    // Offline without anyone saying so: the turn is skipped, nothing is read.
    w.state.online = false;
    await w.pass(10 * 60_000);
    expect(w.state.reads).toBe(2);
    expect(w.waiting()).toBe(0);
  });
  it("never has two reads out at once, and stop() ends it", async () => {
    const w = world();
    w.state.hidden = true;
    w.state.hold = () => {};
    w.timer.sync();
    await w.pass(65_000);
    expect(w.state.reads).toBe(1);
    // Still out (it has 20 seconds to answer): nothing else is read or scheduled meanwhile.
    w.timer.sync();
    await w.pass(15_000);
    expect(w.state.reads).toBe(1);
    expect(w.waiting()).toBe(1);
    w.state.hold!();
    for (let i = 0; i < 30; i++) await Promise.resolve();
    w.state.hold = null;
    await w.pass(65_000);
    expect(w.state.reads).toBe(2);
    w.timer.stop();
    await w.pass(10 * 60_000);
    expect(w.state.reads).toBe(2);
  });
  it("backs off after failures (doubling to 5 minutes) and returns to the usual pace after a good read", async () => {
    const w = world();
    w.state.hidden = true;
    w.state.result = "failed";
    w.timer.sync();
    await w.pass(65_000);
    expect(w.state.reads).toBe(1);
    expect(w.nextAt()).toBe(w.state.now + 130_000);
    await w.pass(130_000);
    expect(w.nextAt()).toBe(w.state.now + 260_000);
    await w.pass(260_000);
    expect(w.nextAt()).toBe(w.state.now + 300_000);
    // A read that throws counts the same.
    w.state.result = "throw";
    await w.pass(300_000);
    expect(w.state.reads).toBe(4);
    expect(w.nextAt()).toBe(w.state.now + 300_000);
    w.state.result = "ok";
    await w.pass(300_000);
    expect(w.state.reads).toBe(5);
    expect(w.nextAt()).toBe(w.state.now + 65_000);
  });
  it("stops after a 401 until the tab is shown again", async () => {
    const w = world();
    w.state.hidden = true;
    w.state.result = "stop";
    w.timer.sync();
    await w.pass(65_000);
    expect(w.state.reads).toBe(1);
    expect(w.waiting()).toBe(0);
    // Nothing restarts it while hidden: not time, not the connection coming back.
    w.timer.sync();
    w.state.online = false;
    w.timer.sync();
    w.state.online = true;
    w.timer.sync();
    await w.pass(6 * 3_600_000);
    expect(w.state.reads).toBe(1);
    // Shown, then hidden again: it starts afresh.
    w.state.hidden = false;
    w.timer.sync();
    w.state.hidden = true;
    w.state.result = "ok";
    w.timer.sync();
    await w.pass(65_000);
    expect(w.state.reads).toBe(2);
  });
  it("a read that never answers is given up after 20 seconds and the chain goes on", async () => {
    const w = world();
    w.state.hidden = true;
    w.state.result = "hang";
    w.timer.sync();
    await w.pass(65_000);
    expect(w.state.reads).toBe(1);
    await w.pass(19_999);
    expect(w.state.reads).toBe(1);
    // Given up: counted as a failure, so the next one comes after twice the usual wait.
    await w.pass(1);
    expect(w.nextAt()).toBe(w.state.now + 130_000);
    w.state.result = "ok";
    await w.pass(130_000);
    expect(w.state.reads).toBe(2);
    expect(w.nextAt()).toBe(w.state.now + 65_000);
  });

  it("unread DMs never show more than the Unread DMs button would", () => {
    expect(hiddenUnreadDms(3, null)).toBe(3);
    expect(hiddenUnreadDms(3, { button: 2, bell: 2 })).toBe(3);
    // The bell counted 2 in a conversation the button leaves out: taken off while hidden.
    expect(hiddenUnreadDms(2, { button: 0, bell: 2 })).toBe(0);
    expect(hiddenUnreadDms(3, { button: 0, bell: 2 })).toBe(1);
    expect(hiddenUnreadDms(1, { button: 0, bell: 2 })).toBe(0);
    // The button ahead of the bell (it also counts what the bell has not read yet): nothing added.
    expect(hiddenUnreadDms(1, { button: 3, bell: 1 })).toBe(1);
  });

  it("a hidden tab on the live room: the webinar gets its alert and nothing is remembered as seen", () => {
    const id = "30000000-0000-4000-8000-000000000002";
    const live = [{ id, room: "club" as const }];
    const context = { enabled: true, allowedRooms: ["club", "social"], dismissed: [] as string[] };
    // Shown, with the Stock Club on screen: seen, no alert (the #668 rule).
    const shown = goLiveAlerts(live, { ...context, viewingRooms: goLiveViewingRooms(["club"], false) });
    expect(shown.alerts).toEqual([]);
    expect(shown.seen).toEqual([id]);
    // The same tab hidden: nobody is looking, so it is an alert (one on the tab's count) and no
    // dismissal is written, for this tab or any other.
    expect(goLiveViewingRooms(["club", "social"], true)).toEqual([]);
    const hidden = goLiveAlerts(live, { ...context, viewingRooms: goLiveViewingRooms(["club"], true) });
    expect(hidden.alerts.map((alert) => alert.room)).toEqual(["club"]);
    expect(hidden.seen).toEqual([]);
    // One the member closed stays closed, hidden or not.
    expect(goLiveAlerts(live, { ...context, dismissed: [id], viewingRooms: goLiveViewingRooms(["club"], true) }).alerts).toEqual([]);
    expect(goLiveViewingRooms(["social", "club", "club"], false)).toEqual(["club", "social"]);
  });
});
