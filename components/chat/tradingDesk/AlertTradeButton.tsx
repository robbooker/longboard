"use client";
// #662 Trade from a Booker Stock Club alert: the row under an alert card. It asks the desk's status
// route once what this member sees (lib/tradingDeskAlertState.ts): the Trade button, the desk's own
// Connect or Reconnect link, or the upgrade line. The ticket itself (and every piece of order code)
// loads only when Trade is pressed, so the chat's main bundle carries this small file alone.
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import {
  ALERT_TRADE_CONNECT_LABEL,
  ALERT_TRADE_RECONNECT_LABEL,
  ALERT_TRADE_STATUS_PATH,
  ALERT_TRADE_UPGRADE_LINE,
  parseAlertTradeStatus,
  type AlertTradeStatus,
} from "@/lib/tradingDeskAlertState";
import styles from "./AlertTradeButton.module.css";

const AlertTradeTicket = dynamic(() => import("./AlertTradeTicket"), {
  ssr: false,
  loading: () => <p className={styles.loading}>Opening the ticket…</p>,
});

const NOTHING: AlertTradeStatus = { state: "none" };
// One answer for the page: it is about the member, not about one alert. Every card shares it.
let shared: Promise<AlertTradeStatus> | null = null;
const listeners = new Set<(status: AlertTradeStatus) => void>();

function readStatus(): Promise<AlertTradeStatus> {
  if (!shared) {
    const mine = fetch(ALERT_TRADE_STATUS_PATH, { cache: "no-store" })
      // "Not found" is an answer (this is not for this member, or not yet): it is kept, not asked again.
      .then(async (response) => (response.ok ? parseAlertTradeStatus(await response.json()) : response.status === 404 ? NOTHING : null))
      .catch(() => null)
      .then((status) => {
        // A failed read shows nothing and is asked again by the next card that mounts.
        if (!status && shared === mine) shared = null;
        return status ?? NOTHING;
      });
    shared = mine;
  }
  return shared;
}

/** Asks again (after the ticket finds the connection has changed) and tells every card on the page. */
function refreshStatus() {
  shared = null;
  void readStatus().then((status) => listeners.forEach((tell) => tell(status)));
}

export type AlertTradeButtonProps = {
  /** The alert's message id: the ticket's prices are read for this alert. */
  messageId: string;
  symbol: string;
  /** The price saved with the alert. */
  alertPrice: number | null;
  /** When the alert was posted. */
  alertAt: string;
};

export function AlertTradeButton({ messageId, symbol, alertPrice, alertAt }: AlertTradeButtonProps) {
  const [status, setStatus] = useState<AlertTradeStatus>(NOTHING);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    const tell = (next: AlertTradeStatus) => live && setStatus(next);
    listeners.add(tell);
    void readStatus().then(tell);
    return () => {
      live = false;
      listeners.delete(tell);
    };
  }, []);

  if (status.state === "none") return null;
  if (status.state === "upgrade") {
    return (
      <div className={styles.row} data-alert-trade="upgrade">
        <p className={styles.line} data-alert-trade-upgrade>
          {status.upgradeHref ? (
            <a className={styles.link} href={status.upgradeHref} data-alert-trade-upgrade-link>
              {ALERT_TRADE_UPGRADE_LINE}
            </a>
          ) : (
            ALERT_TRADE_UPGRADE_LINE
          )}
        </p>
      </div>
    );
  }
  if (status.state === "connect" || status.state === "reconnect") {
    return (
      <div className={styles.row} data-alert-trade={status.state}>
        <p className={styles.line}>
          <a className={styles.link} href={status.connectHref} data-alert-trade-connect={status.state}>
            {status.state === "connect" ? ALERT_TRADE_CONNECT_LABEL : ALERT_TRADE_RECONNECT_LABEL}
          </a>
        </p>
      </div>
    );
  }
  return (
    <div className={styles.row} data-alert-trade="trade">
      <button
        type="button"
        className={styles.tradeBtn}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        data-alert-trade-button={symbol}
      >
        {open ? "Close ticket" : `Trade ${symbol}`}
      </button>
      {open && (
        <AlertTradeTicket
          messageId={messageId}
          symbol={symbol}
          alertPrice={alertPrice}
          alertAt={alertAt}
          onConnectionChanged={refreshStatus}
        />
      )}
    </div>
  );
}
