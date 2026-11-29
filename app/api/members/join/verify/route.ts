import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { CHAT_SESSION_COOKIE, CHAT_SESSION_MAX_AGE, chatCookieOptions } from "@/lib/chatLoginConfig";
import { chatSecretHash, newChatLoginSecret } from "@/lib/chatLoginProof";
import { normalizeEmail } from "@/lib/memberAccess";
import { JOIN_DOORS, doorLandingPath, doorLongboardLoginHref, parseJoinDoor, parseJoinStage } from "@/lib/members/doors";
import { joinStatus, redeemJoinCode } from "@/lib/members/join";
import { suggestedName } from "@/lib/members/welcome";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * #384/#545: the emailed code -> a chat sign-in session for the member account (made and linked
 * on first sign-in). The session is the same cookie the ShortScout sign-in sets.
 */
export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const payload = await request.json().catch(() => null);
  const doorKey = parseJoinDoor(payload?.door);
  if (!doorKey) return json({ error: "invalid_door" }, 400);
  const stage = parseJoinStage(payload?.stage);
  const email = normalizeEmail(payload?.email);
  if (!email) return json({ error: "email_required" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  const checked = await redeemJoinCode(db, email, payload?.code);
  if (checked !== "ok") return json({ error: checked }, checked === "unavailable" ? 503 : 400);
  let status;
  try {
    status = (await joinStatus(db, { email }, doorKey)).status;
  } catch {
    return json({ error: "unavailable" }, 503);
  }
  if (status === "longboard_account") return json({ error: "longboard_account", loginUrl: doorLongboardLoginHref(doorKey, stage) }, 409);
  if (status !== "ready") return json({ error: "no_access" }, 403);
  const session = newChatLoginSecret();
  const { data, error } = await db.rpc("member_open_chat_session", {
    p_email: email,
    p_session_hash: chatSecretHash(session),
    p_expires_at: new Date(Date.now() + CHAT_SESSION_MAX_AGE * 1000).toISOString(),
  });
  if (error || !data) return json({ error: "unavailable" }, 503);
  if (data.status !== "ok") {
    return json(
      data.status === "longboard_account"
        ? { error: data.status, loginUrl: doorLongboardLoginHref(doorKey, stage) }
        : { error: data.status },
      data.status === "longboard_account" ? 409 : 403,
    );
  }
  const needsName = data.member !== true;
  let name: string | undefined;
  if (needsName && JOIN_DOORS[doorKey].suggestNameOnVerify) {
    const person = await db.from("member_people").select("name").eq("email", email).maybeSingle();
    if (!person.error) name = suggestedName(typeof person.data?.name === "string" ? person.data.name : null);
  }
  const response = json({
    ok: true,
    needsName,
    ...(name !== undefined ? { name } : {}),
    next: doorLandingPath(doorKey, stage),
  });
  response.cookies.set(CHAT_SESSION_COOKIE, session, { ...chatCookieOptions, maxAge: CHAT_SESSION_MAX_AGE });
  return response;
}
