/**
 * SERVER-ONLY webinar media and offer configuration.
 *
 * The `server-only` package is not installed in this repo, so this file enforces its boundary by
 * convention and by a unit test that fails if any `"use client"` file under `components/webinar/`
 * imports it. Only server routes, server components, and `lib/webinar/watch.ts` may import this
 * module, so video and offer URLs never leak into public landing-page HTML or pre-premiere output.
 */

export interface WebinarMediaConfig {
  introVideoUrl: string | null;
  mainVideoUrl: string | null;
  offerAtSeconds: number | null;
  offerUrl: string | null;
  offerLabel: string;
  allowSeekAhead: boolean;
}

export const SECOND_PAYCHECK_MEDIA: WebinarMediaConfig = {
  introVideoUrl: null,
  mainVideoUrl: null,
  offerAtSeconds: null,
  offerUrl: null,
  offerLabel: "Join the Booker Stock Club for $1",
  allowSeekAhead: false,
};
