"use client";
import { tidyTextStyles } from "@/lib/chatTextStyleEdit";
import { StyleTextarea } from "./TextStyleTools";
import StyledText from "./StyledText";
import { noteChatDmSignalExpected } from "@/lib/chatRealtimeDm";
import ComposerLinkPreview from "./ComposerLinkPreview";
import { useRef, useState, type ReactNode } from "react";
import { useMessageActionMenu } from "./hooks/useMessageActionMenu";
import type { DirectMessage } from "@/lib/chatDirectMessages";
import styles from "./MessageActions.module.css";
import MessageLengthNotice from "./MessageLengthNotice";
import { isOverMessageLimit } from "@/lib/chatMessageLimit";
import ChatIcon from "./ChatIcon";

export default function DirectMessageActions({
  message,
  conversationId,
  canEdit,
  own = true,
  extra,
  onChanged,
}: {
  message: DirectMessage;
  conversationId: string;
  canEdit: boolean;
  /** Edit and Delete are for your own messages; `extra` items can be on anyone's (#331). */
  own?: boolean;
  extra?: ReactNode;
  onChanged: (message: DirectMessage) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    trigger = useRef<HTMLElement>(null);
  const { menuRef, onToggle, onKeyDown, closeMenu } = useMessageActionMenu();
  const [action, setAction] = useState<"edit" | "delete">("edit"),
    [body, setBody] = useState(""),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  function open(next: "edit" | "delete") {
    setAction(next);
    setBody(message.body);
    setRevision(message.revision ?? 0);
    setError("");
    closeMenu();
    dialog.current?.showModal();
  }
  async function submit(next = action) {
    if (busy || (next === "edit" && !body.trim() && !message.attachment_ids?.length)) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/chat/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: next,
          target: conversationId,
          messageId: message.id,
          expectedRevision: next === "edit" ? revision : (message.revision ?? 0),
          body: next === "edit" ? tidyTextStyles(body) : body,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not update this message. Please try again.");
      noteChatDmSignalExpected(result);
      onChanged(result.message);
      dialog.current?.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update this message.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <details ref={menuRef} onToggle={onToggle} onKeyDown={onKeyDown} className={styles.actions}>
        <summary ref={trigger} aria-label={own ? "Actions for your private message" : "Actions for this message"}>
          •••
        </summary>
        <div>
          {own && (
            <button type="button" disabled={!canEdit} onClick={() => open("edit")}>
              <ChatIcon name="edit" />
              Edit
            </button>
          )}
          {extra && (
            <div className={styles.extra} onClickCapture={closeMenu}>
              {extra}
            </div>
          )}
          {own && (
            <button
              type="button"
              className={styles.danger}
              disabled={busy}
              onClick={() => {
                closeMenu();
                void submit("delete");
              }}
            >
              <ChatIcon name="trash" />
              Delete
            </button>
          )}
        </div>
      </details>
      {error && !dialog.current?.open && <p role="alert">{error}</p>}
      {own && (
      <dialog
        ref={dialog}
        aria-labelledby={`dm-action-title-${message.id}`}
        className={styles.dialog}
        onKeyDown={(event) => event.stopPropagation()}
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClose={() => trigger.current?.focus({ preventScroll: true })}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <h2 id={`dm-action-title-${message.id}`}>
            {action === "edit" ? "Edit message" : "Delete message?"}
          </h2>
          {action === "edit" ? (
            <>
              <label htmlFor={`dm-edit-${message.id}`}>Message</label>
              <StyleTextarea
                id={`dm-edit-${message.id}`}
                value={body}
                onValue={setBody}
                rows={5}
                autoFocus
                disabled={busy}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void submit();
                  }
                }}
              />
              <ComposerLinkPreview body={body} />
              <MessageLengthNotice body={body} />
              <small>Enter to save · Shift+Enter for a new line</small>
            </>
          ) : (
            <>
              <p>This replaces the message with “Message deleted” for both people. This cannot be undone.</p>
              <blockquote><StyledText text={message.body} /></blockquote>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <footer>
            <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button
              disabled={
                busy ||
                (action === "edit" &&
                  ((!body.trim() && !message.attachment_ids?.length) || isOverMessageLimit(body)))
              }
            >
              {busy ? "Working…" : action === "edit" ? "Save changes" : "Delete message"}
            </button>
          </footer>
        </form>
      </dialog>
      )}
    </>
  );
}
