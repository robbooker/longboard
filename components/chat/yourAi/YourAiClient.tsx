"use client";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { ChatLook } from "@/lib/chatTheme";
import {
  arrivedBot,
  cleanWakeKey,
  UNREAD_STORAGE_PREFIX,
  WAITING_STORAGE_KEY,
  GROK_BOT_GUIDE_HREF,
  botPage,
  botPictures,
  botSettingsHref,
  createRoomSwitchQueue,
  displayRooms,
  formatConnectedApp,
  formatLastSeen,
  isLimitedSignIn,
  isMuseConnectedApp,
  isWaitingActive,
  normalizeReplyMode,
  resolveYourAiScreen,
  unreadBadgeText,
  type YourAiDelivery,
  type YourAiScreen,
  type YourAiStatus,
} from "@/lib/bringAi/yourAiState";
import { useChatTheme } from "../room/useChatTheme";
import publicStyles from "../PublicChat.module.css";
import { BUSY_MSG, SIGNED_OUT_MSG, postYourAi } from "./request";
import DirectAiFace from "../DirectAiFace";
import { GrokBotConnectSteps, GrokBotWakeSteps } from "./GrokBotSteps";
import { MuseConnectSteps, MuseWakeSteps } from "./MuseSteps";
import YourAiNameCard from "./YourAiNameCard";
import YourAiRepliesCard from "./YourAiRepliesCard";
import styles from "./YourAi.module.css";

const POLL_DELAY_MS = 4_000;
const POLL_TIMEOUT_MS = 15_000;
const COPIED_MS = 2_000;

type Props = {
  botId?: string;
  addingTo?: string;
  initialTheme: ChatLook | null;
  accountId: string;
  fontVariableClass: string;
  address: string;
};

function readWaitingFlag(): boolean {
  try {
    const raw = window.sessionStorage.getItem(WAITING_STORAGE_KEY);
    const active = isWaitingActive(raw);
    if (raw && !active) window.sessionStorage.removeItem(WAITING_STORAGE_KEY);
    return active;
  } catch {
    return false;
  }
}

function setWaitingFlag() {
  try {
    window.sessionStorage.setItem(WAITING_STORAGE_KEY, String(Date.now()));
  } catch {
    // ignore storage errors
  }
}

function clearWaitingFlag() {
  try {
    window.sessionStorage.removeItem(WAITING_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export default function YourAiClient({ initialTheme, accountId, fontVariableClass, address, botId, addingTo }: Props) {
  // Keep the room queue and unload handler bound to the same bot, including after setup.
  const selected = useRef(botId);
  const adding = useRef(addingTo);
  const callSettings = useCallback(async (body: Record<string, unknown>, signal?: AbortSignal) => {
    const result = await postYourAi<YourAiStatus>(
      "/api/ai/settings", { ...body, botId: selected.current }, signal,
    );
    if (result.kind === "ok" && !signal?.aborted) {
      if (adding.current && result.data.bots) {
        const next = result.data.bots.find((bot) => bot.botId !== adding.current);
        if (!next) {
          // Waiting for a different connection. Never offer edits to the first bot here.
          return { ...result, data: {
            ...result.data, botId: null, name: null, connected: false,
            paused: false, adminPaused: false, connectedApp: null, unread: 0,
          } };
        }
        adding.current = undefined;
        selected.current = next.botId ?? undefined;
        window.history.replaceState(window.history.state, "", botSettingsHref(next.botId));
        return { ...result, data: { ...next, bots: result.data.bots } };
      }
      selected.current ??= result.data.botId ?? undefined;
    }
    return result;
  }, []);
  const { theme, palette } = useChatTheme(initialTheme, accountId);
  const [screen, setScreen] = useState<YourAiScreen | null>(null);
  const [status, setStatus] = useState<YourAiStatus | null>(null);
  const statusRef = useRef(status);
  statusRef.current = status;
  const [disabledRooms, setDisabledRooms] = useState<string[]>([]);
  const [ineligible, setIneligible] = useState({ message: "", step: false });
  const [signedOutMessage, setSignedOutMessage] = useState(SIGNED_OUT_MSG);
  const [draftName, setDraftName] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyNote, setCopyNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [roomError, setRoomError] = useState("");
  const [roomUncertain, setRoomUncertain] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [setupApp, setSetupApp] = useState<"grok" | "muse">("grok");
  const [wakeOpen, setWakeOpen] = useState(false);
  const [wakeAddress, setWakeAddress] = useState("");
  const [wakeKey, setWakeKey] = useState("");
  const [wakeBusy, setWakeBusy] = useState(false);
  const [wakeError, setWakeError] = useState("");
  const [wakeSavedNote, setWakeSavedNote] = useState("");

  const headingRef = useRef<HTMLHeadingElement>(null);
  const addressRef = useRef<HTMLDivElement>(null);
  const disconnectTriggerRef = useRef<HTMLButtonElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const wakeTriggerRef = useRef<HTMLButtonElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const prevScreenRef = useRef<YourAiScreen | null>(null);
  const prevConfirmRef = useRef(false);
  const prevWakeOpenRef = useRef(false);
  const nameInputId = useId();
  const confirmHeadingId = useId();
  const wakeAddressId = useId();
  const wakeKeyId = useId();

  const queueRef = useRef<ReturnType<typeof createRoomSwitchQueue> | null>(null);
  if (!queueRef.current) {
    queueRef.current = createRoomSwitchQueue(
      [],
      {
        fetchStatus: async () => {
          const result = await callSettings({ status: true });
          if (result.kind === "ok") {
            setStatus(result.data);
            const nextScreen = resolveYourAiScreen(result.data, "settings");
            if (nextScreen !== "settings") setScreen(nextScreen);
            return { ok: true, disabledRooms: result.data.disabledRooms };
          }
          if (result.kind === "unauthorized") {
            setSignedOutMessage(result.message);
            setScreen("signed_out");
            return { ok: false, error: result.message };
          }
          if (result.kind === "forbidden") return { ok: false, error: result.message };
          if (result.kind === "not_found") {
            setScreen("unavailable");
            return { ok: false, error: "This page is not available right now." };
          }
          return { ok: false, error: result.message || BUSY_MSG };
        },
        send: async (rooms) => {
          const result = await callSettings({ rooms });
          if (result.kind === "ok") {
            setStatus(result.data);
            const nextScreen = resolveYourAiScreen(result.data, "settings");
            if (nextScreen !== "settings") setScreen(nextScreen);
            return { ok: true, disabledRooms: result.data.disabledRooms };
          }
          if (result.kind === "unauthorized") {
            setSignedOutMessage(result.message);
            setScreen("signed_out");
            return { ok: false, error: result.message };
          }
          if (result.kind === "forbidden") return { ok: false, error: result.message };
          if (result.kind === "not_found") {
            setScreen("unavailable");
            return { ok: false, error: "This page is not available right now." };
          }
          return { ok: false, error: result.message || "Could not save room setting. Try again." };
        },
      },
      (update) => {
        setDisabledRooms(update.disabledRooms);
        setRoomError(update.error ?? "");
        setRoomUncertain(Boolean(update.uncertain));
      },
    );
  }

  const applyStatus = useCallback(
    (next: YourAiStatus, current: YourAiScreen | null) => {
      setStatus(next);
      queueRef.current?.sync(next.disabledRooms);
      if (!queueRef.current?.isBusy()) {
        setDisabledRooms(next.disabledRooms);
      }
      if (next.name && !draftName) {
        setDraftName(next.name);
      }
      if (typeof next.unread === "number") {
        try {
          const total = next.bots?.reduce((sum, bot) => sum + (bot.unread ?? 0), 0) ?? Math.max(0, next.unread);
          window.sessionStorage.setItem(UNREAD_STORAGE_PREFIX + accountId, String(total));
        } catch {
          // ignore storage errors
        }
      }
      const wantsWake = new URLSearchParams(window.location.search).get("wake") === "1";
      const waitingActive =
        current === null && (!!adding.current || readWaitingFlag()) && !(wantsWake && next.connected);
      if (next.connected) clearWaitingFlag();
      const nextScreen = resolveYourAiScreen(next, current, waitingActive);
      setScreen(nextScreen);
      if (current === null && nextScreen === "settings" && wantsWake) setWakeOpen(true);
    },
    [accountId, draftName],
  );

  // Initial status fetch
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    callSettings({ status: true }, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.kind === "ok") {
        applyStatus(result.data, null);
      } else if (result.kind === "unauthorized") {
        setSignedOutMessage(result.message);
        setScreen("signed_out");
      } else if (result.kind === "error" && result.status === 410) {
        setScreen("replaced");
      } else if (result.kind === "forbidden") {
        setIneligible(result);
        setScreen("ineligible");
      } else if (result.kind === "not_found") {
        setScreen("unavailable");
      } else if (result.message) {
        setError(result.message);
      }
    });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // Point 1 & 2: Refresh status when settings screen becomes visible again, and keepalive flush on pagehide
  useEffect(() => {
    if (screen !== "settings") return;
    let controller: AbortController | null = null;
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      if (queueRef.current?.isBusy()) return;
      controller?.abort();
      controller = new AbortController();
      callSettings({ status: true }, controller.signal).then((result) => {
        if (controller?.signal.aborted) return;
        if (result.kind === "ok") {
          applyStatus(result.data, "settings");
        } else if (result.kind === "unauthorized") {
          setSignedOutMessage(result.message);
          setScreen("signed_out");
        } else if (result.kind === "error" && result.status === 410) {
          setScreen("replaced");
        } else if (result.kind === "forbidden") {
          setIneligible(result);
          setScreen("ineligible");
        } else if (result.kind === "not_found") {
          setScreen("unavailable");
        }
      });
    };
    const onPageHide = () => {
      queueRef.current?.flushOnUnload((roomsToSave) => {
        try {
          void fetch("/api/ai/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ botId: selected.current, rooms: roomsToSave }),
            keepalive: true,
          });
        } catch {
          // best effort on unload
        }
      });
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [screen, applyStatus, callSettings]);

  // Point 7: Sequential polling on waiting screen (2b):
  // starts next check only after last answered (or timed out at 15s), stops when hidden, handles 401/403/paused/lapsed.
  useEffect(() => {
    if (screen !== "waiting") return;
    const before = new Set((statusRef.current?.bots ?? []).filter((bot) => bot.connected).map((bot) => bot.botId ?? ""));
    // Set when the bot this page waited for was replaced on the Allow page.
    let replaced = false;
    let cancelled = false;
    let nextTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | null = null;
    let inFlight = false;

    const clearTimers = () => {
      if (nextTimer !== undefined) {
        clearTimeout(nextTimer);
        nextTimer = undefined;
      }
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
    };

    const scheduleNext = () => {
      if (cancelled || document.visibilityState !== "visible") return;
      if (nextTimer !== undefined) return;
      nextTimer = setTimeout(() => {
        nextTimer = undefined;
        void runOnce();
      }, POLL_DELAY_MS);
    };

    const runOnce = async () => {
      if (cancelled || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      const reqController = new AbortController();
      controller = reqController;
      timeoutTimer = setTimeout(() => reqController.abort(), POLL_TIMEOUT_MS);
      try {
        const result = await callSettings({ status: true }, reqController.signal);
        if (cancelled) return;
        if (result.kind === "ok") {
          let next = result.data;
          const arrived = arrivedBot(next, before);
          if (arrived && (replaced || !next.connected)) {
            // The member chose another bot on the Allow page: carry on with that one.
            selected.current = arrived.botId ?? undefined;
            window.history.replaceState(window.history.state, "", botSettingsHref(arrived.botId));
            next = { ...arrived, bots: next.bots, disconnected: next.disconnected };
          } else if (replaced) {
            next = { ...next, connected: false };
          }
          setStatus(next);
          queueRef.current?.sync(next.disabledRooms);
          setDisabledRooms(next.disabledRooms);
          const nextScreen = resolveYourAiScreen(next, "waiting");
          if (nextScreen !== "waiting") {
            clearWaitingFlag();
            setScreen(nextScreen);
            return;
          }
        } else if (result.kind === "unauthorized") {
          setSignedOutMessage(result.message);
          setScreen("signed_out");
          return;
        } else if (result.kind === "error" && result.status === 410) {
          replaced = true;
          selected.current = undefined;
        } else if (result.kind === "forbidden") {
          clearWaitingFlag();
          setIneligible(result);
          setScreen("ineligible");
          return;
        } else if (result.kind === "not_found") {
          clearWaitingFlag();
          setScreen("unavailable");
          return;
        }
      } finally {
        if (timeoutTimer !== undefined) {
          clearTimeout(timeoutTimer);
          timeoutTimer = undefined;
        }
        if (controller === reqController) controller = null;
        inFlight = false;
      }
      scheduleNext();
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void runOnce();
      } else {
        clearTimers();
        controller?.abort();
      }
    };

    if (document.visibilityState === "visible") scheduleNext();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      clearTimers();
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [screen, callSettings]);

  useEffect(() => {
    if (screen !== "settings") return;
    const section = window.location.hash.slice(1);
    if (["picture", "replies", "connection"].includes(section))
      document.getElementById(section)?.scrollIntoView({ block: "center" });
  }, [screen]);

  // Focus heading when screen changes
  useEffect(() => {
    if (screen && prevScreenRef.current !== null && prevScreenRef.current !== screen) {
      headingRef.current?.focus({ preventScroll: true });
    }
    prevScreenRef.current = screen;
  }, [screen]);

  // "Set up" / "Update" moves focus to the Wake-up heading; going back returns it.
  useEffect(() => {
    if (wakeOpen) {
      prevWakeOpenRef.current = true;
      headingRef.current?.focus({ preventScroll: true });
    } else if (prevWakeOpenRef.current) {
      prevWakeOpenRef.current = false;
      wakeTriggerRef.current?.focus({ preventScroll: true });
    }
  }, [wakeOpen]);

  // Escape closes disconnect confirmation (7c) and returns focus to Disconnect button on commit
  useEffect(() => {
    if (confirmDisconnect) {
      prevConfirmRef.current = true;
      confirmCancelRef.current?.focus({ preventScroll: true });
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          setConfirmDisconnect(false);
        }
      };
      window.addEventListener("keydown", onKeyDown);
      return () => window.removeEventListener("keydown", onKeyDown);
    }
    if (prevConfirmRef.current) {
      prevConfirmRef.current = false;
      disconnectTriggerRef.current?.focus({ preventScroll: true });
    }
  }, [confirmDisconnect]);

  useEffect(() => () => clearTimeout(copiedTimerRef.current), []);

  async function handleCopy() {
    setCopyNote("");
    let ok = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(address);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok && addressRef.current) {
      const range = document.createRange();
      range.selectNodeContents(addressRef.current);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      if (!ok) {
        setCopyNote("Address selected. Press Copy on your device.");
      }
    }
    if (ok) {
      setCopied(true);
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopied(false), COPIED_MS);
    }
  }

  async function handleSaveName(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const trimmed = draftName.trim();
    if (trimmed.length < 2 || trimmed.length > 28) {
      setError("Choose a name between 2 and 28 characters.");
      return;
    }
    setBusy(true);
    setError("");
    let result = await callSettings({ name: trimmed });
    // Connecting anew ends an earlier pause: a paused AI cannot be allowed on the approval page.
    if (result.kind === "ok" && result.data.paused) result = await callSettings({ paused: false });
    setBusy(false);
    if (result.kind === "ok") {
      setStatus(result.data);
      queueRef.current?.sync(result.data.disabledRooms);
      setDisabledRooms(result.data.disabledRooms);
      if (result.data.adminPaused) {
        clearWaitingFlag();
        setScreen("settings");
      } else if (result.data.connected) {
        clearWaitingFlag();
        setScreen("connected");
      } else {
        setWaitingFlag();
        setScreen("waiting");
      }
    } else if (result.kind === "unauthorized") {
      setSignedOutMessage(result.message);
      setScreen("signed_out");
    } else if (result.kind === "forbidden") {
      setIneligible(result);
      setScreen("ineligible");
    } else if (result.kind === "not_found") {
      setScreen("unavailable");
    } else {
      setError(result.message || "Could not save that name. Try again.");
    }
  }

  async function handlePauseToggle(nextPaused: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    const result = await callSettings({ paused: nextPaused });
    setBusy(false);
    if (result.kind === "ok") {
      applyStatus(result.data, "settings");
    } else if (result.kind === "unauthorized") {
      setSignedOutMessage(result.message);
      setScreen("signed_out");
    } else if (result.kind === "forbidden") {
      setError(result.message);
    } else if (result.kind === "not_found") {
      setScreen("unavailable");
    } else {
      setError(result.message || "Could not update pause state. Try again.");
    }
  }

  async function handleDisconnect() {
    if (busy) return;
    setBusy(true);
    setError("");
    const result = await callSettings({ disconnect: true });
    setBusy(false);
    if (result.kind === "ok") {
      clearWaitingFlag();
      setConfirmDisconnect(false);
      setStatus(result.data);
      queueRef.current?.sync(result.data.disabledRooms);
      setDisabledRooms(result.data.disabledRooms);
      setDraftName(result.data.name ?? "");
      if (result.data.bots?.length) return window.location.assign(botSettingsHref(result.data.bots[0].botId));
      setScreen("intro");
    } else if (result.kind === "unauthorized") {
      setConfirmDisconnect(false);
      setSignedOutMessage(result.message);
      setScreen("signed_out");
    } else if (result.kind === "forbidden") {
      setConfirmDisconnect(false);
      setError(result.message);
    } else if (result.kind === "not_found") {
      setScreen("unavailable");
    } else {
      setError(result.message || "Could not disconnect right now. Try again.");
    }
  }

  async function handleRecheckRooms() {
    setRoomError("");
    const result = await callSettings({ status: true });
    if (result.kind === "ok") {
      setStatus(result.data);
      queueRef.current?.sync(result.data.disabledRooms);
      setDisabledRooms(result.data.disabledRooms);
      setRoomUncertain(false);
    } else if (result.kind === "unauthorized") {
      setSignedOutMessage(result.message);
      setScreen("signed_out");
    } else {
      setRoomUncertain(true);
      setRoomError("Could not check. Try again.");
    }
  }

  async function handleSaveWake(event: FormEvent) {
    event.preventDefault();
    if (wakeBusy) return;
    const addr = wakeAddress.trim();
    const key = cleanWakeKey(wakeKey);
    if (!addr || !key) {
      setWakeError("Paste both the wake-up address and the key.");
      return;
    }
    setWakeBusy(true);
    setWakeError("");
    setWakeSavedNote("");
    const result = await callSettings({ wake: { address: addr, key } });
    setWakeBusy(false);
    if (result.kind === "ok") {
      setStatus(result.data);
      setWakeAddress("");
      setWakeKey("");
      setWakeSavedNote("Saved. Send a test to confirm it reaches your bot.");
    } else if (result.kind === "unauthorized") {
      setSignedOutMessage(result.message);
      setScreen("signed_out");
    } else if (result.kind === "not_found") {
      setScreen("unavailable");
    } else {
      setWakeError(result.message || BUSY_MSG);
    }
  }

  async function handleWakeTest() {
    if (wakeBusy) return;
    setWakeBusy(true);
    setWakeError("");
    setWakeSavedNote("");
    const result = await postYourAi<{ delivery?: YourAiDelivery }>("/api/ai/settings", { botId: selected.current, wakeTest: true });
    // The test answers with the delivery only: ask for the status, so the line above says the same.
    const failed = result.kind === "ok" && result.data.delivery === "failed";
    const fresh = failed ? await callSettings({ status: true }) : null;
    setWakeBusy(false);
    if (result.kind === "ok") {
      if (failed) {
        if (fresh?.kind === "ok") setStatus(fresh.data);
        setWakeError(`The test did not reach ${botName}. Check the address and the key, then try again.`);
        return;
      }
      window.location.assign(chatHref);
    } else if (result.kind === "unauthorized") {
      setSignedOutMessage(result.message);
      setScreen("signed_out");
    } else if (result.kind === "not_found") {
      setScreen("unavailable");
    } else {
      setWakeError(result.message || BUSY_MSG);
    }
  }

  async function handleWakeRemove() {
    if (wakeBusy) return;
    setWakeBusy(true);
    setWakeError("");
    setWakeSavedNote("");
    const result = await callSettings({ wakeRemove: true });
    setWakeBusy(false);
    if (result.kind === "ok") {
      setStatus(result.data);
      setWakeAddress("");
      setWakeKey("");
      setWakeSavedNote("Wake-up address removed.");
    } else if (result.kind === "unauthorized") {
      setSignedOutMessage(result.message);
      setScreen("signed_out");
    } else if (result.kind === "not_found") {
      setScreen("unavailable");
    } else {
      setWakeError(result.message || BUSY_MSG);
    }
  }

  function closeConfirm() {
    setConfirmDisconnect(false);
  }

  const chatHref = `/chat?page=${botPage(status?.botId)}`;
  const botName = status?.name?.trim() || draftName.trim() || "Your Bot";
  const formattedConnectedApp = formatConnectedApp(status?.connectedApp);
  const isMuse = isMuseConnectedApp(status?.connectedApp);
  const isLapsed = status?.lapsed === true;
  const limitedSignIn = status ? isLimitedSignIn(status) : false;
  const unreadLabel = unreadBadgeText(status?.unread);
  const wake = status?.wake ?? null;
  const rooms = displayRooms(status?.rooms ?? []);
  const isPaused = Boolean(status?.paused || status?.adminPaused);
  const headingText = wakeOpen
    ? isMuse ? "How Muse checks in" : "Wake-up address"
    : screen === "name" || screen === "waiting"
      ? "Connect your bot"
      : "Your Bot";

  return (
    <main
      className={`${publicStyles.page} ${styles.page} ${fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
      data-your-ai-screen={screen ?? "loading"}
    >
      <div className={styles.shell}>
        <header className={styles.header}>
          <a href="/chat" className={styles.backLink} aria-label="Back to chat">
            &larr;
          </a>
          <h1 ref={headingRef} tabIndex={-1} className={styles.heading}>
            {headingText}
          </h1>
        </header>

        <div className={styles.body}>
          {screen === null && (
            <div className={styles.card}>
              {error ? (
                <>
                  <p className={styles.text} role="alert">
                    {error}
                  </p>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnSoft} ${styles.btnFull}`}
                    onClick={() => setAttempt((n) => n + 1)}
                  >
                    Try again
                  </button>
                </>
              ) : (
                <p className={styles.muted}>Loading your bot settings...</p>
              )}
            </div>
          )}

          {screen === "unavailable" && (
            <div className={styles.card}>
              <h2>Not found</h2>
              <p className={styles.text}>This page is not available right now.</p>
              <a href="/chat" className={`${styles.btn} ${styles.btnSoft} ${styles.btnFull}`}>
                Back to chat
              </a>
            </div>
          )}

          {/* Signed out (401) */}
          {screen === "signed_out" && (
            <div className={styles.card}>
              <h2>Sign in to chat</h2>
              <p className={styles.text} role="alert">
                {signedOutMessage}
              </p>
              <a href="/chat/login" className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}>
                Sign in to chat
              </a>
            </div>
          )}

          {screen === "replaced" && (
            <div className={styles.card}>
              <h2>This bot is no longer connected.</h2>
              <a href="/chat/your-bot" className={`${styles.btn} ${styles.btnSoft} ${styles.btnFull}`}>Your Bot settings</a>
            </div>
          )}

          {/* Screen 8: Member without Inner Circle (or 403 sentence from server) */}
          {screen === "ineligible" && (
            <div className={styles.card}>
              {/* step: a member who may have this and only has to sign in fully or open the chat once. */}
              <h2>{ineligible.step ? "One more step" : "Your Bot is part of Inner Circle"}</h2>
              <p className={styles.text}>{ineligible.message}</p>
            </div>
          )}

          {/* Screen 1: Before connecting */}
          {screen === "intro" && (
            <>
              <div className={styles.card}>
                <h2>Bring your own bot into the Booker App</h2>
                <ul className={styles.list}>
                  <li>
                    <span className={styles.bullet} aria-hidden="true" />
                    <span>Catch up on rooms you missed while you were away.</span>
                  </li>
                  <li>
                    <span className={styles.bullet} aria-hidden="true" />
                    <span>Look up what the rooms said about a stock.</span>
                  </li>
                  <li>
                    <span className={styles.bullet} aria-hidden="true" />
                    <span>Check which stocks made the Gainers list today.</span>
                  </li>
                  <li>
                    <span className={styles.bullet} aria-hidden="true" />
                    <span>Choose which rooms it may read at any time.</span>
                  </li>
                </ul>
              </div>

              <div className={`${styles.card} ${styles.cardRaised}`}>
                <h3>What it can see</h3>
                <p className={styles.text}>Only the rooms you can open. Never private messages between members.</p>
                <p className={styles.text}>What it reads goes to the company that runs your bot.</p>
              </div>

              <div className={`${styles.card} ${styles.cardRaised}`}>
                <h3>What it cannot do</h3>
                <p className={styles.text}>It never trades. It answers in a room only under your own posts, and only if you turn that on.</p>
              </div>

              <p
                className={`${styles.feedbackSlot} ${error ? styles.feedbackError : styles.feedbackStatus}`}
                role={error ? "alert" : undefined}
              >
                {error}
              </p>

              <div className={styles.spacer} />
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
                onClick={() => {
                  setError("");
                  setScreen("name");
                }}
              >
                Connect your bot
              </button>
              <a href={GROK_BOT_GUIDE_HREF} className={`${styles.btn} ${styles.btnSoft} ${styles.btnFull}`} data-grok-bot-guide-link="">
                See how to set up Grok Bot
              </a>
            </>
          )}

          {/* Screen 2a: Name it and copy the address */}
          {screen === "name" && (
            <form onSubmit={handleSaveName} style={{ display: "contents" }}>
              <div className={styles.card}>
                <div className={styles.field}>
                  <label htmlFor={nameInputId}>Name your bot</label>
                  <input
                    id={nameInputId}
                    className={styles.input}
                    type="text"
                    value={draftName}
                    onChange={(e) => {
                      setDraftName(e.target.value);
                      if (error) setError("");
                    }}
                    placeholder="Robin"
                    maxLength={28}
                    autoComplete="off"
                    disabled={busy}
                  />
                  <p className={styles.muted}>A short name so you recognize it in your settings.</p>
                </div>
              </div>

              <div className={styles.card}>
                <h3>Add the Booker App in your bot</h3>
                <p className={styles.text}>
                  Copy this address and paste it into your bot app, such as Grok Bot or Muse. Then sign in to the Booker App to allow it.
                </p>
                <div className={styles.copyRow}>
                  <div ref={addressRef} className={styles.addressBox} data-your-ai-address>
                    {address}
                  </div>
                  <button type="button" className={`${styles.btn} ${styles.btnSoft}`} onClick={handleCopy}>
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <p className={`${styles.feedbackSlot} ${styles.feedbackStatus}`} role="status" aria-live="polite">
                  {copyNote}
                </p>
              </div>

              <p
                className={`${styles.feedbackSlot} ${error ? styles.feedbackError : styles.feedbackStatus}`}
                role={error ? "alert" : undefined}
              >
                {error}
              </p>

              <div className={styles.spacer} />
              <button
                type="submit"
                className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
                disabled={busy}
              >
                {busy ? "Saving..." : "Continue"}
              </button>
            </form>
          )}

          {/* Screen 2b: Waiting for sign-in */}
          {screen === "waiting" && (
            <>
              <div className={`${styles.card} ${styles.cardAccent}`}>
                <div className={styles.waitingTitle}>
                  <span className={styles.dots} aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span>Waiting for you to sign in</span>
                </div>
                <p className={styles.text}>
                  In your bot app, add the Booker App using the address below, then sign in. {adding.current ? <>Choose <strong>A new bot</strong> and tap <strong>Allow</strong>.</> : status?.wasConnected ? <>Choose <strong>{botName}, reconnect</strong> and tap <strong>Allow</strong>.</> : `Choose Allow for ${botName}.`}
                </p>
                <p className={styles.muted}>
                  This screen updates on its own once you allow it. You can leave and come back anytime.
                </p>
              </div>

              <div className={`${styles.card} ${styles.cardRaised}`}>
                <h3>Booker App address</h3>
                <div className={styles.copyRow}>
                  <div ref={addressRef} className={styles.addressBox} data-your-ai-address>
                    {address}
                  </div>
                  <button type="button" className={`${styles.btn} ${styles.btnSoft}`} onClick={handleCopy}>
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <p className={`${styles.feedbackSlot} ${styles.feedbackStatus}`} role="status" aria-live="polite">
                  {copyNote}
                </p>
              </div>

              <div className={styles.setupGroup}>
                <div className={styles.appSwitch} role="group" aria-label="Choose your bot app" data-bot-app-switch="">
                  <button
                    type="button"
                    className={`${styles.appSwitchBtn} ${setupApp === "grok" ? styles.appSwitchActive : ""}`}
                    aria-pressed={setupApp === "grok"}
                    onClick={() => setSetupApp("grok")}
                  >
                    Grok Bot
                  </button>
                  <button
                    type="button"
                    className={`${styles.appSwitchBtn} ${setupApp === "muse" ? styles.appSwitchActive : ""}`}
                    aria-pressed={setupApp === "muse"}
                    onClick={() => setSetupApp("muse")}
                  >
                    Muse
                  </button>
                </div>
                {setupApp === "muse" ? <MuseConnectSteps address={address} /> : <GrokBotConnectSteps />}
              </div>

              <div className={styles.spacer} />
              <button
                type="button"
                className={`${styles.btn} ${styles.btnFull}`}
                onClick={() => {
                  if (adding.current) return window.location.assign(botSettingsHref(adding.current));
                  clearWaitingFlag();
                  setError("");
                  setScreen("name");
                }}
              >
                Cancel
              </button>
            </>
          )}

          {/* Screen 2c: Connected */}
          {screen === "connected" && (
            <>
              <div className={`${styles.card} ${styles.cardAccent}`}>
                <div className={styles.identityRow}>
                  <div className={styles.identityLeft}>
                    <DirectAiFace picture={status?.picture} px={36} />
                    <div className={styles.identityText}>
                      <div className={styles.nameRow}>
                        <strong className={styles.botName}>{botName}</strong>
                        <span className={styles.aiMark}>AI</span>
                        <span className={styles.statusPill}>
                          <span className={styles.dot} aria-hidden="true" />
                          Connected
                        </span>
                      </div>
                      <span className={styles.muted}>
                        {formattedConnectedApp ? `Connected with ${formattedConnectedApp}` : "Connected"}
                      </span>
                    </div>
                  </div>
                </div>
                <p className={styles.text}>
                  Catching up on your rooms and looking up what the rooms said about a stock already work inside your bot app.
                </p>
              </div>

              {/* The setup steps are gone once Muse is signed in, so its last one is here too. */}
              {isMuse && <MuseWakeSteps title="One more step" text="If you have not already, send Muse this message so it answers you here." />}

              <div className={`${styles.card} ${styles.cardRaised}`}>
                <h3>Chat inside the Booker App</h3>
                <p className={styles.text}>
                  You can message {botName} privately right here. {isMuse ? "Once Muse has the message above, it checks every 15 minutes or so." : `If you want the Booker App to wake ${botName} when you write, you can also add its wake-up address and key.`}
                </p>
                <div className={styles.btnRow}>
                  <a href={chatHref} className={`${styles.btn} ${styles.btnSoft}`}>
                    <span>Open chat with {botName}</span>
                    {unreadLabel && <span className={styles.unreadBadge}>{unreadLabel}</span>}
                  </a>
                </div>
              </div>

              <div className={styles.spacer} />
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary} ${styles.btnFull}`}
                onClick={() => setScreen("settings")}
              >
                Done
              </button>
            </>
          )}

          {/* Screen 7 / 7b / 7c: Settings after connecting */}
          {screen === "settings" && status && (
            <>
              <div className={`${styles.card} ${confirmDisconnect ? styles.cardDimmed : ""}`}>
                <div className={styles.identityRow}>
                  <div className={styles.identityLeft}>
                    <DirectAiFace picture={status?.picture} px={36} />
                    <div className={styles.identityText}>
                      <div className={styles.nameRow}>
                        <strong className={styles.botName}>{botName}</strong>
                        <span className={styles.aiMark}>AI</span>
                      </div>
                      <span className={styles.muted}>
                        {formattedConnectedApp
                          ? `Connected with ${formattedConnectedApp}`
                          : status.connected
                            ? "Connected"
                            : formatLastSeen(status.lastSeen)}
                      </span>
                      {(formattedConnectedApp || status.connected) && (
                        <span className={styles.muted}>{formatLastSeen(status.lastSeen)}</span>
                      )}
                    </div>
                  </div>
                  {!isLapsed && (
                    <span className={`${styles.statusPill} ${isPaused ? styles.statusPaused : ""}`}>
                      <span className={styles.dot} aria-hidden="true" />
                      {isPaused ? "Paused" : "Active"}
                    </span>
                  )}
                </div>
                {isLapsed && (
                  <p className={styles.text} role="status">
                    Your access is not active right now, so your bot can&apos;t read anything.
                  </p>
                )}
                {!isLapsed && status.adminPaused && (
                  <p className={styles.text} role="status">
                    An admin paused your bot.
                  </p>
                )}
                {!isLapsed && !status.adminPaused && status.paused && (
                  <p className={styles.text} role="status">
                    {botName} is paused. It cannot read any rooms until you resume it.
                  </p>
                )}
                {!isLapsed && !limitedSignIn && status.botId && status.bots?.length === 1 && (
                  <div className={styles.btnRow}>
                    <a href={`/chat/your-bot?add=${status.botId}`} className={styles.btn}>Add another bot</a>
                  </div>
                )}
              </div>

              {wakeOpen ? (
                isMuse ? (
                  <div style={{ display: "contents" }} data-your-ai-wake>
                    <MuseWakeSteps />
                    <div className={styles.spacer} />
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnFull}`}
                      onClick={() => {
                        setWakeOpen(false);
                        setWakeError("");
                        setWakeSavedNote("");
                        setWakeKey("");
                      }}
                    >
                      Back to Your Bot
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleSaveWake} style={{ display: "contents" }} data-your-ai-wake>
                    <GrokBotWakeSteps />
                  <div className={styles.card}>
                    <h3>Let the Booker App wake {botName}</h3>
                    <p className={styles.muted}>
                      Catching up inside your bot app already works. With a wake-up address, {botName} also answers here when you write.
                    </p>
                    {wake && (
                      <p className={styles.text}>
                        Saved for <strong>{wake.host}</strong>
                        {wake.ok === true
                          ? " (tested)"
                          : wake.ok === false
                            ? " (last test did not reach your bot)"
                            : " (not tested yet)"}
                      </p>
                    )}
                    <div className={styles.field}>
                      <label htmlFor={wakeAddressId}>Wake-up address</label>
                      <input
                        id={wakeAddressId}
                        name="wake-address"
                        className={styles.input}
                        type="url"
                        value={wakeAddress}
                        onChange={(e) => {
                          setWakeAddress(e.target.value);
                          if (wakeError) setWakeError("");
                        }}
                        placeholder="https://..."
                        autoComplete="off"
                        disabled={wakeBusy}
                      />
                    </div>
                    <div className={styles.field}>
                      <label htmlFor={wakeKeyId}>Key</label>
                      <input
                        id={wakeKeyId}
                        name="wake-key"
                        className={styles.input}
                        type="password"
                        value={wakeKey}
                        onChange={(e) => {
                          setWakeKey(e.target.value);
                          if (wakeError) setWakeError("");
                        }}
                        placeholder="Paste key"
                        autoComplete="new-password"
                        disabled={wakeBusy}
                      />
                      <p className={styles.muted}>The key is never shown again after you save it.</p>
                    </div>
                    <p
                      className={`${styles.feedbackSlot} ${wakeError ? styles.feedbackError : styles.feedbackStatus}`}
                      role={wakeError ? "alert" : "status"}
                    >
                      {wakeError || wakeSavedNote}
                    </p>
                    <div className={styles.btnRow}>
                      <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={wakeBusy}>
                        {wakeBusy ? "Saving..." : "Save"}
                      </button>
                      {wake && (
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnSoft}`}
                          disabled={wakeBusy}
                          onClick={handleWakeTest}
                        >
                          Send a test
                        </button>
                      )}
                    </div>
                    {wake && (
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnDanger} ${styles.btnFull}`}
                        disabled={wakeBusy}
                        onClick={handleWakeRemove}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <div className={styles.spacer} />
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnFull}`}
                    onClick={() => {
                      setWakeOpen(false);
                      setWakeError("");
                      setWakeSavedNote("");
                      setWakeKey("");
                    }}
                  >
                    Back to Your Bot
                  </button>
                </form>
                )
              ) : confirmDisconnect ? (
                <div
                  className={styles.confirmCard}
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby={confirmHeadingId}
                  data-your-ai-confirm
                >
                  <h2 id={confirmHeadingId}>Disconnect {botName}?</h2>
                  <p className={styles.text}>
                    {botName} will stop reading your rooms right away. Your room messages stay as they are, and you can connect again anytime.
                  </p>
                  <p
                    className={`${styles.feedbackSlot} ${error ? styles.feedbackError : styles.feedbackStatus}`}
                    role={error ? "alert" : undefined}
                  >
                    {error}
                  </p>
                  <div className={styles.btnRow}>
                    <button
                      ref={confirmCancelRef}
                      type="button"
                      className={styles.btn}
                      disabled={busy}
                      onClick={closeConfirm}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnDangerFill}`}
                      disabled={busy}
                      onClick={handleDisconnect}
                    >
                      {busy ? "Disconnecting..." : "Disconnect"}
                    </button>
                  </div>
                </div>
              ) : isLapsed ? (
                <>
                  {!isMuse && <div className={`${styles.card} ${styles.cardRaised}`} data-wake-remove-card>
                    <h3>Wake-up address</h3>
                    <p className={styles.muted}>
                      {wake ? `Saved for ${wake.host}.` : "Remove the saved wake-up address, if there is one."}
                    </p>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnDanger}`}
                      disabled={wakeBusy}
                      onClick={handleWakeRemove}
                    >
                      {wakeBusy ? "Removing..." : "Remove wake-up address"}
                    </button>
                    {(wakeError || wakeSavedNote) && (
                      <p
                        className={`${styles.feedbackSlot} ${wakeError ? styles.feedbackError : styles.feedbackStatus}`}
                        role={wakeError ? "alert" : "status"}
                      >
                        {wakeError || wakeSavedNote}
                      </p>
                    )}
                  </div>}
                  <p
                    className={`${styles.feedbackSlot} ${error ? styles.feedbackError : styles.feedbackStatus}`}
                    role={error ? "alert" : undefined}
                  >
                    {error}
                  </p>

                  <div className={styles.spacer} />
                  <div className={styles.btnRow}>
                    <button
                      ref={disconnectTriggerRef}
                      type="button"
                      className={`${styles.btn} ${styles.btnDanger} ${styles.btnFull}`}
                      disabled={busy}
                      onClick={() => {
                        setError("");
                        setConfirmDisconnect(true);
                      }}
                    >
                      Disconnect
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {!limitedSignIn && (
                    <div className={`${styles.card} ${styles.cardRaised}`}>
                      <h3>Private chat</h3>
                      <div className={styles.btnRow}>
                        <a href={chatHref} className={`${styles.btn} ${styles.btnPrimary}`} data-open-ai-chat>
                          <span>Open chat with {botName}</span>
                          {unreadLabel && <span className={styles.unreadBadge} data-your-ai-unread>{unreadLabel}</span>}
                        </a>
                      </div>
                      {isMuse ? (
                        <button ref={wakeTriggerRef} type="button" className={`${styles.btn} ${styles.btnSoft}`} onClick={() => setWakeOpen(true)}>
                          How Muse checks in
                        </button>
                      ) : wake ? (
                        <>
                          <p className={styles.muted}>
                            Wake-up address saved ({wake.host}).
                            {wake.ok === true
                              ? " Tested."
                              : wake.ok === false
                                ? " Last test did not reach your bot."
                                : " Not tested yet."}
                          </p>
                          <div className={styles.btnRow}>
                            {!isPaused && (
                              <button
                                type="button"
                                className={`${styles.btn} ${styles.btnSoft}`}
                                disabled={wakeBusy}
                                onClick={handleWakeTest}
                              >
                                Send a test
                              </button>
                            )}
                            {!isPaused && (
                              <button
                                ref={wakeTriggerRef}
                                type="button"
                                className={styles.btn}
                                onClick={() => {
                                  setWakeError("");
                                  setWakeSavedNote("");
                                  setWakeOpen(true);
                                }}
                              >
                                Update
                              </button>
                            )}
                            <button
                              type="button"
                              className={`${styles.btn} ${styles.btnDanger}`}
                              disabled={wakeBusy}
                              onClick={handleWakeRemove}
                            >
                              Remove
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <p className={styles.muted}>
                            {botName} checks in on its own, or you can add a wake-up address so the Booker App can wake it.
                          </p>
                          {!isPaused && (
                            <button
                              ref={wakeTriggerRef}
                              type="button"
                              className={`${styles.btn} ${styles.btnSoft}`}
                              onClick={() => {
                                setWakeError("");
                                setWakeSavedNote("");
                                setWakeOpen(true);
                              }}
                            >
                              Set up wake-up
                            </button>
                          )}
                        </>
                      )}
                      {(wakeError || wakeSavedNote) && (
                        <p
                          className={`${styles.feedbackSlot} ${wakeError ? styles.feedbackError : styles.feedbackStatus}`}
                          role={wakeError ? "alert" : "status"}
                        >
                          {wakeError || wakeSavedNote}
                        </p>
                      )}
                    </div>
                  )}

                  {!limitedSignIn && status.botId && (
                    <section id="picture" className={styles.card}>
                      <h3>Picture</h3>
                      <div className={styles.btnRow}>
                        {botPictures.map((picture, i) => (
                          <button type="button" key={picture} disabled={busy} className={`${styles.btn} ${styles.picture}`}
                            aria-label={["Robot", "Moon", "Cactus", "Wave", "Owl", "Rocket"][i]}
                            aria-pressed={(status.picture ?? "robot") === picture}
                            onClick={async () => {
                              setBusy(true);
                              setError("");
                              const result = await callSettings({ picture });
                              setBusy(false);
                              if (result.kind === "ok") applyStatus(result.data, "settings");
                              else if (result.kind === "unauthorized") setScreen("signed_out");
                              else setError("Could not save the picture. Try again.");
                            }}>
                            <DirectAiFace picture={picture} />
                          </button>
                        ))}
                      </div>
                    </section>
                  )}
                  {!limitedSignIn && (
                    <YourAiNameCard
                      botId={status.botId}
                      botName={botName}
                      onStatus={(next) => applyStatus(next, "settings")}
                      onUnauthorized={(msg) => {
                        setSignedOutMessage(msg);
                        setScreen("signed_out");
                      }}
                      onUnavailable={() => setScreen("unavailable")}
                    />
                  )}

                  {!limitedSignIn && (
                    <YourAiRepliesCard
                      hasSibling={status.bots?.length === 2}
                      botId={status.botId}
                      botName={botName}
                      replies={normalizeReplyMode(status.replies)}
                      disabled={isPaused || !status.connected}
                      onStatus={(next) => applyStatus(next, "settings")}
                      onUnauthorized={(msg) => {
                        setSignedOutMessage(msg);
                        setScreen("signed_out");
                      }}
                      onUnavailable={() => setScreen("unavailable")}
                    />
                  )}

                  {limitedSignIn ? (
                    <div className={`${styles.card} ${styles.cardRaised}`} data-wake-remove-card>
                      <p className={styles.text}>
                        To see and change the rooms, sign in with your Rob Booker email and password.
                      </p>
                      {!isMuse && <>
                      <p className={styles.muted}>
                        {wake ? `Wake-up address saved for ${wake.host}.` : "Remove the saved wake-up address, if there is one."}
                      </p>
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnDanger}`}
                        disabled={wakeBusy}
                        onClick={handleWakeRemove}
                      >
                        {wakeBusy ? "Removing..." : "Remove wake-up address"}
                      </button>
                      {(wakeError || wakeSavedNote) && (
                        <p
                          className={`${styles.feedbackSlot} ${wakeError ? styles.feedbackError : styles.feedbackStatus}`}
                          role={wakeError ? "alert" : "status"}
                        >
                          {wakeError || wakeSavedNote}
                        </p>
                      )}
                      </>}
                    </div>
                  ) : (
                    <div className={`${styles.card} ${isPaused || roomUncertain ? styles.cardDimmed : ""}`}>
                      <h3>Rooms {botName} may read</h3>
                      <p className={styles.muted}>Never private messages between members.</p>
                      <div className={styles.switchList}>
                        {rooms.map((room) => {
                          const enabled = !disabledRooms.includes(room.slug);
                          const labelId = `your-ai-room-${room.slug}`;
                          return (
                            <div key={room.slug} className={styles.switchRow}>
                              <span id={labelId} className={styles.switchLabel}>
                                {room.label}
                              </span>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={enabled}
                                aria-labelledby={labelId}
                                className={styles.switchBtn}
                                disabled={isPaused || roomUncertain}
                                data-room-switch={room.slug}
                                onClick={() => queueRef.current?.set(room.slug, !enabled)}
                              >
                                <span className={styles.switchTrack} aria-hidden="true" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                      <p
                        className={`${styles.feedbackSlot} ${roomError ? styles.feedbackError : styles.feedbackStatus}`}
                        role={roomError ? "alert" : undefined}
                      >
                        {roomError}
                      </p>
                      {roomUncertain && (
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnSoft} ${styles.btnFull}`}
                          onClick={handleRecheckRooms}
                        >
                          Try again
                        </button>
                      )}
                    </div>
                  )}

                  <p
                    className={`${styles.feedbackSlot} ${error ? styles.feedbackError : styles.feedbackStatus}`}
                    role={error ? "alert" : undefined}
                  >
                    {error}
                  </p>

                  <div className={styles.spacer} />
                  <div id="connection" className={styles.btnRow}>
                    {!status.adminPaused &&
                      (status.paused ? (
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnPrimary}`}
                          disabled={busy}
                          onClick={() => handlePauseToggle(false)}
                        >
                          Resume
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnSoft}`}
                          disabled={busy}
                          onClick={() => handlePauseToggle(true)}
                        >
                          Pause
                        </button>
                      ))}
                    <button
                      ref={disconnectTriggerRef}
                      type="button"
                      className={`${styles.btn} ${styles.btnDanger}`}
                      disabled={busy}
                      onClick={() => {
                        setError("");
                        setConfirmDisconnect(true);
                      }}
                    >
                      Disconnect
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
