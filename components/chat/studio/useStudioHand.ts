"use client";
// Studio mode "Raise hand" hook for /chat/studio/watch and /chat/studio.
// Mirrors StageHandState (components/chat/stage/useStageHand.ts) so the watch page can swap
// cleanly between StreamYard (useStageHand) and Studio (useStudioHand).
import { useCallback, useEffect, useState } from "react";
import type { StageHand } from "@/lib/chatStageHand";
import type { ChatRoom } from "@/lib/publicChat";
import { parseStudioWatchMemberId } from "@/lib/studio";
import type { StageHandState } from "../stage/useStageHand";

const WISH_MS = 4_000;

async function postStudioHand(room: ChatRoom, body: Record<string, unknown>): Promise<string> {
  const response = await fetch("/api/chat/studio/hand", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ room, ...body }),
  });
  if (response.ok) return "";
  const answer = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof answer?.error === "string" ? answer.error : "failed";
}

export function useStudioHand({
  room,
  connected,
  localIdentity,
  hands,
}: {
  room: ChatRoom;
  connected: boolean;
  localIdentity: string | null;
  hands: readonly StageHand[];
}): StageHandState {
  const me = localIdentity ? parseStudioWatchMemberId(localIdentity) : null;
  const actual = !!me && hands.some((h) => h.member === me);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wish, setWish] = useState<boolean | null>(null);

  useEffect(() => {
    if (!connected) {
      setWish(null);
      setError("");
    }
  }, [connected]);

  useEffect(() => {
    if (wish === null) return;
    if (wish === actual) {
      setWish(null);
      return;
    }
    const timer = setTimeout(() => setWish(null), WISH_MS);
    return () => clearTimeout(timer);
  }, [wish, actual]);

  const run = useCallback(
    async (body: Record<string, unknown>, failed: string, done?: () => void) => {
      setBusy(true);
      setError("");
      try {
        const problem = await postStudioHand(room, body);
        if (!problem) {
          done?.();
          return;
        }
        setError(
          problem === "not_watching"
            ? "Reconnect to the broadcast before raising your hand."
            : problem === "rate_limited"
              ? "That was a lot of hand raising. Give it a minute."
              : failed,
        );
      } catch {
        setError(failed);
      } finally {
        setBusy(false);
      }
    },
    [room],
  );

  const raised = wish ?? actual;

  const toggle = useCallback(() => {
    if (!connected || !me || busy) return;
    if (raised) {
      void run({ raised: false }, "Couldn’t lower your hand. Please try again.", () => setWish(false));
    } else {
      void run({ raised: true }, "Couldn’t raise your hand. Please try again.", () => setWish(true));
    }
  }, [connected, me, busy, raised, run]);

  const lower = useCallback(
    (hand: StageHand) => {
      const targetIdentity = hand.identities[0];
      if (!targetIdentity) return;
      void run({ identity: targetIdentity, raised: false }, "Couldn’t lower that hand. Please try again.");
    },
    [run],
  );

  const lowerAll = useCallback(() => {
    void run({ all: true, raised: false }, "Couldn’t lower the hands. Please try again.");
  }, [run]);

  return {
    connected: connected && !!me,
    raised,
    count: me ? hands.filter((h) => h.member !== me).length + (raised ? 1 : 0) : hands.length,
    hands,
    busy,
    error,
    toggle,
    lower,
    lowerAll,
  };
}
