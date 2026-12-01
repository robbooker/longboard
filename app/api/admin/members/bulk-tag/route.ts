import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { forgetAllChatSessions, forgetChatUser } from "@/lib/chatSessionCache";
import { requireMemberManager } from "@/lib/memberManagerAuth";
import { isBotTarget, knownTagsList, recordMemberManagerLog, selectIn } from "@/lib/members/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

const TAG_MAX_LEN = 64;
const MAX_EMAILS = 200;
const BOT_CHECK_BATCH = 10;
const LOG_BATCH = 10;

type BulkTagPayload = {
  tag: string;
  emails: string[];
};

function parseBulkPayload(payload: unknown): BulkTagPayload | { error: string } {
  if (!payload || typeof payload !== "object") {
    return { error: "invalid_request" };
  }
  const body = payload as Record<string, unknown>;
  const tag = typeof body.tag === "string" ? body.tag.trim() : "";
  if (!tag) return { error: "tag_required" };
  if (tag.length > TAG_MAX_LEN) return { error: "tag_too_long" };
  if (!Array.isArray(body.emails)) return { error: "invalid_request" };

  const seen = new Set<string>();
  const emails: string[] = [];
  for (const raw of body.emails) {
    if (typeof raw !== "string") continue;
    const email = raw.trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    emails.push(email);
    if (emails.length > MAX_EMAILS) {
      return { error: "too_many_emails" };
    }
  }
  if (emails.length === 0) return { error: "invalid_request" };
  return { tag, emails };
}

/**
 * #577: Add one known tag to up to 200 Rob Booker accounts at once.
 * Member-manager only; skips bot accounts; clears cached chat sessions only after the write
 * succeeds; records one tag_add log row per newly tagged account with note "Added in bulk".
 */
export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireMemberManager(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const db = createChatAdminClient();
  if (!db) return json({ error: "server_not_configured" }, 503);

  const parsed = parseBulkPayload(await request.json().catch(() => null));
  if ("error" in parsed) return json({ error: parsed.error }, 400);
  const { tag, emails } = parsed;

  let known: string[];
  try {
    known = await knownTagsList(db);
  } catch {
    return json({ error: "tag_update_failed" }, 503);
  }
  if (!known.includes(tag)) return json({ error: "unknown_tag" }, 400);

  const profilesRes = await selectIn(db, "profiles", "id, email", "email", emails);
  if (profilesRes.error) return json({ error: "tag_update_failed" }, 503);

  const profileByEmail = new Map<string, { id: string; email: string }>();
  for (const row of (profilesRes.data ?? []) as { id?: string; email?: string | null }[]) {
    if (typeof row.id === "string" && typeof row.email === "string" && row.email.trim()) {
      profileByEmail.set(row.email.trim().toLowerCase(), { id: row.id, email: row.email });
    }
  }

  const matched: { userId: string; email: string }[] = [];
  const matchedIds = new Set<string>();
  const notFound: string[] = [];
  for (const email of emails) {
    const profile = profileByEmail.get(email);
    if (!profile) {
      notFound.push(email);
      continue;
    }
    if (matchedIds.has(profile.id)) continue;
    matchedIds.add(profile.id);
    matched.push({ userId: profile.id, email: profile.email });
  }

  let notAllowed = 0;
  const eligible: { userId: string; email: string }[] = [];
  for (let i = 0; i < matched.length; i += BOT_CHECK_BATCH) {
    const slice = matched.slice(i, i + BOT_CHECK_BATCH);
    const flags = await Promise.all(slice.map((entry) => isBotTarget(db, { userId: entry.userId })));
    for (let j = 0; j < slice.length; j += 1) {
      if (flags[j]) {
        notAllowed += 1;
      } else {
        eligible.push(slice[j]);
      }
    }
  }

  let alreadyHad = 0;
  const toAdd: { userId: string; email: string }[] = [];
  if (eligible.length > 0) {
    const existingRes = await selectIn(
      db,
      "user_tags",
      "user_id, tag",
      "user_id",
      eligible.map((e) => e.userId),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (query: any) => query.eq("tag", tag),
    );
    if (existingRes.error) return json({ error: "tag_update_failed" }, 503);

    const existingUserIds = new Set(
      ((existingRes.data ?? []) as { user_id?: string; tag?: string }[])
        .filter((row) => row.tag === tag && typeof row.user_id === "string")
        .map((row) => row.user_id as string),
    );
    for (const entry of eligible) {
      if (existingUserIds.has(entry.userId)) {
        alreadyHad += 1;
      } else {
        toAdd.push(entry);
      }
    }
  }

  if (toAdd.length > 0) {
    const rows = toAdd.map((entry) => ({
      user_id: entry.userId,
      tag,
      created_by: auth.user.id,
    }));
    const { error: upsertErr } = await db
      .from("user_tags")
      .upsert(rows, { onConflict: "user_id,tag" });
    if (upsertErr) return json({ error: "tag_update_failed" }, 503);

    for (const entry of toAdd) {
      forgetChatUser(entry.userId);
    }
    forgetAllChatSessions();

    // One History row per person, a few at a time. A failed row never fails the response: the tag
    // change has already taken effect.
    for (let i = 0; i < toAdd.length; i += LOG_BATCH) {
      await Promise.all(
        toAdd.slice(i, i + LOG_BATCH).map((entry) =>
          recordMemberManagerLog(db, {
            actorUserId: auth.user.id,
            actorEmail: auth.user.email,
            targetUserId: entry.userId,
            targetEmail: entry.email,
            action: "tag_add",
            subject: tag,
            note: "Added in bulk",
          }).catch(() => undefined),
        ),
      );
    }
  }

  return json({
    tag,
    added: toAdd.length,
    alreadyHad,
    notFound,
    notAllowed,
  });
}
