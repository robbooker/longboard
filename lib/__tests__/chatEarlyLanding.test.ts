import { expect, it } from "vitest";
import { CHAT_EARLY_LANDING_SCRIPT, earlyOpening, tookEarlyScroll } from "../chatEarlyLanding";
import type { ChatBootstrap } from "../chatBootstrapTypes";

function place(id: string, hash = "", present = true) {
  let resize = () => {};
  class Observer {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() { resize = () => {}; }
  }
  const node = {
    dataset: { landing: id }, clientHeight: 400, scrollHeight: 1200, scrollTop: 0,
    contains: () => present,
    getBoundingClientRect: () => ({ top: 60 }),
  };
  const doc = {
    currentScript: { previousElementSibling: node },
    getElementById: (key: string) => key === "chat-message-m" ?
      { getBoundingClientRect: () => ({ top: 510 - node.scrollTop }) } : null,
  };
  new Function("document", "location", "ResizeObserver", CHAT_EARLY_LANDING_SCRIPT)(doc, { hash }, Observer);
  return { node, resize: () => resize(), take: () => tookEarlyScroll(node as unknown as HTMLElement) };
}

it("follows the bottom while the composer parses and releases it once", () => {
  const { node, resize, take } = place("newest");
  expect(node.dataset).toHaveProperty("placed");
  expect(node.scrollTop).toBe(1200);
  node.scrollHeight = 1300;
  resize();
  expect(node.scrollTop).toBe(1300);
  expect(take()).toBe(false);
  node.scrollTop = 100;
  resize();
  expect(node.scrollTop).toBe(100);
  expect(take()).toBe(false);
});

it("aligns relative to the log, then respects a reader's scroll", () => {
  const { node, resize, take } = place("m");
  expect(node.scrollTop).toBe(450);
  resize();
  expect(node.scrollTop).toBe(450);
  node.scrollTop = 180;
  resize();
  expect(node.scrollTop).toBe(180);
  expect(take()).toBe(true);
});

it("leaves missing rows, foreign rows and message links alone", () => {
  for (const { node } of [place("missing"), place("m", "", false), place("newest", "#chat-message-m")]) {
    expect(node.scrollTop).toBe(0);
    expect(node.dataset).not.toHaveProperty("placed");
  }
});

it("reuses a verified root sequence but leaves reply details to the route", () => {
  const bootstrap = { messages: [{ id: "m", unread_seq: 41 }] } as ChatBootstrap;
  expect(earlyOpening({ ...bootstrap, firstPaint: { unread: "m" } })).toEqual({
    messageId: "m", unreadMessageId: "m", parentId: null, readThrough: 41, window: null,
  });
  expect(earlyOpening({ ...bootstrap, firstPaint: "newest" })?.messageId).toBeNull();
  expect(earlyOpening({ ...bootstrap, firstPaint: { threadRoot: "m" } })).toBeUndefined();
});
