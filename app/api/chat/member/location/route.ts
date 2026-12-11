import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import {
  CHAT_UUID,
  clearLocationColumnsMissingMemo,
  findChatMember,
  findChatMemberLocation,
} from "@/lib/chatMembers";
import { parseLocationPayload, publicCityAllowed } from "@/lib/chatMemberLocation";
import { forgetChatUser } from "@/lib/chatSessionCache";
import { PLACE_QUERY_MAX, placeById, placeSearchAllowed, searchPlaces } from "@/lib/gainerBalloons/places.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 2048;
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** Match ONLY on Postgres/PostgREST missing-function / missing-column error codes (never message text). */
function isLocationFeatureMissing(error: { code?: string } | null | undefined) {
  return !!error && (error.code === "PGRST202" || error.code === "42883" || error.code === "42703");
}

/**
 * #619 Member city and time zone settings (signed-in browser sessions only; not on token/agent allow-lists).
 *  - GET: returns the signed-in member's own `{ place, timeZone, showCity }`.
 *  - POST { place, timeZone, showCity } (or { action: "save" | "clear" }): validates and saves.
 *  - POST { action: "search", q }: searches the site's U.S. places list (body only, never in URL).
 *  - POST { action: "public_city", memberId }: returns `{ city }` for another member only when
 *    they have `show_city` enabled and neither member has blocked the other. Rate-limited per user.
 *    Never returns `time_zone` or `place_id`.
 */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (auth.access?.botRooms || auth.apiToken || auth.agent) {
    return json({ error: "not_available" }, 403);
  }
  const db = createChatAdminClient();
  if (!db) return json({ error: "location_unavailable" }, 503);
  try {
    const [member, location] = await Promise.all([
      findChatMember(db, auth.user.id),
      findChatMemberLocation(db, auth.user.id),
    ]);
    if (!member) return json({ error: "member_required" }, 403);
    return json({
      place:
        location?.place_id && location?.place_name
          ? { id: location.place_id, name: location.place_name }
          : null,
      timeZone: location?.time_zone ?? null,
      showCity: Boolean(location?.show_city),
    });
  } catch {
    return json({ error: "location_unavailable" }, 503);
  }
}

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  // Defense in depth: /api/chat/member/location is also omitted from CHAT_API_ROUTES and CHAT_AGENT_ROUTES.
  if (auth.access?.botRooms || auth.apiToken || auth.agent) {
    return json({ error: "not_available" }, 403);
  }

  const raw = await req.text().catch(() => "");
  if (raw.length > MAX_BYTES) return json({ error: "invalid_request" }, 400);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "invalid_request" }, 400);
  }
  const payload = body as Record<string, unknown>;
  const action = payload.action;

  const db = createChatAdminClient();
  if (!db) return json({ error: "location_unavailable" }, 503);

  // Public city lookup for another member's profile card.
  if (action === "public_city") {
    const memberId = payload.memberId;
    if (typeof memberId !== "string" || !CHAT_UUID.test(memberId)) {
      return json({ error: "invalid_member" }, 400);
    }
    if (!publicCityAllowed(auth.user.id)) return json({ error: "slow_down" }, 429);
    try {
      const self = await findChatMember(db, auth.user.id);
      if (!self) return json({ error: "member_required" }, 403);
      // Respect blocks in either direction (same check as inbox / opening / audio routes).
      if (self.id.toLowerCase() !== memberId.toLowerCase()) {
        const blocks = await db
          .from("longboard_chat_blocks")
          .select("blocker_id")
          .or(
            `and(blocker_id.eq.${self.id},blocked_id.eq.${memberId}),and(blocker_id.eq.${memberId},blocked_id.eq.${self.id})`,
          )
          .limit(1);
        if (blocks.error) return json({ error: "location_unavailable" }, 503);
        if (blocks.data?.length) return json({ city: null });
      }
      const { data, error } = await db.rpc("chat_member_public_cities", { p_member_ids: [memberId] });
      if (error) {
        if (isLocationFeatureMissing(error)) return json({ city: null });
        return json({ error: "location_unavailable" }, 503);
      }
      const row = Array.isArray(data) ? (data[0] as { place_name?: unknown } | undefined) : undefined;
      return json({ city: typeof row?.place_name === "string" ? row.place_name : null });
    } catch {
      return json({ error: "location_unavailable" }, 503);
    }
  }

  // City search for Profile settings (reuses the site's U.S. places list; body only, never URL).
  if (action === "search") {
    const q = payload.q;
    if (typeof q !== "string" || q.length > PLACE_QUERY_MAX) {
      return json({ error: "invalid_search" }, 400);
    }
    try {
      const self = await findChatMember(db, auth.user.id);
      if (!self) return json({ error: "member_required" }, 403);
    } catch {
      return json({ error: "location_unavailable" }, 503);
    }
    if (!placeSearchAllowed(auth.user.id)) return json({ error: "slow_down" }, 429);
    return json({ places: searchPlaces(q).map(({ id, name, label }) => ({ id, name, label })) });
  }

  if (action !== undefined && action !== "save" && action !== "clear") {
    return json({ error: "invalid_action" }, 400);
  }

  const parsed = parseLocationPayload(payload);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  let placeId: string | null = null;
  let placeName: string | null = null;
  if (parsed.placeId) {
    const found = placeById(parsed.placeId);
    if (!found) return json({ error: "Please choose a city from the list." }, 400);
    placeId = found.id;
    // Always take the canonical label ("Austin, TX") from the site's places list, never from the client.
    placeName = found.label;
  }

  const showCity = placeId ? parsed.showCity : false;
  // The site's places list does not store a time zone (balloons weather learns it from upstream
  // weather readings), so leave timeZone as the member set it.
  const timeZone = parsed.timeZone;

  try {
    const { data, error } = await db.rpc("chat_member_set_location", {
      p_account: auth.user.id,
      p_place_id: placeId,
      p_place_name: placeName,
      p_time_zone: timeZone,
      p_show_city: showCity,
    });
    if (error) {
      if (error.message?.includes("member_required")) {
        return json({ error: "Join the chat with a name before saving location settings." }, 403);
      }
      if (error.code === "23514") {
        return json({ error: "Invalid location settings." }, 400);
      }
      if (isLocationFeatureMissing(error)) {
        return json({ error: "Location settings are temporarily unavailable. Please try again later." }, 503);
      }
      return json({ error: "Your location settings could not be saved. Please try again." }, 503);
    }

    clearLocationColumnsMissingMemo();
    forgetChatUser(auth.user.id);

    const row = (data ?? {}) as Record<string, unknown>;
    const profileRev =
      typeof row.profile_revision === "number"
        ? row.profile_revision
        : typeof row.profile_revision === "string" && /^\d+$/.test(row.profile_revision)
          ? Number(row.profile_revision)
          : undefined;
    const member = {
      id: String(row.id),
      display_name: String(row.display_name),
      accepts_requests: Boolean(row.accepts_requests),
      ...(row.name_revision === undefined || row.name_revision === null
        ? {}
        : { name_revision: Number(row.name_revision) }),
      ...(typeof row.avatar_path === "string" ? { avatar_path: row.avatar_path } : {}),
      ...(typeof row.place_id === "string" ? { place_id: row.place_id } : {}),
      ...(typeof row.place_name === "string" ? { place_name: row.place_name } : {}),
      ...(typeof row.time_zone === "string" ? { time_zone: row.time_zone } : {}),
      ...(row.show_city === true ? { show_city: true } : {}),
      ...(profileRev !== undefined && profileRev > 0 ? { profile_revision: profileRev } : {}),
    };

    return json({
      accountId: auth.user.id,
      member,
      place: placeId && placeName ? { id: placeId, name: placeName } : null,
      timeZone,
      showCity,
    });
  } catch {
    return json({ error: "Your location settings could not be saved. Please try again." }, 503);
  }
}
