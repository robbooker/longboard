"use client";
// #662 Trade from a Booker Stock Club alert: the small order ticket that opens under an alert card.
// It is a compact form over the Trading Desk's own order path, not a second one:
//  - the same account read (GET /api/chat/trading-desk): the member's own connected TradeZero
//    account, its type as TradeZero describes it, and any order the server could not confirm;
//  - the same routes read, the same rules (validateTradeZeroOrder), the same review sentence
//    (formatOrderReviewSentence), the same send (POST /api/trading-desk/tradezero/order) and the same
//    reading of its reply (classifyPlaceOrderResponse).
// What is different: the symbol is the alert's, the order type is Limit, the sides are Buy and Short,
// shares start blank (never filled in or suggested), and the two prices can be tapped into the limit
// box. An order is sent only by the member pressing Place order on the review step, once. Nothing
// here sends an order again, changes one or cancels one. After an unknown result the ticket says to
// check the Trading Desk and offers no way to send again. Status checks only read.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { deskAccountTypeLabel, formatMoney } from "@/lib/tradingDesk";
import type { DeskTradeZeroMeta } from "@/lib/tradeZeroDesk";
import {
  ACCOUNT_CHANGED_CONFIRMATION_MESSAGE,
  TRADEZERO_EXTRA_TIFS,
  TRADEZERO_STANDARD_TIFS,
  TRADEZERO_TIF_LABELS,
  TRADING_DESK_SLOW_DOWN_MESSAGE,
  UNRESOLVED_POLL_INTERVAL_MS,
  classifyPlaceOrderResponse,
  defaultTradeZeroTimeInForce,
  formatOrderReviewSentence,
  generateClientOrderId,
  hasConnectionBindingChanged,
  pickDefaultTradeZeroRoute,
  resolveSessionTimeInForce,
  tradeZeroMarketSession,
  type OrderReviewSnapshot,
  type PlaceOrderClassification,
  type TradeZeroMarketSession,
  type TradeZeroRouteInfo,
  type TradeZeroTimeInForce,
  type TradeZeroUnconfirmedOrder,
} from "@/lib/tradeZeroOrders";
import { ALERT_TRADE_STATUS_PATH, TRADING_DESK_HREF, tradeZeroConnectHref } from "@/lib/tradingDeskAlertState";
import {
  ALERT_TRADE_ACTIONS,
  ALERT_TRADE_ORDER_TYPE,
  ALERT_TRADE_UNCONFIRMED_MESSAGE,
  alertLookupStatus,
  alertOrderValue,
  alertPlaceOutcome,
  alertPriceFill,
  alertPriceText,
  buildAlertOrder,
  shouldFollowAlertOrder,
  type AlertOrderStatusView,
  type AlertTradeAction,
} from "@/lib/tradingDeskAlertTrade";
import styles from "./AlertTradeTicket.module.css";

type Account =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  /** Not connected, or the connection needs renewing: the desk's own link. */
  | { kind: "connect"; state: "connect" | "reconnect"; href: string }
  | { kind: "ready"; accountId: string; generation: string; accountType: "Paper" | "Live" | null; unconfirmed: TradeZeroUnconfirmedOrder | null };

type PriceNow = { buy: number | null; short: number | null } | null;
type Placed = { clientOrderId: string; status: AlertOrderStatusView; startedAtMs: number };

const clock = (at: string) => {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
};

export type AlertTradeTicketProps = {
  messageId: string;
  symbol: string;
  alertPrice: number | null;
  alertAt: string;
  /** Called when the ticket finds the member is no longer connected, so the card can show the link. */
  onConnectionChanged: () => void;
};

export default function AlertTradeTicket({ messageId, symbol, alertPrice, alertAt, onConnectionChanged }: AlertTradeTicketProps) {
  const [account, setAccount] = useState<Account>({ kind: "loading" });
  const [accountTick, setAccountTick] = useState(0);
  const [routes, setRoutes] = useState<TradeZeroRouteInfo[]>([]);
  const [routesLoading, setRoutesLoading] = useState(true);
  const [routesError, setRoutesError] = useState<string | null>(null);
  const [routesTick, setRoutesTick] = useState(0);
  const [priceNow, setPriceNow] = useState<PriceNow>(null);
  const [priceLoading, setPriceLoading] = useState(false);
  const [priceTick, setPriceTick] = useState(0);

  const [action, setAction] = useState<AlertTradeAction | null>(null);
  // Blank on purpose: the member types the size. Nothing ever writes to this but their own typing.
  const [shares, setShares] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [timeInForce, setTimeInForce] = useState<TradeZeroTimeInForce>(() => defaultTradeZeroTimeInForce(new Date(), ALERT_TRADE_ORDER_TYPE, null));
  const [tifPicked, setTifPicked] = useState(false);
  const [session, setSession] = useState<TradeZeroMarketSession>(() => tradeZeroMarketSession(new Date()));

  const [review, setReview] = useState<OrderReviewSnapshot | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [placed, setPlaced] = useState<Placed | null>(null);
  /**
   * Set once an order's result is unknown (`id` is that order's, when known). Only TradeZero
   * reporting that very order clears it; nothing in this ticket sends again.
   */
  const [unknownResult, setUnknownResult] = useState<{ id: string | null } | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState<string | null>(null);

  const submittingRef = useRef(false);
  const checkingRef = useRef(false);
  const unknownRef = useRef(false);
  const onConnectionChangedRef = useRef(onConnectionChanged);
  onConnectionChangedRef.current = onConnectionChanged;

  const ready = account.kind === "ready" ? account : null;
  const accountId = ready?.accountId ?? null;
  const generation = ready?.generation ?? null;
  const env: "paper" | "live" | "unknown" = ready?.accountType === "Paper" ? "paper" : ready?.accountType === "Live" ? "live" : "unknown";

  // The member's own TradeZero account, read the way the desk reads it. Once when the ticket opens,
  // and again only when asked (Try again, or after the server says the connection changed).
  useEffect(() => {
    const controller = new AbortController();
    setAccount((current) => (current.kind === "ready" ? current : { kind: "loading" }));
    fetch("/api/chat/trading-desk", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (response.status === 429) return setAccount({ kind: "error", message: TRADING_DESK_SLOW_DOWN_MESSAGE });
        if (!response.ok) throw new Error(String(response.status));
        const body = (await response.json()) as { desk?: { accountType?: "Paper" | "Live" | null }; tradezero?: DeskTradeZeroMeta; unconfirmedOrder?: TradeZeroUnconfirmedOrder | null };
        const tz = body.tradezero;
        if (!tz || !tz.configured) return setAccount({ kind: "error", message: "The Trading Desk is not available right now." });
        if (tz.status !== "connected" || !tz.accountId || !tz.generation) {
          onConnectionChangedRef.current();
          const state = tz.status === "reconnect" ? "reconnect" : "connect";
          return setAccount({ kind: "connect", state, href: tradeZeroConnectHref(state === "reconnect" ? tz.env : "paper") });
        }
        const type = body.desk?.accountType;
        setAccount({
          kind: "ready",
          accountId: tz.accountId,
          generation: tz.generation,
          accountType: type === "Paper" || type === "Live" ? type : null,
          unconfirmed: body.unconfirmedOrder ?? null,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setAccount({ kind: "error", message: "Could not load your TradeZero account." });
      });
    return () => controller.abort();
  }, [accountTick]);

  // The account's routes, as the desk's ticket reads them.
  useEffect(() => {
    if (!accountId || !generation) return;
    const controller = new AbortController();
    setRoutesLoading(true);
    setRoutesError(null);
    fetch("/api/trading-desk/tradezero/routes", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as { ok?: boolean; routes?: TradeZeroRouteInfo[]; message?: string } | null;
        if (!response.ok || !body?.ok) throw new Error(body?.message || "Couldn't load account routes.");
        setRoutes(Array.isArray(body.routes) ? body.routes : []);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setRoutesError(error instanceof Error ? error.message : "Couldn't load account routes.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setRoutesLoading(false);
      });
    return () => controller.abort();
  }, [accountId, generation, routesTick]);

  // The price now: read when the ticket opens and when Refresh is pressed. No timer.
  useEffect(() => {
    if (!accountId) return;
    const controller = new AbortController();
    setPriceLoading(true);
    fetch(`${ALERT_TRADE_STATUS_PATH}?message=${encodeURIComponent(messageId)}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as { price?: { now?: { buy?: unknown; short?: unknown } | null } };
        const now = body.price?.now;
        const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
        setPriceNow(now ? { buy: number(now.buy), short: number(now.short) } : null);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!controller.signal.aborted) setPriceLoading(false);
      });
    return () => controller.abort();
  }, [accountId, messageId, priceTick]);

  // The route is the desk's default for a limit order on this account (PAPER on paper, else SMART).
  const route = useMemo(() => pickDefaultTradeZeroRoute(routes, env === "paper" ? "paper" : "live", ALERT_TRADE_ORDER_TYPE), [routes, env]);
  const routeInfo = useMemo(() => routes.find((item) => item.routeName === route) ?? null, [routes, route]);

  // Day or Day+ by the Eastern session, exactly as the desk's ticket defaults it, until the member picks one.
  useEffect(() => {
    const check = () => setSession((was) => {
      const next = tradeZeroMarketSession(new Date());
      return was === next ? was : next;
    });
    const timer = setInterval(check, 60_000);
    return () => clearInterval(timer);
  }, []);
  const reviewOpen = review !== null;
  useEffect(() => {
    const next = resolveSessionTimeInForce({ now: new Date(), currentTif: timeInForce, orderType: ALERT_TRADE_ORDER_TYPE, route: routeInfo, tifManuallyPicked: tifPicked, isEditing: false, hasReviewOpen: reviewOpen });
    if (next !== timeInForce) setTimeInForce(next);
  }, [routeInfo, timeInForce, tifPicked, reviewOpen, session]);
  const tifs = useMemo(() => [...TRADEZERO_STANDARD_TIFS, ...TRADEZERO_EXTRA_TIFS.filter((tif) => routeInfo?.timesInForce.includes(tif))], [routeInfo]);
  const tifOnRoute = (tif: TradeZeroTimeInForce) => !routeInfo || routeInfo.timesInForce.includes(tif);

  // A review step never survives the account changing underneath it (the desk's rule).
  useEffect(() => {
    setReview((current) => {
      if (!current || !hasConnectionBindingChanged(current, { accountId, generation })) return current;
      setFormError(ACCOUNT_CHANGED_CONFIRMATION_MESSAGE);
      return null;
    });
  }, [accountId, generation]);

  // An order the server is still holding as unconfirmed (from this ticket, the desk or another tab) blocks too.
  const unconfirmed = unknownResult !== null || (ready?.unconfirmed ?? null) !== null;
  const unconfirmedId = unknownResult?.id ?? ready?.unconfirmed?.id ?? null;
  unknownRef.current = unconfirmed;
  const canPlace = !submitting && !unconfirmed && ready !== null;

  const handleReview = (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!canPlace || !accountId || !generation) return;
    if (!route) {
      setFormError(routesLoading ? "Wait for routes to load before placing an order." : "No route is available for this account right now.");
      return;
    }
    const result = buildAlertOrder({ symbol, action, shares, limitPrice, timeInForce, route, routeInfo, clientOrderId: generateClientOrderId() });
    if (!result.ok) {
      setFormError(result.message);
      return;
    }
    setReview({ order: result.order, accountId, generation, env });
  };

  // The one place an order is sent from: the member's click on Place order, at most once per review.
  const handlePlace = async () => {
    if (!review || submittingRef.current || !canPlace) return;
    if (hasConnectionBindingChanged(review, { accountId, generation })) {
      setReview(null);
      setFormError(ACCOUNT_CHANGED_CONFIRMATION_MESSAGE);
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setFormError(null);
    const reviewedId = review.order.clientOrderId;
    let classified: PlaceOrderClassification;
    let body: unknown = null;
    try {
      const response = await fetch("/api/trading-desk/tradezero/order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId: review.accountId, generation: review.generation, order: review.order }),
      });
      body = await response.json().catch(() => null);
      classified = classifyPlaceOrderResponse({ httpStatus: response.status, body, reviewedClientOrderId: reviewedId });
    } catch {
      // The request may or may not have arrived. It is not sent again.
      classified = classifyPlaceOrderResponse({ networkError: true, reviewedClientOrderId: reviewedId });
    }
    const outcome = alertPlaceOutcome(classified, body);
    if (outcome.kind === "status") {
      setCheckNote(null);
      setPlaced({ clientOrderId: outcome.clientOrderId, status: outcome.status, startedAtMs: Date.now() });
      setReview(null);
    } else if (outcome.kind === "unconfirmed") {
      // Either this order's result is unknown, or the server refused it because an earlier order's
      // still is (then that earlier order is the one to check). Both end the same way: no resend.
      const earlier = classified.kind === "not_sent" ? (classified.unconfirmedOrder?.id ?? null) : null;
      setCheckNote(null);
      setUnknownResult({ id: classified.kind === "unresolved" ? classified.clientOrderId : earlier });
      setReview(null);
      if (classified.kind === "not_sent") setAccountTick((n) => n + 1);
    } else {
      setReview(null);
      setFormError(outcome.message);
      // The connection or the account changed on the server: read it again so the right thing shows.
      if (outcome.reconnect || (classified.kind === "not_sent" && classified.refreshDesk)) setAccountTick((n) => n + 1);
    }
    submittingRef.current = false;
    setSubmitting(false);
  };

  // A status check: the desk's own look-up of one order by its id. It reads; it never sends.
  const checkStatus = useCallback(
    async (clientOrderId: string, manual: boolean) => {
      if (checkingRef.current || !accountId || !generation) return;
      checkingRef.current = true;
      if (manual) setChecking(true);
      try {
        const query = new URLSearchParams({ accountId, generation });
        const response = await fetch(`/api/trading-desk/tradezero/order/${encodeURIComponent(clientOrderId)}?${query.toString()}`, { cache: "no-store" });
        const body = await response.json().catch(() => null);
        const status = alertLookupStatus(response.status, body);
        if (status) {
          setCheckNote(null);
          setPlaced((current) =>
            current && current.clientOrderId !== clientOrderId ? current : { clientOrderId, status, startedAtMs: current?.startedAtMs ?? Date.now() },
          );
          // An order whose result was unknown and that TradeZero now reports: show what it reports,
          // and read the account again (the server has recorded the answer and stops holding it).
          if (unknownRef.current) {
            setUnknownResult(null);
            setAccountTick((n) => n + 1);
          }
        } else if (manual) {
          setCheckNote(
            response.status === 429
              ? TRADING_DESK_SLOW_DOWN_MESSAGE
              : response.status === 404
                ? "TradeZero does not show this order yet. The Trading Desk shows your orders."
                : "Could not check the status just now. The Trading Desk shows your orders.",
          );
        }
      } catch {
        if (manual) setCheckNote("Could not check the status just now. The Trading Desk shows your orders.");
      } finally {
        checkingRef.current = false;
        if (manual) setChecking(false);
      }
    },
    [accountId, generation],
  );

  // While TradeZero says the order is still open, look again every few seconds for two minutes (the
  // desk's own interval and window), so "accepted" turns into "filled" when TradeZero says so.
  const followId = placed && !placed.status.final ? placed.clientOrderId : null;
  const followFrom = placed?.startedAtMs ?? 0;
  const placedRef = useRef<Placed | null>(null);
  placedRef.current = placed;
  const [followEnded, setFollowEnded] = useState(false);
  useEffect(() => {
    setFollowEnded(false);
    if (!followId) return;
    const timer = setInterval(() => {
      const current = placedRef.current;
      if (!current || current.clientOrderId !== followId || !shouldFollowAlertOrder(current.status, followFrom, Date.now())) {
        clearInterval(timer);
        if (current && !current.status.final) setFollowEnded(true);
        return;
      }
      void checkStatus(followId, false);
    }, UNRESOLVED_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [followId, followFrom, checkStatus]);

  const startOver = () => {
    setPlaced(null);
    setCheckNote(null);
    setAction(null);
    setShares("");
    setLimitPrice("");
    setFormError(null);
    setTifPicked(false);
  };

  const deskLink = (
    <a className={styles.deskLink} href={TRADING_DESK_HREF} data-alert-ticket-desk-link>
      Open Trading Desk
    </a>
  );

  if (account.kind === "loading") {
    return (
      <section className={styles.ticket} aria-label={`Trade ${symbol}`} data-alert-ticket={symbol} data-alert-ticket-state="loading">
        <p className={styles.muted}>Loading your TradeZero account…</p>
      </section>
    );
  }
  if (account.kind === "error") {
    return (
      <section className={styles.ticket} aria-label={`Trade ${symbol}`} data-alert-ticket={symbol} data-alert-ticket-state="error">
        <p className={styles.alert} role="alert">{account.message}</p>
        <div className={styles.actions}>
          <button type="button" className={styles.quietBtn} onClick={() => setAccountTick((n) => n + 1)}>Try again</button>
          {deskLink}
        </div>
      </section>
    );
  }
  if (account.kind === "connect") {
    return (
      <section className={styles.ticket} aria-label={`Trade ${symbol}`} data-alert-ticket={symbol} data-alert-ticket-state={account.state}>
        <p className={styles.muted}>
          {account.state === "reconnect" ? "Your TradeZero connection needs to be renewed before you can trade." : "Connect your own TradeZero account to trade from alerts."}
        </p>
        <div className={styles.actions}>
          <a className={styles.primaryLink} href={account.href} data-alert-ticket-connect={account.state}>
            {account.state === "reconnect" ? "Reconnect TradeZero" : "Connect TradeZero"}
          </a>
        </div>
      </section>
    );
  }

  const nowValue = priceNow ? (action === "Short" ? priceNow.short : priceNow.buy) : null;
  const alertFill = alertPriceFill(alertPrice);
  const nowFill = alertPriceFill(nowValue);
  const value = alertOrderValue(shares, limitPrice);
  const alertTime = clock(alertAt);
  const view = unconfirmed ? "unconfirmed" : placed ? "placed" : review ? "review" : "form";

  return (
    <section className={styles.ticket} aria-label={`Trade ${symbol}`} data-alert-ticket={symbol} data-alert-ticket-state={view}>
      <div className={styles.head}>
        <strong className={styles.symbol} data-alert-ticket-symbol>{symbol}</strong>
        <span className={styles.badges}>
          <span className={styles.accountType} data-alert-ticket-account-type={env}>{deskAccountTypeLabel(account.accountType)}</span>
          <span className={styles.accountId}>Account {account.accountId}</span>
        </span>
      </div>

      {view === "unconfirmed" && (
        <div className={styles.status} data-tone="uncertain" role="alert" data-alert-ticket-unconfirmed>
          <p className={styles.statusHead}>{ALERT_TRADE_UNCONFIRMED_MESSAGE}</p>
          {checkNote && <p className={styles.muted}>{checkNote}</p>}
          <div className={styles.actions}>
            {deskLink}
            {unconfirmedId && (
              <button type="button" className={styles.quietBtn} disabled={checking} onClick={() => void checkStatus(unconfirmedId, true)} data-alert-ticket-check>
                {checking ? "Checking…" : "Check status"}
              </button>
            )}
          </div>
        </div>
      )}

      {view === "placed" && placed && (
        <div className={styles.status} data-tone={placed.status.tone} role={placed.status.tone === "rejected" ? "alert" : "status"} data-alert-ticket-status={placed.status.state}>
          <p className={styles.statusHead} data-alert-ticket-status-headline>{placed.status.headline}</p>
          <p className={styles.muted}>
            {placed.status.tradeZeroStatus && <span data-alert-ticket-tz-status>TradeZero status: {placed.status.tradeZeroStatus}. </span>}
            Order ID {placed.clientOrderId}
          </p>
          {followEnded && !placed.status.final && <p className={styles.muted}>Still open at TradeZero. The Trading Desk shows it from here.</p>}
          {checkNote && <p className={styles.muted}>{checkNote}</p>}
          <div className={styles.actions}>
            {deskLink}
            {!placed.status.final && (
              <button type="button" className={styles.quietBtn} disabled={checking} onClick={() => void checkStatus(placed.clientOrderId, true)} data-alert-ticket-check>
                {checking ? "Checking…" : "Check status"}
              </button>
            )}
            <button type="button" className={styles.quietBtn} onClick={startOver} data-alert-ticket-new>New order</button>
          </div>
          <p className={styles.muted}>To change, cancel or close this, use the Trading Desk.</p>
        </div>
      )}

      {view === "review" && review && (
        <div className={styles.review} data-alert-ticket-review>
          <p className={styles.label}>Review order</p>
          <p className={styles.sentence} data-alert-ticket-review-sentence>{formatOrderReviewSentence(review.order, review.env, review.accountId)}</p>
          <div className={styles.actions}>
            <button type="button" className={styles.primaryBtn} disabled={!canPlace} onClick={() => void handlePlace()} data-alert-ticket-place>
              {submitting ? "Placing order…" : "Place order"}
            </button>
            <button type="button" className={styles.quietBtn} disabled={submitting} onClick={() => setReview(null)} data-alert-ticket-back>Back</button>
          </div>
        </div>
      )}

      {view === "form" && (
        <form className={styles.form} onSubmit={handleReview} noValidate>
          <div className={styles.field}>
            <span className={styles.label}>Side</span>
            <div className={styles.choices} role="group" aria-label="Side">
              {ALERT_TRADE_ACTIONS.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={styles.choice}
                  data-side={item.toLowerCase()}
                  data-active={action === item || undefined}
                  aria-pressed={action === item}
                  onClick={() => {
                    setAction(item);
                    setFormError(null);
                  }}
                  data-alert-ticket-side={item.toLowerCase()}
                >
                  {item}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.prices} data-alert-ticket-prices>
            <button
              type="button"
              className={styles.priceChip}
              disabled={!alertFill}
              title={alertFill ? "Use this as the limit price" : undefined}
              onClick={() => {
                if (alertFill) setLimitPrice(alertFill);
                setFormError(null);
              }}
              data-alert-ticket-price="alert"
            >
              <span className={styles.label}>Price at alert{alertTime ? ` (${alertTime} ET)` : ""}</span>
              <span className={styles.priceValue}>{alertPriceText(alertPrice)}</span>
            </button>
            {priceNow && (
              <span className={styles.nowWrap}>
                <button
                  type="button"
                  className={styles.priceChip}
                  disabled={!nowFill}
                  title={nowFill ? "Use this as the limit price" : undefined}
                  onClick={() => {
                    if (nowFill) setLimitPrice(nowFill);
                    setFormError(null);
                  }}
                  data-alert-ticket-price="now"
                >
                  <span className={styles.label}>Price now</span>
                  <span className={styles.priceValue}>{alertPriceText(nowValue)}</span>
                </button>
                <button type="button" className={styles.refreshBtn} disabled={priceLoading} onClick={() => setPriceTick((n) => n + 1)} data-alert-ticket-price-refresh>
                  {priceLoading ? "Refreshing…" : "Refresh"}
                </button>
              </span>
            )}
          </div>

          <div className={styles.inputs}>
            <label className={styles.field}>
              <span className={styles.label}>Shares</span>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                className={styles.input}
                value={shares}
                onChange={(event) => {
                  setShares(event.target.value);
                  setFormError(null);
                }}
                data-alert-ticket-shares
              />
            </label>
            <label className={styles.field}>
              <span className={styles.label}>Limit price ($)</span>
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                className={styles.input}
                value={limitPrice}
                placeholder="0.00"
                onChange={(event) => {
                  setLimitPrice(event.target.value);
                  setFormError(null);
                }}
                data-alert-ticket-limit
              />
            </label>
          </div>

          <div className={styles.field}>
            <span className={styles.label}>Time in force</span>
            <div className={styles.choices} role="group" aria-label="Time in force">
              {tifs.map((tif) => (
                <button
                  key={tif}
                  type="button"
                  className={styles.choice}
                  disabled={!tifOnRoute(tif)}
                  data-active={timeInForce === tif || undefined}
                  aria-pressed={timeInForce === tif}
                  title={tifOnRoute(tif) ? undefined : "Not on this route"}
                  onClick={() => {
                    setTimeInForce(tif);
                    setTifPicked(true);
                    setFormError(null);
                  }}
                  data-alert-ticket-tif={tif}
                >
                  {TRADEZERO_TIF_LABELS[tif]}
                </button>
              ))}
            </div>
          </div>

          <p className={styles.muted} data-alert-ticket-summary>
            Limit order{route ? `, route ${route}` : ""}
            {value !== null ? `. Order value ${formatMoney(value)}` : ""}
          </p>
          {action === "Short" && (
            <p className={styles.muted} data-alert-ticket-short-note>
              TradeZero accepts or rejects a short as it would on its own platform. If it needs a locate, locates are on the{" "}
              <a className={styles.inlineLink} href={TRADING_DESK_HREF}>Trading Desk</a>.
            </p>
          )}

          {routesError && (
            <p className={styles.alert} role="alert">
              {routesError}{" "}
              <button type="button" className={styles.quietBtn} onClick={() => setRoutesTick((n) => n + 1)}>Retry routes</button>
            </p>
          )}
          {formError && <p className={styles.alert} role="alert" data-alert-ticket-error>{formError}</p>}

          <div className={styles.actions}>
            <button type="submit" className={styles.primaryBtn} disabled={!canPlace} data-alert-ticket-review-btn>Review order</button>
            {deskLink}
          </div>
        </form>
      )}
    </section>
  );
}
