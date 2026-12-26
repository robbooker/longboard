"use client";
// The chat's "Text size" setting, applied (lib/chatTextSize.ts). Wraps every page under /chat: the
// wrapper carries the chosen step, and chatTextSize.css turns it into the number the chat's style
// sheets multiply their type sizes by. The server draws the saved step from the cookie, so the
// first paint is already the right size. The wrapper has no box of its own (display: contents), so
// the layout inside is untouched. Dialogs and menus drawn outside the wrapper (on <body>) get the
// same step from <body>, set here only while a chat page is open.
import type { ChatTextSize } from "@/lib/chatTextSize";
import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { keepChatTextSizeCookie, useChatTextSize } from "./room/useChatTextSize";
import "./chatTextSize.css";

export default function ChatTextSizeScope(props: { initial?: ChatTextSize | null; children?: ReactNode }) {
  const { textSize } = useChatTextSize(props.initial);
  useLayoutEffect(() => {
    document.body.dataset.chatTextSize = textSize;
    return () => {
      delete document.body.dataset.chatTextSize;
    };
  }, [textSize]);
  useEffect(keepChatTextSizeCookie, []);
  return (
    <div data-chat-text-size={textSize} style={{ display: "contents" }}>
      {props.children}
    </div>
  );
}
