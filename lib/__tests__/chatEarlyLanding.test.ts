import { expect, it } from "vitest";
import { CHAT_EARLY_LANDING_SCRIPT, tookEarlyScroll } from "../chatEarlyLanding";

function place(id: string, hash = "", present = true) {
  let resize = () => {};
  class Observer {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() { resize = () => {}; }
  }
  const heard: Record<string, () => void> = {};
  const node = {
    addEventListener: (kind: string, run: () => void) => { heard[kind] = run; },
    removeEventListener: (kind: string) => { delete heard[kind]; },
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
  return { node, heard, resize: () => resize(), take: () => tookEarlyScroll(node as unknown as HTMLElement) };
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
  const { node, heard, resize, take } = place("m");
  expect(node.scrollTop).toBe(450);
  resize();
  expect(node.scrollTop).toBe(450);
  node.scrollTop = 430; // the browser's own adjustment, no touch
  resize();
  expect(node.scrollTop).toBe(450);
  heard.touchmove();
  node.scrollTop = 180;
  resize();
  expect(node.scrollTop).toBe(180);
  expect(take()).toBe(true);
  expect(heard).toEqual({});
});

it("leaves missing rows, foreign rows and message links alone", () => {
  for (const { node } of [place("missing"), place("m", "", false), place("newest", "#chat-message-m")]) {
    expect(node.scrollTop).toBe(0);
    expect(node.dataset).not.toHaveProperty("placed");
  }
});
