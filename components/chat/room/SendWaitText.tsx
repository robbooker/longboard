"use client";
import { useSyncExternalStore } from "react";
import { sendWaitText } from "@/lib/chatSendWaitText";

function subscribe(changed: () => void) {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => {
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
  };
}

/** The line under a message that is waiting to send (rooms and DMs): see lib/chatSendWaitText.ts. */
export function SendWaitText() {
  const offline = useSyncExternalStore(
    subscribe,
    () => !navigator.onLine,
    () => false,
  );
  return <>{sendWaitText(offline)}</>;
}
