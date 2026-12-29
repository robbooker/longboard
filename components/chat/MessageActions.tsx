"use client";
import { tidyTextStyles } from "@/lib/chatTextStyleEdit";
import { StyleTextarea } from "./TextStyleTools";
import StyledText from "./StyledText";
import { isPollBody } from "@/lib/chatPollsText";
import ComposerLinkPreview from "./ComposerLinkPreview";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useMessageActionMenu } from "./hooks/useMessageActionMenu";
import type { ChatRoom, PublicChatMessage } from "@/lib/publicChat";
import styles from "./MessageActions.module.css";
import MessageLengthNotice from "./MessageLengthNotice";
import { isOverMessageLimit } from "@/lib/chatMessageLimit";
import ChatIcon from "./ChatIcon";
export default function MessageActions({
  message,
  room,
  own,
  admin,
  paused,
  editOnly = false,
  extra,
  onEdited,
  onDeleted,
}: {
  message: PublicChatMessage;
  room: ChatRoom;
  own: boolean;
  admin: boolean;
  paused: boolean;
  editOnly?: boolean;
  /** More menu items, such as Pin; they close the menu when used. */
  extra?: ReactNode;
  onEdited: (message: PublicChatMessage) => void;
  onDeleted: (id: string, message?: PublicChatMessage | null) => void;
}) {
  const instanceId = useId();
  const { menuRef, onToggle, onKeyDown, closeMenu } = useMessageActionMenu();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [action, setAction] = useState<"edit" | "delete">("edit");
  const [body, setBody] = useState("");
  const [original, setOriginal] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const permitted =
    !message.removed && !message.pending && (own || admin) && !(editOnly && (!own || !!message.bot_slug));
  // #302: admins may also edit the automatic What's New notes.
  // #328: a poll's question and answers can't be edited (delete it and ask again).
  const editable =
    (own && !message.bot_slug && !message.agent && !isPollBody(message.body)) ||
    (admin && room === "whats-new" && message.bot_slug === "whats-new");
  const canEdit = permitted && editable && !paused;
  const canDelete = permitted && !editOnly && !message.deleted_at;
  useEffect(() => {
    if (isOpen && permitted) dialog.current?.showModal();
  }, [isOpen, permitted]);
  useEffect(() => {
    if (isOpen && !(action === "edit" ? canEdit : canDelete)) {
      dialog.current?.close();
      setIsOpen(false);
    }
  }, [isOpen, action, canEdit, canDelete]);
  function close() {
    const restore = !!dialog.current?.open;
    dialog.current?.close();
    setIsOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }
  function open(next: "edit" | "delete") {
    if (!(next === "edit" ? canEdit : canDelete)) return;
    closeMenu();
    setAction(next);
    setBody(message.deleted_at ? "" : message.body);
    setOriginal(message.body);
    setRevision(message.revision ?? 0);
    setError("");
    setIsOpen(true);
  }
  // ↑ in an empty message box edits your last message (QUICK-SWITCH).
  useEffect(() => {
    if (!canEdit) return;
    const onRequest = (event: Event) => {
      if ((event as CustomEvent<string>).detail === message.id) open("edit");
    };
    window.addEventListener("chat-edit-message", onRequest);
    return () => window.removeEventListener("chat-edit-message", onRequest);
  });
  if (!permitted && !extra) return null;
  async function submit(next = action) {
    if (busy || !(next === "edit" ? canEdit : canDelete)) return;
    // #367: an over-long edit stays open to shorten; the counter says by how much.
    if (next === "edit" && isOverMessageLimit(body)) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/chat/message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: next,
          room,
          messageId: message.id,
          body: next === "edit" ? tidyTextStyles(body) : body,
          expectedBody: original,
          expectedRevision: next === "edit" ? revision : (message.revision ?? 0),
        }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          result.error === "message_changed"
            ? "This message changed in another window. Close this editor and try again."
            : result.error === "message_not_found"
              ? "This message was already removed."
              : result.error === "chat_paused"
                ? "Editing is paused in this room."
                : "Could not update this message. Please try again.",
        );
      if (next === "edit") onEdited(result.message);
      else onDeleted(message.id, result.message);
      window.dispatchEvent(new Event("chat-room-refresh"));
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update message.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <details ref={menuRef} onToggle={onToggle} onKeyDown={onKeyDown} className={styles.actions}>
        <summary ref={trigger} aria-label={`Actions for message by ${message.author_label}`}>
          •••
        </summary>
        <div>
          {permitted && editable && (
            <button type="button" disabled={paused} onClick={() => open("edit")}>
              <ChatIcon name="edit" />
              Edit
            </button>
          )}
          {extra && (
            <div className={styles.extra} onClickCapture={closeMenu}>
              {extra}
            </div>
          )}
          {/* Destructive action stays last, in red. */}
          {canDelete && (
            <button
              type="button"
              className={styles.danger}
              disabled={busy}
              onClick={() => {
                if (own) {
                  closeMenu();
                  void submit("delete");
                } else open("delete");
              }}
            >
              <ChatIcon name="trash" />
              {own ? "Delete" : "Delete as admin"}
            </button>
          )}
        </div>
      </details>
      {!isOpen && error && <p role="alert">{error}</p>}
      {isOpen && (
        <dialog
          ref={dialog}
          aria-labelledby={`message-action-title-${instanceId}`}
          className={styles.dialog}
          onClose={() => {
            setIsOpen(false);
            trigger.current?.focus({ preventScroll: true });
          }}
          onCancel={(event) => {
            event.preventDefault();
            if (!busy) close();
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <h2 id={`message-action-title-${instanceId}`}>
              {action === "edit" ? "Edit message" : "Delete message?"}
            </h2>
            {action === "edit" ? (
              <>
                <label htmlFor={`edit-${instanceId}`}>Message</label>
                <StyleTextarea
                  id={`edit-${instanceId}`}
                  value={body}
                  onValue={setBody}
                  rows={5}
                  autoFocus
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
                <p>This removes the message from the room and search. This cannot be undone.</p>
                <blockquote><StyledText text={message.body} /></blockquote>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <footer>
              <button type="button" disabled={busy} onClick={close}>
                Cancel
              </button>
              <button disabled={busy || (action === "edit" && (!body.trim() || isOverMessageLimit(body)))}>
                {busy ? "Working…" : action === "edit" ? "Save changes" : "Delete message"}
              </button>
            </footer>
          </form>
        </dialog>
      )}
    </>
  );
}
