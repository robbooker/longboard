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
 * The plan (Liz, approved): nine emails, listed below in send order. All times Eastern.
 *    no_show        Fri 4:00 PM, Sat 10:00 AM
 *    left_early     Fri 6:00 PM, Sun 10:00 AM
 *    reached_offer  Fri 6:00 PM, Sun 10:00 AM
 *    clicked_offer  Fri 6:00 PM, Sat 10:00 AM
 *    reached_offer and clicked_offer: Fri Jan 1 10:00 AM, the last-chance DEADLINE email (the
 *                   briefing closes after January 2)
 *    bought         nothing: buyers get no follow-ups.
 *  Every button goes to the person's own briefing page.
 *
 * LIMITS (only emails really sent count: a dry run sends and records nothing, and a send that
 * failed does not count):
 *  - PER PERSON: WEBINAR_FOLLOWUP_MAX_PER_PERSON (below, now 3) is the one number to change.
 *    Nobody is sent more than that many follow-ups for this webinar, even if they move between
 *    groups (for example a no-show who later watches to the offer). The deadline email
 *    (`deadline: true`) does not count and is not stopped by it: someone who already had 3 still
 *    gets the deadline email if it is for their group.
 *  - PER DAY: at most one follow-up per person per calendar day in Eastern time, deadline email
 *    included. An email's day is the Eastern date of its send time (sendAtIso). Example: someone
 *    who got the Friday 4 PM no-show email and then watched does not get the Friday 6 PM
 *    left-early email; their next one is Sunday's.
 *
 * How sending works (lib/webinar/followupEngine.ts):
 *  - At an email's send time, a person gets it if the group they are in AT THAT MOMENT is in its
 *    `segments` list. Groups: bought, clicked_offer, reached_offer, left_early, no_show (see
 *    lib/webinar/segments.ts). Someone who buys is in "bought" from then on, so they only ever
 *    get emails whose list includes "bought".
 *  - Each email goes to a person at most once, within the two limits above.
 *  - An email can go out from its send time until 12 hours later, then it is closed (if sending
 *    is switched on late, old emails are not sent).
 *  - Never an older email after a newer one: if someone could get two emails that are both open,
 *    they get only the newer one, and an email with the same or an earlier send time than one
 *    they already got (or that failed for them) is skipped for them. Together with the per-day
 *    limit this means one email per send time. (The plan has no emails for buyers; if one is
 *    ever added, i.e. its groups include "bought", it is its own track for this older/newer
 *    check, but the per-day and per-person limits still apply to it.)
 *  - WATCHING: anyone with watch activity (a saved watch position, their first watch or an offer
 *    click) at or after an email's send time minus 60 minutes is skipped for THAT email, for
 *    good: it is not sent to them later in its window. Tied to the scheduled send time, so the
 *    answer is the same all through the window. Applies to every follow-up, deadline included.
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
 *  deadline     optional, true only for the last-chance deadline email: not counted in, and not
 *               stopped by, the per-person limit (the per-day limit still applies).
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
  /** The last-chance deadline email: outside the per-person limit (see the header). */
  deadline?: boolean;
}

export const WEBINAR_FOLLOWUP_DRAFT_PREFIX = "[DRAFT]";

/** The most follow-ups (not counting the deadline email) one person can be sent for this webinar (see the header). */
export const WEBINAR_FOLLOWUP_MAX_PER_PERSON = 3;

export const WEBINAR_FOLLOWUPS: readonly WebinarFollowupDefinition[] = [
  {
    key: "no_show_1",
    label: "No-show: Friday afternoon",
    segments: ["no_show"],
    sendAtIso: "2026-12-18T21:00:00Z", // Friday December 18, 4:00 PM Eastern
    subject: "[DRAFT] You missed it, the briefing is still on your page",
    preview: "[DRAFT] Your briefing is waiting.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's note for people who signed up but did not watch (first note, Friday afternoon) goes here."],
    buttonLabel: "Watch the briefing",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "left_early_1",
    label: "Left early: Friday evening",
    segments: ["left_early"],
    sendAtIso: "2026-12-18T23:00:00Z", // Friday December 18, 6:00 PM Eastern
    subject: "[DRAFT] Pick up where you left off",
    preview: "[DRAFT] The best part is still ahead.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's note for people who left before the offer (first note, Friday evening) goes here."],
    buttonLabel: "Watch the briefing",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "reached_offer_1",
    label: "Reached offer: Friday evening",
    segments: ["reached_offer"],
    sendAtIso: "2026-12-18T23:00:00Z", // Friday December 18, 6:00 PM Eastern
    subject: "[DRAFT] About what you saw at the end",
    preview: "[DRAFT] Everything in one place.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's note for people who watched to the offer and did not click (first note, Friday evening) goes here."],
    buttonLabel: "Watch the briefing",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "clicked_offer_1",
    label: "Clicked offer: Friday evening",
    segments: ["clicked_offer"],
    sendAtIso: "2026-12-18T23:00:00Z", // Friday December 18, 6:00 PM Eastern
    subject: "[DRAFT] You were nearly in",
    preview: "[DRAFT] A few answers before you decide.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's note for people who clicked the offer and did not buy (first note, Friday evening) goes here."],
    buttonLabel: "Watch the briefing",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "no_show_2",
    label: "No-show: Saturday morning",
    segments: ["no_show"],
    sendAtIso: "2026-12-19T15:00:00Z", // Saturday December 19, 10:00 AM Eastern
    subject: "[DRAFT] The briefing is still up",
    preview: "[DRAFT] Watch it this weekend.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's note for people who still have not watched (second note, Saturday morning) goes here."],
    buttonLabel: "Watch the briefing",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "clicked_offer_2",
    label: "Clicked offer: Saturday",
    segments: ["clicked_offer"],
    sendAtIso: "2026-12-19T15:00:00Z", // Saturday December 19, 10:00 AM Eastern
    subject: "[DRAFT] Still thinking it over?",
    preview: "[DRAFT] Your briefing page has it all.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's note for people who clicked the offer and did not buy (second note, Saturday) goes here."],
    buttonLabel: "Watch the briefing",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "left_early_2",
    label: "Left early: Sunday",
    segments: ["left_early"],
    sendAtIso: "2026-12-20T15:00:00Z", // Sunday December 20, 10:00 AM Eastern
    subject: "[DRAFT] The part you missed",
    preview: "[DRAFT] Worth the rest of the watch.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's note for people who left before the offer (second note, Sunday) goes here."],
    buttonLabel: "Watch the briefing",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "reached_offer_2",
    label: "Reached offer: Sunday",
    segments: ["reached_offer"],
    sendAtIso: "2026-12-20T15:00:00Z", // Sunday December 20, 10:00 AM Eastern
    subject: "[DRAFT] A quick follow-up",
    preview: "[DRAFT] One more look this weekend.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's note for people who watched to the offer and did not click (second note, Sunday) goes here."],
    buttonLabel: "Watch the briefing",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
  {
    key: "reached_offer_last",
    label: "Last chance (deadline)",
    segments: ["reached_offer", "clicked_offer"],
    sendAtIso: "2027-01-01T15:00:00Z", // Friday January 1, 10:00 AM Eastern (the briefing closes after January 2)
    deadline: true,
    subject: "[DRAFT] Last chance",
    preview: "[DRAFT] The briefing closes after January 2.",
    greeting: "Hi {firstName},",
    body: ["[DRAFT] Placeholder: Liz's last-chance note before the deadline, for everyone who reached the offer or clicked it and did not buy, goes here."],
    buttonLabel: "Watch the briefing",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: "Rob",
  },
];
