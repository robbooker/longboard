import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";
/**
 * The same answer for everyone on one deployment (the commit it was built from): no sign-in, no
 * cookie and nothing else of the request is read. So the CDN may answer in the function's place:
 * one shared copy for 30 seconds, then for at most 30 more while a fresh one is fetched. Browsers
 * keep nothing (max-age=0). A copy is never served more than 60 seconds after it was made, so a
 * new deployment's version shows at most a minute late even if the CDN carried a copy across.
 */
const CACHE_CONTROL = "public, max-age=0, s-maxage=30, stale-while-revalidate=30";
export function GET() {
  return NextResponse.json(
    { version: process.env.VERCEL_GIT_COMMIT_SHA || process.env.CHAT_APP_VERSION || "development" },
    { headers: { "Cache-Control": CACHE_CONTROL } },
  );
}
