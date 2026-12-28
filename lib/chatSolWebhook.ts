import { createHmac, timingSafeEqual } from "node:crypto";

export function solSigningKey(secret?: string) {
  if (!secret || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) return null;
  const key = Buffer.from(secret.slice(6), "base64");
  return key.length && key.toString("base64").replace(/=+$/, "") === secret.slice(6).replace(/=+$/, "")
    ? key
    : null;
}

export function verifiedSolId(headers: Headers, body: Buffer, key: Buffer, now = Date.now()) {
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatures = headers.get("svix-signature");
  if (
    !id ||
    !timestamp ||
    !signatures ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300
  )
    return null;
  const digest = createHmac("sha256", key).update(`${id}.${timestamp}.`).update(body).digest("base64");
  const expected = Buffer.from(`v1,${digest}`);
  return signatures.split(" ").some((signature) => {
    const bytes = Buffer.from(signature);
    return bytes.length === expected.length && timingSafeEqual(bytes, expected);
  })
    ? id
    : null;
}
