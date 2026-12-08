import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import HostPanelWindow from "@/components/chat/popout/HostPanelWindow";
import { bookerTitle } from "@/lib/bookerTitle";
import { allowedChatRooms, canCreateChatPolls } from "@/lib/chatAccess";
import { requireChatUser } from "@/lib/chatAuth";
import { loadChatBootstrap } from "@/lib/chatBootstrap";
import { hostPanelDecision, hostPanelWindowTitle } from "@/lib/chatHostPanel";
import type { ChatOnlyViewer } from "@/lib/chatOnlyPopout";
import { isChatAdmin } from "@/lib/chatRole";
import { stageVideoConfig } from "@/lib/chatStageVideo";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";
import { CHAT_ROOMS } from "@/lib/publicChat";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ room?: string | string[] }>;
}): Promise<Metadata> {
  const requested = (await searchParams).room;
  const room =
    typeof requested === "string" ? CHAT_ROOMS.find((option) => option.slug === requested) : undefined;
  return { title: room ? hostPanelWindowTitle(room.label) : bookerTitle() };
}

// #573: /chat/host-panel?room=<slug>, two-column host panel (tools + room chat, no video), for
// chat admins only. Non-admins are redirected on the server to the ordinary pop-out chat (or
// sign-in) and download none of the host panel's client code.
export default async function HostPanelPage({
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
  const decision = hostPanelDecision(params.room, viewer);
  if ("redirect" in decision) redirect(decision.redirect);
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
  if (!bootstrap.member) redirect(`/chat?room=${room}`);

  return (
    <HostPanelWindow
      key={auth.user.id}
      initialTheme={chatLookFromCookies(await cookies())}
      appVersion={process.env.VERCEL_GIT_COMMIT_SHA || process.env.CHAT_APP_VERSION || "development"}
      accountId={auth.user.id}
      bootstrap={bootstrap}
      allowedRooms={rooms}
      serverSession={auth.serverSession}
      isAdmin
      canCreatePolls={canCreateChatPolls(auth.access)}
      stageVideo={!!stageVideoConfig()}
      room={room}
      popout
      fontVariableClass={`${michroma.variable} ${jetbrainsMono.variable}`}
    />
  );
}
