import { describe, expect, it, vi } from "vitest";
import { Points, Scene, Vector3 } from "three";
import { createSparks } from "@/components/chat/balloons/scene/sparks";
import { QUALITY } from "@/components/chat/balloons/scene/quality";
import type { BalloonsFeed } from "../data";
import { checkHighs } from "../highs";

function feed(a: number, b = 1, close = 1): BalloonsFeed {
  return {
    day: "2026-01-05", today: "2026-01-05", now: 0, since: null, barMinutes: 2,
    stocks: [a, b].map((high, i) => ({
      ticker: i ? "BBB" : "AAA", country: null, prevClose: null, floatShares: null, earlier: 0,
      bars: [[0, 1, high, 1, close, 100]],
    })),
  };
}

describe("new highs", () => {
  it("seeds a day and remembers the entire day's peak through corrections", () => {
    const day = feed(8);
    day.stocks[0].bars.push([120000, 1, 3, 1, 2, 100]);
    const first = checkHighs(null, day, 0, false);
    expect(first.ticker).toBeNull();
    const corrected = checkHighs(first.history, feed(4), 100, false);
    expect(corrected.ticker).toBeNull();
    expect(checkHighs(corrected.history, feed(8), 200, false).ticker).toBeNull();
    expect(checkHighs(corrected.history, feed(9), 200, false).ticker).toBe("AAA");
    const next = checkHighs(first.history, { ...feed(10), day: "2026-01-06" }, 300, false);
    expect(next.ticker).toBeNull();
  });

  it("absorbs a reconnect or return without a delayed burst", () => {
    const first = checkHighs(null, feed(1), 0, true);
    const back = checkHighs(first.history, feed(5), 300000, true);
    expect(back.ticker).toBeNull();
    expect(checkHighs(back.history, feed(5), 360000, false).ticker).toBeNull();
    expect(checkHighs(back.history, feed(6), 360000, false).ticker).toBe("AAA");
  });

  it("uses only observed closes without a high", () => {
    const day = feed(0, 1, 3);
    day.stocks[0].bars.unshift([-120000, 1, 0, 1, 9, 100]);
    const first = checkHighs(null, day, 0, false);
    const down = checkHighs(first.history, feed(0, 1, 2), 100, false);
    expect(down.ticker).toBeNull();
    expect(checkHighs(down.history, feed(0, 1, 4), 200, false).ticker).toBe("AAA");
  });

  it("drops simultaneous and throttled highs and respects both exact boundaries", () => {
    let state = checkHighs(null, feed(1), 0, true).history;
    function read(a: number, b: number, ms: number) {
      const result = checkHighs(state, feed(a, b), ms, false);
      state = result.history;
      return result.ticker;
    }
    expect(read(2, 2, 0)).toBe("AAA");
    expect(read(3, 3, 4999)).toBeNull();
    expect(read(3, 3, 5000)).toBeNull();
    expect(read(3, 4, 5000)).toBe("BBB");
    expect(read(4, 4, 119999)).toBeNull();
    expect(read(4, 4, 120000)).toBeNull();
    expect(read(5, 4, 120000)).toBe("AAA");
  });
});

describe("gold sparks", () => {
  it("reuses one fixed buffer, returns every point and disposes both resources", () => {
    const scene = new Scene();
    const pool = createSparks(scene, QUALITY.full.sparks);
    const points = scene.children[0] as Points;
    const vertices = points.geometry.attributes.position;
    const geometry = vi.spyOn(points.geometry, "dispose");
    const material = vi.spyOn(points.material as import("three").Material, "dispose");
    expect(QUALITY.small.sparks).toBeLessThan(vertices.count);
    for (let i = 0; i < 100; i++) {
      pool.fire(0, new Vector3(), false, i);
      expect(scene.children).toHaveLength(1);
      expect(points.geometry.attributes.position).toBe(vertices);
      expect(points.geometry.drawRange.count).toBe(56);
    }
    pool.update(1499, false, 1);
    expect(points.geometry.drawRange.count).toBe(0);
    expect(points.visible).toBe(false);
    pool.dispose();
    expect(scene.children).toHaveLength(0);
    expect(geometry).toHaveBeenCalledOnce();
    expect(material).toHaveBeenCalledOnce();
  });

  it("stops motion immediately and gives only a one second glow on reduced motion", () => {
    const pool = createSparks(new Scene(), QUALITY.small.sparks);
    pool.fire(1, new Vector3(), false, 0);
    pool.update(5, true, 1);
    expect(pool.stats.active).toBe(0);
    pool.fire(2, new Vector3(), true, 10);
    pool.update(1009, true, 1);
    expect(pool.stats).toEqual({ active: 0, glowId: 2 });
    pool.update(1010, true, 1);
    expect(pool.stats.glowId).toBe(-1);
    pool.dispose();
  });
});
