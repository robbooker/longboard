// The page frame the briefing emails are built in: the sender name, the risk line, HTML escaping, the
// hidden inbox-preview line, the add-to-calendar line and the frame itself. Text in, text out: no database,
// no network, nothing sent. Moved unchanged from lib/webinar/register.ts (which passes it all on) so the TV
// emails, which use the same frame, can import it without reaching the registration store. This is one of
// Webinar Sign-up's public files (scripts/area-walls/areas.json).
import type { WebinarCalendarLinks } from "@/lib/webinar/calendarLinks";

/** Liz 12-16: briefing emails (confirmation, reminders, follow-ups) come from "Rob Booker"; the club welcome stays "Booker Stock Club". */
export const WEBINAR_EMAIL_FROM_NAME = "Rob Booker";

export const WEBINAR_EMAIL_RISK_LINE =
  "Standard Risk Disclosure: Trading micro-cap and small-cap stocks involves substantial risk of loss and is not suitable for every investor.";

/** The risk line without its label, for the personal-note follow-ups (Liz, 12-16). */
export const WEBINAR_EMAIL_RISK_TEXT = WEBINAR_EMAIL_RISK_LINE.replace(/^Standard Risk Disclosure:\s*/, "");

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface WebinarEmailShellInput {
  title: string;
  firstName: string;
  bodyHtml: string;
  /** The small line above the title. */
  eyebrow?: string;
  buttonUrl: string;
  buttonLabel?: string;
  calendar?: WebinarCalendarLinks | null;
  /** Inbox preview text, rendered as a hidden preheader at the top of the body. */
  preheader?: string;
  /** Greeting line (plain text, escaped here). Defaults to "Hi <first name>,"; "" leaves the line out. */
  greeting?: string;
  /** Show the fourth "Other" calendar link (same file as Apple). Defaults to true. */
  calendarShowOther?: boolean;
  /** Ready-made HTML paragraphs placed after the button and calendar line. */
  afterButtonHtml?: string;
  /** Sign-off (plain text, escaped here; "\n" starts a new line) placed just above the risk line. */
  signOff?: string;
  /** Ready-made HTML placed under the risk line (the follow-ups' unsubscribe line). */
  footerHtml?: string;
  /**
   * "note": a personal email from Rob (the follow-ups). No kicker or title heading, a little
   * less side padding for phones, and the risk line without its label in small italics.
   */
  style?: "note";
  /** "note" style only: the small italic line above the footer (default: the webinar risk line). */
  noteRiskText?: string;
}

/** Zero-width non-joiner + no-break space pairs that pad the preheader so body text stays out of the inbox preview. */
const PREHEADER_PADDING = "&zwnj;&nbsp;".repeat(90);

export function renderWebinarPreheaderHtml(preheader: string | undefined): string {
  if (!preheader) return "";
  return `<span style="display:none !important;visibility:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#fff4e8;max-height:0;max-width:0;opacity:0;overflow:hidden">${escapeHtml(preheader)}${PREHEADER_PADDING}</span>`;
}

export function renderWebinarCalendarHtml(calendar: WebinarCalendarLinks | null, showOther = true): string {
  if (!calendar) return "";
  const calLink = (href: string, label: string) =>
    `<a href="${escapeHtml(href)}" style="color:#9b2c26">${label}</a>`;
  const other = showOther ? ` · ${calLink(calendar.file, "Other")}` : "";
  return `<p style="margin:0 0 22px;font-size:15px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">Add it to your calendar: ${calLink(calendar.file, "Apple")} · ${calLink(calendar.google, "Google")} · ${calLink(calendar.outlook, "Outlook")}${other}</p>`;
}

export function renderWebinarCalendarTextLines(calendar: WebinarCalendarLinks | null): string[] {
  if (!calendar) return [];
  return [
    "",
    `Add it to your calendar (Apple, Outlook and others): ${calendar.file}`,
    `Google Calendar: ${calendar.google}`,
  ];
}

export function renderWebinarEmailHtml(input: WebinarEmailShellInput): string {
  const buttonLabel = input.buttonLabel ?? "Open your briefing page";
  const calendarHtml = renderWebinarCalendarHtml(input.calendar ?? null, input.calendarShowOther ?? true);
  // Every optional part renders as "" when not given, so the sign-up confirmation stays byte-identical.
  const preheaderHtml = renderWebinarPreheaderHtml(input.preheader);
  const greeting = input.greeting ?? `Hi ${input.firstName},`;
  // An empty greeting ("") leaves the greeting line out (Liz's follow-ups open straight into the text).
  const greetingHtml =
    greeting === ""
      ? ""
      : `<p style="margin:0 0 14px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">${escapeHtml(greeting)}</p>\n`;
  const afterButtonHtml = input.afterButtonHtml ? `${input.afterButtonHtml}\n` : "";
  // A sign-off on several lines ("I love the heck out of you,\nRob") keeps its line breaks.
  const signOffHtml = input.signOff
    ? `<p style="margin:0 0 22px;font-size:16px;line-height:1.6;font-family:Helvetica,Arial,sans-serif">${input.signOff.split("\n").map(escapeHtml).join("<br>")}</p>\n`
    : "";
  const footerHtml = input.footerHtml ? `\n${input.footerHtml}` : "";
  if (input.style === "note") {
    return `<!doctype html><html><body style="margin:0;padding:0;background:#fff4e8">${preheaderHtml}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff4e8;padding:24px 8px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#fffaf3;border:1px solid #dbc4b4;border-radius:4px">
<tr><td style="padding:28px 24px 22px;font-family:Georgia,serif;color:#17211f">
${greetingHtml}${input.bodyHtml}
<p style="margin:0 0 22px;font-family:Helvetica,Arial,sans-serif"><a href="${escapeHtml(input.buttonUrl)}" style="display:inline-block;padding:12px 22px;background:#ff6a13;color:#1a0f05;font-size:16px;font-weight:700;text-decoration:none;border-radius:8px">${escapeHtml(buttonLabel)}</a></p>
${calendarHtml}${afterButtonHtml}${signOffHtml}<p style="margin:0;padding-top:16px;border-top:1px solid #dbc4b4;font-size:11px;line-height:1.55;font-style:italic;color:#4b5651;font-family:Helvetica,Arial,sans-serif">${escapeHtml(input.noteRiskText ?? WEBINAR_EMAIL_RISK_TEXT)}</p>${footerHtml}
</td></tr></table></td></tr></table></body></html>`;
  }
  return `<!doctype html><html><body style="margin:0;padding:0;background:#fff4e8">${preheaderHtml}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff4e8;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#fffaf3;border:1px solid #dbc4b4;border-radius:4px">
<tr><td style="padding:32px 32px 24px;font-family:Georgia,serif;color:#17211f">
<p style="margin:0 0 14px;font-size:12px;letter-spacing:1.4px;text-transform:uppercase;color:#9b2c26">${escapeHtml(input.eyebrow ?? "Limited-Time Briefing")}</p>
<h1 style="margin:0 0 18px;font-size:24px;line-height:1.25;font-weight:600">${escapeHtml(input.title)}</h1>
${greetingHtml}${input.bodyHtml}
<p style="margin:0 0 22px;font-family:Helvetica,Arial,sans-serif"><a href="${escapeHtml(input.buttonUrl)}" style="display:inline-block;padding:12px 22px;background:#ff6a13;color:#1a0f05;font-size:16px;font-weight:700;text-decoration:none;border-radius:8px">${escapeHtml(buttonLabel)}</a></p>
${calendarHtml}${afterButtonHtml}${signOffHtml}<p style="margin:0;padding-top:16px;border-top:1px solid #dbc4b4;font-size:12px;line-height:1.55;color:#4b5651;font-family:Helvetica,Arial,sans-serif">${escapeHtml(WEBINAR_EMAIL_RISK_LINE)}</p>${footerHtml}
</td></tr></table></td></tr></table></body></html>`;
}
