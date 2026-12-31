"use client";
import { useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { chartPage } from "@/lib/liveChart/link";
import { useChatUpdates } from "../ChatUpdates";
import { account, alerts, change, changed, hide, listen, needsRead, readAlerts } from "./alertStore";
import { alertSound } from "./alertSound";
import s from "./LiveChart.module.css";

const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export default function PriceAlerts({ me, open }: { me: string; open: () => void }) {
  const updates = useChatUpdates();
  const list = useSyncExternalStore(listen, alerts);
  useEffect(() => {
    account(me);
    const sound = alertSound();
    const stop = listen(() => sound.update(alerts().fired.map(({ id }) => id)));
    const read = () => { void readAlerts(); };
    const back = () => { if (!document.hidden) read(); };
    const storage = (event: StorageEvent) => {
      if (event.key !== changed || !event.newValue) return;
      try {
        const data = JSON.parse(event.newValue);
        if (data.me !== me) return;
        if (data.closed) hide(data.closed);
        read();
      } catch { /* Not ours. */ }
    };
    read();
    const timer = setInterval(() => {
      if (needsRead() || !updates?.signalsLive()) read();
    }, 30000);
    window.addEventListener("chart-alert", read);
    window.addEventListener("storage", storage);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      stop();
      sound.stop();
      account("");
      clearInterval(timer);
      window.removeEventListener("chart-alert", read);
      window.removeEventListener("storage", storage);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [me, updates]);

  const stack = document.querySelector("[data-chat-toasts]");
  if (!stack || list.me !== me || !list.fired.length) return null;
  return createPortal(list.fired.slice(0, 3).map(({ id, symbol, price, firedAt, firedPrice }) => (
    <div className={s.alertToast} key={id} role="alert" data-price-alert>
      <button type="button" onClick={() => {
        open();
        const url = new URL(window.location.href);
        url.searchParams.set("page", chartPage(symbol, 2));
        window.history.replaceState(window.history.state, "", url);
        window.dispatchEvent(new CustomEvent("liveChart.open", { detail: symbol }));
        void change("PATCH", id);
      }}>
        <strong>{symbol} reached {money.format(price)}</strong>
        <span>Now {money.format(firedPrice)} · {clock.format(new Date(firedAt))} ET</span>
      </button>
      <button type="button" aria-label="Close price alert" onClick={() => void change("PATCH", id)}>×</button>
    </div>
  )), stack);
}
