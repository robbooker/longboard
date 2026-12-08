// #612 HMAC-SHA256 request signing between the chat server and the TradeZero relay.
//
// Canonical string: `${time}\n${method}\n${path}\n${body}`
// Checked in constant time; timestamps more than 60 s from server time are rejected.

import { createHmac, timingSafeEqual } from "node:crypto";

export const MAX_CLOCK_SKEW_MS = 60_000;
const UNIX_MS_RE = /^\d{10,16}$/;
const HEX_SIG_RE = /^[0-9a-f]{64}$/;

export function computeRelaySignature(sharedKey, { time, method, path, body }) {
  const canonical = `${time}\n${method.toUpperCase()}\n${path}\n${body}`;
  return createHmac("sha256", sharedKey).update(canonical, "utf8").digest("hex");
}

export function verifyRelaySignature(
  sharedKey,
  { timeHeader, sigHeader, method, path, body, nowMs = Date.now(), maxSkewMs = MAX_CLOCK_SKEW_MS },
) {
  if (typeof sharedKey !== "string" || sharedKey.length === 0) {
    return { ok: false, reason: "missing_shared_key" };
  }
  if (typeof timeHeader !== "string" || !UNIX_MS_RE.test(timeHeader)) {
    return { ok: false, reason: "invalid_time" };
  }
  const timestamp = Number(timeHeader);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowMs - timestamp) > maxSkewMs) {
    return { ok: false, reason: "stale_time" };
  }
  if (typeof sigHeader !== "string") {
    return { ok: false, reason: "missing_signature" };
  }
  const normalizedSig = sigHeader.trim().toLowerCase();
  if (!HEX_SIG_RE.test(normalizedSig)) {
    return { ok: false, reason: "invalid_signature" };
  }
  const expected = computeRelaySignature(sharedKey, { time: timeHeader, method, path, body });
  const a = Buffer.from(normalizedSig, "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "bad_signature" };
  }
  return { ok: true };
}
