"use client";
// Booker Bot (the "?" helper) for the Dual, Quad and Six views: the same panel as the single chat
// (ChatHelper), with the actions worked out for several cards (lib/chatHelperMultiView.ts). Loaded
// only when the "?" is first pressed (MultiViewHelp), so it adds nothing to the page's first load.
// The two dialogs the helper can open that these views do not have of their own (phone
// notifications, the install guide) come with it.
import { useEffect, useState, type RefObject } from "react";
import ChatHelper from "./ChatHelper";
import ChatInstallGuide from "./ChatInstallGuide";
import ChatPushSettings from "./ChatPushSettings";
import { useChatTheme } from "./room/useChatTheme";
import { chooseDualView, DUAL_VIEW_MEDIA } from "@/lib/chatDualView";
import { multiViewHelperContext, type MultiViewHelperHost } from "@/lib/chatHelperMultiView";
import { CHAT_PHONE_QUERY } from "@/lib/chatPhoneNav";
import { openChatPopout } from "@/lib/chatPopout";
import { saveToastPreference } from "@/lib/chatToasts";
import type { ChatLook } from "@/lib/chatTheme";

export default function ChatHelperMultiView({
  open,
  onClose,
  triggerRef,
  accountId,
  initialTheme,
  host,
}: {
  open: boolean;
  onClose: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
  accountId: string;
  initialTheme?: ChatLook | null;
  host: MultiViewHelperHost;
}) {
  // The one theme every chat surface on the page shares: setting it here repaints every card.
  const { setTheme } = useChatTheme(initialTheme, accountId);
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(CHAT_PHONE_QUERY);
    const update = () => setPhone(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const context = multiViewHelperContext(host, {
    path: () => window.location.pathname,
    go: (path) => window.location.assign(path),
    isSmallScreen: () => !window.matchMedia(DUAL_VIEW_MEDIA).matches,
    chooseDualView,
    openPopout: (room) => openChatPopout(room),
    dispatch: (event) => window.dispatchEvent(event),
    setTheme,
    setPopupAlert: (alert, on) => saveToastPreference(alert, on),
  });
  return (
    <>
      <ChatInstallGuide signedIn />
      <ChatPushSettings accountId={accountId} />
      <ChatHelper open={open} onClose={onClose} triggerRef={triggerRef} phone={phone} context={context} />
    </>
  );
}
