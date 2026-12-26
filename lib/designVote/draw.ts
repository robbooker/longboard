import { randomInt } from "node:crypto";

// The prize draw: reading an entry form, and choosing the winners. Pure apart from the random
// number source, which is Node's cryptographic one unless a test passes its own.

export const DRAW_WINNERS = 2;
export const DRAW_ENTERED_MESSAGE = "You are in the draw.";

const EMAIL = /^[^\s@<>()",;:\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
// Plain ASCII only (no accents, no other alphabets), so this server and the database always agree
// on what an address looks like in lower case.
const ASCII = /^[\x21-\x7e]+$/;
export const EMAIL_PLAIN_MESSAGE = "Please use an email address with plain letters and numbers only (no accents or special characters).";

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
  if (/[^\x00-\x7f]/.test(trimmed)) return { ok: false, error: EMAIL_PLAIN_MESSAGE };
  if (trimmed.length > 254 || !ASCII.test(trimmed) || !EMAIL.test(trimmed)) return { ok: false, error: "That email address does not look right. Please check it." };
  if (agree !== true) return { ok: false, error: "Please tick the box to agree to the giveaway rules." };
  return { ok: true, email: trimmed, emailLower: trimmed.toLowerCase() };
}

/** An entry as the table holds it. `at` is when it was made (an ISO time). */
export const COMMENT_MAX = 500;
export const COMMENT_THANKS = "Thank you. That helps.";
export type CommentForm = { ok: true; text: string } | { ok: true; trap: true } | { ok: false; error: string };

/**
 * Reads the answer to "What made you choose the ones you did?". Plain text: control characters are
 * dropped, the ends are trimmed, and it may be up to 500 characters. It is stored as written and
 * shown as text (never as markup). `website` is the same trap field as on the draw form.
 */
export function readCommentForm(body: unknown): CommentForm {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Please write a few words first." };
  const { text, website } = body as Record<string, unknown>;
  if (typeof website === "string" && website.trim() !== "") return { ok: true, trap: true };
  if (typeof text !== "string") return { ok: false, error: "Please write a few words first." };
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is being removed
  const clean = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\r\n?/g, "\n").trim();
  if (!clean) return { ok: false, error: "Please write a few words first." };
  if ([...clean].length > COMMENT_MAX) return { ok: false, error: `Please keep it to ${COMMENT_MAX} characters or fewer.` };
  return { ok: true, text: clean };
}

export type DrawEntry = { voter: string; email: string; emailLower: string; at: string };

const earliestFirst = (x: DrawEntry, y: DrawEntry) => Date.parse(x.at) - Date.parse(y.at) || (x.voter < y.voter ? -1 : x.voter > y.voter ? 1 : 0);

/** One entry per email address: the earliest. Two voters may enter the same address; it counts once. */
export function uniqueEntries(entries: readonly DrawEntry[]): DrawEntry[] {
  const seen = new Set<string>();
  return [...entries].sort(earliestFirst).filter((entry) => !seen.has(entry.emailLower) && !!seen.add(entry.emailLower));
}

/**
 * The entries that can win: the voter finished every screen, and each email address is in once
 * (its earliest entry from a voter who finished). In a fixed order.
 */
export function eligibleEntries(entries: readonly DrawEntry[], finished: ReadonlySet<string>): DrawEntry[] {
  return uniqueEntries(entries.filter((entry) => finished.has(entry.voter)));
}

/** Two different entries chosen at random, or null when there are fewer than two to choose from. */
export function drawWinners(eligible: readonly DrawEntry[], random: (max: number) => number = randomInt): [DrawEntry, DrawEntry] | null {
  if (eligible.length < DRAW_WINNERS) return null;
  const pool = [...eligible];
  const first = pool.splice(random(pool.length), 1)[0];
  const second = pool.splice(random(pool.length), 1)[0];
  return [first, second];
}
