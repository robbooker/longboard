import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { forgetAllChatSessions, forgetChatUser } from "@/lib/chatSessionCache";
import { removeStageViewerAfterResponse } from "@/lib/chatStageRemove";
import { requireMemberManager } from "@/lib/memberManagerAuth";
import { isBotTarget, knownTagsList, recordMemberManagerLog } from "@/lib/members/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAG_MAX_LEN = 64;

async function gate(request: NextRequest) {
  if (!requestOriginAllowed(request)) return { error: json({ error: "origin_not_allowed" }, 403) };
  const auth = await requireMemberManager(request);
  if (!auth.ok) return { error: json({ error: auth.error }, auth.status) };
  const db = createChatAdminClient();
  if (!db) return { error: json({ error: "server_not_configured" }, 503) };
  return { auth, db };
}

function parseTagPayload(payload: unknown): { userId: string; tag: string; note: string | null } | { error: string } {
  const body = payload as Record<string, unknown> | null;
  const userId = typeof body?.userId === "string" ? body.userId.trim() : "";
  if (!UUID_RE.test(userId)) return { error: "invalid_user" };
  const tag = typeof body?.tag === "string" ? body.tag.trim() : "";
  if (!tag) return { error: "tag_required" };
  if (tag.length > TAG_MAX_LEN) return { error: "tag_too_long" };
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 500) || null : null;
  return { userId, tag, note };
}

/** #574: Add a tag to a Rob Booker account, clear cached chat sessions, and log the change. */
export async function POST(request: NextRequest) {
  const check = await gate(request);
  if (check.error) return check.error;
  const { auth, db } = check;
  const parsed = parseTagPayload(await request.json().catch(() => null));
  if ("error" in parsed) return json({ error: parsed.error }, 400);
  const { userId, tag, note } = parsed;

  // Only a tag from the page's own list can be added (removing any existing tag stays allowed).
  let known: string[];
  try {
    known = await knownTagsList(db);
  } catch {
    return json({ error: "tag_update_failed" }, 503);
  }
  if (!known.includes(tag)) return json({ error: "unknown_tag" }, 400);

  if (await isBotTarget(db, { userId })) {
    return json({ error: "bot_account_readonly" }, 403);
  }

  const { data: profile, error: profErr } = await db
    .from("profiles")
    .select("id, email")
    .eq("id", userId)
    .maybeSingle();
  if (profErr) return json({ error: "tag_update_failed" }, 503);
  if (!profile) return json({ error: "not_found" }, 404);

  const { error: upsertErr } = await db
    .from("user_tags")
    .upsert({ user_id: userId, tag, created_by: auth.user.id }, { onConflict: "user_id,tag" });
  if (upsertErr) return json({ error: "tag_update_failed" }, 503);

  forgetChatUser(userId);
  forgetAllChatSessions();

  try {
    await recordMemberManagerLog(db, {
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      targetUserId: userId,
      targetEmail: profile.email,
      action: "tag_add",
      subject: tag,
      note,
    });
  } catch {
    // Do not fail the user-visible response after the tag change already took effect.
  }

  return json({ userId, tag });
}

/** #574: Remove a tag from a Rob Booker account, clear cached chat sessions, end live stage if needed, and log. */
export async function DELETE(request: NextRequest) {
  const check = await gate(request);
  if (check.error) return check.error;
  const { auth, db } = check;
  const parsed = parseTagPayload(await request.json().catch(() => null));
  if ("error" in parsed) return json({ error: parsed.error }, 400);
  const { userId, tag, note } = parsed;

  if (await isBotTarget(db, { userId })) {
    return json({ error: "bot_account_readonly" }, 403);
  }

  const { data: profile } = await db.from("profiles").select("id, email").eq("id", userId).maybeSingle();
  if (!profile) return json({ error: "not_found" }, 404);

  const { error: delErr } = await db.from("user_tags").delete().eq("user_id", userId).eq("tag", tag);
  if (delErr) return json({ error: "tag_remove_failed" }, 503);

  forgetChatUser(userId);
  forgetAllChatSessions();
  removeStageViewerAfterResponse(userId);

  try {
    await recordMemberManagerLog(db, {
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      targetUserId: userId,
      targetEmail: profile.email,
      action: "tag_remove",
      subject: tag,
      note,
    });
  } catch {
    // Do not fail after the tag removal already took effect.
  }

  return json({ userId, tag, removed: true });
}
