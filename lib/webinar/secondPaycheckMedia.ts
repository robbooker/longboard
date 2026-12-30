/**
 * SERVER-ONLY webinar media and offer configuration.
 *
 * The `server-only` package is not installed in this repo, so this file enforces its boundary by
 * convention and by a unit test that fails if any `"use client"` file under `components/webinar/`
 * imports it. Only server routes, server components, and `lib/webinar/watch.ts` may import this
 * module, so video, caption, and offer URLs never leak into public landing-page HTML or
 * pre-premiere output.
 */

import { YEARLY_CLUB_PAYMENT_LINK, YEARLY_RENEWAL_LINE } from "@/lib/members/clubPricing";
import type { WebinarCaptionTrack, WebinarOfferNotice } from "@/lib/webinar/watchShared";

export interface WebinarMediaConfig {
  introVideoUrl: string | null;
  /** The phone (9:16) cut of the intro; phone view falls back to introVideoUrl without it. */
  introVideoVerticalUrl: string | null;
  mainVideoUrl: string | null;
  mainVideoVerticalUrl: string | null;
  /** Length of the main video in whole seconds (for the admin retention chart); null when not known. */
  mainDurationSeconds?: number | null;
  offerAtSeconds: number | null;
  offerAtSecondsVertical: number | null;
  offerUrl: string | null;
  offerLabel: string;
  /** What is sold once the special price has ended (offerEndsAtIso), and what the page says about it. */
  afterOffer?: { offerAtSeconds: number; offerUrl: string | null; offerLabel: string; offerNotice: WebinarOfferNotice };
  captions: WebinarCaptionTrack[];
}

export const SECOND_PAYCHECK_MEDIA: WebinarMediaConfig = {
  // Rob's intro (1:19), wide and phone cuts, Cloudflare Stream MP4 downloads (12-18).
  introVideoUrl: "https://customer-sviw2kuatq9gzfo3.cloudflarestream.com/c3b13a41320c81f66099f2099308f905/downloads/default.mp4",
  introVideoVerticalUrl: "https://customer-sviw2kuatq9gzfo3.cloudflarestream.com/a23108b8b2d401ba58262461a3bedf8d/downloads/default.mp4",
  // Cloudflare Stream MP4 downloads (faststart, byte ranges): BSC-Desktop.mp4 (1280x720) and
  // BSC-Phone.mp4 (1080x1920), both 7:53.6, uploaded by Rob 12-18.
  mainVideoUrl: "https://customer-sviw2kuatq9gzfo3.cloudflarestream.com/4857055e96029e4c1f855324d5034549/downloads/default.mp4",
  mainVideoVerticalUrl: "https://customer-sviw2kuatq9gzfo3.cloudflarestream.com/05134cbe12960ae7fc06fca44785bf0d/downloads/default.mp4",
  mainDurationSeconds: 474,
  // Rob 12-18: the checkout button at 6:36, after both offers (the editor's sheet said 5:03.9).
  offerAtSeconds: 396,
  offerAtSecondsVertical: 396,
  offerUrl: "https://buy.stripe.com/4gMeVd8iF3Vjdie0yy4Vy07",
  offerLabel: "Join the Booker Stock Club for $1",
  // Liz 12-30: as soon as the video names the $1 price (5:01, the same in both cuts), it says that price has ended.
  // The new prices and the button follow where the button always was, after both offers (6:36).
  afterOffer: {
    offerAtSeconds: 301,
    offerUrl: YEARLY_CLUB_PAYMENT_LINK,
    offerLabel: "Join for $99 a year",
    offerNotice: {
      title: "The special pricing in this video ended on 12/31/2026",
      teaser: "Keep watching. The new pricing comes up in a moment.",
      text: "The Booker Stock Club is now $99 a year. You can add the Inner Circle for $299 a year.",
      terms: YEARLY_RENEWAL_LINE,
    },
  },
  // The editor's SRT (BSC-Final.srt), as WebVTT. Same cut for both videos, so one file serves both.
  // Absolute on purpose: safeHttpsUrl drops relative paths. Watch links are on chat.robbooker.com, so same origin.
  captions: [
    { lang: "en", label: "English", introUrl: "https://chat.robbooker.com/captions/second-paycheck/intro-en.vtt", mainUrl: "https://chat.robbooker.com/captions/second-paycheck/en.vtt", mainVerticalUrl: "https://chat.robbooker.com/captions/second-paycheck/en.vtt" },
    { lang: "de", label: "Deutsch", introUrl: "https://chat.robbooker.com/captions/second-paycheck/intro-de.vtt", mainUrl: "https://chat.robbooker.com/captions/second-paycheck/de.vtt", mainVerticalUrl: "https://chat.robbooker.com/captions/second-paycheck/de.vtt" },
    { lang: "es", label: "Español", introUrl: "https://chat.robbooker.com/captions/second-paycheck/intro-es.vtt", mainUrl: "https://chat.robbooker.com/captions/second-paycheck/es.vtt", mainVerticalUrl: "https://chat.robbooker.com/captions/second-paycheck/es.vtt" },
  ],
};
