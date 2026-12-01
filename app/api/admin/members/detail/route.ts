import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { requireMemberManager } from "@/lib/memberManagerAuth";
import { getMemberDetail, knownAccessOptions, knownTagsList, parseMemberKey } from "@/lib/members/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * #574: Load one member's full card (identity, tags, access, ShortScout, live rooms,
 * purchases, history). Uses POST body with opaque memberKey so no PII ever touches a URL.
 */
export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireMemberManager(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const db = createChatAdminClient();
  if (!db) return json({ error: "server_not_configured" }, 503);
  const payload = await request.json().catch(() => null);
  const parsed = parseMemberKey(payload?.memberKey);
  if (!parsed) return json({ error: "invalid_member" }, 400);
  try {
    const [member, accessOptions, knownTags] = await Promise.all([
      getMemberDetail(db, `${parsed.kind}:${parsed.id}`),
      knownAccessOptions(db),
      knownTagsList(db),
    ]);
    if (!member) return json({ error: "not_found" }, 404);
    return json({ member, accessOptions, knownTags });
  } catch {
    return json({ error: "members_unavailable" }, 503);
  }
}
