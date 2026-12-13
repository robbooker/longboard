export interface WebinarConfig {
  slug: string;
  title: string;
  dateLabel: string;
  startsAtIso: string | null;
  timeLabel: string | null;
  durationMinutes: number;
  watchPath: string;
  registrationOpen: boolean;
  /** Google tag for this webinar's pages (sign-ups and watch events are reported to it). */
  googleTagId: string | null;
  /** Meta (Facebook) Pixel for this webinar's pages. */
  metaPixelId: string | null;
}

export const TIME_TBA_LABEL = "Time to be announced";

export const WEBINAR_RISK_DISCLOSURE =
  "Standard Risk Disclosure: Trading micro-cap and small-cap stocks involves substantial risk of loss and is not suitable for every investor. Nothing presented in this briefing is personalized financial advice or a guarantee of future results. We’re here to teach process, risk management, and market mechanics—not magic.";

/** Return a validated https:// URL, or null for anything else (empty, non-https, invalid). */
export function safeHttpsUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export const SECOND_PAYCHECK_WEBINAR: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: "2026-12-16T17:00:00Z",
  timeLabel: "12:00 PM Eastern",
  durationMinutes: 90,
  watchPath: "/webinar/watch",
  registrationOpen: true,
  googleTagId: "G-B2XNPMDPJT",
  metaPixelId: "1828127695082775",
};
