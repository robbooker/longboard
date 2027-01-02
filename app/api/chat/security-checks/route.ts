import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { securityChecksFor } from "@/lib/securityChecks";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const headers = { "Cache-Control": "private, no-store" };
  const auth = await requireChatUser(request);
  if (!auth.ok) return NextResponse.json(null, { status: auth.status, headers });
  const data = auth.apiToken || auth.agent || auth.access.botRooms ? null : securityChecksFor(isChatAdmin(auth));
  return NextResponse.json(data, { status: data ? 200 : 404, headers });
}
