import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { requireMemberManager } from "@/lib/memberManagerAuth";
import { knownAccessOptions, knownTagsList, searchMembers, searchProduct } from "@/lib/members/admin";
import { PRODUCT_LABELS } from "@/lib/members/products";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * #574: Member manager menu options (access options + known tags).
 * Never accepts a search query in the URL.
 */
export async function GET(request: NextRequest) {
  const auth = await requireMemberManager(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const db = createChatAdminClient();
  if (!db) return json({ error: "server_not_configured" }, 503);
  try {
    const [accessOptions, knownTags] = await Promise.all([
      knownAccessOptions(db),
      knownTagsList(db),
    ]);
    return json({ accessOptions, knownTags });
  } catch {
    return json({ error: "members_unavailable" }, 503);
  }
}

/**
 * #574: Search members by name, email, or chat display name.
 * Search text travels only in the POST body, never in URLs, and is never logged.
 */
export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireMemberManager(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const db = createChatAdminClient();
  if (!db) return json({ error: "server_not_configured" }, 503);
  const payload = await request.json().catch(() => null);
  const query = typeof payload?.query === "string" ? payload.query : "";
  try {
    if (payload?.product) {
      const { product, offset = 0 } = payload;
      if (typeof product !== "string" || !Object.hasOwn(PRODUCT_LABELS, product) ||
          !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647) return json({ error: "invalid_filter" }, 400);
      return json(await searchProduct(db, product, query, offset));
    }
    const result = await searchMembers(db, query);
    return json(result);
  } catch {
    return json({ error: "members_unavailable" }, 503);
  }
}
