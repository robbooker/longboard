import { verifyOneSignIn } from "@/lib/members/oneSignIn";
import type { SupabaseClient } from "@supabase/supabase-js";
import { accountCodeSignInEnabled, oneSignInEnabled } from "@/lib/accountCodeSignIn";
import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { CHAT_SESSION_COOKIE, CHAT_SESSION_MAX_AGE, chatCookieOptions } from "@/lib/chatLoginConfig";
import { openAccountSession } from "@/lib/accountCodeSession";
import { forgetChatSession } from "@/lib/chatSessionCache";
import { validChatLoginSecret, chatSecretHash, newChatLoginSecret } from "@/lib/chatLoginProof";
import { normalizeEmail } from "@/lib/memberAccess";
import { JOIN_DOORS, doorLandingPath, doorLongboardLoginHref, parseJoinDoor, parseJoinStage, parseOpenDoorName } from "@/lib/members/doors";
import { claimJoinIpSlot, profileStatus, joinStatus, redeemJoinCode } from "@/lib/members/join";
import { suggestedName } from "@/lib/members/welcome";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * #384/#545/#549: the emailed code -> a chat sign-in session for the member account (made and
 * linked on first sign-in; open doors create member_people and grant the door's entitlement here
 * after code verification). The session is the same cookie the ShortScout sign-in sets.
 */
export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const payload = await request.json().catch(() => null);
  const doorKey = parseJoinDoor(payload?.door);
  const accountOnly = payload?.accountOnly === true;
  const unified = payload?.oneSignIn === true;
  if (unified && (!oneSignInEnabled() || accountOnly || payload.door !== undefined)) return json({ error: "invalid_door" }, 400);
  if (accountOnly && (!accountCodeSignInEnabled() || payload.door !== undefined)) return json({ error: "invalid_door" }, 400);
  if (!doorKey) return json({ error: "invalid_door" }, 400);
  const door = JOIN_DOORS[doorKey];
  const stage = parseJoinStage(payload?.stage);
  const email = normalizeEmail(payload?.email);
  if (!email) return json({ error: "email_required" }, 400);
  let typedName: string | null = null;
  if (door.collectsName && payload?.name !== undefined && payload?.name !== null && payload?.name !== "") {
    typedName = parseOpenDoorName(payload.name);
    if (!typedName) return json({ error: "invalid_name" }, 400);
  }
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  // Each code entry from one address counts, right or wrong, whichever email or door it names.
  const slot = await claimJoinIpSlot(db, "verify", doorKey, request.headers);
  if (slot === "ip_rate_limited") return json({ error: "too_many_tries" }, 429);
  if (slot !== "ok") return json({ error: "unavailable" }, 503);
  if (unified) {
    // A refused code takes the same time whether or not the email is on the list.
    const pause = new Promise((resolve) => setTimeout(resolve, 600));
    try {
      const result = await verifyOneSignIn(db, email, payload);
      if ("error" in result && result.error === "code_refused") await pause;
      if ("error" in result) return json({ error: result.error }, result.status);
      if ("choices" in result) return json(result);
      if (result.kind === "longboard") return await signInAccount(db, request, email, result.id, "/chat");
      const response = json({ ok: true, needsName: result.needsName, next: result.next });
      for (const { name } of request.cookies.getAll()) {
        if (/^sb-.+-auth-token(\.\d+)?$/.test(name)) response.cookies.set(name, "", { path: "/", maxAge: 0 });
      }
      response.cookies.set(CHAT_SESSION_COOKIE, result.session, {
        ...chatCookieOptions,
        maxAge: CHAT_SESSION_MAX_AGE,
      });
      return response;
    } catch {
      return json({ error: "unavailable" }, 503);
    }
  }
  const checked = await redeemJoinCode(db, email, payload?.code);
  // One answer at every door: "wrong" and "none sent" would say which emails can get a code.
  if ((accountCodeSignInEnabled() || oneSignInEnabled()) && checked !== "ok" && checked !== "unavailable" && checked !== "code_length") return json({ error: "code_refused" }, 400);
  if (checked !== "ok") return json({ error: checked }, checked === "unavailable" ? 503 : 400);
  if (!door.open) {
    try {
      const target = accountOnly ? await profileStatus(db, email) : await joinStatus(db, { email }, doorKey);
      if (target.status === "longboard_account") return json({ error: "longboard_account", loginUrl: doorLongboardLoginHref(doorKey, stage) }, 409);
      if (target.status === "account") {
        return await signInAccount(db, request, email, target.id, doorLandingPath(doorKey, stage));
      }
      if (accountOnly || target.status !== "ready") return json({ error: "no_access" }, 403);
    } catch {
      return json({ error: "unavailable" }, 503);
    }
  }
  const session = newChatLoginSecret();
  const expiresAt = new Date(Date.now() + CHAT_SESSION_MAX_AGE * 1000).toISOString();
  let data: { status?: string; member?: boolean; name?: string | null } | null = null;
  let rpcError: unknown = null;
  if (door.open) {
    const res = await db.rpc("member_open_public_door_session", {
      p_email: email,
      p_name: typedName,
      p_entitlement: door.grantEntitlement ?? door.entitlements[0],
      p_note: door.grantNote ?? "Public webinar sign-up",
      p_session_hash: chatSecretHash(session),
      p_expires_at: expiresAt,
    });
    data = res.data;
    rpcError = res.error;
  } else {
    const res = await db.rpc("member_open_chat_session", {
      p_email: email,
      p_session_hash: chatSecretHash(session),
      p_expires_at: expiresAt,
    });
    data = res.data;
    rpcError = res.error;
  }
  if (rpcError || !data) return json({ error: "unavailable" }, 503);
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
  if (needsName && door.suggestNameOnVerify) {
    if (door.open) {
      const sourceName = typedName ?? (typeof data.name === "string" ? data.name : null);
      name = suggestedName(sourceName) || suggestedName(sourceName ? sourceName.slice(0, 28).trim() : null);
    } else {
      const person = await db.from("member_people").select("name").eq("email", email).maybeSingle();
      if (!person.error) name = suggestedName(typeof person.data?.name === "string" ? person.data.name : null);
    }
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

async function signInAccount(db: SupabaseClient, request: NextRequest, email: string, profileId: string, next: string) {
  const response = json({ ok: true, needsName: false, next });
  const opened = await openAccountSession(db, response, email, profileId);
  if (opened.result !== "ok") return opened.result === "refused" ? json({ error: "no_access" }, 403) : json({ error: "unavailable" }, 503);
  // The chat session this browser had before must not take over again later.
  const token = request.cookies.get(CHAT_SESSION_COOKIE)?.value;
  if (validChatLoginSecret(token)) {
    const digest = chatSecretHash(token);
    const revoked = await db.from("chat_sessions").update({ revoked_at: new Date().toISOString() }).eq("token_hash", digest);
    if (revoked.error) {
      await opened.undo();
      return json({ error: "unavailable" }, 503);
    }
    forgetChatSession(digest);
  }
  response.cookies.set(CHAT_SESSION_COOKIE, "", { ...chatCookieOptions, maxAge: 0 });
  return response;
}
