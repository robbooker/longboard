import type { NextRequest } from "next/server";
import { handleChatHelperRequest } from "@/lib/chatHelperServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  return handleChatHelperRequest(req);
}
