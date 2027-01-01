import { directoryPerson } from "@/lib/members/oneSignIn";
import { after, NextRequest, NextResponse } from "next/server";
import { accountCodeSignInEnabled, oneSignInEnabled } from "@/lib/accountCodeSignIn";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { normalizeEmail } from "@/lib/memberAccess";
import { JOIN_DOORS, doorLongboardLoginHref, parseJoinDoor, parseJoinStage, parseOpenDoorName } from "@/lib/members/doors";
import { claimJoinIpSlot, claimOpenDoorCodeSlot, createJoinCode, forgetUnsentJoinCode, isLongboardEmail, joinStatus, openDoorIpHash, profileStatus, sendJoinCodeEmail } from "@/lib/members/join";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** #384/#545/#549: email an eight-digit sign-in code. Closed doors require the door's entitlement and enforce a durable per-address cap; open doors enforce durable IP + global caps. */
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
  if (door.collectsName && !parseOpenDoorName(payload?.name)) return json({ error: "invalid_name" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  if (door.open) {
    const ipHash = openDoorIpHash(request.headers);
    if (!ipHash) return json({ error: "unavailable" }, 503);
    const slot = await claimOpenDoorCodeSlot(db, doorKey, ipHash);
    if (slot === "global_rate_limited") return json({ error: "door_busy" }, 429);
    if (slot === "ip_rate_limited") return json({ error: "too_many_codes" }, 429);
    if (slot !== "ok") return json({ error: "unavailable" }, 503);
    try {
      if (await isLongboardEmail(db, email))
        return json({ error: "longboard_account", loginUrl: doorLongboardLoginHref(doorKey, stage) }, 409);
    } catch {
      return json({ error: "unavailable" }, 503);
    }
  } else {
    // Before the lookup, so the answers below cannot be asked for without limit either.
    const slot = await claimJoinIpSlot(db, "code", doorKey, request.headers);
    if (slot === "ip_rate_limited") return json({ error: "too_many_codes" }, 429);
    if (slot !== "ok") return json({ error: "unavailable" }, 503);
    // The sign-in form never says whether an email has an account. Everything that differs from one
    // email to the next happens after the answer, so its speed does not say either.
    if (accountOnly || unified) {
      after(async () => {
        try {
          if (unified ? !(await directoryPerson(db, email)) : (await profileStatus(db, email)).status !== "account") return;
          const made = await createJoinCode(db, email);
          if (made.ok && (await sendJoinCodeEmail(email, made.code, "account")) === "failed") await forgetUnsentJoinCode(db, made.id);
        } catch {
          console.error("[account-code] could not send");
        }
      });
      return json({ accepted: true });
    }
    let status;
    try {
      status = (await joinStatus(db, { email }, doorKey)).status;
    } catch {
      return json({ error: "unavailable" }, 503);
    }
    if (status === "pending") return json({ error: "no_purchase" }, 404);
    if (status === "longboard_account") return json({ error: "longboard_account", loginUrl: doorLongboardLoginHref(doorKey, stage) }, 409);
    if (status !== "ready" && status !== "account") return json({ error: "no_access" }, 403);
  }
  const made = await createJoinCode(db, email);
  if (!made.ok) return json({ error: made.error }, made.error === "too_many_codes" ? 429 : 503);
  const sent = await sendJoinCodeEmail(email, made.code, doorKey);
  if (sent !== "sent") {
    // A code that definitely was not sent does not use up one of the email's five an hour (the
    // address's own limit above still counted this ask). After a timeout the email may still
    // arrive, so that code stays, and counts.
    if (sent === "failed") await forgetUnsentJoinCode(db, made.id);
    return json({ error: "email_unavailable" }, 503);
  }
  return json({ sent: true });
}
