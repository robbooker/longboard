import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createShortLivedShare } from "@/lib/shortLivedShare";

const NOW = Date.parse("2026-11-06T15:00:00Z");
const gate = <T,>() => {
  let open!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
};

describe("a short-lived share", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("hands back the kept copy without loading again, one copy per key", async () => {
    const share = createShortLivedShare<number>({ ttlMs: 5_000, maxEntries: 10 });
    const load = vi.fn(async () => load.mock.calls.length);
    expect(await share.get("a", load)).toBe(1);
    expect(await share.get("a", load)).toBe(1);
    expect(await share.get("b", load)).toBe(2);
    expect(load).toHaveBeenCalledTimes(2);
    expect(share.peek("a")).toEqual({ value: 1 });
    expect(share.peek("none")).toBeNull();
  });

  it("callers that arrive together share one load", async () => {
    const share = createShortLivedShare<string>({ ttlMs: 5_000, maxEntries: 10 });
    const held = gate<string>();
    const load = vi.fn(() => held.promise);
    const all = Promise.all(Array.from({ length: 20 }, () => share.get("k", load)));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    held.open("answer");
    expect(new Set(await all)).toEqual(new Set(["answer"]));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("loads again once the copy is as old as the limit, counted from when its load started", async () => {
    const share = createShortLivedShare<number>({ ttlMs: 5_000, maxEntries: 10 });
    const held = gate<number>();
    const load = vi.fn<() => Promise<number>>().mockImplementationOnce(() => held.promise).mockImplementation(async () => 2);
    const first = share.get("k", load);
    // The load takes 3 seconds: the copy is already 3 seconds old when it arrives.
    vi.setSystemTime(NOW + 3_000);
    held.open(1);
    expect(await first).toBe(1);
    vi.setSystemTime(NOW + 4_999);
    expect(await share.get("k", load)).toBe(1);
    vi.setSystemTime(NOW + 5_000);
    expect(share.peek("k")).toBeNull();
    expect(await share.get("k", load)).toBe(2);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failed load: everyone waiting gets the error, the next caller loads again", async () => {
    const share = createShortLivedShare<string>({ ttlMs: 5_000, maxEntries: 10 });
    const held = gate<string>();
    const load = vi.fn<() => Promise<string>>().mockImplementationOnce(() => held.promise).mockImplementation(async () => "ok");
    const both = Promise.allSettled([share.get("k", load), share.get("k", load)]);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    held.fail(new Error("down"));
    expect((await both).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(share.peek("k")).toBeNull();
    expect(await share.get("k", load)).toBe("ok");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not keep the error of a load that throws at once", async () => {
    const share = createShortLivedShare<string>({ ttlMs: 5_000, maxEntries: 10 });
    const load = vi.fn<() => Promise<string>>().mockImplementationOnce(() => {
      throw new Error("at once");
    }).mockImplementation(async () => "ok");
    await expect(share.get("k", load)).rejects.toThrow("at once");
    expect(await share.get("k", load)).toBe("ok");
  });

  it("does not keep an answer `keep` turns away, but still shares it with those waiting", async () => {
    const share = createShortLivedShare<{ partial: boolean }>({ ttlMs: 5_000, maxEntries: 10, keep: (value) => !value.partial });
    const load = vi.fn(async () => ({ partial: true }));
    const [a, b] = await Promise.all([share.get("k", load), share.get("k", load)]);
    expect(a).toBe(b);
    expect(load).toHaveBeenCalledTimes(1);
    await share.get("k", load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("a load that has run longer than the limit no longer takes new callers", async () => {
    const share = createShortLivedShare<string>({ ttlMs: 5_000, maxEntries: 10 });
    const stuck = gate<string>();
    const load = vi.fn<() => Promise<string>>().mockImplementationOnce(() => stuck.promise).mockImplementation(async () => "new");
    const first = share.get("k", load);
    vi.setSystemTime(NOW + 5_000);
    expect(await share.get("k", load)).toBe("new");
    // The late answer goes to the caller that waited for it, and never replaces the newer copy.
    stuck.open("late");
    expect(await first).toBe("late");
    expect(share.peek("k")).toEqual({ value: "new" });
  });

  it("keeps at most maxEntries copies: expired ones go first, then the oldest", async () => {
    const share = createShortLivedShare<string>({ ttlMs: 5_000, maxEntries: 2 });
    share.put("a", "a");
    vi.setSystemTime(NOW + 1_000);
    share.put("b", "b");
    share.put("c", "c");
    expect(share.peek("a")).toBeNull();
    expect(share.peek("b")).toEqual({ value: "b" });
    expect(share.peek("c")).toEqual({ value: "c" });
    vi.setSystemTime(NOW + 6_500);
    share.put("d", "d");
    expect(share.peek("b")).toBeNull();
    expect(share.peek("c")).toBeNull();
    expect(share.peek("d")).toEqual({ value: "d" });
  });

  it("put never replaces a newer copy with an older one", () => {
    const share = createShortLivedShare<string>({ ttlMs: 5_000, maxEntries: 10 });
    share.put("k", "newer", NOW);
    share.put("k", "older", NOW - 1_000);
    expect(share.peek("k")).toEqual({ value: "newer" });
  });

  it("clear forgets copies and loads still running, and a load from before it stores nothing", async () => {
    const share = createShortLivedShare<string>({ ttlMs: 5_000, maxEntries: 10 });
    const held = gate<string>();
    const load = vi.fn<() => Promise<string>>().mockImplementationOnce(() => held.promise).mockImplementation(async () => "after");
    const before = share.get("k", load);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    share.clear();
    held.open("before");
    expect(await before).toBe("before");
    expect(share.peek("k")).toBeNull();
    expect(await share.get("k", load)).toBe("after");
  });
});
