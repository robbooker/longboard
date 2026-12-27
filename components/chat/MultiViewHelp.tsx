"use client";
// The "?" (Ask Booker Bot) in the toolbar of the Dual, Quad and Six views. Only this button is part
// of the page; the panel and everything it needs download when the "?" is first pressed.
//
// Card stacks: each pane (Dual, Quad) or card spot (Six) can hold several cards. Booker Bot works
// on the card that is showing. Asked to open a room, it shows that room's card if a stack already
// has it, adds it to the stack you last used when there is space, and only takes the place of the
// card showing when that stack is full (it says so before you agree). Its words for this are in
// lib/chatHelperMultiView.ts.
import dynamic from "next/dynamic";
import { useCallback, useRef, useState, type RefObject } from "react";
import type { MultiViewHelperHost } from "@/lib/chatHelperMultiView";
import type { ChatLook } from "@/lib/chatTheme";
import PanelErrorBoundary from "./PanelErrorBoundary";

const ChatHelperMultiView = dynamic(() => import("./ChatHelperMultiView"), { ssr: false });

export default function MultiViewHelp({
  accountId,
  initialTheme,
  host,
  root,
}: {
  /** The view's themed root element: the panel is drawn there, not inside the toolbar. */
  root: RefObject<HTMLElement | null>;
  accountId: string;
  initialTheme?: ChatLook | null;
  host: MultiViewHelperHost;
}) {
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-multiview-help
        aria-label="Ask Booker Bot"
        title="Ask Booker Bot"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setMounted(true);
          setOpen((now) => !now);
        }}
      >
        ?
      </button>
      {mounted && (
        // Crash guard: a Booker Bot failure shows a small notice (drawn in the themed root, like
        // the panel) and every pane stays up. Closing it, or pressing "?" again, mounts it afresh.
        <PanelErrorBoundary
          name="Booker Bot"
          label="Booker Bot"
          variant="floating"
          fallbackHost={root.current}
          onDismiss={close}
          resetKey={open}
        >
        <ChatHelperMultiView
          open={open}
          onClose={close}
          triggerRef={trigger}
          accountId={accountId}
          initialTheme={initialTheme}
          host={host}
          into={root.current}
        />
        </PanelErrorBoundary>
      )}
    </>
  );
}
