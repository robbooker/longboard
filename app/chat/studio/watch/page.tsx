import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import StudioRoomPicker from "@/components/chat/studio/StudioRoomPicker";
import StudioWatchClient from "@/components/chat/studio/StudioWatchClient";
import { bookerTitle } from "@/lib/bookerTitle";
import { allowedChatRooms, canCreateChatPolls } from "@/lib/chatAccess";
import { requireChatUser } from "@/lib/chatAuth";
import { loadChatBootstrap } from "@/lib/chatBootstrap";
import { isChatOwner } from "@/lib/chatOwner";
import { isChatAdmin } from "@/lib/chatRole";
import { stageVideoConfig } from "@/lib/chatStageVideo";
import { chatLookFromCookies } from "@/lib/chatTheme";
import { michroma } from "@/lib/fonts/chatBladeFont";
import { jetbrainsMono } from "@/lib/fonts/chatTerminalFont";
import { CHAT_ROOMS } from "@/lib/publicChat";
import { parseStudioRoom } from "@/lib/studio";
import { studioAccessibleRooms, studioWatchAllowed } from "@/lib/studioServer";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Studio Watch"),
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * Browser Studio watch page (/chat/studio/watch?room=<slug>), Stage 2.
 * Future members' viewing page; guarded via studioWatchAllowed() (owner-only for now).
 */
export default async function StudioWatchPage({
  searchParams,
}: {
  searchParams: Promise<{ room?: string | string[] }>;
}) {
  const params = await searchParams;
  const rawRoom = Array.isArray(params.room) ? params.room[0] : params.room;

  const auth = await requireChatUser();
  if (!auth.ok) {
    if (auth.status === 401) {
      const next = rawRoom ? `/chat/studio/watch?room=${encodeURIComponent(rawRoom)}` : "/chat/studio/watch";
      redirect(`/login?next=${encodeURIComponent(next)}`);
    }
    notFound();
  }
  if (!studioWatchAllowed(auth)) notFound();

  const initialTheme = chatLookFromCookies(await cookies());
  const fontVariableClass = `${michroma.variable} ${jetbrainsMono.variable}`;

  if (!rawRoom) {
    const rooms = studioAccessibleRooms(auth);
    return (
      <StudioRoomPicker
        mode="watch"
        rooms={rooms}
        initialTheme={initialTheme}
        accountId={auth.user.id}
        fontVariableClass={fontVariableClass}
      />
    );
  }

  const room = parseStudioRoom(rawRoom);
  if (!room || !studioWatchAllowed(auth, room)) notFound();

  let bootstrap;
  try {
    bootstrap = await loadChatBootstrap(auth, room);
  } catch {
    return (
      <main style={{ padding: 32 }}>
        <h1>Chat temporarily unavailable</h1>
        <p>This room could not load. Please refresh to try again.</p>
      </main>
    );
  }
  if (!bootstrap.member) redirect(`/chat?room=${room}`);

  const roomLabel = CHAT_ROOMS.find((r) => r.slug === room)?.label ?? room;
  const allowedRooms = allowedChatRooms(auth.access);
  const gainers = allowedRooms.includes("gainers");

  return (
    <StudioWatchClient
      key={`${auth.user.id}:${room}`}
      room={room}
      roomLabel={roomLabel}
      accountId={auth.user.id}
      initialTheme={initialTheme}
      appVersion={process.env.VERCEL_GIT_COMMIT_SHA || process.env.CHAT_APP_VERSION || "development"}
      bootstrap={bootstrap}
      allowedRooms={allowedRooms}
      gainers={gainers}
      canCreatePolls={canCreateChatPolls(auth.access)}
      stageVideo={!!stageVideoConfig()}
      serverSession={auth.serverSession}
      isAdmin={isChatAdmin(auth)}
      owner={isChatOwner(auth)}
      fontVariableClass={fontVariableClass}
    />
  );
}
