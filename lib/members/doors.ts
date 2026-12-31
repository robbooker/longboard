import { bookerTitle } from "@/lib/bookerTitle";
import { chatName } from "@/lib/chatDisplayName";
import type { EntitlementKey } from "@/lib/memberAccess";
import { isReservedChatName, type ChatRoom } from "@/lib/publicChat";
import { CHAT_LOGIN_PAGES, chatPageReturnPath, INNER_CIRCLE_ROOM_PATH } from "@/lib/chatLoginPage";

/**
 * #545/#549: email-code sign-in doors. Pure config + strict allow-list helpers (no server imports,
 * safe in both server routes and client components). Each door reuses the same code table, rate
 * limits, session cookie and chat-name step; only the required entitlement, wording, open/closed
 * policy and landing differ. Adding another door (e.g. Inner Circle) is one more entry here.
 */
export const JOIN_DOOR_KEYS = ["club", "rockwell", "ic", "public"] as const;
export type JoinDoorKey = (typeof JOIN_DOOR_KEYS)[number];

export type JoinDoor = {
  key: JoinDoorKey;
  /** Any one active entitlement in this list opens this door (for closed doors) or is granted (for open doors). */
  entitlements: readonly EntitlementKey[];
  /** #549: true when anyone with a verified email may enter and receive `grantEntitlement`. */
  open: boolean;
  /** #549: true when step 1 asks for the visitor's name alongside their email. */
  collectsName: boolean;
  /** #549: entitlement key granted on code verification when `open` is true. */
  grantEntitlement?: EntitlementKey;
  /** #549: note saved on the public-door entitlement row. */
  grantNote?: string;
  /** Landing path after sign-in (before optional &stage=1). */
  landingPath: string;
  /** Optional alternate landing path when ?stage=1 is passed (e.g. IC door lands on ic-webinar&stage=1). */
  stageLandingPath?: string;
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
  /** Optional line after the lead's list (JoinClub's leadItems), e.g. the club's "Sign in once" line. */
  leadAfter?: string;
  /** Email step copy. */
  emailHeading: string;
  emailPrompt: string;
  /** Code and name submit button labels. */
  codeButton: string;
  nameButton: string;
  /** Message when the email is not entitled for this door. */
  notFoundMessage: string;
  noAccessMessage: string;
  /** Message when the email belongs to an existing account (members know it as their Rob Booker account). */
  longboardMessage: string;
  /** Footer left text. */
  footerLabel: string;
  /** Code email wording and Resend tag. */
  codeEmailEyebrow: string;
  codeEmailTag: string;
  codeEmailSubject: (code: string) => string;
  codeEmailText: (code: string) => string;
  codeEmailHtmlNote?: string;
};

/** How many digits an emailed sign-in code has. */
export const CODE_DIGITS = 8;
/** The length codes had before they grew to eight digits. The page still lets one be sent in, to be told codes are eight digits now. */
export const OLD_CODE_DIGITS = 6;

export const JOIN_DOORS: Record<JoinDoorKey, JoinDoor> = {
  club: {
    key: "club",
    entitlements: ["gainers", "club-room", "reader"],
    open: false,
    collectsName: false,
    landingPath: "/chat?room=club",
    supportsStage: false,
    supportsCheckout: true,
    suggestNameOnVerify: false,
    sessionAccess: { entitlement: "club-room" },
    pageTitle: bookerTitle("Join the Club"),
    pageDescription: "Create your Booker Stock Club chat sign-in with the email you bought with.",
    wordmarkLetter: "B",
    wordmark: "BOOKER STOCK CLUB",
    eyebrow: "WELCOME TO THE CLUB",
    heading: "Let\u2019s open your club chat.",
    // The list itself comes from clubItems (lib/members/welcome.ts), passed in by app/join/club/page.tsx.
    lead: "Your membership comes with:",
    leadAfter: "Sign in once with the email you bought with.",
    emailHeading: "Your purchase email",
    emailPrompt: "We\u2019ll email you an eight-digit code. No password needed.",
    codeButton: "Open the club chat",
    nameButton: "Go to the Booker Stock Club room",
    notFoundMessage: "We can't find a Booker Stock Club purchase for that email yet.",
    noAccessMessage: "That purchase doesn't include chat access right now. Write to us and we'll sort it out.",
    longboardMessage: "Sign in with your Rob Booker account using this email; your club membership is already on your account.",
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
    open: false,
    collectsName: false,
    landingPath: "/chat?room=rockwell",
    supportsStage: true,
    supportsCheckout: false,
    suggestNameOnVerify: true,
    sessionAccess: { room: "rockwell" },
    pageTitle: bookerTitle("Rockwell Team"),
    pageDescription: "Sign in to the Rockwell Team rooms in Rob Booker Chat.",
    wordmarkLetter: "R",
    wordmark: "ROCKWELL TEAM",
    eyebrow: "ROB BOOKER CHAT",
    heading: "Rockwell Team",
    lead: "Enter the email you use with the Rockwell Team. We'll email you an eight-digit code.",
    emailHeading: "Your Rockwell Team email",
    emailPrompt: "We\u2019ll email you an eight-digit code. No password needed.",
    codeButton: "Open Rockwell Team chat",
    nameButton: "Go to the Rockwell room",
    notFoundMessage:
      "We couldn't find that email on the Rockwell Team list. Use the email you signed up with, or reply to your Rockwell Team email for help.",
    noAccessMessage:
      "We couldn't find that email on the Rockwell Team list. Use the email you signed up with, or reply to your Rockwell Team email for help.",
    longboardMessage: "Sign in with your Rob Booker account using this email; your Rockwell Team rooms are already on your account.",
    footerLabel: "ROCKWELL TEAM \u00b7 ROB BOOKER CHAT",
    codeEmailEyebrow: "Rockwell Team",
    codeEmailTag: "rockwell-sign-in",
    codeEmailSubject: (code) => `${code} is your Rockwell Team code`,
    codeEmailText: (code) =>
      `Your Rockwell Team sign-in code is ${code}\n\nIt works for 10 minutes. If you didn't ask for it, you can ignore this email.`,
  },
  ic: {
    key: "ic",
    entitlements: ["ic"],
    open: false,
    collectsName: false,
    landingPath: "/chat?room=ic-chat",
    stageLandingPath: "/chat?room=ic-webinar&stage=1",
    supportsStage: true,
    supportsCheckout: false,
    suggestNameOnVerify: true,
    sessionAccess: { room: "ic-chat" },
    pageTitle: bookerTitle("IC Short Sellers"),
    pageDescription: "Sign in to the IC Short Sellers rooms in Rob Booker Chat.",
    wordmarkLetter: "I",
    wordmark: "IC SHORT SELLERS",
    eyebrow: "ROB BOOKER CHAT",
    heading: "IC Short Sellers",
    lead: "Enter the email you use with the Inner Circle. We'll email you an eight-digit code.",
    emailHeading: "Your Inner Circle email",
    emailPrompt: "We\u2019ll email you an eight-digit code. No password needed.",
    codeButton: "Open IC Short Sellers chat",
    nameButton: "Go to IC Short Sellers",
    notFoundMessage:
      "We couldn't find that email on the IC Short Sellers list. Use the email you signed up with, or reply to your Inner Circle email for help.",
    noAccessMessage:
      "We couldn't find that email on the IC Short Sellers list. Use the email you signed up with, or reply to your Inner Circle email for help.",
    longboardMessage: "Sign in with your Rob Booker account using this email; your IC Short Sellers rooms are already on your account.",
    footerLabel: "IC SHORT SELLERS \u00b7 ROB BOOKER CHAT",
    codeEmailEyebrow: "IC Short Sellers",
    codeEmailTag: "ic-sign-in",
    codeEmailSubject: (code) => `${code} is your IC Short Sellers code`,
    codeEmailText: (code) =>
      `Your IC Short Sellers sign-in code is ${code}\n\nIt works for 10 minutes. If you didn't ask for it, you can ignore this email.`,
  },
  public: {
    key: "public",
    entitlements: ["public-webinar"],
    open: true,
    collectsName: true,
    grantEntitlement: "public-webinar",
    grantNote: "Public webinar sign-up",
    landingPath: "/chat?room=public-webinar",
    supportsStage: true,
    supportsCheckout: false,
    suggestNameOnVerify: true,
    sessionAccess: { room: "public-webinar" },
    pageTitle: bookerTitle("Join the webinar"),
    pageDescription: "Enter your name and email to join the live webinar in Rob Booker Chat.",
    wordmarkLetter: "R",
    wordmark: "ROB BOOKER CHAT",
    eyebrow: "ROB BOOKER \u00b7 WEBINAR",
    heading: "Join the webinar",
    lead: "Enter your name and email. We'll email you an eight-digit code to get in.",
    emailHeading: "Your name and email",
    emailPrompt: "We\u2019ll email you an eight-digit code. No password needed.",
    codeButton: "Join the webinar",
    nameButton: "Enter the webinar room",
    notFoundMessage: "We couldn't start your webinar sign-in. Please try again.",
    noAccessMessage: "We couldn't open the webinar room right now. Please try again.",
    longboardMessage: "Sign in with your Rob Booker account using this email; you already have access to the webinar room on your account.",
    footerLabel: "ROB BOOKER \u00b7 WEBINAR",
    codeEmailEyebrow: "Rob Booker \u00b7 Webinar",
    codeEmailTag: "public-webinar-sign-in",
    codeEmailSubject: (code) => `${code} is your webinar sign-in code`,
    codeEmailText: (code) =>
      `Your webinar sign-in code is ${code}\n\nThis code was requested for a webinar sign-in. It works for 10 minutes. If this wasn't you, you can ignore this email.`,
    codeEmailHtmlNote:
      "This code was requested for a webinar sign-in. It works for 10 minutes. If this wasn't you, you can ignore this email.",
  },
};

const OPEN_DOOR_LINK_RE = /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.[a-z]{2,}\b)/i;
const OPEN_DOOR_NAME_CHARS_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.'‘’-]*$/u;

/**
 * #549: validate a visitor's name on an open door (1–60 chars, no links, checked against
 * chat-name rules). Returns the trimmed normalized name, or null when invalid.
 */
export function parseOpenDoorName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (name.length < 1 || name.length > 60) return null;
  if (OPEN_DOOR_LINK_RE.test(name)) return null;
  if (!OPEN_DOOR_NAME_CHARS_RE.test(name)) return null;
  if (isReservedChatName(name)) return null;
  if (name.length >= 2 && name.length <= 28) return chatName(name);
  if (name.length === 1) return name;
  // 29–60 chars: verify every word passes chatName's content rules.
  for (const part of name.split(/\s+/)) {
    const probe = part.length >= 2 ? part.slice(0, 28) : `${part}a`;
    if (chatName(probe) === null) return null;
  }
  return name;
}

/** Strict allow-list: missing defaults to "club" for existing clients; anything unknown is null. */
export function parseJoinDoor(value: unknown): JoinDoorKey | null {
  if (value === undefined || value === null) return "club";
  if (typeof value !== "string") return null;
  return (JOIN_DOOR_KEYS as readonly string[]).includes(value) ? (value as JoinDoorKey) : null;
}

// The ?stage= flag's parser lives with the sign-in page's other query rules (shared, no chat area).
export { parseJoinStage } from "@/lib/chatLoginPage";

/** Whether a person's active entitlement keys satisfy this door. */
export function doorHasEntitlement(door: JoinDoorKey, keys: readonly string[]): boolean {
  const required = JOIN_DOORS[door].entitlements;
  return keys.some((key) => (required as readonly string[]).includes(key));
}

/** Landing path for a door, carrying &stage=1 only when the door supports it and stage is strict "1". */
export function doorLandingPath(door: JoinDoorKey, stage = false): string {
  const config = JOIN_DOORS[door];
  if (config.supportsStage && stage) return config.stageLandingPath ?? `${config.landingPath}&stage=1`;
  return config.landingPath;
}

/**
 * Liz, 12-18: where a /join/club email sign-in may return to instead of the club room. Only the
 * Inner Circle upgrade page with its source, matched as whole exact strings, so nothing off-site,
 * absolute or unexpected can ride along (anything else is null: the door's usual landing).
 * Also a known chat page (/chat?page=free-willy, lib/chatLoginPage.ts), for a signed-out visitor
 * who opened that page's link: the same whole-string match against a fixed list. And the BSC Inner
 * Circle room, whose link members get by email before each Q&A (the room checks who may open it).
 */
export const JOIN_NEXT_ALLOWED: readonly string[] = [
  "/chat/upgrade?src=app",
  "/chat/upgrade?src=email",
  ...CHAT_LOGIN_PAGES.map((page) => `/chat?page=${page}`),
  INNER_CIRCLE_ROOM_PATH,
  `${INNER_CIRCLE_ROOM_PATH}&stage=1`,
];
export function parseJoinNext(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Not in the list: a link to one live chart, whose stock and time frame differ. Only the whole exact address counts.
  return JOIN_NEXT_ALLOWED.includes(value) || chatPageReturnPath(value.slice("/chat?page=".length)) === value ? value : null;
}

/** Longboard sign-in link that returns the member to this door's landing path. */
export function doorLongboardLoginHref(door: JoinDoorKey, stage = false): string {
  return `/login?next=${encodeURIComponent(doorLandingPath(door, stage))}`;
}
