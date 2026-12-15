import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTokenRotationCoordinator, hashRefreshToken } from "../rotation.mjs";
import { parseSealKey, unsealTokens } from "../seal.mjs";
import { MAX_NONCE_ENTRIES, NONCE_TTL_MS, createNonceStore, computeRelaySignature, verifyRelaySignature } from "../signature.mjs";

const SEAL_KEY = parseSealKey(Buffer.alloc(32, 0x33).toString("base64"));

describe("relay rotation coordinator & nonce replay store", () => {
  it("bounds rotation memory to maxEntries (dropping oldest) and expires after 24h TTL", async () => {
    let fakeNow = 1_750_000_000_000;
    const coord = createTokenRotationCoordinator({
      sealKey: SEAL_KEY,
      ttlMs: 24 * 60 * 60 * 1000,
      maxEntries: 2,
      now: () => fakeNow,
    });

    const mkTok = (idx) => ({
      v: 1,
      env: "paper",
      access: `a-${idx}`,
      refresh: `r-${idx}`,
      accessExpiresAt: fakeNow + 600_000,
    });

    // Record 3 separate rotations into a map bounded to 2 entries -> oldest (r-1) is dropped.
    await coord.refreshSingleFlight(mkTok(1), async () => ({ ok: true, tzStatus: 200, outcome: "refreshed", tokens: mkTok(11) }));
    fakeNow += 1_000;
    await coord.refreshSingleFlight(mkTok(2), async () => ({ ok: true, tzStatus: 200, outcome: "refreshed", tokens: mkTok(12) }));
    fakeNow += 1_000;
    await coord.refreshSingleFlight(mkTok(3), async () => ({ ok: true, tzStatus: 200, outcome: "refreshed", tokens: mkTok(13) }));

    assert.equal(coord.size(), 2);
    assert.equal(coord.resolveLatest(mkTok(1)).changed, false, "oldest entry should be evicted");
    assert.equal(coord.resolveLatest(mkTok(2)).tokens.refresh, "r-12");
    assert.equal(coord.resolveLatest(mkTok(3)).tokens.refresh, "r-13");

    // Advance past 24h TTL -> remaining entries expire.
    fakeNow += 24 * 60 * 60 * 1000;
    assert.equal(coord.resolveLatest(mkTok(2)).changed, false);
    assert.equal(coord.resolveLatest(mkTok(3)).changed, false);
    assert.equal(coord.size(), 0);
  });

  it("never remembers a failed refresh in rotation memory so retries can succeed", async () => {
    const fakeNow = 1_750_000_000_000;
    const coord = createTokenRotationCoordinator({ sealKey: SEAL_KEY, now: () => fakeNow });
    const initial = { v: 1, env: "paper", access: "a-old", refresh: "r-old", accessExpiresAt: fakeNow + 10_000 };

    const fail = await coord.refreshSingleFlight(initial, async () => ({
      ok: false,
      tzStatus: 503,
      outcome: "refresh_http_503",
      definitive: false,
    }));
    assert.equal(fail.ok, false);
    assert.equal(coord.size(), 0);
    assert.equal(coord.resolveLatest(initial).changed, false);

    // Retry succeeds and is remembered.
    const next = { v: 1, env: "paper", access: "a-new", refresh: "r-new", accessExpiresAt: fakeNow + 600_000 };
    const ok = await coord.refreshSingleFlight(initial, async () => ({
      ok: true,
      tzStatus: 200,
      outcome: "refreshed",
      tokens: next,
    }));
    assert.equal(ok.ok, true);
    assert.equal(coord.size(), 1);
    const healed = coord.resolveLatest(initial);
    assert.equal(healed.changed, true);
    assert.deepEqual(unsealTokens(SEAL_KEY, healed.sealed), next);
  });

  it("hashes refresh tokens with SHA-256 (64 hex chars, never raw token)", () => {
    const h = hashRefreshToken("test-refresh-secret-token");
    assert.match(h, /^[0-9a-f]{64}$/);
    assert.ok(!h.includes("test-refresh"));
  });

  it("rejects replayed nonces within 2 minutes and bounds the nonce store", () => {
    const sharedKey = "test-shared-key";
    const store = createNonceStore({ ttlMs: 120_000, maxEntries: 3 });
    let fakeNow = 1_750_000_000_000;

    const sign = (nonce) =>
      computeRelaySignature(sharedKey, {
        time: String(fakeNow),
        nonce,
        method: "POST",
        path: "/read",
        body: "{}",
      });

    const n1 = "nonce_aaaaaaaaaaaaaaaa";
    const s1 = sign(n1);
    assert.deepEqual(
      verifyRelaySignature(sharedKey, {
        timeHeader: String(fakeNow),
        nonceHeader: n1,
        sigHeader: s1,
        method: "POST",
        path: "/read",
        body: "{}",
        nowMs: fakeNow,
        nonceStore: store,
      }),
      { ok: true },
    );

    // Replay of the exact same nonce fails
    assert.deepEqual(
      verifyRelaySignature(sharedKey, {
        timeHeader: String(fakeNow),
        nonceHeader: n1,
        sigHeader: s1,
        method: "POST",
        path: "/read",
        body: "{}",
        nowMs: fakeNow + 1_000,
        nonceStore: store,
      }),
      { ok: false, reason: "replayed_nonce" },
    );

    // Bad signature does NOT consume the nonce
    const n2 = "nonce_bbbbbbbbbbbbbbbb";
    assert.deepEqual(
      verifyRelaySignature(sharedKey, {
        timeHeader: String(fakeNow),
        nonceHeader: n2,
        sigHeader: "0".repeat(64),
        method: "POST",
        path: "/read",
        body: "{}",
        nowMs: fakeNow,
        nonceStore: store,
      }),
      { ok: false, reason: "bad_signature" },
    );
    assert.deepEqual(
      verifyRelaySignature(sharedKey, {
        timeHeader: String(fakeNow),
        nonceHeader: n2,
        sigHeader: sign(n2),
        method: "POST",
        path: "/read",
        body: "{}",
        nowMs: fakeNow,
        nonceStore: store,
      }),
      { ok: true },
    );

    // Bounded to maxEntries = 3: when full, new nonces are refused (a still-valid nonce is never
    // evicted, so it can never be replayed).
    assert.equal(store.consume("nonce_cccccccccccccccc", fakeNow), true);
    assert.equal(store.consume("nonce_dddddddddddddddd", fakeNow), false);
    assert.equal(store.size(), 3);
    assert.equal(store.consume(n1, fakeNow + 1_000), false);

    // After 2 minutes, old nonces expire
    fakeNow += 120_000;
    assert.equal(store.consume("nonce_dddddddddddddddd", fakeNow), true);
  });

  it("holds 100,000 nonces by default, refuses the next one, and never forgets one still in its window", () => {
    assert.equal(MAX_NONCE_ENTRIES, 100_000);
    const store = createNonceStore();
    const t0 = 1_800_000_000_000;
    const nonce = (i) => `n_${String(i).padStart(20, "0")}`;
    for (let i = 0; i < MAX_NONCE_ENTRIES; i += 1) {
      if (!store.consume(nonce(i), t0)) assert.fail(`nonce ${i} was refused before the store was full`);
    }
    assert.equal(store.size(), MAX_NONCE_ENTRIES);
    // Full: a new request is refused rather than an old nonce being dropped (which could be replayed).
    assert.equal(store.consume(nonce(MAX_NONCE_ENTRIES), t0 + 1), false);
    assert.equal(store.consume(nonce(0), t0 + 1), false, "the first nonce is still a replay");
    assert.equal(store.consume(nonce(MAX_NONCE_ENTRIES - 1), t0 + NONCE_TTL_MS - 1), false, "the last nonce is still a replay");
    // Once the window has passed the store empties and takes new requests again.
    assert.equal(store.consume(nonce(MAX_NONCE_ENTRIES), t0 + NONCE_TTL_MS), true);
    assert.equal(store.size(), 1);
  });
});
