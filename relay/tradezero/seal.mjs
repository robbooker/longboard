// #612 Sealed TradeZero tokens: AES-256-GCM with a random 12-byte nonce per seal.
// The chat server stores only the opaque sealed string and can never decrypt it without RELAY_SEAL_KEY.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const SEAL_VERSION = "v1";
const SEAL_AAD = Buffer.from("rb-tz-relay-seal-v1", "utf8");
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export class SealError extends Error {
  constructor(message) {
    super(message);
    this.name = "SealError";
  }
}

/** Parses RELAY_SEAL_KEY (32 bytes, base64) into a Buffer. */
export function parseSealKey(base64Key) {
  if (typeof base64Key !== "string" || base64Key.trim() === "") {
    throw new SealError("RELAY_SEAL_KEY is required");
  }
  const buf = Buffer.from(base64Key.trim(), "base64");
  if (buf.length !== KEY_BYTES) {
    throw new SealError(`RELAY_SEAL_KEY must decode to exactly ${KEY_BYTES} bytes`);
  }
  return buf;
}

function validatePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new SealError("invalid seal payload");
  }
  const { v, env, access, refresh, accessExpiresAt } = payload;
  if (v !== 1) throw new SealError("unsupported payload version");
  if (env !== "paper" && env !== "live") throw new SealError("invalid env in payload");
  if (typeof access !== "string" || access.length === 0) throw new SealError("missing access token");
  if (typeof refresh !== "string" || refresh.length === 0) throw new SealError("missing refresh token");
  if (typeof accessExpiresAt !== "number" || !Number.isFinite(accessExpiresAt) || accessExpiresAt <= 0) {
    throw new SealError("invalid accessExpiresAt");
  }
  return { v: 1, env, access, refresh, accessExpiresAt };
}

/**
 * Encrypts `{ v: 1, env, access, refresh, accessExpiresAt }` with AES-256-GCM and a fresh 12-byte nonce.
 * Format: `v1.<nonce_b64url>.<tag_b64url>.<ciphertext_b64url>`
 */
export function sealTokens(keyBuf, payload) {
  if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== KEY_BYTES) {
    throw new SealError("invalid seal key buffer");
  }
  const clean = validatePayload(payload);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyBuf, nonce);
  cipher.setAAD(SEAL_AAD);
  const plaintext = Buffer.from(JSON.stringify(clean), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SEAL_VERSION}.${nonce.toString("base64url")}.${tag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

/** Decrypts and validates a sealed token string. Throws SealError on tamper or malformed input. */
export function unsealTokens(keyBuf, sealed) {
  if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== KEY_BYTES) {
    throw new SealError("invalid seal key buffer");
  }
  if (typeof sealed !== "string" || sealed.length === 0 || sealed.length > 32_768) {
    throw new SealError("malformed sealed token");
  }
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== SEAL_VERSION) {
    throw new SealError("unsupported sealed token format");
  }
  const nonce = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const ciphertext = Buffer.from(parts[3], "base64url");
  if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
    throw new SealError("invalid sealed token segments");
  }
  // Reject non-canonical base64url encodings so every bit is authenticated cleanly.
  if (
    nonce.toString("base64url") !== parts[1] ||
    tag.toString("base64url") !== parts[2] ||
    ciphertext.toString("base64url") !== parts[3]
  ) {
    throw new SealError("non-canonical sealed token encoding");
  }
  let plaintext;
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyBuf, nonce);
    decipher.setAAD(SEAL_AAD);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new SealError("sealed token authentication failed");
  }
  let parsed;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new SealError("sealed token payload is not JSON");
  }
  return validatePayload(parsed);
}
