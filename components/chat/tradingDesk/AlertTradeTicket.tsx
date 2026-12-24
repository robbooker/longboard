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
// box. An order is sent only by the member pressing Place order on the review step, once.
//
// The send itself and the memory of what was sent live outside this component, in
// lib/tradingDeskAlertOrders.ts, so closing the ticket, the chat dropping this row or a reload in
// the middle of a request loses nothing: a reopened ticket shows the order placed from this alert
// first (looked up by its id, a read), with "Place another order" one click away. That is
// information, not a gate. Nothing here sends an order again, changes one or cancels one.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { deskAccountTypeLabel, formatMoney } from "@/lib/tradingDesk";
import type { DeskTradeZeroMeta } from "@/lib/tradeZeroDesk";
import {
  ACCOUNT_CHANGED_CONFIRMATION_MESSAGE,
  TRADEZERO_EXTRA_TIFS,
  TRADEZERO_STANDARD_TIFS,
  TRADEZERO_TIF_LABELS,
  TRADING_DESK_SLOW_DOWN_MESSAGE,
  UNRESOLVED_POLL_INTERVAL_MS,
  defaultTradeZeroTimeInForce,
  formatOrderReviewSentence,
  generateClientOrderId,
  hasConnectionBindingChanged,
  pickDefaultTradeZeroRoute,
  resolveSessionTimeInForce,
  tradeZeroMarketSession,
  type OrderReviewSnapshot,
  type TradeZeroMarketSession,
  type TradeZeroRouteInfo,
  type TradeZeroTimeInForce,
  type TradeZeroUnconfirmedOrder,
} from "@/lib/tradeZeroOrders";
import { ALERT_TRADE_STATUS_PATH, TRADING_DESK_HREF, tradeZeroConnectHref } from "@/lib/tradingDeskAlertState";
import {
  alertOrdersFor,
  alertOrdersVersion,
  isAlertOrderInFlight,
  noteAlertOrderStatus,
  noteAlertOrderUnknown,
  placeAlertOrder,
  readAlertOrders,
  refreshAlertOrders,
  sessionAlertOrder,
  subscribeAlertOrders,
  takeAlertNotSent,
  type AlertOrderRecord,
} from "@/lib/tradingDeskAlertOrders";
import {
  ALERT_TRADE_ACTIONS,
  ALERT_TRADE_EARLIER_UNCONFIRMED_MESSAGE,
  ALERT_TRADE_ORDER_TYPE,
  ALERT_TRADE_UNCONFIRMED_MESSAGE,
  alertLookupStatus,
  alertOrderValue,
  alertPriceFill,
  alertPriceText,
  buildAlertOrder,
  shouldFollowAlertOrder,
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
/** What the ticket shows about the order remembered for this alert, if any. */
type RecordView = "placing" | "checking" | "placed" | "unconfirmed";

/** How long after it was placed an order with no answer on this device is looked up again (reads only) when a ticket opens on it. */
const RECENT_ORDER_LOOKUP_WINDOW_MS = 30_000;
const CHECK_FAILED_NOTE = "Could not check the status just now. The Trading Desk shows your orders.";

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
  /** A failed re-read of the account while one is already showing: said beside what shows, never instead of it. */
  const [accountNote, setAccountNote] = useState<string | null>(null);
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
  /** The remembered order the member has moved on from with "Place another order" (until the ticket is reopened). */
  const [movedOnFrom, setMovedOnFrom] = useState<string | null>(null);
  /** An order the server is holding as unconfirmed, as this ticket last heard (until the account is read again). */
  const [earlierHold, setEarlierHold] = useState<{ id: string | null } | null>(null);
  const [checking, setChecking] = useState(false);
  /** Bumped to look a just-placed order up again (a read) while its request may still be on its way. */
  const [orphanTick, setOrphanTick] = useState(0);
  const orphanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (orphanTimer.current) clearTimeout(orphanTimer.current);
  }, []);
  const [checkNote, setCheckNote] = useState<string | null>(null);

  const submittingRef = useRef(false);
  const checkingIds = useRef(new Set<string>());
  /** Orders this ticket has already looked up once by itself since it opened. */
  const lookedUp = useRef(new Set<string>());
  const accountRef = useRef<Account>(account);
  accountRef.current = account;
  const onConnectionChangedRef = useRef(onConnectionChanged);
  onConnectionChangedRef.current = onConnectionChanged;

  const ready = account.kind === "ready" ? account : null;
  const accountId = ready?.accountId ?? null;
  const generation = ready?.generation ?? null;
  const env: "paper" | "live" | "unknown" = ready?.accountType === "Paper" ? "paper" : ready?.accountType === "Live" ? "live" : "unknown";

  // The orders placed from this alert, as this device remembers them (lib/tradingDeskAlertOrders.ts).
  const ordersVersion = useSyncExternalStore(subscribeAlertOrders, alertOrdersVersion, () => 0);
  useEffect(() => {
    refreshAlertOrders();
    // A refusal that came back while no ticket was showing: nothing was sent, and the member is told why.
    const reason = takeAlertNotSent(messageId);
    if (reason) setFormError(`Your last order from this alert was not sent. ${reason}`);
  }, [messageId]);
  const remembered = useMemo<AlertOrderRecord[]>(() => {
    void ordersVersion;
    if (accountId) return alertOrdersFor(readAlertOrders(), messageId, accountId);
    // Until the account is read (or if that read fails), still show what this page itself just placed.
    const mine = sessionAlertOrder(messageId);
    return mine ? [mine] : [];
  }, [ordersVersion, accountId, messageId]);
  const record = remembered[0] ?? null;
  const recordId = record?.clientOrderId ?? null;
  const recordFlying = recordId ? isAlertOrderInFlight(recordId) : false;

  // The member's own TradeZero account, read the way the desk reads it. Once when the ticket opens,
  // and again only when asked (Try again, or after the server says something changed). A re-read
  // that fails never takes away what is showing: the account stays, with the error beside it.
  useEffect(() => {
    const controller = new AbortController();
    const fail = (message: string) => {
      if (accountRef.current.kind === "ready") setAccountNote(message);
      else setAccount({ kind: "error", message });
    };
    if (accountRef.current.kind !== "ready") setAccount({ kind: "loading" });
    fetch("/api/chat/trading-desk", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (response.status === 429) return fail(TRADING_DESK_SLOW_DOWN_MESSAGE);
        if (!response.ok) throw new Error(String(response.status));
        const body = (await response.json()) as { desk?: { accountType?: "Paper" | "Live" | null }; tradezero?: DeskTradeZeroMeta; unconfirmedOrder?: TradeZeroUnconfirmedOrder | null };
        const tz = body.tradezero;
        if (!tz || !tz.configured) return fail("The Trading Desk is not available right now.");
        setAccountNote(null);
        setEarlierHold(null);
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
        if (!controller.signal.aborted) fail("Could not load your TradeZero account.");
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

  // The price now: read when the ticket opens and when Refresh is pressed. No timer. The server
  // sends one only for an alert from today.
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

  // An order the server is holding as unconfirmed (from this alert, the desk or another tab). The
  // server refuses new orders while it holds one; the ticket says which case it is.
  // What counts is the server's own word: its last account read, or (until the next read) what it
  // answered to this ticket's own order. If that next read fails there is no word from the server,
  // and the ticket does not guess: the form is offered and the server refuses if it still holds one.
  const hold: { id: string | null } | null = ready?.unconfirmed ? { id: ready.unconfirmed.id ?? null } : accountNote === null ? earlierHold : null;
  const holdRef = useRef(hold);
  holdRef.current = hold;
  const holdIsRecord = hold !== null && recordId !== null && hold.id === recordId;
  const canPlace = !submitting && !recordFlying && hold === null && ready !== null;

  const showRecord = record !== null && movedOnFrom !== recordId;
  const recordView: RecordView | null = !record || !showRecord
    ? null
    : record.phase === "status" && record.status
      ? "placed"
      : recordFlying
        ? "placing"
        : record.phase === "sending"
          ? "checking"
          : "unconfirmed";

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

  // The member's click on Place order: one call to placeAlertOrder, which makes one request. The
  // request and its answer are kept by the store, so they survive this ticket going away.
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
    setCheckNote(null);
    lookedUp.current.add(review.order.clientOrderId);
    const result = await placeAlertOrder({ messageId, symbol, summary: formatOrderReviewSentence(review.order, review.env, review.accountId), review });
    submittingRef.current = false;
    setSubmitting(false);
    if (!result) return;
    const { classified, outcome } = result;
    setReview(null);
    if (outcome.kind === "status") {
      lookedUp.current.add(outcome.clientOrderId);
      return;
    }
    if (outcome.kind === "unconfirmed") {
      // The server now holds this order as unconfirmed. The ticket knows at once, and reads the
      // account again for the server's own word on it.
      setEarlierHold({ id: classified.kind === "unresolved" ? classified.clientOrderId : review.order.clientOrderId });
      setAccountTick((n) => n + 1);
      return;
    }
    // Nothing was sent. This ticket is showing, so it says why itself.
    takeAlertNotSent(messageId);
    if (outcome.kind === "earlier_unconfirmed") {
      setFormError(outcome.message);
      setEarlierHold({ id: outcome.earlierOrderId });
      setAccountTick((n) => n + 1);
      return;
    }
    setFormError(outcome.message);
    // The connection or the account changed on the server: read it again so the right thing shows.
    if (outcome.reconnect || (classified.kind === "not_sent" && classified.refreshDesk)) setAccountTick((n) => n + 1);
  };

  // A status check: the desk's own look-up of one order by its id. It reads; it never sends.
  // `auto` is the ticket's own look-up of a remembered order when it opens: `orphan` when the
  // order's request left an earlier page and its answer never came back.
  const checkStatus = useCallback(
    async (clientOrderId: string, manual: boolean, auto: { orphan: boolean; placedAtMs: number } | null = null) => {
      const orphan = auto?.orphan ?? false;
      // An order placed seconds ago whose answer this device never got (a reload, a dropped
      // connection): TradeZero may not have it yet. Look again shortly (a read) before settling.
      const lookAgain = () => {
        if (!auto || Date.now() - auto.placedAtMs >= RECENT_ORDER_LOOKUP_WINDOW_MS) return false;
        orphanTimer.current = setTimeout(() => {
          lookedUp.current.delete(clientOrderId);
          setOrphanTick((n) => n + 1);
        }, UNRESOLVED_POLL_INTERVAL_MS);
        return true;
      };
      if (checkingIds.current.has(clientOrderId) || !accountId || !generation) return;
      checkingIds.current.add(clientOrderId);
      if (manual) setChecking(true);
      try {
        const query = new URLSearchParams({ accountId, generation });
        const response = await fetch(`/api/trading-desk/tradezero/order/${encodeURIComponent(clientOrderId)}?${query.toString()}`, { cache: "no-store" });
        const body = (await response.json().catch(() => null)) as { found?: unknown } | null;
        const status = alertLookupStatus(response.status, body);
        if (status) {
          setCheckNote(null);
          if (readAlertOrders().some((item) => item.clientOrderId === clientOrderId)) noteAlertOrderStatus(clientOrderId, status);
          // An earlier order from somewhere else (the desk, another alert): say what TradeZero reports.
          else setCheckNote(`Earlier order ${clientOrderId}: ${status.headline}`);
          // The server has recorded the answer and stops holding the order: read the account again.
          if (holdRef.current && !manual) {
            setEarlierHold(null);
            setAccountTick((n) => n + 1);
          }
          return;
        }
        const notFound = response.status === 404 && body?.found === false;
        if (lookAgain()) return;
        if (orphan) noteAlertOrderUnknown(clientOrderId);
        if (manual || orphan) {
          setCheckNote(
            response.status === 429
              ? TRADING_DESK_SLOW_DOWN_MESSAGE
              : notFound
                ? "TradeZero does not show this order. The Trading Desk shows your orders."
                : CHECK_FAILED_NOTE,
          );
        }
      } catch {
        if (lookAgain()) return;
        if (orphan) noteAlertOrderUnknown(clientOrderId);
        if (manual || orphan) setCheckNote(CHECK_FAILED_NOTE);
      } finally {
        checkingIds.current.delete(clientOrderId);
        if (manual) {
          setChecking(false);
          // Whatever the look-up said, ask the server again whether it is still holding an order.
          setAccountTick((n) => n + 1);
        }
      }
    },
    [accountId, generation],
  );

  // When the ticket opens on a remembered order that is not known to be over, look it up once (a
  // read): the status the member sees first is TradeZero's, not this device's memory of it.
  const recordPhase = record?.phase ?? null;
  const recordFinal = record?.status?.final ?? false;
  const recordPlacedAt = record?.placedAtMs ?? 0;
  useEffect(() => {
    if (!recordId || !accountId || !generation || recordFlying) return;
    if (recordPhase === "status" && recordFinal) return;
    if (lookedUp.current.has(recordId)) return;
    lookedUp.current.add(recordId);
    void checkStatus(recordId, false, recordPhase === "status" ? null : { orphan: recordPhase === "sending", placedAtMs: recordPlacedAt });
  }, [recordId, recordPhase, recordFinal, recordFlying, recordPlacedAt, accountId, generation, checkStatus, orphanTick]);

  // While TradeZero says the order is still open, look again every few seconds for two minutes from
  // when it was placed (the desk's own interval and window), so "accepted" turns into "filled" when
  // TradeZero says so.
  const followId = recordView === "placed" && record && !recordFinal ? record.clientOrderId : null;
  const followFrom = record?.placedAtMs ?? 0;
  const recordRef = useRef<AlertOrderRecord | null>(null);
  recordRef.current = record;
  const [followEnded, setFollowEnded] = useState(false);
  useEffect(() => {
    setFollowEnded(false);
    if (!followId) return;
    const timer = setInterval(() => {
      const current = recordRef.current;
      if (!current || current.clientOrderId !== followId || !shouldFollowAlertOrder(current.status, followFrom, Date.now())) {
        clearInterval(timer);
        if (current && !current.status?.final) setFollowEnded(true);
        return;
      }
      void checkStatus(followId, false);
    }, UNRESOLVED_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [followId, followFrom, checkStatus]);

  // "Place another order": a fresh, blank form. The remembered order stays remembered.
  const startOver = () => {
    setMovedOnFrom(recordId);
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
  const checkButton = (clientOrderId: string) =>
    ready && (
      <button type="button" className={styles.quietBtn} disabled={checking} onClick={() => void checkStatus(clientOrderId, true)} data-alert-ticket-check>
        {checking ? "Checking…" : "Check status"}
      </button>
    );
  const anotherButton = (
    <button type="button" className={styles.quietBtn} onClick={startOver} data-alert-ticket-new>Place another order</button>
  );
  const orderLine = (item: AlertOrderRecord) => (
    <p className={styles.muted} data-alert-ticket-order>
      {item.summary ? `${item.summary}. ` : ""}Order ID {item.clientOrderId}
    </p>
  );
  const accountNoteLine = accountNote && (
    <p className={styles.alert} role="alert" data-alert-ticket-account-note>
      {accountNote}{" "}
      <button type="button" className={styles.quietBtn} onClick={() => setAccountTick((n) => n + 1)}>Try again</button>
    </p>
  );

  // What the ticket says about the order remembered for this alert. Shown first, in every state of
  // the account read, so a status is never replaced by a loading or error message.
  const recordBlock = record && recordView && (
    <>
      {recordView === "placing" && (
        <div className={styles.status} data-tone="pending" role="status" data-alert-ticket-placing>
          <p className={styles.statusHead}>Placing order…</p>
          {orderLine(record)}
          <p className={styles.muted}>You can close this. The result will show here when you open it again.</p>
        </div>
      )}
      {recordView === "checking" && (
        <div className={styles.status} data-tone="pending" role="status" data-alert-ticket-checking>
          <p className={styles.statusHead}>Checking your last order from this alert with TradeZero…</p>
          {orderLine(record)}
          <div className={styles.actions}>{deskLink}</div>
        </div>
      )}
      {recordView === "placed" && record.status && (
        <div className={styles.status} data-tone={record.status.tone} role={record.status.tone === "rejected" ? "alert" : "status"} data-alert-ticket-status={record.status.state}>
          <p className={styles.statusHead} data-alert-ticket-status-headline>{record.status.headline}</p>
          {record.status.tradeZeroStatus && <p className={styles.muted} data-alert-ticket-tz-status>TradeZero status: {record.status.tradeZeroStatus}.</p>}
          {orderLine(record)}
          {followEnded && !record.status.final && <p className={styles.muted}>Still open at TradeZero. The Trading Desk shows it from here.</p>}
          {checkNote && <p className={styles.muted} data-alert-ticket-check-note>{checkNote}</p>}
          <div className={styles.actions}>
            {deskLink}
            {!record.status.final && checkButton(record.clientOrderId)}
            {anotherButton}
          </div>
          <p className={styles.muted}>
            To change, cancel or close this, use the Trading Desk.
            {remembered.length > 1 ? ` ${remembered.length - 1} earlier ${remembered.length === 2 ? "order" : "orders"} from this alert ${remembered.length === 2 ? "is" : "are"} on the Trading Desk too.` : ""}
          </p>
        </div>
      )}
      {recordView === "unconfirmed" && (
        <div className={styles.status} data-tone="uncertain" role="alert" data-alert-ticket-unconfirmed>
          <p className={styles.statusHead}>{ALERT_TRADE_UNCONFIRMED_MESSAGE}</p>
          {orderLine(record)}
          {checkNote && <p className={styles.muted} data-alert-ticket-check-note>{checkNote}</p>}
          <div className={styles.actions}>
            {deskLink}
            {checkButton(record.clientOrderId)}
            {/* Hidden only while the server says it is holding an unconfirmed order (it would refuse). */}
            {ready && hold === null && anotherButton}
          </div>
        </div>
      )}
    </>
  );

  if (account.kind !== "ready") {
    const state = recordView ?? (account.kind === "connect" ? account.state : account.kind);
    return (
      <section className={styles.ticket} aria-label={`Trade ${symbol}`} data-alert-ticket={symbol} data-alert-ticket-state={state} data-alert-ticket-account={account.kind}>
        {recordBlock}
        {account.kind === "loading" && <p className={styles.muted}>Loading your TradeZero account…</p>}
        {account.kind === "error" && (
          <>
            <p className={styles.alert} role="alert" data-alert-ticket-account-note>{account.message}</p>
            <div className={styles.actions}>
              <button type="button" className={styles.quietBtn} onClick={() => setAccountTick((n) => n + 1)}>Try again</button>
              {deskLink}
            </div>
          </>
        )}
        {account.kind === "connect" && (
          <>
            <p className={styles.muted}>
              {account.state === "reconnect" ? "Your TradeZero connection needs to be renewed before you can trade." : "Connect your own TradeZero account to trade from alerts."}
            </p>
            <div className={styles.actions}>
              <a className={styles.primaryLink} href={account.href} data-alert-ticket-connect={account.state}>
                {account.state === "reconnect" ? "Reconnect TradeZero" : "Connect TradeZero"}
              </a>
            </div>
          </>
        )}
      </section>
    );
  }

  const nowValue = priceNow ? (action === "Short" ? priceNow.short : priceNow.buy) : null;
  const alertFill = alertPriceFill(alertPrice);
  const nowFill = alertPriceFill(nowValue);
  const value = alertOrderValue(shares, limitPrice);
  const alertTime = clock(alertAt);
  // The remembered order first; then an order the server is holding; then the form.
  const view = recordView ?? (hold ? (holdIsRecord ? "unconfirmed" : "earlier") : review ? "review" : "form");

  return (
    <section className={styles.ticket} aria-label={`Trade ${symbol}`} data-alert-ticket={symbol} data-alert-ticket-state={view} data-alert-ticket-account="ready">
      <div className={styles.head}>
        <strong className={styles.symbol} data-alert-ticket-symbol>{symbol}</strong>
        <span className={styles.badges}>
          <span className={styles.accountType} data-alert-ticket-account-type={env}>{deskAccountTypeLabel(account.accountType)}</span>
          <span className={styles.accountId}>Account {account.accountId}</span>
        </span>
      </div>

      {recordBlock}

      {/* The server is still holding this alert's own order after the member moved on from it. */}
      {recordView === null && view === "unconfirmed" && record && (
        <div className={styles.status} data-tone="uncertain" role="alert" data-alert-ticket-unconfirmed>
          <p className={styles.statusHead}>{ALERT_TRADE_UNCONFIRMED_MESSAGE}</p>
          {orderLine(record)}
          {checkNote && <p className={styles.muted} data-alert-ticket-check-note>{checkNote}</p>}
          <div className={styles.actions}>
            {deskLink}
            {checkButton(record.clientOrderId)}
          </div>
        </div>
      )}

      {/* The server refuses new orders because an EARLIER order (from the desk or another alert) is unconfirmed. */}
      {view === "earlier" && hold && (
        <div className={styles.status} data-tone="uncertain" role="alert" data-alert-ticket-earlier>
          <p className={styles.statusHead}>{ALERT_TRADE_EARLIER_UNCONFIRMED_MESSAGE}</p>
          <p className={styles.muted}>No new order was sent.{hold.id ? ` Earlier order ID ${hold.id}` : ""}</p>
          {checkNote && <p className={styles.muted} data-alert-ticket-check-note>{checkNote}</p>}
          <div className={styles.actions}>
            {deskLink}
            {hold.id && checkButton(hold.id)}
          </div>
        </div>
      )}

      {accountNoteLine}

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
          {checkNote && <p className={styles.muted} data-alert-ticket-check-note>{checkNote}</p>}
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
