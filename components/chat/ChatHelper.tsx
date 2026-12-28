"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import {
  runHelperAction,
  type HelperActionContext,
  type HelperActionId,
  type HelperActionParamsById,
  type HelperChoice,
  type HelperProposal,
} from "@/lib/chatHelperActions";
import {
  buildHelperPayloadMessages,
  CHAT_HELPER_CLIENT_TIMEOUT_MS,
  classifyHelperFailure,
  shouldRefocusHelperInput,
  type ChatHelperClientErrorCode,
  type ChatHelperFailureInfo,
  type ChatHelperRequestMessage,
} from "@/lib/chatHelperRetry";
import type { ToastKind } from "@/lib/chatToastsSwitches";
import { useOptionalSharedChatActivity } from "./ChatActivityContext";
import styles from "./ChatHelper.module.css";

type ProposalState = HelperProposal & {
  status: "pending" | "running" | "accepted" | "declined";
  result?: string;
  ok?: boolean;
};

type HelperTurn =
  | {
      id: number;
      role: "user";
      text: string;
      failed?: boolean;
    }
  | {
      id: number;
      role: "assistant";
      text: string;
      proposals: ProposalState[];
      choices?: HelperChoice[];
      choiceRunning?: boolean;
      chosenIndex?: number;
      choiceResult?: string;
      choiceOk?: boolean;
    };

type ApiReply =
  | { ok: true; text: string; proposals: HelperProposal[]; choices?: HelperChoice[] }
  | { ok: false; error: ChatHelperClientErrorCode };

type FailedAttemptState = {
  attemptId: number;
  turnId: number;
  messages: readonly ChatHelperRequestMessage[];
  text: string;
  retryable: boolean;
};

const MAX_HISTORY_MESSAGES = 12;
const MAX_INPUT_LENGTH = 500;
const SHEET_MEDIA = "(max-width: 640px)";
const POPUP_REFRESH_HOLD_MS = 10_000;
const WORKING_DELAY_MS = 150;
const ACTION_ERROR_TEXT = "I could not do that. Please try again.";

function actionOpensDialog(actionId: HelperActionId): boolean {
  return actionId === "open_settings" || actionId === "open_quick_switcher";
}

export default function ChatHelper({
  open,
  onClose,
  triggerRef,
  question,
  onQuestionTaken,
  phone,
  context,
}: {
  open: boolean;
  onClose: () => void;
  triggerRef: RefObject<HTMLElement | null>;
  question?: { id: number; text: string };
  onQuestionTaken?: (id: number) => void;
  phone: boolean;
  context: HelperActionContext;
}) {
  const [turns, setTurns] = useState<HelperTurn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [failedAttempt, setFailedAttempt] = useState<FailedAttemptState | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [desktopStyle, setDesktopStyle] = useState<CSSProperties | undefined>(undefined);
  const [sheetStyle, setSheetStyle] = useState<CSSProperties | undefined>(undefined);

  const nextId = useRef(1);
  const attemptIdRef = useRef(0);
  const panelRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const runningActionsRef = useRef(new Set<string>());
  const workingTimersRef = useRef(new Set<number>());
  const popupHoldRef = useRef<{
    alert: ToastKind;
    expected: boolean;
    timer: number;
    wantLists: (wanted: boolean) => void;
  } | null>(null);
  const [popupHoldVersion, setPopupHoldVersion] = useState(0);
  const sharedActivity = useOptionalSharedChatActivity();
  const headingId = useId();
  const isSheet = phone || narrow;

  const releasePopupHold = useCallback(() => {
    const hold = popupHoldRef.current;
    if (!hold) return;
    popupHoldRef.current = null;
    window.clearTimeout(hold.timer);
    hold.wantLists(false);
  }, []);

  const startPopupHold = useCallback(
    (alert: ToastKind, expected: boolean) => {
      if (!sharedActivity) return;
      // Release any previous hold first so every wantLists(true) matches exactly one wantLists(false).
      releasePopupHold();
      const wantListsFn = sharedActivity.wantLists;
      wantListsFn(true);
      const timer = window.setTimeout(() => {
        releasePopupHold();
      }, POPUP_REFRESH_HOLD_MS);
      popupHoldRef.current = { alert, expected, timer, wantLists: wantListsFn };
      setPopupHoldVersion((version) => version + 1);
    },
    [sharedActivity, releasePopupHold],
  );

  const closePanel = useCallback(() => {
    onClose();
    const trigger = triggerRef.current;
    if (trigger instanceof HTMLInputElement && window.matchMedia("(pointer: coarse)").matches) return;
    trigger?.focus();
  }, [onClose, triggerRef]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia(SHEET_MEDIA);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  // Anchor the desktop panel directly under the header trigger at the right of the chat column,
  // reserving space at the bottom so it never covers the composer, send button, jump-to-latest
  // dock, thread panel, or Stock Club admin block.
  useEffect(() => {
    if (!open || isSheet) {
      setDesktopStyle(undefined);
      return;
    }
    const updateAnchor = () => {
      const trigger = triggerRef.current;
      if (!trigger || !trigger.isConnected) {
        setDesktopStyle(undefined);
        return;
      }
      const rect = trigger.getBoundingClientRect();
      const top = Math.max(8, Math.round(rect.bottom + 8));
      const right = Math.max(12, Math.min(window.innerWidth - 400, Math.round(window.innerWidth - rect.right)));
      const maxHeight = Math.max(200, Math.min(400, Math.round(window.innerHeight - top - 180)));
      // A tablet drawer sits above the normal header panel. Keep the answer above it.
      setDesktopStyle({ top, right, maxHeight, zIndex: trigger instanceof HTMLInputElement ? 96 : undefined });
    };
    updateAnchor();
    window.addEventListener("resize", updateAnchor);
    return () => window.removeEventListener("resize", updateAnchor);
  }, [open, isSheet, triggerRef]);

  // Keep the phone bottom sheet above the on-screen keyboard using visualViewport (falling back to dvh).
  useEffect(() => {
    if (!open || !isSheet) {
      setSheetStyle(undefined);
      return;
    }
    const updateViewport = () => {
      const vv = window.visualViewport;
      if (!vv) {
        setSheetStyle(undefined);
        return;
      }
      const bottom = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      const maxHeight = Math.max(200, Math.min(Math.round(vv.height * 0.78), Math.round(vv.height - 56)));
      setSheetStyle({ bottom, maxHeight });
    };
    updateViewport();
    window.visualViewport?.addEventListener("resize", updateViewport);
    window.visualViewport?.addEventListener("scroll", updateViewport);
    window.addEventListener("resize", updateViewport);
    return () => {
      window.visualViewport?.removeEventListener("resize", updateViewport);
      window.visualViewport?.removeEventListener("scroll", updateViewport);
      window.removeEventListener("resize", updateViewport);
    };
  }, [open, isSheet]);

  // Focus the input when opened and listen on document for Escape while open.
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      closePanel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, closePanel]);

  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [open, turns, busy, failedAttempt]);

  useEffect(() => {
    const hold = popupHoldRef.current;
    if (!hold) return;
    if (sharedActivity?.data.toastPreferences?.[hold.alert] === hold.expected) {
      releasePopupHold();
    }
  }, [sharedActivity?.data, popupHoldVersion, releasePopupHold]);

  useEffect(() => {
    mountedRef.current = true;
    const workingTimers = workingTimersRef.current;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      for (const timer of workingTimers) {
        window.clearTimeout(timer);
      }
      workingTimers.clear();
      releasePopupHold();
    };
  }, [releasePopupHold]);

  async function sendHelperRequest(
    turnId: number,
    payloadMessages: readonly ChatHelperRequestMessage[],
    fromRetry: boolean,
  ) {
    const attemptId = ++attemptIdRef.current;
    const startedOnRetryButton =
      fromRetry && typeof document !== "undefined" && document.activeElement === retryButtonRef.current;
    setBusy(true);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, CHAT_HELPER_CLIENT_TIMEOUT_MS);

    const readFocusState = () => {
      const active = typeof document !== "undefined" ? document.activeElement : null;
      const activeInsidePanel = Boolean(active && panelRef.current?.contains(active));
      const activeLostToBody = !active || active === document.body;
      const wasOnRetryButton =
        startedOnRetryButton && (active === retryButtonRef.current || activeLostToBody);
      return { activeInsidePanel, wasOnRetryButton };
    };

    const applyFailure = (failure: ChatHelperFailureInfo) => {
      const { wasOnRetryButton } = readFocusState();
      setTurns((current) =>
        current.map((turn) =>
          turn.id === turnId && turn.role === "user" ? { ...turn, failed: true } : turn,
        ),
      );
      setFailedAttempt({
        attemptId,
        turnId,
        messages: payloadMessages,
        text: failure.text,
        retryable: failure.retryable,
      });
      if (failure.retryable && wasOnRetryButton && mountedRef.current) {
        retryButtonRef.current?.focus();
      }
    };

    try {
      const response = await fetch("/api/chat/helper", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: payloadMessages }),
        signal: controller.signal,
      });
      const data = (await response.json().catch(() => null)) as ApiReply | null;
      if (!mountedRef.current) return;
      if (controller.signal.aborted && !timedOut) return;
      if (timedOut) {
        applyFailure(classifyHelperFailure({ kind: "timeout" }));
        return;
      }
      if (!response.ok || !data || !data.ok) {
        applyFailure(
          classifyHelperFailure({
            kind: "response",
            status: response.status,
            errorCode: data && !data.ok ? data.error : undefined,
          }),
        );
        return;
      }

      const { activeInsidePanel, wasOnRetryButton } = readFocusState();
      const assistantTurn: HelperTurn = {
        id: nextId.current++,
        role: "assistant",
        text: data.text,
        proposals: (data.proposals ?? []).map((proposal) => ({
          ...proposal,
          status: "pending",
        })),
        choices: data.choices,
      };
      setTurns((current) => [
        ...current.map((turn) =>
          turn.id === turnId && turn.role === "user" ? { ...turn, failed: false } : turn,
        ),
        assistantTurn,
      ]);
      setFailedAttempt(null);
      if (mountedRef.current && shouldRefocusHelperInput({ activeInsidePanel, wasOnRetryButton })) {
        inputRef.current?.focus();
      }
    } catch {
      if (!mountedRef.current) return;
      if (controller.signal.aborted && !timedOut) return;
      applyFailure(classifyHelperFailure({ kind: timedOut ? "timeout" : "network" }));
    } finally {
      window.clearTimeout(timeoutId);
      if (abortRef.current === controller) abortRef.current = null;
      if (mountedRef.current && (!controller.signal.aborted || timedOut)) {
        setBusy(false);
      }
    }
  }

  async function submitQuestion(value: string) {
    if (busy) return;
    const text = value.trim().slice(0, MAX_INPUT_LENGTH);
    if (!text) return;

    const userTurnId = nextId.current++;
    const userTurn: HelperTurn = { id: userTurnId, role: "user", text };
    const nextTurns = [...turns, userTurn];
    const payloadMessages = buildHelperPayloadMessages(
      nextTurns,
      MAX_HISTORY_MESSAGES,
      MAX_INPUT_LENGTH,
    );
    setTurns(nextTurns);
    setDraft("");
    setFailedAttempt(null);

    await sendHelperRequest(userTurnId, payloadMessages, false);
  }

  const handled = useRef(0);
  // The newest way to take a question, for the effect below (it must not send again when `busy` changes).
  const receiveQuestion = useRef<(text: string) => void>(() => {});
  receiveQuestion.current = (text: string) => {
    inputRef.current?.focus();
    if (busy) setDraft(text);
    else void submitQuestion(text);
  };
  useEffect(() => {
    if (!open || !question || handled.current === question.id) return;
    // Defer until mount effects settle so a development replay cannot abort the only send.
    const timer = window.setTimeout(() => {
      handled.current = question.id;
      onQuestionTaken?.(question.id);
      receiveQuestion.current(question.text);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, question, onQuestionTaken]);

  async function handleRetry() {
    if (busy || !failedAttempt || !failedAttempt.retryable) return;
    await sendHelperRequest(failedAttempt.turnId, failedAttempt.messages, true);
  }

  async function runWithFocus(actionId: HelperActionId, params: unknown) {
    const opensDialog = actionOpensDialog(actionId);
    if (opensDialog) inputRef.current?.focus();
    try {
      // Runs synchronously up to the first await so popup blockers allow pop-out actions.
      const result = await runHelperAction(actionId, params, context);
      if (mountedRef.current && actionId === "set_popup_alert" && result.ok) {
        const { alert, on } = params as HelperActionParamsById["set_popup_alert"];
        startPopupHold(alert, on === "on");
      }
      return result;
    } finally {
      if (!opensDialog && mountedRef.current) inputRef.current?.focus();
    }
  }

  async function acceptProposal(turnId: number, proposalIndex: number) {
    const turn = turns.find((item) => item.id === turnId);
    if (!turn || turn.role !== "assistant") return;
    const proposal = turn.proposals[proposalIndex];
    if (!proposal || proposal.status !== "pending") return;

    const runKey = `p:${turnId}:${proposalIndex}`;
    if (runningActionsRef.current.has(runKey)) return;
    runningActionsRef.current.add(runKey);

    let finished = false;
    const workingTimer = window.setTimeout(() => {
      workingTimersRef.current.delete(workingTimer);
      if (finished || !mountedRef.current) return;
      setTurns((current) =>
        current.map((item) => {
          if (item.id !== turnId || item.role !== "assistant") return item;
          return {
            ...item,
            proposals: item.proposals.map((p, idx) =>
              idx === proposalIndex
                ? { ...p, status: "running", result: undefined, ok: undefined }
                : p,
            ),
          };
        }),
      );
    }, WORKING_DELAY_MS);
    workingTimersRef.current.add(workingTimer);

    try {
      const result = await runWithFocus(proposal.actionId, proposal.params);
      finished = true;
      window.clearTimeout(workingTimer);
      workingTimersRef.current.delete(workingTimer);
      if (!mountedRef.current) return;
      setTurns((current) =>
        current.map((item) => {
          if (item.id !== turnId || item.role !== "assistant") return item;
          return {
            ...item,
            proposals: item.proposals.map((p, idx) =>
              idx === proposalIndex
                ? { ...p, status: "accepted", result: result.message, ok: result.ok }
                : p,
            ),
          };
        }),
      );
    } catch {
      finished = true;
      window.clearTimeout(workingTimer);
      workingTimersRef.current.delete(workingTimer);
      if (!mountedRef.current) return;
      setTurns((current) =>
        current.map((item) => {
          if (item.id !== turnId || item.role !== "assistant") return item;
          return {
            ...item,
            proposals: item.proposals.map((p, idx) =>
              idx === proposalIndex
                ? { ...p, status: "pending", result: ACTION_ERROR_TEXT, ok: false }
                : p,
            ),
          };
        }),
      );
    } finally {
      finished = true;
      window.clearTimeout(workingTimer);
      workingTimersRef.current.delete(workingTimer);
      runningActionsRef.current.delete(runKey);
    }
  }

  function declineProposal(turnId: number, proposalIndex: number) {
    setTurns((current) =>
      current.map((item) => {
        if (item.id !== turnId || item.role !== "assistant") return item;
        return {
          ...item,
          proposals: item.proposals.map((p, idx) =>
            idx === proposalIndex ? { ...p, status: "declined", result: "No problem." } : p,
          ),
        };
      }),
    );
    inputRef.current?.focus();
  }

  async function pickChoice(turnId: number, choiceIndex: number) {
    const turn = turns.find((item) => item.id === turnId);
    if (!turn || turn.role !== "assistant" || !turn.choices || turn.choiceRunning) return;
    const choice = turn.choices[choiceIndex];
    if (!choice) return;

    const runKey = `c:${turnId}`;
    if (runningActionsRef.current.has(runKey)) return;
    runningActionsRef.current.add(runKey);

    let finished = false;
    const workingTimer = window.setTimeout(() => {
      workingTimersRef.current.delete(workingTimer);
      if (finished || !mountedRef.current) return;
      setTurns((current) =>
        current.map((item) => {
          if (item.id !== turnId || item.role !== "assistant") return item;
          return { ...item, choiceRunning: true };
        }),
      );
    }, WORKING_DELAY_MS);
    workingTimersRef.current.add(workingTimer);

    try {
      // Pressing a choice button is the member's consent; runs synchronously up to the first await.
      const result = await runWithFocus(choice.actionId, choice.params);
      finished = true;
      window.clearTimeout(workingTimer);
      workingTimersRef.current.delete(workingTimer);
      if (!mountedRef.current) return;
      setTurns((current) =>
        current.map((item) => {
          if (item.id !== turnId || item.role !== "assistant") return item;
          return {
            ...item,
            choiceRunning: false,
            chosenIndex: choiceIndex,
            choiceResult: result.message,
            choiceOk: result.ok,
          };
        }),
      );
    } catch {
      finished = true;
      window.clearTimeout(workingTimer);
      workingTimersRef.current.delete(workingTimer);
      if (!mountedRef.current) return;
      setTurns((current) =>
        current.map((item) => {
          if (item.id !== turnId || item.role !== "assistant") return item;
          return {
            ...item,
            choiceRunning: false,
            choiceResult: ACTION_ERROR_TEXT,
            choiceOk: false,
          };
        }),
      );
    } finally {
      finished = true;
      window.clearTimeout(workingTimer);
      workingTimersRef.current.delete(workingTimer);
      runningActionsRef.current.delete(runKey);
    }
  }

  if (!open) return null;

  return (
    <>
      {isSheet ? (
        <div className={styles.scrim} aria-hidden="true" onClick={closePanel} />
      ) : null}
      <section
        ref={panelRef}
        className={isSheet ? styles.sheet : styles.panel}
        style={isSheet ? sheetStyle : desktopStyle}
        role="dialog"
        aria-modal={isSheet ? "true" : "false"}
        aria-labelledby={headingId}
      >
        {isSheet ? <div className={styles.grab} aria-hidden="true" /> : null}
        <header className={styles.header}>
          <h2 id={headingId} className={styles.title}>
            Booker Bot
          </h2>
          <button
            type="button"
            className={styles.close}
            aria-label="Close Booker Bot"
            onClick={closePanel}
          >
            ×
          </button>
        </header>

        <div ref={listRef} className={styles.messages} aria-live="polite">
          {turns.length === 0 ? (
            <p className={styles.empty}>
              Hi, I&apos;m Booker Bot. Ask about upcoming webinars, switching views, changing your theme or text size, opening a room, or finding settings.
            </p>
          ) : null}

          {turns.map((turn) =>
            turn.role === "user" ? (
              <div key={turn.id} className={styles.turn}>
                <div className={styles.userBubble}>{turn.text}</div>
                {turn.failed && failedAttempt?.turnId !== turn.id ? (
                  <span className={`${styles.resultMuted} ${styles.notSentNote}`}>Not sent</span>
                ) : null}
              </div>
            ) : (
              <div key={turn.id} className={styles.turn}>
                <div className={styles.assistantBubble}>
                  <p className={styles.assistantText}>{turn.text}</p>

                  {turn.proposals.map((proposal, index) => (
                    <div key={`${turn.id}-p-${index}`} className={styles.proposalCard}>
                      <span className={styles.proposalLabel}>
                        {(proposal.status === "pending" && context.describeAction?.(proposal.actionId, proposal.params)) || proposal.label}
                      </span>
                      {proposal.status === "pending" ? (
                        <>
                          <div className={styles.proposalActions}>
                            <button
                              type="button"
                              className={styles.yesButton}
                              onClick={() => void acceptProposal(turn.id, index)}
                            >
                              Yes, do it
                            </button>
                            <button
                              type="button"
                              className={styles.noButton}
                              onClick={() => declineProposal(turn.id, index)}
                            >
                              No thanks
                            </button>
                          </div>
                          {proposal.result ? (
                            <p className={styles.resultMuted} role="status">
                              {proposal.result}
                            </p>
                          ) : null}
                        </>
                      ) : proposal.status === "running" ? (
                        <p className={styles.resultMuted} role="status">
                          Working...
                        </p>
                      ) : (
                        <p
                          className={
                            proposal.status === "accepted" && proposal.ok
                              ? styles.resultLine
                              : styles.resultMuted
                          }
                          role="status"
                        >
                          {proposal.result}
                        </p>
                      )}
                    </div>
                  ))}

                  {turn.choices && turn.choices.length > 0 ? (
                    <>
                      <div className={styles.choices} role="group" aria-label="Booker Bot options">
                        {turn.choices.map((choice, index) => (
                          <button
                            key={`${turn.id}-c-${index}`}
                            type="button"
                            className={styles.choiceButton}
                            aria-pressed={turn.chosenIndex === index}
                            disabled={turn.choiceRunning}
                            onClick={() => void pickChoice(turn.id, index)}
                          >
                            {(turn.chosenIndex === undefined && context.describeAction?.(choice.actionId, choice.params)) || choice.label}
                          </button>
                        ))}
                      </div>
                      {turn.choiceResult ? (
                        <p
                          className={turn.choiceOk ? styles.resultLine : styles.resultMuted}
                          role="status"
                        >
                          {turn.choiceResult}
                        </p>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </div>
            ),
          )}

          {busy ? (
            <p className={styles.status} role="status">
              Thinking...
            </p>
          ) : null}

          {failedAttempt && (!busy || failedAttempt.retryable) ? (
            <div className={busy ? styles.retryRow : `${styles.error} ${styles.errorRow}`}>
              {!busy ? (
                <p key={failedAttempt.attemptId} className={styles.errorText} role="alert">
                  {failedAttempt.text}
                </p>
              ) : null}
              {failedAttempt.retryable ? (
                <button
                  ref={retryButtonRef}
                  type="button"
                  className={`${styles.noButton} ${styles.retryButton}`}
                  aria-disabled={busy ? "true" : undefined}
                  onClick={() => void handleRetry()}
                >
                  Try again
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void submitQuestion(draft); }}>
          <input
            ref={inputRef}
            type="text"
            className={styles.input}
            value={draft}
            maxLength={MAX_INPUT_LENGTH}
            placeholder="Ask Booker Bot..."
            aria-label="Ask Booker Bot"
            onChange={(event) => setDraft(event.target.value)}
          />
          <button
            type="submit"
            className={styles.send}
            disabled={busy || !draft.trim()}
          >
            Send
          </button>
        </form>
      </section>
    </>
  );
}
