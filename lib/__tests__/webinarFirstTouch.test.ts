import { describe, expect, it, vi } from "vitest";
import {
  captureFirstTouch,
  cleanReferrerOriginPath,
  cleanTrackingPayload,
  extractTrackingFromUrl,
  FIRST_TOUCH_TTL_MS,
  firstTouchStorageKey,
  hasAnyUtm,
  isFirstTouchExpired,
  MAX_TRACKING_LEN,
  mergeFirstTouch,
  parseStoredFirstTouch,
  pickTrackingForSubmit,
  readFirstTouch,
  resolveSubmitTracking,
  sanitizeTrackingCodePoints,
  serializeFirstTouch,
  type StorageLike,
} from "@/lib/webinar/firstTouch";

function createMemoryStorage(): { storage: StorageLike; map: Map<string, string>; setCalls: number } {
  const map = new Map<string, string>();
  const state = {
    map,
    setCalls: 0,
    storage: {
      getItem(key: string) {
        return map.has(key) ? map.get(key)! : null;
      },
      setItem(key: string, value: string) {
        state.setCalls += 1;
        map.set(key, value);
      },
      removeItem(key: string) {
        map.delete(key);
      },
    },
  };
  return state;
}

describe("firstTouch cleaning", () => {
  it("strips control characters and lone surrogates, trims, and truncates by Unicode code points", () => {
    expect(sanitizeTrackingCodePoints("  kit\u0000\u0007\u007f\u0085  ")).toBe("kit");
    expect(sanitizeTrackingCodePoints(`a\ud800b\udfffc`)).toBe("abc");

    const emoji = "🚀";
    const overLimit = emoji.repeat(MAX_TRACKING_LEN + 15);
    const cleaned = sanitizeTrackingCodePoints(overLimit);
    expect(Array.from(cleaned)).toHaveLength(MAX_TRACKING_LEN);
    expect(cleaned).toBe(emoji.repeat(MAX_TRACKING_LEN));
  });

  it("keeps only http(s) origin+pathname for referrer and drops query strings and fragments", () => {
    expect(
      cleanReferrerOriginPath("https://app.kit.com/click/abc?email=alice@example.test&token=secret#top"),
    ).toBe("https://app.kit.com/click/abc");
    expect(cleanReferrerOriginPath("http://robbooker.com/briefing?utm_source=x")).toBe(
      "http://robbooker.com/briefing",
    );
    expect(cleanReferrerOriginPath("javascript:alert(1)")).toBeNull();
    expect(cleanReferrerOriginPath("mailto:alice@example.test")).toBeNull();
    expect(cleanReferrerOriginPath("not a url")).toBeNull();
    expect(cleanReferrerOriginPath("")).toBeNull();
    expect(cleanReferrerOriginPath(null)).toBeNull();
  });

  it("extracts only the five cleaned utm_* params plus cleaned referrer and ignores personal params", () => {
    const tracking = extractTrackingFromUrl(
      "?utm_source=%20kit%20&utm_medium=email&utm_campaign=second-paycheck&utm_content=inv01_monday&utm_term=list_a&email=alice@example.test&firstName=Alice&watch_token=secret123",
      "https://robbooker.com/news/post?secret=1#hash",
    );
    expect(tracking).toEqual({
      utm_source: "kit",
      utm_medium: "email",
      utm_campaign: "second-paycheck",
      utm_content: "inv01_monday",
      utm_term: "list_a",
      referrer: "https://robbooker.com/news/post",
    });
    expect(hasAnyUtm(tracking)).toBe(true);

    // Blank/control-only UTMs are treated as absent
    const blank = extractTrackingFromUrl("?utm_source=%20%20&utm_content=%00", "https://google.com/");
    expect(blank).toEqual({ referrer: "https://google.com/" });
    expect(hasAnyUtm(blank)).toBe(false);
  });

  it("strips any non-tracking or personal properties when cleaning or serializing", () => {
    const dirty = {
      utm_source: "kit",
      utm_content: "promo01_tuesday",
      referrer: "https://kit.com/l?subscriber=alice@example.test",
      email: "alice@example.test",
      firstName: "Alice",
      watchToken: "deadbeef",
      watch_token: "deadbeef",
    };
    expect(cleanTrackingPayload(dirty)).toEqual({
      utm_source: "kit",
      utm_content: "promo01_tuesday",
      referrer: "https://kit.com/l",
    });

    const serialized = serializeFirstTouch(dirty, 1_700_000_000_000);
    expect(serialized).not.toContain("alice@example.test");
    expect(serialized).not.toContain("Alice");
    expect(serialized).not.toContain("deadbeef");
    expect(serialized).not.toContain("watch_token");
  });
});

describe("firstTouch expiry, merge, and submit selection", () => {
  const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
  const JUST_BEFORE_EXPIRY = T0 + FIRST_TOUCH_TTL_MS - 1;
  const AT_EXPIRY = T0 + FIRST_TOUCH_TTL_MS;
  const AFTER_EXPIRY = T0 + FIRST_TOUCH_TTL_MS + 1000;

  it("expires entries after 30 days and rejects malformed stored payloads", () => {
    expect(isFirstTouchExpired(T0, T0)).toBe(false);
    expect(isFirstTouchExpired(T0, JUST_BEFORE_EXPIRY)).toBe(false);
    expect(isFirstTouchExpired(T0, AT_EXPIRY)).toBe(true);
    expect(isFirstTouchExpired(T0, AFTER_EXPIRY)).toBe(true);
    expect(isFirstTouchExpired(0, T0)).toBe(true);
    expect(isFirstTouchExpired(Number.NaN, T0)).toBe(true);

    const raw = serializeFirstTouch({ utm_source: "kit", utm_content: "inv01_monday" }, T0);
    expect(parseStoredFirstTouch(raw, JUST_BEFORE_EXPIRY)).toEqual({
      savedAt: T0,
      tracking: { utm_source: "kit", utm_content: "inv01_monday" },
    });
    expect(parseStoredFirstTouch(raw, AT_EXPIRY)).toBeNull();
    expect(parseStoredFirstTouch("not-json", T0)).toBeNull();
    expect(parseStoredFirstTouch(JSON.stringify({ savedAt: T0, tracking: {} }), T0)).toBeNull();
    expect(
      parseStoredFirstTouch(
        JSON.stringify({ savedAt: T0, tracking: { referrer: "https://google.com/" } }),
        T0,
      ),
    ).toBeNull();
  });

  it("applies first-touch-wins merge and replaces expired entries", () => {
    const first = {
      utm_source: "kit",
      utm_campaign: "dec-launch",
      utm_content: "inv01_monday",
    };
    const second = {
      utm_source: "kit",
      utm_campaign: "dec-launch",
      utm_content: "promo01_wednesday",
    };

    // No UTMs on visit -> nothing stored
    expect(mergeFirstTouch(null, { referrer: "https://google.com/" }, T0)).toBeNull();

    // First UTM visit -> stored
    const saved = mergeFirstTouch(null, first, T0);
    expect(saved).toEqual({ savedAt: T0, tracking: first });

    // Second UTM visit before expiry -> first touch wins, never overwritten
    const kept = mergeFirstTouch(saved, second, T0 + 2 * 24 * 60 * 60 * 1000);
    expect(kept).toEqual({ savedAt: T0, tracking: first });

    // Visit after 30-day expiry -> replaced with incoming set
    const replaced = mergeFirstTouch(saved, second, AT_EXPIRY);
    expect(replaced).toEqual({ savedAt: AT_EXPIRY, tracking: second });

    // Plain visit after 30-day expiry -> null
    expect(mergeFirstTouch(saved, {}, AT_EXPIRY)).toBeNull();
  });

  it("picks current URL UTMs when present, remembered set when absent, and never mixes sets", () => {
    const remembered = {
      savedAt: T0,
      tracking: {
        utm_source: "kit",
        utm_medium: "email",
        utm_campaign: "dec-launch",
        utm_content: "inv01_monday",
        referrer: "https://kit.com/click",
      },
    };

    // Address bar has UTMs (even a partial set) -> send ONLY address-bar set, never fill from storage
    const partialCurrent = { utm_source: "meta", utm_content: "ad_02" };
    expect(pickTrackingForSubmit(partialCurrent, remembered, T0 + 1000)).toEqual({
      utm_source: "meta",
      utm_content: "ad_02",
    });

    // Address bar has NO UTMs, but has a new referrer -> send ONLY remembered set, never mix referrers
    expect(
      pickTrackingForSubmit({ referrer: "https://robbooker.com/" }, remembered, T0 + 1000),
    ).toEqual(remembered.tracking);

    // Address bar has NO UTMs and remembered had NO referrer -> still do NOT mix current referrer in
    const rememberedNoRef = {
      savedAt: T0,
      tracking: { utm_source: "kit", utm_content: "inv01_monday" },
    };
    expect(
      pickTrackingForSubmit({ referrer: "https://robbooker.com/" }, rememberedNoRef, T0 + 1000),
    ).toEqual({ utm_source: "kit", utm_content: "inv01_monday" });

    // Address bar has NO UTMs and remembered is EXPIRED -> send current set (including current referrer)
    expect(
      pickTrackingForSubmit({ referrer: "https://robbooker.com/" }, remembered, AT_EXPIRY),
    ).toEqual({ referrer: "https://robbooker.com/" });

    // Address bar has NO UTMs and no remembered entry -> send current set
    expect(pickTrackingForSubmit({}, null, T0 + 1000)).toEqual({});
  });
});

describe("firstTouch storage integration & failure resilience", () => {
  const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

  it("persists first touch per webinar slug, returns it on later direct visit, and clears expired entries", () => {
    const mem = createMemoryStorage();
    const key = firstTouchStorageKey("second-paycheck");

    // 1. Visitor lands from email link
    captureFirstTouch(
      "second-paycheck",
      "?utm_source=kit&utm_medium=email&utm_campaign=dec-launch&utm_content=inv01_monday",
      "https://kit.com/r/123?email=should-not-be-saved",
      { storage: mem.storage, nowMs: T0 },
    );
    expect(mem.setCalls).toBe(1);
    expect(mem.map.has(key)).toBe(true);
    expect(mem.map.get(key)).not.toContain("should-not-be-saved");

    // 2. Visitor later clicks a promo link before expiry -> storage is NOT overwritten
    captureFirstTouch(
      "second-paycheck",
      "?utm_source=kit&utm_medium=email&utm_campaign=dec-launch&utm_content=promo01_tuesday",
      "",
      { storage: mem.storage, nowMs: T0 + 3_600_000 },
    );
    expect(mem.setCalls).toBe(1);
    expect(readFirstTouch("second-paycheck", { storage: mem.storage, nowMs: T0 + 3_600_000 })?.tracking.utm_content).toBe(
      "inv01_monday",
    );

    // 3. Visitor comes back directly to /webinar (no query params) and submits -> gets remembered set
    const onDirectSubmit = resolveSubmitTracking(
      "second-paycheck",
      "",
      "https://robbooker.com/",
      { storage: mem.storage, nowMs: T0 + 86_400_000 },
    );
    expect(onDirectSubmit).toEqual({
      utm_source: "kit",
      utm_medium: "email",
      utm_campaign: "dec-launch",
      utm_content: "inv01_monday",
      referrer: "https://kit.com/r/123",
    });

    // 4. Visitor submits while promo UTM is in the address bar -> gets address-bar set
    const onTaggedSubmit = resolveSubmitTracking(
      "second-paycheck",
      "?utm_source=kit&utm_content=promo01_tuesday",
      "",
      { storage: mem.storage, nowMs: T0 + 86_400_000 },
    );
    expect(onTaggedSubmit).toEqual({
      utm_source: "kit",
      utm_content: "promo01_tuesday",
    });

    // 5. Different webinar slug has its own key and does not inherit another webinar's tags
    expect(
      resolveSubmitTracking("other-webinar", "", "", {
        storage: mem.storage,
        nowMs: T0 + 86_400_000,
      }),
    ).toEqual({});

    // 6. After 30 days, expired entry is removed on read and direct submit sends empty tracking
    const afterExpiry = resolveSubmitTracking("second-paycheck", "", "", {
      storage: mem.storage,
      nowMs: T0 + FIRST_TOUCH_TTL_MS,
    });
    expect(afterExpiry).toEqual({});
    expect(mem.map.has(key)).toBe(false);
  });

  it("never throws when storage is unavailable or throws in private browsing mode", () => {
    const brokenStorage: StorageLike = {
      getItem: vi.fn(() => {
        throw new Error("SecurityError");
      }),
      setItem: vi.fn(() => {
        throw new Error("QuotaExceededError");
      }),
      removeItem: vi.fn(() => {
        throw new Error("SecurityError");
      }),
    };

    expect(() =>
      captureFirstTouch("second-paycheck", "?utm_source=kit&utm_content=inv01_monday", "", {
        storage: brokenStorage,
        nowMs: T0,
      }),
    ).not.toThrow();

    expect(
      readFirstTouch("second-paycheck", { storage: brokenStorage, nowMs: T0 }),
    ).toBeNull();

    expect(
      resolveSubmitTracking("second-paycheck", "?utm_source=kit&utm_content=inv01_monday", "", {
        storage: brokenStorage,
        nowMs: T0,
      }),
    ).toEqual({
      utm_source: "kit",
      utm_content: "inv01_monday",
    });

    expect(
      resolveSubmitTracking("second-paycheck", "", "https://robbooker.com/", {
        storage: brokenStorage,
        nowMs: T0,
      }),
    ).toEqual({ referrer: "https://robbooker.com/" });
  });
});
