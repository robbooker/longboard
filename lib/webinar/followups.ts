import type { WebinarSegment } from "@/lib/webinar/segments";

/**
 * AFTER-WEBINAR FOLLOW-UP EMAILS for "The Second Paycheck Protocol" (start 2026-12-18T17:00:00Z,
 * Friday December 18, 12:00 PM Eastern). This is the ONE place the follow-ups are defined.
 *
 * Liz writes the copy. Until she does, every email below is a PLACEHOLDER. The sender refuses
 * to send any email with "[DRAFT]" or "Placeholder" (any case) anywhere a reader would see it:
 * subject, preview, greeting, body, button label, text after the button or sign-off (a dry run
 * still counts it). To make an email ready: replace all its words, with no "[DRAFT]" left.
 *
 * How sending works (lib/webinar/followupEngine.ts):
 *  - At an email's send time, a person gets it if the group they are in AT THAT MOMENT is in its
 *    `segments` list. Groups: bought, clicked_offer, reached_offer, left_early, no_show (see
 *    lib/webinar/segments.ts). Someone who buys is in "bought" from then on, so they only ever
 *    get emails whose list includes "bought".
 *  - Each email goes to a person at most once.
 *  - An email can go out from its send time until 12 hours later, then it is closed (if sending
 *    is switched on late, old emails are not sent).
 *  - One email per person per send time: if someone could get two emails that are both open,
 *    they get only the newer one, and an email with the same or an earlier send time than one
 *    they already got is skipped for them. Buyer emails (groups include "bought") are their own
 *    track: a sales email someone got earlier never stops their buyer email.
 *  - Nobody who unsubscribed gets any follow-up. Skipped entirely: spam-trap sign-ups and people
 *    who were already club members before the start.
 *  - People who signed up after an email's send time do not get that email.
 *
 * Fields:
 *  key          a short id, lower case letters, digits and _. Stored with each send: never rename
 *               an email once it has gone out (a renamed email would go out again).
 *  label        short name shown on the admin page.
 *  segments     the groups that get it.
 *  sendAtIso    send time as an exact UTC time (Eastern time in the comment beside it).
 *  subject, preview (inbox preview line), greeting, body (paragraphs above the button),
 *  buttonLabel, buttonTarget ("briefing" = the person's own briefing page link, "offer" = the
 *  offer checkout link), afterButton (paragraphs below the button), signOff.
 *  In greeting, body and afterButton, {firstName} becomes the person's first name and
 *  **words** are shown in bold.
 *
 * Every follow-up gets an unsubscribe link at the bottom automatically.
 */

export type WebinarFollowupButtonTarget = "briefing" | "offer";

export interface WebinarFollowupDefinition {
  key: string;
  label: string;
  segments: readonly WebinarSegment[];
  sendAtIso: string;
  subject: string;
  preview: string;
  greeting: string;
  body: readonly string[];
  buttonLabel: string;
  buttonTarget: WebinarFollowupButtonTarget;
  afterButton: readonly string[];
  signOff: string;
}

export const WEBINAR_FOLLOWUP_DRAFT_PREFIX = "[DRAFT]";

export const WEBINAR_FOLLOWUPS: readonly WebinarFollowupDefinition[] = [
  {
    key: "buyer_thanks",
    label: "Thank you, buyers",
    segments: ["bought"],
    sendAtIso: "2026-12-18T20:00:00Z", // Friday December 18, 3:00 PM Eastern
    subject: "[DRAFT] Thank you for joining",
    preview: "[DRAFT] A quick thank-you from Rob.",
    greeting: "Hi {firstName},",
    body: [
      "[DRAFT] Placeholder: Liz's thank-you for people who joined the Booker Stock Club from the briefing goes here.",
      "[DRAFT] The replay of **the briefing** stays on your page.",
    ],
    buttonLabel: "Open your briefing page",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "replay_no_show",
    label: "Replay, did not watch",
    segments: ["no_show"],
    sendAtIso: "2026-12-18T23:00:00Z", // Friday December 18, 6:00 PM Eastern
    subject: "[DRAFT] You missed it, here's the replay",
    preview: "[DRAFT] Your replay is ready.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's note for people who signed up but never opened the briefing goes here."],
    buttonLabel: "Watch the replay",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "replay_left_early",
    label: "Pick up where you left off",
    segments: ["left_early"],
    sendAtIso: "2026-12-18T23:00:00Z", // Friday December 18, 6:00 PM Eastern
    subject: "[DRAFT] Pick up where you left off",
    preview: "[DRAFT] The best part is still ahead.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's note for people who left before the offer goes here."],
    buttonLabel: "Finish the briefing",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "offer_recap",
    label: "Offer recap",
    segments: ["reached_offer", "clicked_offer"],
    sendAtIso: "2026-12-18T23:00:00Z", // Friday December 18, 6:00 PM Eastern
    subject: "[DRAFT] About the offer",
    preview: "[DRAFT] Everything in one place.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's offer recap for people who saw the offer and did not buy goes here."],
    buttonLabel: "Join the Booker Stock Club",
    buttonTarget: "offer",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "day2_replay",
    label: "Day 2 replay reminder",
    segments: ["clicked_offer", "reached_offer", "left_early", "no_show"],
    sendAtIso: "2026-12-19T15:00:00Z", // Saturday December 19, 10:00 AM Eastern
    subject: "[DRAFT] The replay is still up",
    preview: "[DRAFT] Watch it this weekend.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's day-two reminder for everyone who did not buy goes here."],
    buttonLabel: "Open your briefing page",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "last_call",
    label: "Last call",
    segments: ["clicked_offer", "reached_offer", "left_early"],
    sendAtIso: "2026-12-20T15:00:00Z", // Sunday December 20, 10:00 AM Eastern
    subject: "[DRAFT] Last call",
    preview: "[DRAFT] The offer closes soon.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's last-call email for everyone who watched and did not buy goes here."],
    buttonLabel: "Join the Booker Stock Club",
    buttonTarget: "offer",
    afterButton: [],
    signOff: "Rob",
  },
];
