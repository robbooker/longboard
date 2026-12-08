import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { SealError, parseSealKey, sealTokens, unsealTokens } from "../seal.mjs";

const TEST_KEY_B64 = Buffer.alloc(32, 7).toString("base64");
const OTHER_KEY_B64 = Buffer.alloc(32, 9).toString("base64");

describe("relay seal: AES-256-GCM sealing and tamper detection", () => {
  it("round-trips a token payload with random nonces each time", () => {
    const key = parseSealKey(TEST_KEY_B64);
    const payload = {
      v: 1,
      env: "paper",
      access: "test-access-token",
      refresh: "test-refresh-token",
      accessExpiresAt: 1_800_000_000_000,
    };

    const s1 = sealTokens(key, payload);
    const s2 = sealTokens(key, payload);
    assert.notEqual(s1, s2, "each seal must use a fresh random 12-byte nonce");
    assert.ok(!s1.includes("test-access-token"));
    assert.ok(!s1.includes("test-refresh-token"));

    assert.deepEqual(unsealTokens(key, s1), payload);
    assert.deepEqual(unsealTokens(key, s2), payload);
  });

  it("detects tampering in nonce, auth tag, ciphertext, version, or wrong key", () => {
    const key = parseSealKey(TEST_KEY_B64);
    const otherKey = parseSealKey(OTHER_KEY_B64);
    const sealed = sealTokens(key, {
      v: 1,
      env: "live",
      access: "test-access",
      refresh: "test-refresh",
      accessExpiresAt: 1_800_000_000_000,
    });

    // Wrong key
    assert.throws(() => unsealTokens(otherKey, sealed), SealError);

    const parts = sealed.split(".");
    const flipByte = (b64url) => {
      const buf = Buffer.from(b64url, "base64url");
      buf[0] ^= 0xff;
      return buf.toString("base64url");
    };

    // Tampered version
    assert.throws(() => unsealTokens(key, ["v2", parts[1], parts[2], parts[3]].join(".")), SealError);
    // Tampered nonce
    assert.throws(() => unsealTokens(key, [parts[0], flipByte(parts[1]), parts[2], parts[3]].join(".")), SealError);
    // Tampered tag
    assert.throws(() => unsealTokens(key, [parts[0], parts[1], flipByte(parts[2]), parts[3]].join(".")), SealError);
    // Tampered ciphertext
    assert.throws(() => unsealTokens(key, [parts[0], parts[1], parts[2], flipByte(parts[3])].join(".")), SealError);
    // Truncated / malformed
    assert.throws(() => unsealTokens(key, "v1.abc.def"), SealError);
    assert.throws(() => unsealTokens(key, ""), SealError);
  });

  it("rejects seal keys that are not 32 bytes", () => {
    assert.throws(() => parseSealKey(randomBytes(16).toString("base64")), SealError);
    assert.throws(() => parseSealKey(""), SealError);
  });
});
