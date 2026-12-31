"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  applicationServerKey,
  CHAT_PUSH_CHANGED,
  CHAT_PUSH_OWNER_KEY,
  chatPushPlatform,
  isChatWorkerRegistration,
  waitForChatWorker,
} from "@/lib/chatPushBrowser";
import { chatPushNotification, isChatPushPreview, type ChatPushPreview } from "@/lib/chatPushPreview";
import { snoozeChatPushPrompt } from "./usePushPrompt";
import styles from "./ChatPushSettings.module.css";

const switches = [
  ["dm", "Direct messages", "When someone sends you a private message."],
  ["room", "Mentions, replies and rooms", "When someone mentions you, replies to you, or posts in a room you follow."],
  ["club_pick", "Stock Club picks", "When the club gets a new stock pick."],
  ["gainers", "Gainers", "Every new post in Gainers. Busy mornings can bring dozens, and the stock’s symbol shows even with previews off."],
  ["chart", "Chart price alerts", "When a stock reaches the price you set on its chart. The symbol and price show even with previews off."],
] as const;
type Kind = typeof switches[number][0];
type Device = {
  choices?: Record<Exclude<Kind, "gainers">, boolean>;
  gainers?: boolean;
  gainersAvailable?: boolean;
  chartAvailable?: boolean;
  clubAvailable?: boolean;
};

export default function ChatPushSettings({ accountId }: { accountId: string }) {
  const [open, setOpen] = useState(false);
  // Opened from the phone header's "notifications are off" icon (PHONE-NOTIFY-PROMPT): offers "Not now".
  const [fromPrompt, setFromPrompt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<{ configured: boolean; publicKey?: string } | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [preview, setPreview] = useState<ChatPushPreview>("off");
  const previewId = useId();
  const [device, setDevice] = useState<Device>({});
  const choiceId = useId();
  const [failed, setFailed] = useState<Kind>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [environment, setEnvironment] = useState({
    supported: false,
    needsInstall: false,
    ios: false,
    android: false,
    denied: false,
  });
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const currentAccount = useRef(accountId);
  currentAccount.current = accountId;
  const operation = useRef(0);
  const heading = useId();
  const example = chatPushNotification({ preview, kind: "dm", sender: "Luke", body: "See you soon!" });

  useEffect(() => {
    const show = (event: Event) => {
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setFromPrompt((event as CustomEvent).detail?.source === "prompt");
      setOpen(true);
    };
    window.addEventListener("chat-open-push-settings", show);
    return () => window.removeEventListener("chat-open-push-settings", show);
  }, []);
  useEffect(() => {
    setOpen(false);
    setEnabled(false);
    setConfig(null);
    operation.current++;
  }, [accountId]);
  useEffect(() => {
    if (!open) return;
    const node = dialog.current;
    const generation = operation;
    node?.showModal();
    const token = ++operation.current;
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      !!(navigator as Navigator & { standalone?: boolean }).standalone;
    const platform = chatPushPlatform(
      navigator.userAgent,
      navigator.platform,
      navigator.maxTouchPoints,
      standalone,
    );
    const supported =
      window.isSecureContext &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window;
    setEnvironment({
      ...platform,
      supported,
      denied: "Notification" in window && Notification.permission === "denied",
    });
    setMessage("");
    setError("");
    setConfig(null);
    setEnabled(false);
    setPreview("off");
    setDevice({});
    setFailed(undefined);
    setBusy(true);
    void (async () => {
      try {
        const response = await fetch("/api/chat/push", { cache: "no-store" });
        if (!response.ok) throw new Error("Could not load notification settings. Try again.");
        const data = await response.json();
        if (data.accountId !== accountId)
          throw new Error("Your account changed. Open notification settings again.");
        const registration = supported ? await navigator.serviceWorker.getRegistration("/chat") : undefined;
        const subscription = isChatWorkerRegistration(registration)
          ? await registration.pushManager.getSubscription()
          : null;
        if (token !== operation.current) return;
        setConfig(data);
        if (subscription) {
          const ownedResponse = await fetch(
            `/api/chat/push?endpoint=${encodeURIComponent(subscription.endpoint)}`,
            { cache: "no-store" },
          );
          // A browser subscription the server can't accept (e.g. one made before its push service was
          // supported) is dropped, so Enable makes a fresh one instead of failing here every time.
          if (ownedResponse.status === 400) {
            await subscription.unsubscribe().catch(() => false);
            return;
          }
          if (!ownedResponse.ok) throw new Error("Could not verify this device. Try again.");
          const owned = await ownedResponse.json();
          if (token === operation.current) {
            const belongs = owned.accountId === accountId && owned.subscribed === true;
            setEnabled(belongs);
            setPreview(belongs && isChatPushPreview(owned.preview) ? owned.preview : "off");
            if (belongs) setDevice(owned);
          }
        }
      } catch (failure) {
        if (token === operation.current)
          setError(failure instanceof Error ? failure.message : "Could not load notifications.");
      } finally {
        if (token === operation.current) setBusy(false);
      }
    })();
    return () => {
      generation.current++;
      node?.close();
    };
  }, [open, accountId]);

  function close() {
    dialog.current?.close();
    setOpen(false);
    trigger.current?.focus();
  }
  async function request(path: string, method: string, body: object, expectedAccount: string) {
    if (currentAccount.current !== expectedAccount)
      throw new Error("Your account changed. Open notification settings again.");
    const response = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, accountId: expectedAccount }),
    });
    if (!response.ok)
      throw new Error(
        response.status === 409
          ? "This device is linked to another account. Disable notifications for that account first, then try again."
          : response.status === 401 || response.status === 403
            ? "Sign in again before changing notifications."
            : "Could not save notification settings. Please try again.",
      );
    return response.json().catch(() => ({}));
  }
  async function act(
    action: "enable" | "disable" | "test" | "preview" | "choice",
    nextPreview?: ChatPushPreview,
    choice?: { kind: Kind; enabled: boolean },
  ) {
    if (busy || !accountId) return;
    const expectedAccount = accountId;
    const token = ++operation.current;
    setBusy(true);
    setFailed(undefined);
    setError("");
    setMessage("");
    try {
      // Permission must be requested before any await, directly from this button gesture (iOS).
      if (action === "enable") {
        const permission = await Notification.requestPermission();
        window.dispatchEvent(new Event(CHAT_PUSH_CHANGED));
        if (permission !== "granted") {
          setEnvironment((previous) => ({ ...previous, denied: permission === "denied" }));
          throw new Error(
            permission === "denied"
              ? "Notifications are blocked. Allow them in your device or browser settings, then try again."
              : "Notifications were not enabled. You can try again whenever you are ready.",
          );
        }
      }
      if (currentAccount.current !== expectedAccount)
        throw new Error("Your account changed. Open notification settings again.");
      const registration =
        action === "enable"
          ? await waitForChatWorker(
              await navigator.serviceWorker.register("/chat-sw.js", { scope: "/chat", updateViaCache: "none" }),
            )
          : await navigator.serviceWorker.getRegistration("/chat");
      if (!isChatWorkerRegistration(registration))
        throw new Error("Enable notifications on this device first.");
      let subscription = await registration.pushManager.getSubscription();
      if (action === "enable") {
        if (!config?.publicKey) throw new Error("Notifications are not configured yet.");
        // Explicit opt-in only. The server rejects an endpoint owned by another account.
        subscription ||= await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey(config.publicKey),
        });
        const saved = await request(
          "/api/chat/push",
          "POST",
          { subscription: subscription.toJSON() },
          expectedAccount,
        );
        try {
          localStorage.setItem(
            CHAT_PUSH_OWNER_KEY,
            JSON.stringify({ accountId: expectedAccount, endpoint: subscription.endpoint }),
          );
        } catch {
          /* Permission is valid even when local persistence is disabled. */
        }
        window.dispatchEvent(new Event(CHAT_PUSH_CHANGED));
        if (token === operation.current) {
          setEnabled(true);
          const response = await fetch(`/api/chat/push?endpoint=${encodeURIComponent(subscription.endpoint)}`, {
            cache: "no-store",
          });
          const owned = response.ok && await response.json();
          if (token !== operation.current) return;
          if (!owned.subscribed || owned.accountId !== expectedAccount)
            throw new Error("Notifications are on. Reopen settings to load this device’s choices.");
          setDevice(owned);
          if (isChatPushPreview(owned.preview)) setPreview(owned.preview);
          // A new device starts with the preview choice from this account's other devices.
          setMessage(
            isChatPushPreview(saved?.preview) && saved.preview !== "off"
              ? "Notifications are enabled on this device, with the preview setting from your other device."
              : "Notifications are enabled on this device.",
          );
        }
      } else if (subscription) {
        await request(
          action === "test" ? "/api/chat/push/test" : "/api/chat/push",
          action === "test" ? "POST" : action === "preview" || action === "choice" ? "PATCH" : "DELETE",
          {
            endpoint: subscription.endpoint,
            ...(action === "preview" ? { preview: nextPreview } : {}),
            ...(choice?.kind === "gainers" ? { gainers: choice.enabled } : choice),
          },
          expectedAccount,
        );
        if (choice) {
          if (token === operation.current) {
            const { kind, enabled } = choice;
            setDevice((old) => kind === "gainers" ? { ...old, gainers: enabled } : {
              ...old, choices: old.choices && { ...old.choices, [kind]: enabled },
            });
            setMessage(kind === "gainers"
              ? `Gainers alerts are ${enabled ? "on" : "off"} for this device.`
              : "Notification choice saved for this device.");
          }
          return;
        }
        if (action === "preview") {
          if (token === operation.current) {
            setPreview(nextPreview!);
            setMessage("Notification preview preference saved for this device.");
          }
          return;
        }
        if (action === "disable") {
          await subscription.unsubscribe();
          try {
            localStorage.removeItem(CHAT_PUSH_OWNER_KEY);
          } catch {
            /* No persisted state to remove. */
          }
          window.dispatchEvent(new Event(CHAT_PUSH_CHANGED));
          if (token === operation.current) {
            setEnabled(false);
            setDevice({});
            setMessage("Notifications are off on this device.");
          }
        } else if (token === operation.current)
          setMessage("Test sent. Check your device notifications. Focus or Do Not Disturb may silence it.");
      } else throw new Error("Enable notifications on this device first.");
    } catch (failure) {
      if (token === operation.current) {
        setFailed(choice?.kind);
        setError(failure instanceof Error ? failure.message : "Notifications could not be changed.");
      }
    } finally {
      if (token === operation.current) setBusy(false);
    }
  }

  return (
    <>
      {open && (
        <dialog
          ref={dialog}
          className={styles.dialog}
          aria-labelledby={heading}
          onKeyDown={(event) => event.stopPropagation()}
          onCancel={(event) => {
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          <div className={styles.content}>
            <header className={styles.header}>
              <h2 id={heading}>Notifications</h2>
              <button type="button" onClick={close} aria-label="Close notification settings">
                ×
              </button>
            </header>
            <p>Get a notification on this phone or computer, even when the app is closed.</p>
            {environment.needsInstall ? (
              <p className={styles.notice}>
                On iPhone or iPad, open chat in Safari, tap Share → Add to Home Screen, then open the new Chat
                icon and enable notifications here. Requires iOS or iPadOS 16.4 or later.
              </p>
            ) : !environment.supported ? (
              <p className={styles.notice}>
                This browser does not support push notifications. Try an up-to-date browser or open the
                installed Chat app.
              </p>
            ) : null}
            {environment.android && (
              <p>For a chat-only app, choose Install app or Add to Home screen in your browser menu.</p>
            )}
            {config && !config.configured && (
              <p className={styles.notice}>Notifications are being set up. Please check back soon.</p>
            )}
            {environment.denied && (
              <p className={styles.notice}>
                Notifications are blocked. Allow notifications for Chat in your device or browser settings.
              </p>
            )}
            {enabled && switches.map(([kind, label, help]) => {
              if (kind === "gainers" ? !device.gainersAvailable : !device.choices) return null;
              if (kind === "club_pick" && !device.clubAvailable) return null;
              if (kind === "chart" && !device.chartAvailable) return null;
              const id = `${choiceId}-${kind}`;
              return (
                <div key={kind} className={styles.choice}>
                  <label htmlFor={id}>
                    <input id={id} type="checkbox" name={kind}
                      checked={kind === "gainers" ? !!device.gainers : !!device.choices?.[kind]}
                      disabled={busy}
                      onChange={(event) => void act("choice", undefined, { kind, enabled: event.target.checked })}
                      aria-describedby={`${id}-help`}
                    />
                    {label}
                  </label>
                  <p id={`${id}-help`}>{help}</p>
                  {failed === kind && <p role="alert" className={styles.error}>{error}</p>}
                </div>
              );
            })}
            {enabled && (
              <div className={styles.preview}>
                <label htmlFor={previewId}>Notification previews on this device</label>
                <select
                  id={previewId}
                  value={preview}
                  disabled={busy}
                  onChange={(event) => {
                    if (isChatPushPreview(event.target.value)) void act("preview", event.target.value);
                  }}
                  aria-describedby={`${previewId}-help`}
                >
                  <option value="off">Off — keep notifications private</option>
                  <option value="sender">Sender only</option>
                  <option value="message">Sender and message preview</option>
                </select>
                <p id={`${previewId}-help`}>
                  Previews can appear on your lock screen and be seen by anyone nearby. This choice applies
                  only to this device and future notifications; already delivered notifications cannot be
                  recalled.
                </p>
                <p className={styles.example}>
                  Example: <strong>{example.title}</strong>
                  <br />
                  {example.body}
                </p>
              </div>
            )}
            <div className={styles.actions}>
              {enabled ? (
                <>
                  <button type="button" disabled={busy} onClick={() => void act("test")}>
                    Send test notification
                  </button>
                  <button type="button" disabled={busy} onClick={() => void act("disable")}>
                    Disable on this device
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={
                    busy ||
                    !config?.configured ||
                    !environment.supported ||
                    environment.needsInstall ||
                    environment.denied
                  }
                  onClick={() => void act("enable")}
                >
                  Enable notifications
                </button>
              )}
              {fromPrompt && !enabled && (
                <button
                  type="button"
                  onClick={() => {
                    snoozeChatPushPrompt();
                    close();
                  }}
                >
                  Not now
                </button>
              )}
            </div>
            <p className={styles.status} role="status">
              {busy ? "Working…" : message}
            </p>
            {error && !failed && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
          </div>
        </dialog>
      )}
    </>
  );
}
