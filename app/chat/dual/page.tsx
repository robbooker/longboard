import { chatAccessNotice } from "@/lib/chatAccessNotice";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { helperAllowedFor, helperAudience } from "@/lib/chatHelperAudience";
import { allowedChatRooms, canCreateChatPolls, canUploadChatAttachments, canUseChatAi, canUseDirectMessages } from "@/lib/chatAccess";
import { canOpenYourAiPage } from "@/lib/bringAi/access";
import { loadChatBootstrap } from "@/lib/chatBootstrap";
import QuadChat from "@/components/chat/QuadChat";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";
import { bookerTitle } from "@/lib/bookerTitle";
import { studioHostAllowed, studioMembersEnabled } from "@/lib/studioServer";
import { stageVideoConfig } from "@/lib/chatStageVideo";
import { chatRealtimeExpectation } from "@/lib/chatRealtimeGrant";
import { chatRealtimeEarlyScript } from "@/lib/chatRealtimeToken";
export const dynamic = "force-dynamic";
export const metadata = { title: bookerTitle("Dual View") };
// #492/#493: two chats side by side. Never sends anyone back to a plain /chat: with Dual view on,
// that page would bring them straight back here (lib/chatDualView.ts).
export default async function DualPage() {
  const auth = await requireChatUser();
  if (!auth.ok) {
    if (auth.status === 401) redirect("/chat/login");
    // "We could not check" (503) is our trouble, never the member's account: lib/chatAccessNotice.ts.
    const notice = chatAccessNotice(auth.status);
    return (
      <main>
        <h1>{notice.title}</h1>
        <p>{notice.body}</p>
      </main>
    );
  }
  const rooms = allowedChatRooms(auth.access);
  const room = rooms[0];
  if (!room) redirect("/chat?room=social");
  let bootstrap;
  try {
    bootstrap = await loadChatBootstrap(auth, room);
  } catch {
    return (
      <main>
        <h1>Chat temporarily unavailable</h1>
        <p>Please refresh to try again.</p>
      </main>
    );
  }
  if (!bootstrap.member) redirect(`/chat?room=${room}`);
  // #652: start the realtime token request while the page loads (see app/chat/page.tsx).
  const realtimeExpect = chatRealtimeExpectation(auth, bootstrap.member.id);
  const admin = isChatAdmin(auth);
  return (
    <>
      {realtimeExpect && <script dangerouslySetInnerHTML={{ __html: chatRealtimeEarlyScript(realtimeExpect) }} />}
      <QuadChat
        dual
        key={auth.user.id}
        initialTheme={chatLookFromCookies(await cookies())}
        accountId={auth.user.id}
        bootstrap={bootstrap}
        allowedRooms={rooms}
        canUseDms={canUseDirectMessages(auth.access)}
        canAttach={canUploadChatAttachments(auth.access)}
        canUseAi={canUseChatAi(auth.access)}
        canCreatePolls={canCreateChatPolls(auth.access)}
        showYourAi={canOpenYourAiPage(auth)}
        serverSession={auth.serverSession}
        isAdmin={admin}
        // Booker Bot: the same people who have it in the single chat (app/chat/page.tsx).
        helperOn={helperAllowedFor(helperAudience(), {
          isAdmin: admin,
          canUseAi: canUseChatAi(auth.access),
          apiToken: auth.apiToken,
          agent: auth.agent,
          botRooms: auth.access.botRooms,
        })}
        // #505: live video is set up (LiveKit): a live room's card gets the Watch live button.
        studioHost={studioHostAllowed(auth)}
        studioMemberRooms={studioHostAllowed(auth) ? rooms.filter(room => studioMembersEnabled(room)) : undefined}
        stageVideo={!!stageVideoConfig()}
        room={room}
        popout
        fontVariableClass={jetbrainsMono.variable}
        appVersion={process.env.VERCEL_GIT_COMMIT_SHA || "development"}
      />
    </>
  );
}
