/**
 * SERVER-ONLY webinar media and offer configuration.
 *
 * The `server-only` package is not installed in this repo, so this file enforces its boundary by
 * convention and by a unit test that fails if any `"use client"` file under `components/webinar/`
 * imports it. Only server routes, server components, and `lib/webinar/watch.ts` may import this
 * module, so video, caption, and offer URLs never leak into public landing-page HTML or
 * pre-premiere output.
 */

import type { WebinarCaptionTrack } from "@/lib/webinar/watchShared";

export interface WebinarMediaConfig {
  introVideoUrl: string | null;
  mainVideoUrl: string | null;
  mainVideoVerticalUrl: string | null;
  offerAtSeconds: number | null;
  offerAtSecondsVertical: number | null;
  offerUrl: string | null;
  offerLabel: string;
  captions: WebinarCaptionTrack[];
}

export const SECOND_PAYCHECK_MEDIA: WebinarMediaConfig = {
  introVideoUrl: null,
  mainVideoUrl: null,
  mainVideoVerticalUrl: null,
  offerAtSeconds: null,
  offerAtSecondsVertical: null,
  offerUrl: "https://buy.stripe.com/4gMeVd8iF3Vjdie0yy4Vy07",
  offerLabel: "Join the Booker Stock Club for $1",
  captions: [],
};
