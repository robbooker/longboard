import { describe, it, expect } from "vitest";
import { SWIPE_SCREEN_EDGE_PX, swipeDistance, swipeLock, swipeMayStart, swipeOffset, swipeStep } from "../chatCardSwipe";

const both = { prev: true, next: true };

describe("the card stack swipe", () => {
  it("is a swipe only once the finger has clearly gone sideways", () => {
    expect(swipeLock(0, 0)).toBe("wait");
    expect(swipeLock(6, 1)).toBe("wait");
    expect(swipeLock(12, 2)).toBe("swipe");
    expect(swipeLock(-40, 10)).toBe("swipe");
    // As much down as across: not a swipe yet, and given up once it has gone far enough down.
    expect(swipeLock(12, 10)).toBe("wait");
    expect(swipeLock(12, 16)).toBe("abandon");
    expect(swipeLock(3, 40)).toBe("abandon");
    expect(swipeLock(30, 28)).toBe("wait");
    expect(swipeLock(30, 31)).toBe("abandon");
  });

  it("moves a card after about a fifth of the pane, or a quick flick", () => {
    expect(swipeDistance(490)).toBe(98);
    expect(swipeDistance(1400)).toBe(120);
    expect(swipeDistance(150)).toBe(48);
    // Slow drags: short of the distance stays, past it moves. Left is the next card.
    expect(swipeStep(-90, 900, 490, both)).toBe(0);
    expect(swipeStep(-110, 900, 490, both)).toBe(1);
    expect(swipeStep(110, 900, 490, both)).toBe(-1);
    // A flick: little travel, but fast.
    expect(swipeStep(-40, 60, 490, both)).toBe(1);
    expect(swipeStep(40, 60, 490, both)).toBe(-1);
    // A slow nudge of the same size, or a twitch, moves nothing.
    expect(swipeStep(-40, 400, 490, both)).toBe(0);
    expect(swipeStep(-20, 10, 490, both)).toBe(0);
    expect(swipeStep(0, 0, 490, both)).toBe(0);
  });

  it("goes nowhere at the ends of the stack, and the card barely follows the finger there", () => {
    expect(swipeStep(200, 300, 490, { prev: false, next: true })).toBe(0);
    expect(swipeStep(-200, 300, 490, { prev: true, next: false })).toBe(0);
    expect(swipeOffset(-100, both)).toBe(-100);
    expect(swipeOffset(100, both)).toBe(100);
    expect(swipeOffset(100, { prev: false, next: true })).toBe(20);
    expect(swipeOffset(-100, { prev: true, next: false })).toBe(-20);
  });

  it("leaves the screen's own edges to the device's back swipe", () => {
    expect(SWIPE_SCREEN_EDGE_PX).toBeGreaterThanOrEqual(20);
    expect(swipeMayStart(4, 1000)).toBe(false);
    expect(swipeMayStart(23, 1000)).toBe(false);
    expect(swipeMayStart(24, 1000)).toBe(true);
    expect(swipeMayStart(500, 1000)).toBe(true);
    expect(swipeMayStart(976, 1000)).toBe(true);
    expect(swipeMayStart(977, 1000)).toBe(false);
  });
});
