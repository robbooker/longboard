export interface WebinarConfig {
  slug: string;
  title: string;
  dateLabel: string;
  startsAtIso: string | null;
  timeLabel: string | null;
  durationMinutes: number;
  joinPath: string;
  registrationOpen: boolean;
  /** Google tag for this webinar's pages (sign-ups are reported to it). */
  googleTagId: string | null;
  /** Meta (Facebook) Pixel for this webinar's pages. */
  metaPixelId: string | null;
}

export const TIME_TBA_LABEL = "Time to be announced";

export const SECOND_PAYCHECK_WEBINAR: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: "2026-12-16T17:00:00Z",
  timeLabel: "12:00 PM Eastern",
  durationMinutes: 90,
  joinPath: "/join/webinar?stage=1",
  registrationOpen: true,
  googleTagId: "G-B2XNPMDPJT",
  metaPixelId: "1828127695082775",
};
