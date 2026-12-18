import type { WebinarSegment } from "@/lib/webinar/segments";

/**
 * AFTER-WEBINAR FOLLOW-UP EMAILS for "The Second Paycheck Protocol" (start 2026-12-18T17:00:00Z,
 * Friday December 18, 12:00 PM Eastern). This is the ONE place the follow-ups are defined.
 * Version 2 (Liz, approved 2026-12-16): calendar emails plus "triggered" emails when someone
 * moves up a group.
 *
 * Liz writes the copy. The four no-show emails are her final copy (~/Documents/webinar-specs/
 * copy-seq01-no-show.md, her emails 01, 02, 10, 11: no greeting line, two-line sign-off). Every
 * other email below is still a PLACEHOLDER until her copy for it arrives. The sender refuses
 * to send any email with "[DRAFT]" or "Placeholder" (any case) anywhere a reader would see it:
 * subject, preview, greeting, body, button label, text after the button or sign-off (a dry run
 * still counts it). To make an email ready: replace all its words, with no "[DRAFT]" left.
 *
 * THE PLAN (all times Eastern; every button goes to the person's own briefing page):
 *    no_show        Fri Dec 18 6:00 PM, Sat Dec 19 10:00 AM, Tue Dec 22 10:00 AM, Mon Dec 28 10:00 AM
 *    left_early     Fri Dec 18 6:00 PM*, Sun Dec 20 10:00 AM, Tue Dec 22 10:00 AM, Mon Dec 28 10:00 AM
 *    reached_offer  Fri Dec 18 6:00 PM*, Sun Dec 20 10:00 AM, Tue Dec 22 10:00 AM, Mon Dec 28 10:00 AM
 *    clicked_offer  Fri Dec 18 6:00 PM*, Sat Dec 19 10:00 AM, Tue Dec 22 10:00 AM, Mon Dec 28 10:00 AM
 *    everyone above Fri Jan 1 10:00 AM, the last-chance DEADLINE email (the briefing closes after
 *                   January 2). Liz's plan lists it at the end of every group, no-show included.
 *    bought         nothing: buyers get no follow-ups.
 *  * = the group's FIRST email (`trigger: true`), see "Triggered emails" below.
 *
 * CALENDAR EMAILS. At an email's send time, a person gets it if the group they are in AT THAT
 * MOMENT is in its `segments` list. Groups: bought, clicked_offer, reached_offer, left_early,
 * no_show (lib/webinar/segments.ts); a person is always in their MOST ADVANCED group, so someone
 * who leaves the no-show group stops getting no-show emails at once. A calendar email can go
 * out from its send time until FOLLOWUP_SEND_WINDOW_HOURS later (and never in quiet hours), then
 * it is closed: dates that have passed are skipped, never sent late. People who signed up after
 * its send time do not get it.
 *
 * TRIGGERED EMAILS (the group's first email, `trigger: true`; one each for left_early,
 * reached_offer and clicked_offer; no-show needs none, everyone starts there). The first email of
 * a group goes to each person in the group ONCE, as soon as BOTH:
 *   - its calendar time has come (Fri Dec 18 6 PM), and
 *   - they have stopped watching: no watch activity for FOLLOWUP_TRIGGER_DELAY_MINUTES.
 * So people who were in the group by 5 PM Friday get it at 6 PM Friday like a calendar email,
 * and anyone who moves up later (any date) gets it about an hour after they stop watching.
 * Because the trigger waits for them to stop, someone who passes through several groups in one
 * sitting only gets the first email of the group they end in. It is the same email (same key)
 * either way, so nobody gets a group's first message twice. A triggered email stays valid for
 * FOLLOWUP_TRIGGER_VALID_HOURS after they became due (long enough to wait out quiet hours and the
 * one-per-day limit, see below); if it still has not gone by then (for example sending was off),
 * it is dropped until they watch again. It is not sent once a later email of the same group has
 * gone to them. After it, they get the group's remaining calendar emails that are still ahead:
 * the one-per-day limit means never another one the same Eastern day, and passed dates are
 * skipped. Their old group's emails stop because they are no longer in it.
 *
 * LIMITS (only emails really sent count: a dry run sends and records nothing, and a send that
 * failed does not count). The numbers are the plain settings just below.
 *  - PER DAY: at most FOLLOWUP_MAX_PER_DAY follow-up per person per calendar day in Eastern time
 *    (the day it was really sent), deadline email included. A triggered email held by this waits
 *    for the next morning (if they are still in that group).
 *  - PER PERSON: at most WEBINAR_FOLLOWUP_MAX_PER_PERSON follow-ups, across all groups. The
 *    deadline email (`deadline: true`) does not count and is not stopped by it. EXCEPTION: the
 *    clicked-offer first email (`overCapOnce: true`, sent when someone first clicks the offer)
 *    may go even to someone who already had the most, FOLLOWUP_CLICKED_OFFER_EXTRA extra, once.
 *  - QUIET HOURS: nothing is sent from FOLLOWUP_QUIET_START_HOUR_ET until
 *    FOLLOWUP_QUIET_END_HOUR_ET Eastern. A trigger that comes due overnight waits until 8 AM.
 *  - DEADLINE DAY: on the deadline email's Eastern day, nothing else goes to a person who is due
 *    it until it has gone (then the per-day limit holds the rest to the next day).
 *  - WATCHING (calendar emails only): anyone with watch activity (a saved watch position, their
 *    first watch or an offer click) at or after the send time minus FOLLOWUP_WATCHING_SKIP_MINUTES
 *    is skipped for THAT email, for good. Triggered emails instead wait for them to stop.
 *  - Nobody who bought, unsubscribed, was a spam-trap sign-up, or was already a club member
 *    before the start gets any follow-up. Nothing is sent once the briefing has closed.
 *  - If two emails are due for someone at once: the deadline email first, then the group's first
 *    email, then the newest calendar email. One email per person per run.
 *
 * Fields:
 *  key          a short id, lower case letters, digits and _. Stored with each send: never rename
 *               an email once it has gone out (a renamed email would go out again).
 *  label        short name shown on the admin page.
 *  segments     the groups that get it.
 *  sendAtIso    send time as an exact UTC time (Eastern time in the comment beside it).
 *  trigger      optional, true only for a group's first email (see "Triggered emails").
 *  overCapOnce  optional, true only for the clicked-offer first email (the one extra over the limit).
 *  deadline     optional, true only for the last-chance deadline email: not counted in, and not
 *               stopped by, the per-person limit (the per-day limit still applies).
 *  subject, preview (inbox preview line), greeting, body (paragraphs above the button),
 *  buttonLabel, buttonTarget ("briefing" = the person's own briefing page link, "offer" = the
 *  offer checkout link), afterButton (paragraphs below the button), signOff.
 *  In greeting, body and afterButton, {firstName} becomes the person's first name and
 *  **words** are shown in bold. An empty greeting ("") leaves the greeting line out; a sign-off
 *  with "\n" is shown on several lines.
 *
 * Every follow-up gets an unsubscribe link at the bottom automatically, and its button link
 * carries the email's key so the admin page can count who clicked it.
 */

// ---- Settings (plain numbers; later editable on Liz's Follow-ups page) ----------------------

/** Quiet hours, Eastern: nothing is sent from 9 PM ... */
export const FOLLOWUP_QUIET_START_HOUR_ET = 21;
/** ... until 8 AM. A trigger that comes due overnight waits until then. */
export const FOLLOWUP_QUIET_END_HOUR_ET = 8;
/** A group's first email goes once the person has not watched for this long. */
export const FOLLOWUP_TRIGGER_DELAY_MINUTES = 60;
/**
 * A triggered email stays sendable this long after it became due. The usual longest wait is just
 * under 24 hours (due right after 8 AM on a day they already had an email: next morning 8 AM); the
 * day before the deadline it can be just under 48 (held through the deadline day). Then it is
 * dropped (until they watch again), so switching sending on late never sends old triggers.
 */
export const FOLLOWUP_TRIGGER_VALID_HOURS = 48;
/** At most this many follow-ups per person per Eastern calendar day (deadline email included). */
export const FOLLOWUP_MAX_PER_DAY = 1;
/** The most follow-ups (not counting the deadline email) one person can be sent for this webinar. */
export const WEBINAR_FOLLOWUP_MAX_PER_PERSON = 5;
/** The clicked-offer first email may go this many over the limit above (once). */
export const FOLLOWUP_CLICKED_OFFER_EXTRA = 1;
/** A calendar email can go out from its send time until this many hours later, never later. */
export const FOLLOWUP_SEND_WINDOW_HOURS = 12;
/** Calendar emails skip anyone with watch activity this close before the send time (or later). */
export const FOLLOWUP_WATCHING_SKIP_MINUTES = 60;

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
  /** The group's first email: also sent on its own when someone moves up into the group (see the header). */
  trigger?: boolean;
  /** The clicked-offer first email: may go FOLLOWUP_CLICKED_OFFER_EXTRA over the per-person limit. */
  overCapOnce?: boolean;
  /** The last-chance deadline email: outside the per-person limit (see the header). */
  deadline?: boolean;
}

export const WEBINAR_FOLLOWUP_DRAFT_PREFIX = "[DRAFT]";

/**
 * A placeholder email (every word a reader sees says "[DRAFT]"/"Placeholder", so it is never sent).
 * When Liz's copy for an email arrives, replace its draft(...) call with a full object:
 * { key, label, segments, sendAtIso, subject, preview, greeting, body, buttonLabel, buttonTarget,
 *   afterButton, signOff } plus trigger / overCapOnce / deadline where it has them now.
 */
const draft = (label: string, subject: string, preview: string, note: string, extra: Partial<WebinarFollowupDefinition> & Pick<WebinarFollowupDefinition, "key" | "segments" | "sendAtIso">): WebinarFollowupDefinition => ({
  label,
  subject: `[DRAFT] ${subject}`,
  preview: `[DRAFT] ${preview}`,
  greeting: "Hi {firstName},",
  body: [`[DRAFT] Placeholder: ${note} goes here.`],
  buttonLabel: "Watch the briefing",
  buttonTarget: "briefing",
  afterButton: [],
  signOff: "Rob",
  ...extra,
});

/** Liz's sign-off on her emails: two lines. */
const LIZ_SIGN_OFF = "I love the heck out of you,\nRob";

export const WEBINAR_FOLLOWUPS: readonly WebinarFollowupDefinition[] = [
  // Liz's Email 01, revised copy (batch 1, 2026-12-18).
  {
    key: "no_show_1",
    label: "No-show 01: Friday evening",
    segments: ["no_show"],
    sendAtIso: "2026-12-18T23:00:00Z", // Friday December 18, 6:00 PM Eastern
    subject: "I left it up for you.",
    preview: "It'll take less than 10 minutes of your time.",
    greeting: "",
    body: [
      "I've been asking myself a question lately.",
      "How much should it cost someone to learn how to trade?",
      "I think you're going to like the answer I came up with.",
      "I put together a little presentation that's less than 10 minutes long. And if you missed it today, I left it up for you.",
    ],
    buttonLabel: "Watch the briefing →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 03, revised copy (batch 1, 2026-12-18).
  {
    key: "left_early_1",
    label: "Left early 03: first (Friday evening, or 1 hour after they stop)",
    segments: ["left_early"],
    sendAtIso: "2026-12-18T23:00:00Z", // Friday December 18, 6:00 PM Eastern
    trigger: true,
    subject: "A little thing I thought you'd appreciate.",
    preview: "Something I use in my own trading.",
    greeting: "",
    body: [
      "I don't want to just give you the name of a stock.",
      "I'd like you to understand why I'm interested in it in the first place.",
      "And there's something I use in my own trading that I've decided to share with you.",
      "I talk a little bit about that in **The \"Second Paycheck\" Protocol.**",
      "If you didn't get a chance to finish it, you can pick up right where you left off.",
    ],
    buttonLabel: "Continue watching →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 05 (copy-seq03-reached-offer.md), final copy.
  {
    key: "reached_offer_1",
    label: "Reached offer 05: first (Friday evening, or 1 hour after they stop)",
    segments: ["reached_offer"],
    sendAtIso: "2026-12-18T23:00:00Z", // Friday December 18, 6:00 PM Eastern
    trigger: true,
    subject: "I'd like to spend Monday morning with you.",
    preview: "Before the stock market opens.",
    greeting: "",
    body: [
      "Every Monday morning at 8 Eastern, I get together with members of the **Booker Stock Club** to look at stocks before the market opens.",
      "It's one of my favorite parts of the week.",
      "I'd love to have you there.",
    ],
    buttonLabel: "Come spend Monday morning with me →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 08, revised copy (batch 1, 2026-12-18): adds "One time. Period."
  {
    key: "clicked_offer_1",
    label: "Clicked offer 08: first (Friday evening, or 1 hour after they stop)",
    segments: ["clicked_offer"],
    sendAtIso: "2026-12-18T23:00:00Z", // Friday December 18, 6:00 PM Eastern
    trigger: true,
    overCapOnce: true,
    subject: "Why just a dollar?",
    preview: "There's a reason I set it up this way.",
    greeting: "",
    body: [
      "I've spent a lot of years building cool things for traders.",
      "And one of the things I wanted to do with the **Booker Stock Club** was make it easy for just about anybody to come in and see what I do.",
      "That's why it's a dollar.",
      "One time. Period.",
      "I'd love to have you in there with me.",
    ],
    buttonLabel: "Join me for $1 →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 02 (copy-seq01-no-show.md), final copy.
  {
    key: "no_show_2",
    label: "No-show 02: Saturday morning",
    segments: ["no_show"],
    sendAtIso: "2026-12-19T15:00:00Z", // Saturday December 19, 10:00 AM Eastern
    subject: "I don't want to trade all day.",
    preview: "And I don't think you need to, either.",
    greeting: "",
    body: [
      "I love trading. But I don't want to spend my entire day doing it.",
      "There are other things I love doing, too.",
      "That's one of the reasons I focus on small-cap momentum stocks and what happens in the first couple of hours of the trading day.",
      "I talk about this in **The \"Second Paycheck\" Protocol.**",
      "The briefing is still up this weekend.",
    ],
    buttonLabel: "Watch the briefing →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 09 (copy-seq04-clicked-offer.md), final copy.
  {
    key: "clicked_offer_2",
    label: "Clicked offer 09: Saturday",
    segments: ["clicked_offer"],
    sendAtIso: "2026-12-19T15:00:00Z", // Saturday December 19, 10:00 AM Eastern
    subject: "A second paycheck.",
    preview: "It starts with learning something new.",
    greeting: "",
    body: [
      "I don't think you need to quit your job to become a trader.",
      "And I certainly don't think you need a hundred thousand dollars in a trading account to start learning.",
      "That's the whole idea behind **The \"Second Paycheck\" Protocol.**",
      "I'd love to help you learn a different way of looking at the stock market, one that doesn't require you to sit in front of a computer all day.",
      "And I'd love to help you get started on Monday.",
    ],
    buttonLabel: "Join me in the Booker Stock Club →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 04 (copy-seq02-left-early.md), final copy.
  {
    key: "left_early_2",
    label: "Left early 04: Sunday",
    segments: ["left_early"],
    sendAtIso: "2026-12-20T15:00:00Z", // Sunday December 20, 10:00 AM Eastern
    subject: "What if you started with $100?",
    preview: "Would you look at the stock market differently?",
    greeting: "",
    body: [
      "If I were starting out as a trader with $100, I wouldn't spend much time looking at the same stocks as the guys managing a billion dollars.",
      "I'd be looking in an entirely different part of the stock market.",
      "And there are some fascinating things happening in that little corner of the market.",
      "That's what I get into in **The \"Second Paycheck\" Protocol.**",
    ],
    buttonLabel: "Continue watching →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 06 (copy-seq03-reached-offer.md), final copy.
  {
    key: "reached_offer_2",
    label: "Reached offer 06: Sunday",
    segments: ["reached_offer"],
    sendAtIso: "2026-12-20T15:00:00Z", // Sunday December 20, 10:00 AM Eastern
    subject: "What's moving, and why?",
    preview: "Two of my favorite questions to ask in the morning.",
    greeting: "",
    body: [
      "One of my favorite things to do before the stock market opens is look at the stocks that are already moving.",
      "Sometimes it's a company I've never even heard of.",
      "And down the rabbit hole I go.",
      "I built a little tool called Gainers that helps me find these stocks.",
      "It's one of the things you get access to inside the **Booker Stock Club.**",
      "I'll be looking at it tomorrow morning.",
    ],
    buttonLabel: "Come see how it works →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 10 (copy-seq01-no-show.md), final copy.
  {
    key: "no_show_3",
    label: "No-show 10: Tuesday Dec 22",
    segments: ["no_show"],
    sendAtIso: "2026-12-22T15:00:00Z", // Tuesday December 22, 10:00 AM Eastern
    subject: "AI can't do everything.",
    preview: "But it's changing an awful lot of things.",
    greeting: "",
    body: [
      "I've been thinking a lot about what the next few years are going to look like.",
      "Especially for people who have spent years getting really good at their jobs.",
      "I think it's a pretty good time to learn something new.",
      "That's one of the reasons I put together **The \"Second Paycheck\" Protocol.**",
      "I wanted to share a different way of looking at the stock market.",
    ],
    buttonLabel: "Watch the briefing →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 12 (copy-seq02-left-early.md), final copy.
  {
    key: "left_early_3",
    label: "Left early 12: Tuesday Dec 22",
    segments: ["left_early"],
    sendAtIso: "2026-12-22T15:00:00Z", // Tuesday December 22, 10:00 AM Eastern
    subject: "What would I do if I had to start over?",
    preview: "Knowing what I know now about trading.",
    greeting: "",
    body: [
      "If I had to start all over again as a trader, there are a lot of things I would do differently.",
      "I'd certainly spend less money on trading software.",
      "I'd spend less time looking at charts.",
      "And I'd pay a lot more attention to a handful of stocks.",
      "That's a big part of what I wanted to share with you in **The \"Second Paycheck\" Protocol.**",
    ],
    buttonLabel: "Continue watching →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 14 (copy-seq03-reached-offer.md), final copy.
  // CHECK IF AN UPSELL IS ADDED: "I'm not going to charge you another dollar next month" is true
  // only while the $1 offer is a one-time charge (Liz, 12-16). Change this line with any upsell or renewal.
  {
    key: "reached_offer_3",
    label: "Reached offer 14: Tuesday Dec 22",
    segments: ["reached_offer"],
    sendAtIso: "2026-12-22T15:00:00Z", // Tuesday December 22, 10:00 AM Eastern
    subject: "What can you get for a dollar these days?",
    preview: "I've got something pretty cool for you.",
    greeting: "",
    body: [
      "A dollar won't get you much at the grocery store these days.",
      "But it'll get you into the **Booker Stock Club.**",
      "I'll send you the #1 stock I'm watching every trading morning, and you can join me before the market opens every Monday.",
      "And no, I'm not going to charge you another dollar next month.",
    ],
    buttonLabel: "Join me for $1 →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 16 (copy-seq04-clicked-offer.md), final copy.
  {
    key: "clicked_offer_3",
    label: "Clicked offer 16: Tuesday Dec 22",
    segments: ["clicked_offer"],
    sendAtIso: "2026-12-22T15:00:00Z", // Tuesday December 22, 10:00 AM Eastern
    subject: "There are thousands of stocks.",
    preview: "You don't need to pay attention to all of them.",
    greeting: "",
    body: [
      "One of the hardest things about trading is figuring out what to pay attention to.",
      "I used to think I needed to know what was going on with just about everything in the stock market.",
      "These days, I'm perfectly happy finding one really interesting stock to look at in the morning.",
      "And every trading morning, I share the one stock that's at the top of my list with members of the **Booker Stock Club.**",
      "I'd love for you to be one of them.",
    ],
    buttonLabel: "Come join me →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 11 (copy-seq01-no-show.md), final copy.
  {
    key: "no_show_4",
    label: "No-show 11: Monday Dec 28",
    segments: ["no_show"],
    sendAtIso: "2026-12-28T15:00:00Z", // Monday December 28, 10:00 AM Eastern
    subject: "What would you do with an extra paycheck?",
    preview: "I've been thinking about this a lot lately.",
    greeting: "",
    body: [
      "Pay off a credit card?",
      "Take your family somewhere you've always wanted to go?",
      "Or just worry a little less about money?",
      "I think there's something wonderful about learning a skill that could give you more options in life.",
      "That's what inspired me to put together **The \"Second Paycheck\" Protocol.**",
    ],
    buttonLabel: "Watch the briefing →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 13 (copy-seq02-left-early.md), final copy.
  {
    key: "left_early_4",
    label: "Left early 13: Monday Dec 28",
    segments: ["left_early"],
    sendAtIso: "2026-12-28T15:00:00Z", // Monday December 28, 10:00 AM Eastern
    subject: "You don't need another trading strategy.",
    preview: "At least not a complicated one.",
    greeting: "",
    body: [
      "I think some of the best things I've learned about trading have come from making things simpler, not more complicated.",
      "Fewer stocks. Fewer decisions. Less time in front of the computer.",
      "And a much better idea of what I'm looking for when the market opens.",
      "That's the kind of trading I want to show you in **The \"Second Paycheck\" Protocol.**",
    ],
    buttonLabel: "Continue watching →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 15 (copy-seq03-reached-offer.md), final copy.
  {
    key: "reached_offer_4",
    label: "Reached offer 15: Monday Dec 28",
    segments: ["reached_offer"],
    sendAtIso: "2026-12-28T15:00:00Z", // Monday December 28, 10:00 AM Eastern
    subject: "Let's do something different in 2027.",
    preview: "I'd love to be a part of your mornings.",
    greeting: "",
    body: [
      "I'd love for you to spend the first few trading days of 2027 with me.",
      "I'll show you the stocks I'm looking at, why I'm interested in them, and the tools I use to find them.",
      "You don't even have to place a trade.",
      "Just come hang out with me, ask questions, and see if this is something you'd enjoy doing.",
      "That's what the **Booker Stock Club** is there for.",
      "And for $1, you can come see what it's all about.",
      "Let's have some fun in 2027.",
    ],
    buttonLabel: "Come join me →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 17 (copy-seq04-clicked-offer.md), final copy.
  {
    key: "clicked_offer_4",
    label: "Clicked offer 17: Monday Dec 28",
    segments: ["clicked_offer"],
    sendAtIso: "2026-12-28T15:00:00Z", // Monday December 28, 10:00 AM Eastern
    subject: "You don't have to be good at this yet.",
    preview: "I certainly wasn't when I started.",
    greeting: "",
    body: [
      "I wish you could have seen me when I first started trading.",
      "Boy, did I have a lot to learn.",
      "And I would have loved to have somebody show me what they were doing every morning and explain why they were doing it.",
      "That's something I get to do now inside the **Booker Stock Club.**",
      "Whether you've been trading for twenty years or you've never bought a stock in your life, there's a place for you in there.",
      "I'd love to have you with us.",
    ],
    buttonLabel: "Come join me →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
  // Liz's Email 07 (copy-07-deadline.md), final copy: the shared last-chance email.
  {
    key: "deadline_jan1",
    label: "Deadline 07: Jan 1 (everyone who did not buy)",
    segments: ["no_show", "left_early", "reached_offer", "clicked_offer"],
    sendAtIso: "2027-01-01T15:00:00Z", // Friday January 1, 10:00 AM Eastern (the briefing closes after January 2)
    deadline: true,
    subject: "Here's to a wonderful 2027.",
    preview: "And a quick note before tomorrow.",
    greeting: "",
    body: [
      "Happy New Year!",
      "I hope you do more of the things you love this year and spend more time with the people you love.",
      "And if trading is one of those things, I hope I can be a little part of that.",
      "I'm taking down **The \"Second Paycheck\" Protocol** tomorrow, January 2.",
      "Here's your link.",
    ],
    buttonLabel: "Watch the presentation →",
    buttonTarget: "briefing",
    afterButton: [],
    signOff: LIZ_SIGN_OFF,
  },
];
