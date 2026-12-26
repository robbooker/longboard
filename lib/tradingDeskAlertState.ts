// #662 Trade from a Booker Stock Club alert: what a member sees under the alert card. One answer per
// member, decided on the server (app/api/trading-desk/tradezero/alert/route.ts) from the Trading
// Desk's own rules; this file only names the answers and the words. No database, no network, and no
// order code: the small button on the card loads this and nothing heavier.

/**
 * - "trade": the Trade button (the member may trade on the desk and has a TradeZero connection).
 * - "connect" / "reconnect": the desk's own Connect or Reconnect link, in place of the button.
 * - "upgrade": the member has the club but not a Trading Desk membership: the upgrade line.
 * - "none": nothing (the desk is not set up on this server, or the alert is not theirs to see).
 */
export type AlertTradeState = "trade" | "connect" | "reconnect" | "upgrade" | "none";

export type AlertTradeStatus = {
  state: AlertTradeState;
  /** Only with "upgrade": the upgrade page when it would offer this member the Inner Circle, else null (plain text). */
  upgradeHref?: string | null;
  /** Only with "connect" / "reconnect": the desk's own TradeZero sign-in address. */
  connectHref?: string;
};

/** Rob's wording (decision 4). */
export const ALERT_TRADE_UPGRADE_LINE = "Upgrade to trade this directly from the alert.";
export const ALERT_TRADE_CONNECT_LABEL = "Connect TradeZero to trade from alerts";
export const ALERT_TRADE_RECONNECT_LABEL = "Reconnect TradeZero to trade from alerts";
/** Where the Trading Desk opens (the chat's own page address). */
export const TRADING_DESK_HREF = "/chat?page=trading-desk";
export const ALERT_TRADE_STATUS_PATH = "/api/trading-desk/tradezero/alert";

/** The desk's own sign-in link (the same address as its Connect and Reconnect buttons). */
export function tradeZeroConnectHref(env: "paper" | "live" | null | undefined): string {
  return `/api/trading-desk/tradezero/connect?env=${env === "live" ? "live" : "paper"}`;
}

export type AlertTradeStateInput = {
  /** May this member open the Booker Stock Club room (the alert itself)? */
  canSeeAlert: boolean;
  /** The Trading Desk's own gate for placing orders (canTradeTradeZero). */
  canTrade: boolean;
  /** Is the TradeZero connection set up on this server at all? */
  configured: boolean;
  /** Is the Trading Desk open to members here (TRADING_DESK_AUDIENCE=members)? When it is not, an upgrade would open nothing. */
  deskOpenToMembers: boolean;
  /** The member's stored TradeZero connection, if any. */
  connection: { status: "connected" | "reconnect"; env: "paper" | "live" } | null;
  /** Would the upgrade page offer this member the Inner Circle (canSeeUpgradeRow)? */
  canUpgrade: boolean;
  /** The upgrade page's address. */
  upgradePath: string;
};

/**
 * Who sees what under an alert. The rule that separates the two groups is the desk's own
 * (canTradeTradeZero): nothing here decides who may trade.
 */
export function alertTradeStatus(input: AlertTradeStateInput): AlertTradeStatus {
  // Nothing about trading shows where trading from the app is not set up.
  if (!input.canSeeAlert || !input.configured) return { state: "none" };
  if (!input.canTrade) {
    // The upgrade line is only true where a Trading Desk membership would open the desk.
    if (!input.deskOpenToMembers) return { state: "none" };
    return { state: "upgrade", upgradeHref: input.canUpgrade ? input.upgradePath : null };
  }
  if (!input.connection) return { state: "connect", connectHref: tradeZeroConnectHref("paper") };
  if (input.connection.status === "reconnect") return { state: "reconnect", connectHref: tradeZeroConnectHref(input.connection.env) };
  return { state: "trade" };
}

const STATES: readonly AlertTradeState[] = ["trade", "connect", "reconnect", "upgrade", "none"];

/** Reads the status route's answer in the browser; anything unexpected is "none" (show nothing). */
export function parseAlertTradeStatus(raw: unknown): AlertTradeStatus {
  if (!raw || typeof raw !== "object") return { state: "none" };
  const body = raw as Record<string, unknown>;
  const state = STATES.find((known) => known === body.state);
  if (!state) return { state: "none" };
  const local = (value: unknown) => (typeof value === "string" && /^\/[A-Za-z0-9/_?=&.-]*$/.test(value) && !value.startsWith("//") ? value : null);
  if (state === "upgrade") return { state, upgradeHref: local(body.upgradeHref) };
  if (state === "connect" || state === "reconnect") {
    const href = local(body.connectHref);
    return href && href.startsWith("/api/trading-desk/tradezero/connect?") ? { state, connectHref: href } : { state: "none" };
  }
  return { state };
}
