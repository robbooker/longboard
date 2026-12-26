import { randomInt } from "node:crypto";

// The prize draw: reading an entry form, and choosing the winners. Pure apart from the random
// number source, which is Node's cryptographic one unless a test passes its own.

export const DRAW_WINNERS = 2;
export const DRAW_ENTERED_MESSAGE = "You are in the draw.";

const EMAIL = /^[^\s@<>()",;:\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

export type EntryForm =
  | { ok: true; email: string; emailLower: string }
  | { ok: true; trap: true }
  | { ok: false; error: string };

/**
 * Reads the draw form. `website` is a field no person can see or reach: anything in it means a
 * script filled the form in, and the caller answers as if all went well and saves nothing.
 */
export function readEntryForm(body: unknown): EntryForm {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Please enter your email address." };
  const { email, agree, website } = body as Record<string, unknown>;
  if (typeof website === "string" && website.trim() !== "") return { ok: true, trap: true };
  if (typeof email !== "string" || !email.trim()) return { ok: false, error: "Please enter your email address." };
  const trimmed = email.trim();
  if (trimmed.length > 254 || !EMAIL.test(trimmed)) return { ok: false, error: "That email address does not look right. Please check it." };
  if (agree !== true) return { ok: false, error: "Please tick the box to agree to the giveaway rules." };
  return { ok: true, email: trimmed, emailLower: trimmed.toLowerCase() };
}

export type DrawEntry = { voter: string; email: string };

/** The entries that can win: the voter finished every screen. One per voter, in a fixed order. */
export function eligibleEntries(entries: readonly DrawEntry[], finished: ReadonlySet<string>): DrawEntry[] {
  return entries.filter((entry) => finished.has(entry.voter)).sort((x, y) => (x.voter < y.voter ? -1 : x.voter > y.voter ? 1 : 0));
}

/** Two different entries chosen at random, or null when there are fewer than two to choose from. */
export function drawWinners(eligible: readonly DrawEntry[], random: (max: number) => number = randomInt): [DrawEntry, DrawEntry] | null {
  if (eligible.length < DRAW_WINNERS) return null;
  const pool = [...eligible];
  const first = pool.splice(random(pool.length), 1)[0];
  const second = pool.splice(random(pool.length), 1)[0];
  return [first, second];
}
