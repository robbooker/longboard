import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { CHAT_UUID } from "@/lib/chatMembers";
import { parseChatRoom } from "@/lib/publicChat";
import { hiddenPinPages, parsePinnableChatPage, pinAllowed, pinLabel, pinnedAppId, type ChatPin, type PinTarget } from "@/lib/chatFavorite";
import { chatAppsFor } from "@/lib/chatApps.server";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
function parseTarget(value: unknown): PinTarget | null {
  if (!value || typeof value !== "object") return null;
  const target = value as Record<string, unknown>;
  if (target.kind === "room" && typeof target.room === "string") {
    const room = parseChatRoom(target.room);
    return room ? { kind: "room", room } : null;
  }
  if (target.kind === "page" && typeof target.page === "string") {
    const page = parsePinnableChatPage(target.page);
    return page ? { kind: "page", page } : null;
  }
  return target.kind === "dm" &&
    typeof target.conversationId === "string" &&
    CHAT_UUID.test(target.conversationId)
    ? { kind: "dm", conversationId: target.conversationId }
    : null;
}
async function handle(req: NextRequest, write: boolean) {
  if (write && !requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  let target: PinTarget | null = null,
    action = "get";
  if (write) {
    const payload = await req.json().catch(() => null);
    target = parseTarget(payload?.target);
    if (!target || !["pin", "unpin"].includes(payload?.action)) return json({ error: "invalid_pin" }, 400);
    action = payload.action;
  }
  // A pin never grants access. The apps this member may open right now (the Apps section's own
  // rule), worked out only when a pinned app is in play.
  let allowedApps: Promise<string[]> | null = null;
  const apps = () => (allowedApps ??= chatAppsFor(auth));
  const admin = createChatAdminClient();
  if (!admin) return json({ error: "Pins are unavailable. Please try again." }, 503);
  try {
    // Pinning an app the member cannot open is refused exactly as a page that does not exist is.
    if (target && action === "pin" && pinnedAppId(target) && !pinAllowed(target, await apps())) return json({ error: "invalid_pin" }, 400);
    const rpcArgs: Record<string, unknown> = {
      p_user_id: auth.user.id,
      p_action: action,
      p_room: target?.kind === "room" ? target.room : null,
      p_conversation: target?.kind === "dm" ? target.conversationId : null,
    };
    if (target?.kind === "page") rpcArgs.p_page = target.page;
    // A pinned app this member cannot open is hidden from them, so it must not use up one of
    // their 50: the database leaves these out of its count.
    const hidden = action === "pin" ? hiddenPinPages(await apps()) : [];
    let { data, error } = await admin.rpc("chat_pins", hidden.length ? { ...rpcArgs, p_hidden_pages: hidden } : rpcArgs);
    // A database without the pinned-apps migration does not know p_hidden_pages: ask as before.
    if (error && hidden.length && error.code === "PGRST202") ({ data, error } = await admin.rpc("chat_pins", rpcArgs));
    if (error) {
      const isPage = target?.kind === "page";
      const messages: Record<string, string> = {
        pin_unavailable: isPage
          ? "This page is no longer available."
          : "This conversation is no longer available.",
        member_required: "Choose your chat name first.",
        pin_limit: isPage
          ? "You can pin up to 50 items. Unpin one first."
          : "You can pin up to 50 conversations. Unpin one first.",
      };
      return json(
        { error: messages[error.message] || "Pins are unavailable. Please try again." },
        messages[error.message] ? 403 : 503,
      );
    }
    const saved = (Array.isArray(data) ? data : []).map(parseTarget);
    // A saved pin for an app the member cannot open now is left out (and is back if access returns).
    const open = saved.some((identity) => identity && pinnedAppId(identity)) ? await apps() : [];
    const pins = (Array.isArray(data) ? data : []).flatMap<ChatPin>((value, i) => {
      const identity = saved[i];
      if (!identity || !pinAllowed(identity, open)) return [];
      if (identity.kind === "room" || identity.kind === "page") return [{ ...identity, label: pinLabel(identity) }];
      return typeof value.label === "string" ? [{ ...identity, label: value.label }] : [];
    });
    return json({ pins });
  } catch {
    return json({ error: "Pins are unavailable. Please try again." }, 503);
  }
}
export const GET = (req: NextRequest) => handle(req, false);
export const POST = (req: NextRequest) => handle(req, true);
