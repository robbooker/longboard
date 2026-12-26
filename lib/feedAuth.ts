// The secret-token check for the feeds that post into the chat from outside (the gainers relay, the
// options relay, Runner Risk Watch, the Trading Desk feed, the producer's morning sheet). Shared: it
// belongs to no chat area. Compares in constant time, and refuses a missing or short secret.
import { createHash, timingSafeEqual } from "node:crypto";

export function feedAuthorized(header: string | null, secret: string | undefined) {
  if (!secret || secret.length < 32 || !header?.startsWith("Bearer ")) return false;
  return timingSafeEqual(
    createHash("sha256").update(header.slice(7)).digest(),
    createHash("sha256").update(secret).digest(),
  );
}
