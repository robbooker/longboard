import { describe, it, expect, vi } from "vitest";
import { claimLiveVideo, liveVideoClaims } from "../chatLiveVideoClaims";

describe("one live video connection per room on a page", () => {
  it("lets only the first card showing a room's video play it", () => {
    const first = claimLiveVideo("main", vi.fn());
    const second = claimLiveVideo("main", vi.fn());
    const third = claimLiveVideo("main", vi.fn());
    expect([first.plays(), second.plays(), third.plays()]).toEqual([true, false, false]);
    expect(liveVideoClaims("main")).toBe(3);
    first.release(); second.release(); third.release();
  });

  it("hands the video to the next card, in order, when the one playing goes", () => {
    const told = { first: vi.fn(), second: vi.fn(), third: vi.fn() };
    const first = claimLiveVideo("main", told.first);
    const second = claimLiveVideo("main", told.second);
    const third = claimLiveVideo("main", told.third);
    first.release();
    expect(told.second).toHaveBeenCalledTimes(1);
    expect(told.third).not.toHaveBeenCalled();
    expect([first.plays(), second.plays(), third.plays()]).toEqual([false, true, false]);
    // A waiting card going changes nothing for the one playing.
    third.release();
    expect(told.second).toHaveBeenCalledTimes(1);
    expect(second.plays()).toBe(true);
    second.release();
    expect(liveVideoClaims("main")).toBe(0);
  });

  it("never has two playing at once, however cards come and go", () => {
    const claims = Array.from({ length: 5 }, () => claimLiveVideo("main", () => {}));
    const playing = () => claims.filter((claim) => claim.plays()).length;
    expect(playing()).toBe(1);
    for (const index of [2, 0, 4, 1]) {
      claims[index].release();
      expect(playing()).toBe(1);
    }
    expect(claims[3].plays()).toBe(true);
    claims[3].release();
    expect(playing()).toBe(0);
  });

  it("a card that comes back after leaving waits behind the one that took over", () => {
    const first = claimLiveVideo("main", () => {});
    const second = claimLiveVideo("main", () => {});
    first.release();
    const again = claimLiveVideo("main", () => {});
    expect([second.plays(), again.plays()]).toEqual([true, false]);
    // Releasing twice is harmless.
    first.release();
    expect(second.plays()).toBe(true);
    second.release(); again.release();
  });

  it("keeps each room's video separate", () => {
    const main = claimLiveVideo("main", () => {});
    const social = claimLiveVideo("social", () => {});
    expect([main.plays(), social.plays()]).toEqual([true, true]);
    main.release(); social.release();
  });
});
