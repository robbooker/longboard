import { NextRequest } from "next/server";
import { handleSuperstarGet } from "@/lib/superstarShortsServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Admin-only Superstar Shorts radar feed: 15-second server cache, never throws. */
export async function GET(request: NextRequest) {
  return handleSuperstarGet(request);
}
