import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { ENTITLEMENTS, isEntitlementKey, normalizeEmail } from "@/lib/memberAccess";
import { requireMemberManager } from "@/lib/memberManagerAuth";
import { isBotTarget, recordMemberManagerLog, resolveMemberKeyByEmail } from "@/lib/members/admin";
import { supabaseMemberStore } from "@/lib/members/memberStore";
import { forgetAllChatSessions } from "@/lib/chatSessionCache";
import { removeStagePersonAfterResponse } from "@/lib/chatStageRemove";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function manager(request: NextRequest) {
  if (!requestOriginAllowed(request)) return { error: json({ error: "origin_not_allowed" }, 403) };
  const auth = await requireMemberManager(request);
  if (!auth.ok) return { error: json({ error: auth.error }, auth.status) };
  const db = createChatAdminClient();
  if (!db) return { error: json({ error: "server_not_configured" }, 503) };
  return { auth, db };
}

/**
 * #384 / #574: grant access by hand (granted_by 'admin'). The person is made if this email
 * never bought anything. Optional ends_at (ISO date) and note. Recorded in chat_member_manager_log.
 */
export async function POST(request: NextRequest) {
  const gate = await manager(request);
  if (gate.error) return gate.error;
  const { auth, db } = gate;
  const payload = await request.json().catch(() => null);
  const email = normalizeEmail(payload?.email);
  const key = payload?.key;
  if (!email) return json({ error: "email_required" }, 400);
  if (!isEntitlementKey(key) || key === "longboard-boardroom") return json({ error: "invalid_key" }, 400);
  const rawEndsAt = typeof payload?.ends_at === "string" ? payload.ends_at.trim() : payload?.ends_at;
  let endsAt: string | null = null;
  if (rawEndsAt) {
    const parsed = Date.parse(String(rawEndsAt));
    if (!Number.isFinite(parsed) || parsed <= Date.now()) {
      return json({ error: key === ENTITLEMENTS.ssMastermind ? "end_date_required" : "invalid_end" }, 400);
    }
    endsAt = new Date(parsed).toISOString();
  } else if (key === ENTITLEMENTS.ssMastermind) {
    return json({ error: "end_date_required" }, 400);
  }
  const note = typeof payload?.note === "string" ? payload.note.trim().slice(0, 500) || null : null;

  if (await isBotTarget(db, { email })) {
    return json({ error: "bot_account_readonly" }, 403);
  }

  try {
    const person = await supabaseMemberStore(db).upsertPerson(email, {});
    const { data, error } = await db
      .from("member_entitlements")
      .insert({
        person_id: person.id,
        entitlement_key: key,
        granted_by: "admin",
        granted_by_user: auth.user.id,
        ends_at: endsAt,
        note,
      })
      .select("*")
      .single();
    if (error) return json({ error: "grant_failed" }, 503);
    // #489: entitlements are by email, not account, so drop every cached chat sign-in here.
    forgetAllChatSessions();

    let memberKey: string | null = null;
    try {
      const { data: prof } = await db.from("profiles").select("id").eq("email", email).maybeSingle();
      memberKey = prof?.id ? `lb:${prof.id}` : `mp:${person.id}`;
      await recordMemberManagerLog(db, {
        actorUserId: auth.user.id,
        actorEmail: auth.user.email,
        targetUserId: (prof?.id as string | undefined) ?? null,
        targetPersonId: person.id,
        targetChatAccountId: person.chat_account_id ?? null,
        targetEmail: email,
        action: "access_grant",
        subject: key,
        note,
        metadata: endsAt ? { ends_at: endsAt } : {},
      });
    } catch {
      memberKey = memberKey ?? (await resolveMemberKeyByEmail(db, email).catch(() => null));
    }

    return json({ entitlement: data, memberKey });
  } catch {
    return json({ error: "grant_failed" }, 503);
  }
}

/** #384 / #574: remove one access grant (any source). A Stripe renewal never brings it back. */
export async function PATCH(request: NextRequest) {
  const gate = await manager(request);
  if (gate.error) return gate.error;
  const { auth, db } = gate;
  const payload = await request.json().catch(() => null);
  if (payload?.action !== "revoke") return json({ error: "invalid_action" }, 400);
  if (typeof payload?.id !== "string" || !UUID_RE.test(payload.id)) return json({ error: "invalid_id" }, 400);
  const reason = typeof payload?.reason === "string" ? payload.reason.trim().slice(0, 200) || "admin" : "admin";
  const note = typeof payload?.note === "string" ? payload.note.trim().slice(0, 500) || null : null;

  const { data, error } = await db
    .from("member_entitlements")
    .update({
      revoked_at: new Date().toISOString(),
      revoked_by: "admin",
      revoked_by_user: auth.user.id,
      revoked_reason: reason,
      updated_at: new Date().toISOString(),
    })
    .eq("id", payload.id)
    .is("revoked_at", null)
    .select("id, person_id, entitlement_key");
  if (error) return json({ error: "revoke_failed" }, 503);
  if (!(data ?? []).length) return json({ error: "not_found" }, 404);
  // #489: entitlements are by email, not account, so drop every cached chat sign-in here.
  forgetAllChatSessions();
  // #522: whoever held it stops watching any live video it let them into (best effort, after the response).
  const row = (data ?? [])[0] as { id?: string; person_id?: string; entitlement_key?: string };
  const personId = typeof row?.person_id === "string" ? row.person_id : null;
  if (personId) removeStagePersonAfterResponse(personId);

  try {
    let targetEmail: string | null = null;
    let targetChatAccountId: string | null = null;
    let targetUserId: string | null = null;
    if (personId) {
      const { data: person } = await db
        .from("member_people")
        .select("email, chat_account_id")
        .eq("id", personId)
        .maybeSingle();
      targetEmail = typeof person?.email === "string" ? person.email : null;
      targetChatAccountId = typeof person?.chat_account_id === "string" ? person.chat_account_id : null;
      if (targetEmail) {
        const { data: prof } = await db.from("profiles").select("id").eq("email", targetEmail).maybeSingle();
        targetUserId = typeof prof?.id === "string" ? prof.id : null;
      }
    }
    await recordMemberManagerLog(db, {
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      targetUserId,
      targetPersonId: personId,
      targetChatAccountId,
      targetEmail,
      action: "access_remove",
      subject: typeof row?.entitlement_key === "string" && row.entitlement_key ? row.entitlement_key : "access",
      note,
    });
  } catch {
    // Do not fail after removal already took effect.
  }

  return json({ revoked: payload.id });
}
