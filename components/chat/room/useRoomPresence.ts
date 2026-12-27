"use client";
import type { ChatRoom } from "@/lib/publicChat";
import { NO_ROOM_PRESENCE, joinRoomPresence, type PresenceClient, type RoomPresenceView } from "@/lib/chatSharedPresence";
import { withBrowserSupabase } from "@/lib/supabase/lazyClient";
import { useEffect, useState } from "react";
import type { IdentityStatus } from "./types";

/**
 * Who is in the room right now, from the room's Supabase presence channel. The channel is shared by
 * every pane in this window showing the room (lib/chatSharedPresence.ts), so the same room on two
 * panes is one channel, and it closes when the last pane showing it goes.
 */
export function useRoomPresence({
  guestId,
  identityStatus,
  room,
  conversationId,
}: {
  guestId: string;
  identityStatus: IdentityStatus;
  room: ChatRoom;
  conversationId: string | undefined;
}) {
  const [view, setView] = useState<RoomPresenceView>(NO_ROOM_PRESENCE);

  useEffect(() => {
    if (conversationId) return;
    // #460: the Supabase library loads after the first screen (lib/supabase/lazyClient.ts).
    return withBrowserSupabase((supabase) => {
      const leave = joinRoomPresence(supabase as unknown as PresenceClient, room, guestId, identityStatus === "ready" && !!guestId, setView);
      return () => {
        leave();
        setView(NO_ROOM_PRESENCE);
      };
    });
  }, [guestId, identityStatus, room, conversationId]);
  return view;
}
