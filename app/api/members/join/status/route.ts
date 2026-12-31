import { accountCodeSignInEnabled } from "@/lib/accountCodeSignIn";
import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { normalizeEmail } from "@/lib/memberAccess";
import { JOIN_DOORS, parseJoinDoor } from "@/lib/members/doors";
import { CHECKOUT_SESSION_RE, claimJoinIpSlot, doorHasSessionAccess, isLongboardEmail, joinStatus } from "@/lib/members/join";
import { checkoutSignIn, supabaseWelcomeStore } from "@/lib/members/welcome";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * #384/#545: the join page asks whether this email (or checkout session, for the club door) has
 * access for the requested door. "signed_in" when this browser already has access to the door.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const doorParams = params.getAll("door");
  const doorKey = doorParams.length > 1 ? null : parseJoinDoor(doorParams[0]);
  if (!doorKey) return json({ error: "invalid_door" }, 400);
  const door = JOIN_DOORS[doorKey];
  const sessionId = door.supportsCheckout ? params.get("session_id") : null;
  const email = normalizeEmail(params.get("email"));
  if (sessionId && !CHECKOUT_SESSION_RE.test(sessionId)) return json({ error: "invalid_session_id" }, 400);
  const auth = await requireChatUser(request);
  if (auth.ok && doorHasSessionAccess(doorKey, auth.access)) return json({ status: "signed_in" });
  if (!sessionId && !email) return json({ error: "email_required" }, 400);
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  // An email lookup counts against the caller's address. A checkout session id is its own proof and is not counted.
  if (!sessionId) {
    const slot = await claimJoinIpSlot(db, "status", doorKey, request.headers);
    if (slot === "ip_rate_limited") return json({ error: "too_many_requests" }, 429);
    if (slot !== "ok") return json({ error: "unavailable" }, 503);
  }
  try {
    if (door.open) {
      return json({ status: (await isLongboardEmail(db, email!)) ? "longboard_account" : "ready" });
    }
    const status = await joinStatus(db, sessionId ? { sessionId } : { email: email! }, doorKey);
    // The same answer for every account, so this does not tell an admin's email from a member's.
    if (accountCodeSignInEnabled() && !sessionId && status.status === "longboard_account") return json({ status: "ready" });
    if (status.status === "account") return json(sessionId ? { status: "ready", email: status.email } : { status: "ready" });
    // #390: a fresh checkout whose buyer has no chat account yet signs in with one tap, no email.
    if (door.supportsCheckout && status.status === "ready" && sessionId)
      return json({ ...status, oneTap: (await checkoutSignIn(supabaseWelcomeStore(db), sessionId)).ok });
    return json(status);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
