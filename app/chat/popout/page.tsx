import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import ChatOnlyWindow from "@/components/chat/popout/ChatOnlyWindow";
import { bookerTitle } from "@/lib/bookerTitle";
import { allowedChatRooms } from "@/lib/chatAccess";
import { requireChatUser } from "@/lib/chatAuth";
import { loadChatBootstrap } from "@/lib/chatBootstrap";
import { chatOnlyPopoutDecision, chatOnlyWindowTitle, type ChatOnlyViewer } from "@/lib/chatOnlyPopout";
import { CHAT_ROOMS } from "@/lib/publicChat";
import { isChatAdmin } from "@/lib/chatRole";
import { stageVideoConfig } from "@/lib/chatStageVideo";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";
import { chatRealtimeExpectation } from "@/lib/chatRealtimeGrant";
import { chatRealtimeEarlyScript } from "@/lib/chatRealtimeToken";
export const dynamic = "force-dynamic";

/** The window's title names the room, so several chat-only windows can be told apart. */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ room?: string | string[] }>;
}): Promise<Metadata> {
  const requested = (await searchParams).room;
  const room =
    typeof requested === "string" ? CHAT_ROOMS.find((option) => option.slug === requested) : undefined;
  return { title: room ? chatOnlyWindowTitle(room.label) : bookerTitle() };
}

// #542: /chat/popout?room=<slug>, one room's chat by itself in a small window, for chat admins
// only. Who is shown it is decided here, on the server, from the signed-in account (the button in
// the room header is only a shortcut): a member, a signed-out visitor, an unknown room or a room
// this admin cannot open is sent on to the normal chat or the sign-in (lib/chatOnlyPopout.ts).
export default async function ChatOnlyPopoutPage({
  searchParams,
}: {
  searchParams: Promise<{ room?: string | string[] }>;
}) {
  const params = await searchParams;
  const auth = await requireChatUser();
  const rooms = auth.ok ? allowedChatRooms(auth.access) : [];
  const viewer: ChatOnlyViewer = auth.ok
    ? { state: "signed-in", admin: isChatAdmin(auth), rooms }
    : { state: auth.status === 401 ? "signed-out" : "unavailable" };
  const decision = chatOnlyPopoutDecision(params.room, viewer);
  if ("redirect" in decision) redirect(decision.redirect);
  // Never reached signed out (the decision above sends that on); this is for the type checker.
  if (!auth.ok) redirect("/chat");
  const room = decision.show;
  let bootstrap;
  try {
    bootstrap = await loadChatBootstrap(auth, room);
  } catch {
    return (
      <main style={{ padding: 32 }}>
        <h1>Chat temporarily unavailable</h1>
        <p>This chat could not load. Please refresh to try again.</p>
      </main>
    );
  }
  // No chat name yet: the normal room asks for one.
  if (!bootstrap.member) redirect(`/chat?room=${room}`);
  // #652: start the realtime token request while the page loads (see app/chat/page.tsx).
  const realtimeExpect = chatRealtimeExpectation(auth, bootstrap.member.id);
  return (
    <>
      {realtimeExpect && <script dangerouslySetInnerHTML={{ __html: chatRealtimeEarlyScript(realtimeExpect) }} />}
      <ChatOnlyWindow
        key={auth.user.id}
        initialTheme={chatLookFromCookies(await cookies())}
        appVersion={process.env.VERCEL_GIT_COMMIT_SHA || process.env.CHAT_APP_VERSION || "development"}
        accountId={auth.user.id}
        bootstrap={bootstrap}
        allowedRooms={rooms}
        serverSession={auth.serverSession}
        isAdmin
        // The header's LIVE mark: asked only where live video is set up (LiveKit). No key or address is passed.
        stageVideo={!!stageVideoConfig()}
        room={room}
        popout
        fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`}
      />
    </>
  );
}
