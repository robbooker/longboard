import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { newChatLoginSecret, chatSecretHash, chatLoginChallenge } from "@/lib/chatLoginProof";
import { CHAT_LOGIN_COOKIE, CHAT_LOGIN_PAGE_COOKIE, CHAT_LOGIN_STAGE_COOKIE, chatCookieOptions, SHORTSCOUT_SITE } from "@/lib/chatLoginConfig";
import { appOrigin } from "@/lib/chatOrigins";
import { chatLoginStageFlag } from "@/lib/chatLoginStage";
import { chatLoginPageParam } from "@/lib/chatLoginPage";
import { parseChatRoom } from "@/lib/publicChat";
export const dynamic = "force-dynamic";
export async function GET(req: NextRequest) {
  const admin = createChatAdminClient();
  if (!admin) return NextResponse.json({ error: "login_unavailable" }, { status: 503 });
  const link = req.nextUrl.searchParams.get("link") === "1";
  const auth = link ? await getCurrentUser() : null;
  if (link && !auth?.ok) return NextResponse.redirect(new URL("/login?next=%2Fchat", req.url));
  const state = newChatLoginSecret();
  const verifier = newChatLoginSecret();
  const stage = chatLoginStageFlag(req.nextUrl.searchParams);
  const page = chatLoginPageParam(req.nextUrl.searchParams);
  const { error } = await admin.from("chat_login_requests").insert({
    state_hash: chatSecretHash(state),
    challenge: chatLoginChallenge(verifier),
    link_user_id: auth?.ok ? auth.user.id : null,
    return_room: parseChatRoom(req.nextUrl.searchParams.get("room")) ?? "shortscout",
    popout: req.nextUrl.searchParams.get("popout") === "1",
  });
  if (error) return NextResponse.json({ error: "login_unavailable" }, { status: 503 });
  const target = new URL("/chat-connect", SHORTSCOUT_SITE);
  target.searchParams.set("state", state);
  // Only the app's own two addresses opt into returning to themselves.
  // Existing hosts keep the legacy handoff unchanged. Never trust a query origin.
  const chatOrigin = appOrigin(req.nextUrl.origin);
  if (chatOrigin) target.searchParams.set("chat_origin", chatOrigin);
  const response = NextResponse.redirect(target);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.cookies.set(CHAT_LOGIN_COOKIE, `${state}.${verifier}`, { ...chatCookieOptions, maxAge: 300 });
  if (stage) response.cookies.set(CHAT_LOGIN_STAGE_COOKIE, "1", { ...chatCookieOptions, maxAge: 300 });
  else response.cookies.set(CHAT_LOGIN_STAGE_COOKIE, "", { ...chatCookieOptions, maxAge: 0 });
  if (page) response.cookies.set(CHAT_LOGIN_PAGE_COOKIE, page, { ...chatCookieOptions, maxAge: 300 });
  else response.cookies.set(CHAT_LOGIN_PAGE_COOKIE, "", { ...chatCookieOptions, maxAge: 0 });
  return response;
}
