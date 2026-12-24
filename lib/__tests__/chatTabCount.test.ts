import { describe, expect, it } from "vitest";
import type { ChatActivity } from "@/lib/chatActivity";
import { publishGoLiveShowing, readGoLiveShowing, subscribeGoLiveShowing } from "@/lib/chatGoLiveAlerts";
import { dottedSvgIcon, isPersonalTag, stripTabCount, tabCountPrefix, tabWaitingCount, tagListIsBehind, unseenPersonalTags, withTabCount } from "@/lib/chatTabCount";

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
    expect(withTabCount("BOOKER · LB", 3)).toBe("(3) BOOKER · LB");
    expect(withTabCount("Booker Chat", 1)).toBe("(1) Booker Chat");
    expect(withTabCount("Booker Chat", 250)).toBe("(99+) Booker Chat");
  });
  it("updates a count that is already there", () => {
    expect(withTabCount("(3) BOOKER · LB", 4)).toBe("(4) BOOKER · LB");
    expect(withTabCount("(99+) BOOKER · LB", 7)).toBe("(7) BOOKER · LB");
    expect(withTabCount("(7) BOOKER · LB", 100)).toBe("(99+) BOOKER · LB");
  });
  it("removes it at zero", () => {
    expect(withTabCount("(3) BOOKER · LB", 0)).toBe("BOOKER · LB");
    expect(withTabCount("BOOKER · LB", 0)).toBe("BOOKER · LB");
    expect(stripTabCount("(99+) BOOKER · LB")).toBe("BOOKER · LB");
  });
  it("is the same however often it is applied, and heals a doubled count", () => {
    const once = withTabCount("BOOKER · LB", 2);
    expect(withTabCount(once, 2)).toBe(once);
    expect(withTabCount(withTabCount(once, 2), 2)).toBe("(2) BOOKER · LB");
    expect(withTabCount("(2) (2) BOOKER · LB", 2)).toBe("(2) BOOKER · LB");
    expect(stripTabCount("(2) (5) BOOKER · LB")).toBe("BOOKER · LB");
  });
  it("survives the page changing its title", () => {
    let title = withTabCount("BOOKER · LB", 2);
    // The page names the next room, without a count; the owner puts the count back.
    title = "BOOKER · Social";
    title = withTabCount(title, 2);
    expect(title).toBe("(2) BOOKER · Social");
    // A page that compares its own title must see it without the count.
    expect(stripTabCount(title)).toBe("BOOKER · Social");
  });
  it("leaves alone brackets that are not a count", () => {
    expect(stripTabCount("(beta) BOOKER")).toBe("(beta) BOOKER");
    expect(stripTabCount("BOOKER (3) LB")).toBe("BOOKER (3) LB");
    expect(withTabCount("(beta) BOOKER", 1)).toBe("(1) (beta) BOOKER");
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
