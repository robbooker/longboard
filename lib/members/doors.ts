import type { EntitlementKey } from "@/lib/memberAccess";
import type { ChatRoom } from "@/lib/publicChat";

/**
 * #545: email-code sign-in doors. Pure config + strict allow-list helpers (no server imports,
 * safe in both server routes and client components). Each door reuses the same code table, rate
 * limits, session cookie and chat-name step; only the required entitlement, wording and landing
 * differ. Adding another door (e.g. a public webinar or Inner Circle door) is one more entry here.
 */
export const JOIN_DOOR_KEYS = ["club", "rockwell"] as const;
export type JoinDoorKey = (typeof JOIN_DOOR_KEYS)[number];

export type JoinDoor = {
  key: JoinDoorKey;
  /** Any one active entitlement in this list opens this door. */
  entitlements: readonly EntitlementKey[];
  /** Landing path after sign-in (before optional &stage=1). */
  landingPath: string;
  /** Whether this door accepts the ?stage=1 webinar flag. */
  supportsStage: boolean;
  /** Whether this door supports Stripe checkout session_id polling / one-tap sign-in. */
  supportsCheckout: boolean;
  /** Whether /api/members/join/verify suggests member_people.name on first sign-in. */
  suggestNameOnVerify: boolean;
  /** How an already-signed-in browser is checked for existing access to this door. */
  sessionAccess: { entitlement: EntitlementKey } | { room: ChatRoom };
  /** Page metadata. */
  pageTitle: string;
  pageDescription: string;
  /** Header and intro copy. */
  wordmarkLetter: string;
  wordmark: string;
  eyebrow: string;
  heading: string;
  lead: string;
  /** Email step copy. */
  emailHeading: string;
  emailPrompt: string;
  /** Code and name submit button labels. */
  codeButton: string;
  nameButton: string;
  /** Message when the email is not entitled for this door. */
  notFoundMessage: string;
  noAccessMessage: string;
  /** Message when the email belongs to an existing Longboard account. */
  longboardMessage: string;
  /** Footer left text. */
  footerLabel: string;
  /** Code email wording and Resend tag. */
  codeEmailEyebrow: string;
  codeEmailTag: string;
  codeEmailSubject: (code: string) => string;
  codeEmailText: (code: string) => string;
};

export const JOIN_DOORS: Record<JoinDoorKey, JoinDoor> = {
  club: {
    key: "club",
    entitlements: ["gainers", "club-room", "reader"],
    landingPath: "/chat?room=gainers",
    supportsStage: false,
    supportsCheckout: true,
    suggestNameOnVerify: false,
    sessionAccess: { entitlement: "gainers" },
    pageTitle: "Join the Booker Stock Club chat",
    pageDescription: "Create your Booker Stock Club chat sign-in with the email you bought with.",
    wordmarkLetter: "B",
    wordmark: "BOOKER STOCK CLUB",
    eyebrow: "WELCOME TO THE CLUB",
    heading: "Let\u2019s open your club chat.",
    lead: "Your membership comes with the Gainers room, the Gainers Table, the News Feed, the Reader and the Booker Stock Club room. Sign in once with the email you bought with.",
    emailHeading: "Your purchase email",
    emailPrompt: "We\u2019ll email you a six-digit code. No password needed.",
    codeButton: "Open the club chat",
    nameButton: "Go to the Gainers room",
    notFoundMessage: "We can't find a Booker Stock Club purchase for that email yet.",
    noAccessMessage: "That purchase doesn't include chat access right now. Write to us and we'll sort it out.",
    longboardMessage: "Sign in with Longboard using this email; your club membership is already on your account.",
    footerLabel: "BOOKER STOCK CLUB \u00b7 CLUB.ROBBOOKER.COM",
    codeEmailEyebrow: "Booker Stock Club",
    codeEmailTag: "club-sign-in",
    codeEmailSubject: (code) => `${code} is your Booker Stock Club code`,
    codeEmailText: (code) =>
      `Your Booker Stock Club sign-in code is ${code}\n\nIt works for 10 minutes. If you didn't ask for it, you can ignore this email.`,
  },
  rockwell: {
    key: "rockwell",
    entitlements: ["rockwell"],
    landingPath: "/chat?room=rockwell",
    supportsStage: true,
    supportsCheckout: false,
    suggestNameOnVerify: true,
    sessionAccess: { room: "rockwell" },
    pageTitle: "Rockwell Team \u00b7 Rob Booker Chat",
    pageDescription: "Sign in to the Rockwell Team rooms in Rob Booker Chat.",
    wordmarkLetter: "R",
    wordmark: "ROCKWELL TEAM",
    eyebrow: "ROB BOOKER CHAT",
    heading: "Rockwell Team",
    lead: "Enter the email you use with the Rockwell Team. We'll email you a six-digit code.",
    emailHeading: "Your Rockwell Team email",
    emailPrompt: "We\u2019ll email you a six-digit code. No password needed.",
    codeButton: "Open Rockwell Team chat",
    nameButton: "Go to the Rockwell room",
    notFoundMessage:
      "We couldn't find that email on the Rockwell Team list. Use the email you signed up with, or reply to your Rockwell Team email for help.",
    noAccessMessage:
      "We couldn't find that email on the Rockwell Team list. Use the email you signed up with, or reply to your Rockwell Team email for help.",
    longboardMessage: "Sign in with Longboard using this email; your Rockwell Team rooms are already on your account.",
    footerLabel: "ROCKWELL TEAM \u00b7 ROB BOOKER CHAT",
    codeEmailEyebrow: "Rockwell Team",
    codeEmailTag: "rockwell-sign-in",
    codeEmailSubject: (code) => `${code} is your Rockwell Team code`,
    codeEmailText: (code) =>
      `Your Rockwell Team sign-in code is ${code}\n\nIt works for 10 minutes. If you didn't ask for it, you can ignore this email.`,
  },
};

/** Strict allow-list: missing defaults to "club" for existing clients; anything unknown is null. */
export function parseJoinDoor(value: unknown): JoinDoorKey | null {
  if (value === undefined || value === null) return "club";
  if (typeof value !== "string") return null;
  return (JOIN_DOOR_KEYS as readonly string[]).includes(value) ? (value as JoinDoorKey) : null;
}

/** Strict allow-list for the webinar stage flag: only the single literal string "1" counts. */
export function parseJoinStage(value: unknown): boolean {
  return value === "1";
}

/** Whether a person's active entitlement keys satisfy this door. */
export function doorHasEntitlement(door: JoinDoorKey, keys: readonly string[]): boolean {
  const required = JOIN_DOORS[door].entitlements;
  return keys.some((key) => (required as readonly string[]).includes(key));
}

/** Landing path for a door, carrying &stage=1 only when the door supports it and stage is strict "1". */
export function doorLandingPath(door: JoinDoorKey, stage = false): string {
  const config = JOIN_DOORS[door];
  return config.supportsStage && stage ? `${config.landingPath}&stage=1` : config.landingPath;
}

/** Longboard sign-in link that returns the member to this door's landing path. */
export function doorLongboardLoginHref(door: JoinDoorKey, stage = false): string {
  return `/login?next=${encodeURIComponent(doorLandingPath(door, stage))}`;
}
