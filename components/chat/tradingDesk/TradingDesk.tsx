"use client";
// #468/#612/#613 Trading Desk: the signed-in person's own TradeZero account at a glance, with order
// placement and cancellation when connected via TradeZero OAuth (who may: canConnectTradeZero in
// lib/tradeZeroConnect.ts, decided on the server). Shows the account strip (day P&L
// first), order ticket, open positions, open orders (with per-order Cancel and Cancel all), and
// activity. Falls back to the home computer's snapshot (#469) or sample data when TradeZero OAuth
// isn't connected. The automation status pill remains read-only. What is Rob's alone (the home
// computer's snapshot, sample book, bot pill and activity log, the desk strip link) shows only when
// the server says `owner`. Anyone else with no live connection gets an empty desk: the Connect or
// Reconnect bar and nothing that could be taken for their own account.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import {
  deskAccountTypeLabel,
  deskClock,
  deskFreshness,
  deskOrderTime,
  formatMoney,
  formatPercent,
  formatPrice,
  formatShares,
  splitDeskAges,
  staleLimitLabel,
  tone,
  type DeskBy,
  type DeskDoneOrder,
  type DeskOrder,
  type DeskPosition,
  type DeskView,
} from "@/lib/tradingDesk";
import type { DeskTradeZeroMeta } from "@/lib/tradeZeroDesk";
import {
  ACCOUNT_CHANGED_CONFIRMATION_MESSAGE,
  TRADEZERO_EXTRA_TIFS,
  TRADING_DESK_SLOW_DOWN_MESSAGE,
  TRADEZERO_ORDER_TYPE_LABELS,
  TRADEZERO_ORDER_TYPES,
  TRADEZERO_STANDARD_TIFS,
  TRADEZERO_TIF_LABELS,
  TRADEZERO_TRADER_ACTIONS,
  UNRESOLVED_POLL_INTERVAL_MS,
  applyUnresolvedLookupResult,
  canCancelOrderStatus,
  canPlaceNewOrder,
  classifyPlaceOrderResponse,
  classifyReplaceOrderResponse,
  clearUnresolvedOrderAfterConfirm,
  createUnresolvedOrderState,
  defaultTradeZeroTimeInForce,
  formatOrderReviewSentence,
  formatReplaceOrderReviewSentence,
  formatUnresolvedOrderBannerMessage,
  generateClientOrderId,
  hasConnectionBindingChanged,
  isOrderTypeTifValid,
  openOrderToTicketDraft,
  parseIntegerInput,
  parsePositiveNumberInput,
  pickDefaultTradeZeroRoute,
  positionToTicketFill,
  reconcileCancelAllConfirmation,
  reconcileCancelOrderConfirmation,
  reconcileOrderReview,
  resolveSessionTimeInForce,
  shouldAutoCheckUnresolvedOrder,
  syncUnresolvedOrderWithServer,
  tradeZeroMarketSession,
  traderActionToFields,
  validateTradeZeroOrder,
  type CancelAllConfirmation,
  type CancelOrderConfirmation,
  type OrderReviewSnapshot,
  type OrderTicketDraft,
  type PositionTicketFill,
  type TradeZeroMarketSession,
  type TradeZeroOrderType,
  type TradeZeroRouteInfo,
  type TradeZeroTimeInForce,
  type TradeZeroTraderAction,
  type TradeZeroUnconfirmedOrder,
  type UnresolvedOrderState,
} from "@/lib/tradeZeroOrders";
import { roundUpToLocateShares, type LiftedLocateNotice } from "@/lib/tradingDeskLocates";
import {
  LOCATE_FILL_HIGHLIGHT_MS,
  LOCATE_FILL_NOTICE_MS,
  canSubscribeDeskGainers,
  resolveGainerClickFill,
  resolveLocateAcceptedTicketFill,
} from "@/lib/tradingDeskSpeed";
import DeskGainersPanel from "./DeskGainersPanel";
import LocatesPanel, { type LocateAcceptedEvent, type LocatesFillEvent } from "./LocatesPanel";
import styles from "./TradingDesk.module.css";

const READ_EVERY_MS = 10_000;

type Loaded = {
  desk: DeskView;
  /** Browser clock minus server clock when it was read. */
  skew: number;
  /** True only for the chat's owner (the server decides); everyone else is on their own account. */
  owner: boolean;
  /** True only when the server says this member may read the gainers room. */
  canReadGainers: boolean;
  tradezero?: DeskTradeZeroMeta;
  unconfirmedOrder?: TradeZeroUnconfirmedOrder | null;
};
type State = { kind: "loading" } | { kind: "missing" } | { kind: "error" } | ({ kind: "ready" } & Loaded);

function useDesk(): { state: State; refresh: () => void } {
  const [state, setState] = useState<State>({ kind: "loading" });
  const readRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // #612: only the newest read may update the screen, so a slow older poll can't undo an account
    // switch or a disconnect that a newer read already shows.
    let latest = 0;
    const read = async () => {
      clearTimeout(timer);
      const mine = ++latest;
      try {
        const response = await fetch("/api/chat/trading-desk", { cache: "no-store", signal: controller.signal });
        if (mine !== latest) return;
        if (response.status === 404) return setState({ kind: "missing" });
        // 429 (the server's flood guard): skip this read quietly and keep what is on screen; the
        // next one is scheduled below as usual.
        if (response.status !== 429 && !response.ok) throw new Error(String(response.status));
        if (response.status !== 429) {
        const body = (await response.json()) as {
          desk: DeskView;
          serverNow: string;
          owner?: boolean;
          canReadGainers?: boolean;
          tradezero?: DeskTradeZeroMeta;
          unconfirmedOrder?: TradeZeroUnconfirmedOrder | null;
        };
        if (mine !== latest) return;
        const server = Date.parse(body.serverNow);
        const normalizedDesk: DeskView = {
          ...body.desk,
          doneOrders: Array.isArray(body.desk.doneOrders) ? body.desk.doneOrders : [],
        };
        setState({
          kind: "ready",
          desk: normalizedDesk,
          skew: Number.isFinite(server) ? Date.now() - server : 0,
          owner: body.owner === true,
          canReadGainers: body.canReadGainers === true,
          tradezero: body.tradezero,
          unconfirmedOrder: body.unconfirmedOrder ?? null,
        });
        }
      } catch {
        if (controller.signal.aborted || mine !== latest) return;
        // Keep what is on screen (it turns amber as it ages); show the error only before a first read.
        setState((current) => (current.kind === "ready" ? current : { kind: "error" }));
      }
      if (mine === latest && !controller.signal.aborted && document.visibilityState === "visible") {
        clearTimeout(timer);
        timer = setTimeout(read, READ_EVERY_MS);
      }
    };
    readRef.current = read;
    const shown = () => {
      if (document.visibilityState === "visible") void read();
      else clearTimeout(timer);
    };
    void read();
    document.addEventListener("visibilitychange", shown);
    return () => {
      readRef.current = null;
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, []);
  const refresh = useCallback(() => {
    if (readRef.current) void readRef.current();
  }, []);
  return { state, refresh };
}

/** The time now, once a second, for "Updated 3s ago". */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const Missing = () => <span className={styles.muted} data-desk-missing>—</span>;

/** A dollar amount; "—" when TradeZero didn't send it (#469). */
function Money({ value, sign, className }: { value: number | null; sign?: boolean; className?: string }) {
  if (value === null) return <span className={className}><Missing /></span>;
  return (
    <span className={[styles.num, sign ? styles[tone(value)] : "", className ?? ""].join(" ")} data-tone={sign ? tone(value) : undefined}>
      {formatMoney(value, { sign })}
    </span>
  );
}

function Percent({ value }: { value: number }) {
  return (
    <span className={`${styles.num} ${styles[tone(value)]}`} data-tone={tone(value)}>
      {formatPercent(value)}
    </span>
  );
}

/** Who placed it. The server decides: "Bot"/"Rob" on the owner's desk; "You" (an order this app
 * placed for them) or nothing (a dash) on anyone else's. */
function By({ who }: { who: DeskBy | null }) {
  if (!who) return <span className={styles.muted}>—</span>;
  return (
    <span className={styles.by} data-by={who.toLowerCase()}>
      {who}
    </span>
  );
}

function Side({ side }: { side: string | null }) {
  if (!side) return <Missing />;
  return (
    <span className={styles.side} data-side={side.toLowerCase()}>
      {side}
    </span>
  );
}

function AccountStrip({ desk }: { desk: DeskView }) {
  const { account } = desk;
  const { gross, long, short } = account.exposure;
  const showExposure = !desk.readAt || (desk.readAt.positions !== null && !desk.positions.some((p) => p.missingPnl));
  const longShare = gross > 0 ? Math.round((long / (long + short || 1)) * 100) : 50;
  return (
    <section className={styles.strip} aria-label="Account" data-desk-section="account">
      <div className={styles.hero}>
        <span className={styles.label}>Day P&amp;L</span>
        <Money value={account.dayPnl} sign className={styles.heroNumber} />
        <span className={styles.split}>
          <span>
            Realized <Money value={account.dayRealized} sign />
          </span>
          <span>
            Unrealized <Money value={account.dayUnrealized} sign />
          </span>
        </span>
      </div>
      <div className={styles.tile}>
        <span className={styles.label}>Open P&amp;L</span>
        <Money value={account.openPnl} sign className={styles.tileNumber} />
        {desk.readAt?.positions !== null && <span className={styles.note}>{desk.positions.length} positions</span>}
      </div>
      <div className={styles.tile}>
        <span className={styles.label}>Equity</span>
        <Money value={account.equity} className={styles.tileNumber} />
      </div>
      <div className={styles.tile}>
        <span className={styles.label}>Buying power</span>
        <Money value={account.buyingPower} className={styles.tileNumber} />
      </div>
      <div className={styles.tile}>
        <span className={styles.label}>Exposure</span>
        <Money value={showExposure ? gross : account.reportedExposure ?? null} className={styles.tileNumber} />
        {showExposure && (
          <>
            <span className={styles.bar} aria-hidden="true">
              <span className={styles.barLong} style={{ width: `${longShare}%` }} />
            </span>
            <span className={styles.note}>
              <span>
                <i className={styles.keyLong} aria-hidden="true" />
                Long <span className={styles.num}>{formatMoney(long, { cents: false })}</span>
              </span>
              <span>
                <i className={styles.keyShort} aria-hidden="true" />
                Short <span className={styles.num}>{formatMoney(short, { cents: false })}</span>
              </span>
            </span>
          </>
        )}
      </div>
    </section>
  );
}

function UnavailablePositions() {
  return (
    <section className={styles.panel} data-desk-section="positions" data-desk-unavailable="positions">
      <h3 className={styles.heading}>Open positions</h3>
      <p className={styles.staleNote} role="status">
        TradeZero isn&apos;t answering. Your positions can&apos;t be shown right now. Check them in TradeZero.
      </p>
    </section>
  );
}

function PositionsTable({
  desk,
  now,
  canTrade,
  selectedPositionId,
  onSelectPosition,
}: {
  desk: DeskView;
  now: Date;
  canTrade: boolean;
  selectedPositionId: string | null;
  onSelectPosition: (position: DeskPosition) => void;
}) {
  if (desk.readAt?.positions === null) return <UnavailablePositions />;
  const { totals } = desk;
  const missingPnl = desk.positions.some((p) => p.missingPnl);
  return (
    <section className={styles.panel} aria-labelledby="desk-positions" data-desk-section="positions">
      <h3 className={styles.heading} id="desk-positions">
        Open positions <span className={styles.count}>{desk.positions.length}</span>
      </h3>
      <div className={styles.frame} tabIndex={0} aria-label="Open positions, scrolls">
        <table className={styles.table}>
          <thead>
            <tr>
              <th className={styles.symbol} scope="col">Symbol</th>
              <th scope="col">Side</th>
              <th className={styles.right} scope="col">Shares</th>
              <th className={styles.right} scope="col">Avg</th>
              <th className={styles.right} scope="col">Last</th>
              <th className={styles.right} scope="col">Open P&amp;L</th>
              <th className={styles.right} scope="col">Open %</th>
              <th className={styles.right} scope="col">Day P&amp;L</th>
              <th className={styles.right} scope="col">Exposure</th>
              <th className={styles.right} scope="col">Opened</th>
              <th scope="col">By</th>
            </tr>
          </thead>
          <tbody>
            {desk.positions.map((p: DeskPosition) => {
              const isSelected = canTrade && selectedPositionId === p.id;
              return (
                <tr
                  key={p.id}
                  className={canTrade ? styles.positionRow : undefined}
                  data-desk-position={p.symbol}
                  data-selectable={canTrade || undefined}
                  data-selected={isSelected || undefined}
                  tabIndex={canTrade ? 0 : undefined}
                  aria-selected={canTrade ? isSelected : undefined}
                  onClick={canTrade ? () => onSelectPosition(p) : undefined}
                  onKeyDown={
                    canTrade
                      ? (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onSelectPosition(p);
                          }
                        }
                      : undefined
                  }
                >
                  <th className={styles.symbol} scope="row">{p.symbol}</th>
                  <td><Side side={p.side} /></td>
                  <td className={`${styles.right} ${styles.num}`}>{formatShares(p.shares)}</td>
                  <td className={`${styles.right} ${styles.num}`}>{formatPrice(p.avgPrice)}</td>
                  <td className={`${styles.right} ${styles.num}`}>{p.missingPnl ? <Missing /> : formatPrice(p.last)}</td>
                  <td className={styles.right}><Money value={p.missingPnl ? null : p.openPnl} sign /></td>
                  <td className={styles.right}>{p.missingPnl ? <Missing /> : <Percent value={p.openPnlPct} />}</td>
                  <td className={styles.right}><Money value={p.dayPnl} sign /></td>
                  <td className={styles.right}><Money value={p.missingPnl ? null : p.exposure} /></td>
                  <td className={`${styles.right} ${styles.num} ${styles.muted}`}>{deskClock(p.openedAt, now)}</td>
                  <td><By who={p.openedBy} /></td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr data-desk-totals>
              <th className={styles.symbol} scope="row">Total</th>
              <td className={styles.muted} colSpan={4}>{totals.count} positions</td>
              <td className={styles.right}><Money value={missingPnl ? null : totals.openPnl} sign /></td>
              <td className={styles.right}>{missingPnl ? <Missing /> : <Percent value={totals.openPnlPct} />}</td>
              <td className={styles.right}><Money value={totals.dayPnl} sign /></td>
              <td className={styles.right}><Money value={missingPnl ? null : totals.exposure} /></td>
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

type OrderTicketFeedback = {
  kind: "ok" | "rejected" | "error";
  headline: string;
  detail?: string;
};

type TicketFillEvent =
  | { kind: "position"; seq: number; fill: PositionTicketFill }
  | { kind: "edit"; seq: number; draft: OrderTicketDraft }
  | { kind: "locate"; seq: number; acceptKey: string; symbol: string }
  | { kind: "gainer"; seq: number; symbol: string };

function OrderTicket({
  env,
  typeLabel,
  accountId,
  generation,
  canLocate = false,
  serverUnconfirmedOrder,
  editingOrderId,
  ticketFill,
  handledLocateKeysRef,
  sectionRef,
  onNeedLocate,
  onTicketFillConsumed,
  onClearSelectedPosition,
  onStopEditing,
  onOrderPlaced,
}: {
  /** What TradeZero says the account is ("unknown" when it didn't say). */
  env: "paper" | "live" | "unknown";
  /** The same thing in words for the badge: "Paper", "Real money" or "Type not confirmed". */
  typeLabel: string;
  accountId: string;
  generation: string;
  canLocate?: boolean;
  serverUnconfirmedOrder: TradeZeroUnconfirmedOrder | null;
  editingOrderId: string | null;
  ticketFill: TicketFillEvent | null;
  handledLocateKeysRef: RefObject<ReadonlySet<string>>;
  sectionRef: RefObject<HTMLElement | null>;
  onNeedLocate?: (symbol: string, shares: string) => void;
  onTicketFillConsumed: (seq: number) => void;
  onClearSelectedPosition: () => void;
  onStopEditing: () => void;
  onOrderPlaced: () => void;
}) {
  const [routes, setRoutes] = useState<TradeZeroRouteInfo[]>([]);
  const [routesLoading, setRoutesLoading] = useState(true);
  const [routesError, setRoutesError] = useState<string | null>(null);
  const [routesReloadTick, setRoutesReloadTick] = useState(0);

  const [action, setAction] = useState<TradeZeroTraderAction>("Buy");
  const [symbol, setSymbol] = useState("");
  const [shares, setShares] = useState("100");
  const [orderType, setOrderType] = useState<TradeZeroOrderType>("Limit");
  const [limitPrice, setLimitPrice] = useState("");
  const [stopPrice, setStopPrice] = useState("");
  const [timeInForce, setTimeInForce] = useState<TradeZeroTimeInForce>(() =>
    defaultTradeZeroTimeInForce(new Date(), "Limit", null),
  );
  const [tifManuallyPicked, setTifManuallyPicked] = useState(false);
  const [route, setRoute] = useState(env === "paper" ? "PAPER" : "");
  const [routeManuallyPicked, setRouteManuallyPicked] = useState(false);
  const [editingSeenExecuted, setEditingSeenExecuted] = useState<number>(0);

  const [reviewSnapshot, setReviewSnapshot] = useState<OrderReviewSnapshot | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checkingUnresolved, setCheckingUnresolved] = useState(false);
  const [clearingUnresolved, setClearingUnresolved] = useState(false);
  const [unresolvedOrder, setUnresolvedOrder] = useState<UnresolvedOrderState | null>(() =>
    syncUnresolvedOrderWithServer(null, serverUnconfirmedOrder, { accountId, generation }, Date.now()),
  );
  const [confirmClearUnresolved, setConfirmClearUnresolved] = useState(false);
  const [feedback, setFeedback] = useState<OrderTicketFeedback | null>(null);
  const [locateFillNotice, setLocateFillNotice] = useState<string | null>(null);
  const [locateFillNoticeSeq, setLocateFillNoticeSeq] = useState(0);
  const [locateHighlightSeq, setLocateHighlightSeq] = useState(0);
  const [locateHighlighted, setLocateHighlighted] = useState(false);

  const submittingRef = useRef(false);
  const checkingUnresolvedRef = useRef(false);
  const clearingUnresolvedRef = useRef(false);
  const lastFillSeqRef = useRef<number>(0);
  const unresolvedRef = useRef<UnresolvedOrderState | null>(null);
  unresolvedRef.current = unresolvedOrder;

  const isEditing = editingOrderId !== null;
  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
  const reviewSnapshotRef = useRef<OrderReviewSnapshot | null>(reviewSnapshot);
  reviewSnapshotRef.current = reviewSnapshot;
  const submittingStateRef = useRef(submitting);
  submittingStateRef.current = submitting;
  const isEditingRef = useRef(isEditing);
  isEditingRef.current = isEditing;

  // Apply external ticket fills lifted from TradingDesk (position tap, open-order edit, locate accept, or gainers click).
  useEffect(() => {
    if (!ticketFill || ticketFill.seq === lastFillSeqRef.current) return;
    lastFillSeqRef.current = ticketFill.seq;
    onTicketFillConsumed(ticketFill.seq);

    if (ticketFill.kind === "locate") {
      const decision = resolveLocateAcceptedTicketFill({
        input: { acceptKey: ticketFill.acceptKey, symbol: ticketFill.symbol },
        current: { symbol: symbolRef.current },
        busy: {
          hasReviewOpen: reviewSnapshotRef.current !== null,
          submitting: submittingRef.current || submittingStateRef.current,
          editing: isEditingRef.current,
        },
        handledKeys: handledLocateKeysRef.current,
      });
      handledLocateKeysRef.current = decision.handledKeys;
      if (!decision.applied) return;

      onClearSelectedPosition();
      setValidationError(null);
      setFeedback(null);
      setEditingSeenExecuted(0);
      setAction(decision.next.action);
      setSymbol(decision.next.symbol);
      setShares(decision.next.shares);
      setOrderType(decision.next.orderType);
      setLimitPrice(decision.next.limitPrice);
      setStopPrice(decision.next.stopPrice);
      setLocateFillNotice(decision.notice);
      if (decision.notice) {
        setLocateFillNoticeSeq((n) => n + 1);
      }
      setLocateHighlightSeq((n) => n + 1);
      return;
    }

    if (ticketFill.kind === "gainer") {
      const decision = resolveGainerClickFill(ticketFill.symbol, {
        hasReviewOpen: reviewSnapshotRef.current !== null,
        submitting: submittingRef.current || submittingStateRef.current,
        editing: isEditingRef.current,
      });
      if (!decision || !decision.fillTicket) return;

      setSymbol(decision.symbol);
      setValidationError(null);
      setLocateFillNotice(null);
      return;
    }

    setReviewSnapshot(null);
    setValidationError(null);
    setFeedback(null);
    setLocateFillNotice(null);

    if (ticketFill.kind === "position") {
      setEditingSeenExecuted(0);
      setAction(ticketFill.fill.action);
      setSymbol(ticketFill.fill.symbol);
      setShares(ticketFill.fill.shares);
      return;
    }

    const { draft } = ticketFill;
    setEditingSeenExecuted(draft.seenExecuted);
    setAction(draft.action);
    setSymbol(draft.symbol);
    setShares(draft.shares);
    setOrderType(draft.orderType);
    setLimitPrice(draft.limitPrice);
    setStopPrice(draft.stopPrice);
    setTimeInForce(draft.timeInForce);
    if (draft.route) {
      setRoute(draft.route);
      setRouteManuallyPicked(true);
    }
  }, [ticketFill, handledLocateKeysRef, onTicketFillConsumed, onClearSelectedPosition]);

  // Auto-hide the replaced-symbol locate notice after a few seconds.
  useEffect(() => {
    if (!locateFillNotice) return;
    const timer = setTimeout(() => {
      setLocateFillNotice(null);
    }, LOCATE_FILL_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [locateFillNotice, locateFillNoticeSeq]);

  // Brief visual highlight on the ticket after a locate fill (never moves keyboard focus).
  useEffect(() => {
    if (locateHighlightSeq === 0) return;
    setLocateHighlighted(true);
    const timer = setTimeout(() => {
      setLocateHighlighted(false);
    }, LOCATE_FILL_HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [locateHighlightSeq]);

  // Clear transient locate notice/highlight if the connected account or generation changes.
  useEffect(() => {
    setLocateFillNotice(null);
    setLocateHighlighted(false);
  }, [accountId, generation]);

  useEffect(() => {
    if (!editingOrderId) {
      setEditingSeenExecuted(0);
    }
  }, [editingOrderId]);

  // Keep client unresolved state in sync with the server's authoritative `unconfirmedOrder` field.
  useEffect(() => {
    setUnresolvedOrder((prev) => {
      const next = syncUnresolvedOrderWithServer(prev, serverUnconfirmedOrder, { accountId, generation }, Date.now());
      if (prev && prev.seenOnServer && !next) {
        setReviewSnapshot(null);
        setConfirmClearUnresolved(false);
      }
      return next;
    });
  }, [serverUnconfirmedOrder, accountId, generation]);

  // Close an open order Review step if the desk's account or generation changes underneath it.
  useEffect(() => {
    setReviewSnapshot((prev) => {
      const reconciled = reconcileOrderReview(prev, { accountId, generation });
      if (reconciled.notice) {
        setValidationError(reconciled.notice);
        setConfirmClearUnresolved(false);
      }
      return reconciled.review;
    });
  }, [accountId, generation]);

  useEffect(() => {
    const controller = new AbortController();
    setRoutesLoading(true);
    setRoutesError(null);
    setRouteManuallyPicked(false);

    fetch("/api/trading-desk/tradezero/routes", { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as
          | { ok?: boolean; routes?: TradeZeroRouteInfo[]; message?: string }
          | null;
        if (!res.ok || !body?.ok) {
          throw new Error(body?.message || "Couldn't load account routes.");
        }
        const loaded = Array.isArray(body.routes) ? body.routes : [];
        setRoutes(loaded);
        setRoute((prev) => {
          if (loaded.some((r) => r.routeName === prev)) return prev;
          return pickDefaultTradeZeroRoute(loaded, env === "paper" ? "paper" : "live", "Limit");
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setRoutesError(err instanceof Error ? err.message : "Couldn't load account routes.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setRoutesLoading(false);
      });

    return () => controller.abort();
  }, [accountId, generation, env, routesReloadTick]);

  const chosenRoute = useMemo(
    () => routes.find((r) => r.routeName === route) ?? null,
    [routes, route],
  );

  // If user didn't pick a route manually and switches order type to one the current route lacks,
  // switch to the default route that supports the chosen order type.
  useEffect(() => {
    if (routes.length === 0 || routeManuallyPicked) return;
    if (chosenRoute && chosenRoute.orderTypes.includes(orderType)) {
      return;
    }
    const nextRoute = pickDefaultTradeZeroRoute(routes, env === "paper" ? "paper" : "live", orderType);
    if (nextRoute && nextRoute !== route) {
      setRoute(nextRoute);
    }
  }, [routes, chosenRoute, orderType, env, route, routeManuallyPicked]);

  const [marketSession, setMarketSession] = useState<TradeZeroMarketSession>(() =>
    tradeZeroMarketSession(new Date()),
  );

  // Re-evaluate the Eastern trading session once a minute (and on tab visibility) so the Day/Day+
  // default updates if the desk stays open across 09:30 or 16:00 Eastern.
  useEffect(() => {
    const checkSession = () => {
      const next = tradeZeroMarketSession(new Date());
      setMarketSession((prev) => (prev === next ? prev : next));
    };
    const timer = setInterval(checkSession, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") checkSession();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const hasReviewOpen = reviewSnapshot !== null;

  // Apply Day/Day+ default TIF when orderType, route, or session changes (unless the user picked
  // a TIF by hand, is editing an open order, or has a review open), and fall back if a previously
  // chosen TIF is invalid for the new orderType/route combination.
  useEffect(() => {
    if (!tifManuallyPicked && !isEditing && !hasReviewOpen) {
      const nextTif = resolveSessionTimeInForce({
        now: new Date(),
        currentTif: timeInForce,
        orderType,
        route: chosenRoute,
        tifManuallyPicked,
        isEditing,
        hasReviewOpen,
      });
      if (nextTif !== timeInForce) {
        setTimeInForce(nextTif);
      }
      return;
    }

    if (!hasReviewOpen && !isOrderTypeTifValid(orderType, timeInForce, chosenRoute)) {
      const nextTif = resolveSessionTimeInForce({
        now: new Date(),
        currentTif: timeInForce,
        orderType,
        route: chosenRoute,
        tifManuallyPicked: false,
        isEditing: false,
        hasReviewOpen: false,
      });
      if (nextTif !== timeInForce) {
        setTimeInForce(nextTif);
      }
    }
  }, [chosenRoute, orderType, timeInForce, tifManuallyPicked, isEditing, hasReviewOpen, marketSession]);

  const visibleTifs = useMemo(() => {
    const extras = TRADEZERO_EXTRA_TIFS.filter((tif) => chosenRoute?.timesInForce.includes(tif));
    return [...TRADEZERO_STANDARD_TIFS, ...extras];
  }, [chosenRoute]);

  const needsLimit = orderType === "Limit" || orderType === "StopLimit";
  const needsStop = orderType === "Stop" || orderType === "StopLimit";

  const isTypeSupported = (t: TradeZeroOrderType) =>
    !chosenRoute || chosenRoute.orderTypes.includes(t);

  const isTifSupported = (tif: TradeZeroTimeInForce) =>
    !chosenRoute || chosenRoute.timesInForce.includes(tif);

  const checkUnresolvedOrder = useCallback(
    async (target: UnresolvedOrderState, auto = false) => {
      if (checkingUnresolvedRef.current) return;
      checkingUnresolvedRef.current = true;
      setCheckingUnresolved(true);
      try {
        const query = new URLSearchParams({
          accountId,
          generation,
          orderAccountId: target.orderAccountId ?? target.accountId,
        });
        const res = await fetch(
          `/api/trading-desk/tradezero/order/${encodeURIComponent(target.clientOrderId)}?${query.toString()}`,
          { cache: "no-store" },
        );
        const body = (await res.json().catch(() => null)) as {
          ok?: boolean;
          found?: boolean;
          clientOrderId?: string;
          outcome?: { kind: "ok" | "rejected" | "pending"; headline: string } | "unresolved";
          error?: string;
          message?: string;
        } | null;

        const current = unresolvedRef.current;
        if (!current || current.clientOrderId !== target.clientOrderId) return;
        // The automatic check skips a tick the server's flood guard refused; a click shows its line.
        if (auto && res.status === 429) return;

        if (res.ok && body?.ok && body.outcome && typeof body.outcome === "object") {
          const next = applyUnresolvedLookupResult(
            current,
            {
              kind: "found",
              clientOrderId: body.clientOrderId || target.clientOrderId,
              outcome: body.outcome,
            },
            Date.now(),
          );
          setUnresolvedOrder(next.unresolved);
          setReviewSnapshot(null);
          setConfirmClearUnresolved(false);
          if (isEditing) onStopEditing();
          if (next.feedback) setFeedback(next.feedback);
          onOrderPlaced();
          return;
        }

        if (res.status === 404) {
          const next = applyUnresolvedLookupResult(current, { kind: "not_found" }, Date.now());
          setUnresolvedOrder(next.unresolved);
          return;
        }

        const next = applyUnresolvedLookupResult(
          current,
          { kind: "error", message: body?.message || "Still couldn't check order status." },
          Date.now(),
        );
        setUnresolvedOrder(next.unresolved);
        if (res.status === 409 || body?.error === "reconnect_required") {
          onOrderPlaced();
        }
      } catch {
        const current = unresolvedRef.current;
        if (!current || current.clientOrderId !== target.clientOrderId) return;
        const next = applyUnresolvedLookupResult(
          current,
          { kind: "error", message: "Still couldn't check order status." },
          Date.now(),
        );
        setUnresolvedOrder(next.unresolved);
      } finally {
        checkingUnresolvedRef.current = false;
        setCheckingUnresolved(false);
      }
    },
    [accountId, generation, isEditing, onOrderPlaced, onStopEditing],
  );

  const handleClearUnresolvedOrder = useCallback(
    async (target: UnresolvedOrderState) => {
      if (clearingUnresolvedRef.current) return;
      clearingUnresolvedRef.current = true;
      setClearingUnresolved(true);
      try {
        const res = await fetch(
          `/api/trading-desk/tradezero/order/${encodeURIComponent(target.clientOrderId)}/clear`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ accountId, generation, orderAccountId: target.orderAccountId ?? target.accountId }),
          },
        );
        const body = (await res.json().catch(() => null)) as {
          ok?: boolean;
          error?: string;
          message?: string;
        } | null;

        if ((res.ok && body?.ok) || (res.status === 409 && body?.error === "not_unconfirmed")) {
          setUnresolvedOrder((prev) => clearUnresolvedOrderAfterConfirm(true, prev));
          setReviewSnapshot(null);
          setConfirmClearUnresolved(false);
          if (isEditing) onStopEditing();
          onOrderPlaced();
          return;
        }

        setUnresolvedOrder((prev) =>
          prev && prev.clientOrderId === target.clientOrderId
            ? { ...prev, checkError: body?.message || "Couldn't clear that order right now." }
            : prev,
        );
        if (res.status === 409 || res.status === 401) {
          onOrderPlaced();
        }
      } catch {
        setUnresolvedOrder((prev) =>
          prev && prev.clientOrderId === target.clientOrderId
            ? { ...prev, checkError: "Couldn't clear that order right now." }
            : prev,
        );
      } finally {
        clearingUnresolvedRef.current = false;
        setClearingUnresolved(false);
      }
    },
    [accountId, generation, isEditing, onOrderPlaced, onStopEditing],
  );

  // Auto-check an unresolved order every 5 s for up to 2 minutes.
  const unresolvedId = unresolvedOrder?.clientOrderId ?? null;
  const unresolvedStartedAt = unresolvedOrder?.startedAtMs ?? 0;
  useEffect(() => {
    if (!unresolvedId) return;
    const timer = setInterval(() => {
      const current = unresolvedRef.current;
      if (!current || current.clientOrderId !== unresolvedId) {
        clearInterval(timer);
        return;
      }
      const nowMs = Date.now();
      if (!shouldAutoCheckUnresolvedOrder(current, nowMs)) {
        setUnresolvedOrder((prev) =>
          prev && prev.clientOrderId === unresolvedId ? { ...prev, autoPollingExpired: true } : prev,
        );
        clearInterval(timer);
        return;
      }
      void checkUnresolvedOrder(current, true);
    }, UNRESOLVED_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [unresolvedId, unresolvedStartedAt, checkUnresolvedOrder]);

  useEffect(() => {
    if (!confirmClearUnresolved) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirmClearUnresolved(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmClearUnresolved]);

  const placeAllowed = canPlaceNewOrder({ submitting, unresolved: unresolvedOrder });

  const handleReviewSubmit = (e: FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    setFeedback(null);

    if (!placeAllowed) return;

    if (routes.length === 0 && !route) {
      setValidationError("Wait for routes to load before placing an order.");
      return;
    }

    const { side, openClose } = traderActionToFields(action);
    const parsedQty = parseIntegerInput(shares);
    const parsedLimit = needsLimit ? parsePositiveNumberInput(limitPrice) : undefined;
    const parsedStop = needsStop ? parsePositiveNumberInput(stopPrice) : undefined;

    const candidate = {
      securityType: "Stock" as const,
      symbol,
      side,
      openClose,
      orderType,
      orderQuantity: parsedQty,
      timeInForce,
      ...(needsLimit ? { limitPrice: parsedLimit } : {}),
      ...(needsStop ? { stopPrice: parsedStop } : {}),
      clientOrderId: generateClientOrderId(),
      route,
    };

    const result = validateTradeZeroOrder(candidate, { routeInfo: chosenRoute });
    if (!result.ok) {
      setValidationError(result.message);
      return;
    }

    setReviewSnapshot({
      order: result.order,
      accountId,
      generation,
      env,
      ...(editingOrderId
        ? { replaceOrderId: editingOrderId, replaceSeenExecuted: editingSeenExecuted }
        : {}),
    });
  };

  const handlePlaceOrder = async () => {
    if (!reviewSnapshot || submittingRef.current || !placeAllowed) return;
    if (hasConnectionBindingChanged(reviewSnapshot, { accountId, generation })) {
      setReviewSnapshot(null);
      setValidationError(ACCOUNT_CHANGED_CONFIRMATION_MESSAGE);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setValidationError(null);
    setFeedback(null);

    const replaceOrderId = reviewSnapshot.replaceOrderId;

    if (replaceOrderId) {
      try {
        const res = await fetch(
          `/api/trading-desk/tradezero/order/${encodeURIComponent(replaceOrderId)}/replace`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              accountId: reviewSnapshot.accountId,
              generation: reviewSnapshot.generation,
              order: reviewSnapshot.order,
              seenExecuted: reviewSnapshot.replaceSeenExecuted ?? 0,
            }),
          },
        );
        const body = await res.json().catch(() => null);
        const classified = classifyReplaceOrderResponse({
          httpStatus: res.status,
          body,
          reviewedClientOrderId: reviewSnapshot.order.clientOrderId,
          oldOrderId: replaceOrderId,
        });

        if (classified.kind === "replaced") {
          setReviewSnapshot(null);
          onStopEditing();
          setFeedback(classified.feedback);
          onOrderPlaced();
          return;
        }

        if (
          classified.kind === "cancel_failed" ||
          classified.kind === "old_order_finished" ||
          classified.kind === "cancel_unconfirmed" ||
          classified.kind === "cancel_unknown"
        ) {
          setReviewSnapshot(null);
          if (classified.exitEditing) {
            onStopEditing();
          }
          setFeedback({
            kind: "error",
            headline: classified.message,
          });
          onOrderPlaced();
          return;
        }

        if (classified.kind === "cancelled_not_replaced") {
          setReviewSnapshot(null);
          onStopEditing();
          setFeedback({
            kind: "rejected",
            headline: classified.message,
          });
          onOrderPlaced();
          return;
        }

        if (classified.kind === "not_sent") {
          if (classified.clearReview) {
            setReviewSnapshot(null);
          }
          if (classified.unconfirmedOrder) {
            setUnresolvedOrder((prev) =>
              syncUnresolvedOrderWithServer(prev, classified.unconfirmedOrder ?? null, { accountId, generation }, Date.now()),
            );
            setConfirmClearUnresolved(false);
          } else {
            setFeedback({
              kind: "error",
              headline: classified.message,
            });
          }
          onOrderPlaced();
          return;
        }

        setUnresolvedOrder(
          createUnresolvedOrderState({
            clientOrderId: classified.clientOrderId,
            accountId: reviewSnapshot.accountId,
            generation: reviewSnapshot.generation,
            nowMs: Date.now(),
            bannerMessage: classified.kind === "unknown" ? classified.message : classified.bannerMessage,
          }),
        );
        setConfirmClearUnresolved(false);
        onOrderPlaced();
      } catch {
        const classified = classifyReplaceOrderResponse({
          networkError: true,
          reviewedClientOrderId: reviewSnapshot.order.clientOrderId,
          oldOrderId: replaceOrderId,
        });
        if (classified.kind === "unknown" || classified.kind === "cancelled_unconfirmed") {
          setUnresolvedOrder(
            createUnresolvedOrderState({
              clientOrderId: classified.clientOrderId,
              accountId: reviewSnapshot.accountId,
              generation: reviewSnapshot.generation,
              nowMs: Date.now(),
              bannerMessage: classified.kind === "unknown" ? classified.message : classified.bannerMessage,
            }),
          );
          setConfirmClearUnresolved(false);
        }
        onOrderPlaced();
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    try {
      const res = await fetch("/api/trading-desk/tradezero/order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accountId: reviewSnapshot.accountId,
          generation: reviewSnapshot.generation,
          order: reviewSnapshot.order,
        }),
      });
      const body = await res.json().catch(() => null);
      const classified = classifyPlaceOrderResponse({
        httpStatus: res.status,
        body,
        reviewedClientOrderId: reviewSnapshot.order.clientOrderId,
      });

      if (classified.kind === "confirmed") {
        setReviewSnapshot(null);
        setFeedback(classified.feedback);
        onOrderPlaced();
        return;
      }

      if (classified.kind === "not_sent") {
        if (classified.clearReview) {
          setReviewSnapshot(null);
        }
        if (classified.unconfirmedOrder) {
          setUnresolvedOrder((prev) =>
            syncUnresolvedOrderWithServer(prev, classified.unconfirmedOrder ?? null, { accountId, generation }, Date.now()),
          );
          setConfirmClearUnresolved(false);
        } else {
          setFeedback({
            kind: "error",
            headline: classified.message,
          });
        }
        if (classified.refreshDesk) {
          onOrderPlaced();
        }
        return;
      }

      // Ambiguous / unresolved: keep the reviewed order and its clientOrderId (do NOT clear review
      // or generate a new id), activate the unresolved banner, and refresh desk so server's
      // `unconfirmedOrder` takes over.
      setUnresolvedOrder(
        createUnresolvedOrderState({
          clientOrderId: classified.clientOrderId,
          accountId: reviewSnapshot.accountId,
          generation: reviewSnapshot.generation,
          nowMs: Date.now(),
        }),
      );
      setConfirmClearUnresolved(false);
      onOrderPlaced();
    } catch {
      const classified = classifyPlaceOrderResponse({
        networkError: true,
        reviewedClientOrderId: reviewSnapshot.order.clientOrderId,
      });
      if (classified.kind === "unresolved") {
        setUnresolvedOrder(
          createUnresolvedOrderState({
            clientOrderId: classified.clientOrderId,
            accountId: reviewSnapshot.accountId,
            generation: reviewSnapshot.generation,
            nowMs: Date.now(),
          }),
        );
        setConfirmClearUnresolved(false);
        onOrderPlaced();
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <section ref={sectionRef} className={styles.panel} aria-labelledby="desk-ticket" data-desk-section="ticket">
      <div className={styles.panelHead}>
        <h3 className={styles.heading} id="desk-ticket">
          Order ticket
        </h3>
        <div className={styles.ticketBadges}>
          <span className={styles.accountType} data-desk-account-type={env === "paper" ? "paper" : "live"} data-ticket-env={env}>
            {typeLabel}
          </span>
          <span className={`${styles.num} ${styles.muted}`}>{accountId}</span>
        </div>
      </div>

      <div
        className={styles.ticketCard}
        data-ticket-editing={isEditing || undefined}
        data-ticket-locate-filled={locateHighlighted ? "true" : undefined}
      >
        {isEditing && (
          <div className={styles.editingBar} data-ticket-editing-bar>
            <span>
              Editing order <span className={styles.num}>{editingOrderId}</span>
            </span>
            <button
              type="button"
              className={styles.stopEditingLink}
              disabled={submitting}
              onClick={() => {
                setReviewSnapshot(null);
                setValidationError(null);
                onStopEditing();
              }}
              data-ticket-stop-editing
            >
              Stop editing
            </button>
          </div>
        )}
        {reviewSnapshot ? (
          <div className={styles.reviewBox} data-ticket-review>
            <p className={styles.reviewLabel}>
              {reviewSnapshot.replaceOrderId ? "Review change" : "Review order"}
            </p>
            <p className={styles.reviewSentence} data-ticket-review-sentence>
              {reviewSnapshot.replaceOrderId
                ? formatReplaceOrderReviewSentence(
                    reviewSnapshot.replaceOrderId,
                    reviewSnapshot.order,
                    reviewSnapshot.env,
                    reviewSnapshot.accountId,
                  )
                : formatOrderReviewSentence(reviewSnapshot.order, reviewSnapshot.env, reviewSnapshot.accountId)}
            </p>
            <div className={styles.reviewActions}>
              <button
                type="button"
                className={styles.placeBtn}
                disabled={!placeAllowed}
                onClick={() => void handlePlaceOrder()}
                data-ticket-place
              >
                {reviewSnapshot.replaceOrderId
                  ? submitting
                    ? "Updating order…"
                    : "Update order"
                  : submitting
                    ? "Placing order…"
                    : "Place order"}
              </button>
              <button
                type="button"
                className={styles.backBtn}
                disabled={submitting || unresolvedOrder !== null}
                onClick={() => setReviewSnapshot(null)}
                data-ticket-back
              >
                Back
              </button>
            </div>
          </div>
        ) : (
          <form className={styles.ticketForm} onSubmit={handleReviewSubmit} noValidate>
            <div className={styles.ticketTopRow}>
              <div className={styles.fieldGroup}>
                <span className={styles.fieldLabel}>Action</span>
                <div className={styles.actionGroup} role="group" aria-label="Order action">
                  {TRADEZERO_TRADER_ACTIONS.map((item) => (
                    <button
                      key={item}
                      type="button"
                      className={styles.actionBtn}
                      disabled={isEditing}
                      data-action={item.toLowerCase()}
                      data-active={action === item || undefined}
                      aria-pressed={action === item}
                      onClick={() => {
                        setAction(item);
                        setValidationError(null);
                      }}
                    >
                      {item}
                    </button>
                  ))}
                </div>
              </div>

              <label className={styles.fieldGroup}>
                <span className={styles.fieldLabel}>Symbol</span>
                <input
                  type="text"
                  className={`${styles.input} ${styles.inputSymbol}`}
                  value={symbol}
                  disabled={isEditing}
                  maxLength={12}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="AAPL"
                  onChange={(e) => {
                    setSymbol(e.target.value.toUpperCase());
                    setValidationError(null);
                    setLocateFillNotice(null);
                  }}
                  data-ticket-symbol
                />
              </label>

              <label className={styles.fieldGroup}>
                <span className={styles.fieldLabel}>Shares</span>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  className={`${styles.input} ${styles.num}`}
                  value={shares}
                  placeholder="100"
                  onChange={(e) => {
                    setShares(e.target.value);
                    setValidationError(null);
                  }}
                  data-ticket-shares
                />
              </label>

              <label className={styles.fieldGroup}>
                <span className={styles.fieldLabel}>Route</span>
                <select
                  className={styles.select}
                  value={route}
                  disabled={routesLoading && routes.length === 0}
                  onChange={(e) => {
                    setRoute(e.target.value);
                    setRouteManuallyPicked(true);
                    setValidationError(null);
                  }}
                  data-ticket-route
                >
                  {routes.length === 0 ? (
                    <option value={route}>{routesLoading ? "Loading routes…" : route || "No routes"}</option>
                  ) : (
                    <>
                      {route && !routes.some((r) => r.routeName === route) && (
                        <option value={route}>{route}</option>
                      )}
                      {routes.map((r) => (
                        <option key={r.routeName} value={r.routeName}>
                          {r.routeName}
                        </option>
                      ))}
                    </>
                  )}
                </select>
              </label>
            </div>

            <div className={styles.ticketMidRow}>
              <div className={styles.fieldGroup}>
                <span className={styles.fieldLabel}>Order type</span>
                <div className={styles.choiceRow} role="group" aria-label="Order type">
                  {TRADEZERO_ORDER_TYPES.map((t) => {
                    const supported = isTypeSupported(t);
                    return (
                      <button
                        key={t}
                        type="button"
                        className={styles.choiceBtn}
                        disabled={!supported}
                        data-active={orderType === t || undefined}
                        data-unsupported={!supported || undefined}
                        aria-pressed={orderType === t}
                        title={supported ? undefined : "Not on this route"}
                        onClick={() => {
                          setOrderType(t);
                          setValidationError(null);
                        }}
                      >
                        <span>{TRADEZERO_ORDER_TYPE_LABELS[t]}</span>
                        {!supported && <span className={styles.notOnRoute}>not on this route</span>}
                      </button>
                    );
                  })}
                </div>
              </div>

              {(needsLimit || needsStop) && (
                <div className={styles.priceInputs}>
                  {needsStop && (
                    <label className={styles.fieldGroup}>
                      <span className={styles.fieldLabel}>Stop price ($)</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        className={`${styles.input} ${styles.num}`}
                        value={stopPrice}
                        placeholder="0.00"
                        onChange={(e) => {
                          setStopPrice(e.target.value);
                          setValidationError(null);
                        }}
                        data-ticket-stop
                      />
                    </label>
                  )}
                  {needsLimit && (
                    <label className={styles.fieldGroup}>
                      <span className={styles.fieldLabel}>Limit price ($)</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        className={`${styles.input} ${styles.num}`}
                        value={limitPrice}
                        placeholder="0.00"
                        onChange={(e) => {
                          setLimitPrice(e.target.value);
                          setValidationError(null);
                        }}
                        data-ticket-limit
                      />
                    </label>
                  )}
                </div>
              )}
            </div>

            <div className={styles.ticketBottomRow}>
              <div className={styles.fieldGroup}>
                <span className={styles.fieldLabel}>Time in force</span>
                <div className={styles.choiceRow} role="group" aria-label="Time in force">
                  {visibleTifs.map((tif) => {
                    const supported = isTifSupported(tif);
                    return (
                      <button
                        key={tif}
                        type="button"
                        className={styles.choiceBtn}
                        disabled={!supported}
                        data-active={timeInForce === tif || undefined}
                        data-unsupported={!supported || undefined}
                        aria-pressed={timeInForce === tif}
                        title={supported ? undefined : "Not on this route"}
                        onClick={() => {
                          setTimeInForce(tif);
                          setTifManuallyPicked(true);
                          setValidationError(null);
                        }}
                      >
                        <span>{TRADEZERO_TIF_LABELS[tif]}</span>
                        {!supported && <span className={styles.notOnRoute}>not on this route</span>}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className={styles.ticketSubmitWrap}>
                <button
                  type="submit"
                  className={styles.reviewBtn}
                  disabled={!placeAllowed}
                  data-ticket-review-btn
                >
                  {isEditing ? "Review change" : "Review order"}
                </button>
              </div>
            </div>
          </form>
        )}

        {canLocate && env === "live" && action === "Short" && onNeedLocate && (
          <div className={styles.locateTicketLinkRow}>
            <button
              type="button"
              className={styles.locateTicketLink}
              onClick={() => onNeedLocate(symbol, shares)}
              data-ticket-locate-link
            >
              Need a locate?
            </button>
          </div>
        )}

        {routesError && (
          <div className={styles.ticketAlert} role="alert">
            <span>{routesError}</span>
            <button
              type="button"
              className={styles.inlineBtn}
              onClick={() => setRoutesReloadTick((n) => n + 1)}
            >
              Retry routes
            </button>
          </div>
        )}

        {validationError && (
          <p className={styles.ticketAlert} role="alert" data-ticket-error>
            {validationError}
          </p>
        )}

        {unresolvedOrder && (
          <div
            className={styles.ticketFeedback}
            data-feedback-kind="uncertain"
            role="status"
            data-ticket-unresolved
          >
            <div className={styles.unresolvedBody}>
              <p className={styles.unresolvedCopy}>
                {unresolvedOrder.bannerMessage || formatUnresolvedOrderBannerMessage(unresolvedOrder.clientOrderId)}
              </p>
              {unresolvedOrder.checkError && (
                <p className={styles.muted}>{unresolvedOrder.checkError}</p>
              )}
              <div className={styles.unresolvedActions}>
                <button
                  type="button"
                  className={styles.inlineBtn}
                  disabled={checkingUnresolved}
                  onClick={() => void checkUnresolvedOrder(unresolvedOrder)}
                  data-ticket-check-again
                >
                  {checkingUnresolved ? "Checking…" : "Check again"}
                </button>
                {confirmClearUnresolved ? (
                  <span
                    className={styles.confirmInline}
                    role="alertdialog"
                    aria-label="Confirm clearing unresolved order banner"
                  >
                    <span className={styles.confirmPrompt}>
                      Re-enable Place order after checking TradeZero?
                    </span>
                    <button
                      type="button"
                      className={styles.inlineBtn}
                      disabled={clearingUnresolved}
                      onClick={() => void handleClearUnresolvedOrder(unresolvedOrder)}
                      data-ticket-clear-confirm
                    >
                      {clearingUnresolved ? "Clearing…" : "Confirm clear"}
                    </button>
                    <button
                      type="button"
                      className={styles.inlineBtn}
                      disabled={clearingUnresolved}
                      onClick={() => setConfirmClearUnresolved(false)}
                    >
                      Keep
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className={styles.clearUnresolvedLink}
                    onClick={() => setConfirmClearUnresolved(true)}
                    data-ticket-clear-unresolved
                  >
                    I&apos;ve checked TradeZero — clear this
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {feedback && !unresolvedOrder && (
          <div
            className={styles.ticketFeedback}
            data-feedback-kind={feedback.kind}
            role={feedback.kind === "rejected" || feedback.kind === "error" ? "alert" : "status"}
            data-ticket-feedback
          >
            <div className={styles.ticketFeedbackText}>
              <strong>{feedback.headline}</strong>
              {feedback.detail && <span className={styles.muted}>{feedback.detail}</span>}
            </div>
          </div>
        )}
      </div>
      {locateFillNotice && (
        <p className={styles.ticketLocateNotice} role="status" data-ticket-locate-notice>
          {locateFillNotice}
        </p>
      )}
    </section>
  );
}

function OrdersTable({
  desk,
  now,
  canTrade,
  accountId,
  generation,
  editingOrderId,
  onEditOrder,
  onOrderCancelled,
  onRefresh,
}: {
  desk: DeskView;
  now: Date;
  canTrade: boolean;
  accountId: string | null;
  generation: string | null;
  editingOrderId: string | null;
  onEditOrder: (order: DeskOrder) => void;
  onOrderCancelled: (orderId: string) => void;
  onRefresh: () => void;
}) {
  const [confirmCancelOrder, setConfirmCancelOrder] = useState<CancelOrderConfirmation | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [confirmCancelAll, setConfirmCancelAll] = useState<CancelAllConfirmation | null>(null);
  const [cancelingAll, setCancelingAll] = useState(false);
  const [cancelNotice, setCancelNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Close open Cancel / Cancel-all confirmations if the desk's account or generation changes.
  useEffect(() => {
    setConfirmCancelAll((prev) => {
      const reconciled = reconcileCancelAllConfirmation(prev, { accountId, generation });
      if (reconciled.notice) {
        setCancelNotice({ kind: "error", text: reconciled.notice });
      }
      return reconciled.confirmation;
    });
    setConfirmCancelOrder((prev) => {
      const reconciled = reconcileCancelOrderConfirmation(prev, { accountId, generation });
      if (reconciled.notice) {
        setCancelNotice({ kind: "error", text: reconciled.notice });
      }
      return reconciled.confirmation;
    });
  }, [accountId, generation]);

  useEffect(() => {
    if (!confirmCancelOrder && !confirmCancelAll) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setConfirmCancelOrder(null);
        setConfirmCancelAll(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmCancelOrder, confirmCancelAll]);

  const handleCancelOne = async (target: CancelOrderConfirmation) => {
    if (cancelingId) return;
    if (hasConnectionBindingChanged(target, { accountId, generation })) {
      setConfirmCancelOrder(null);
      setCancelNotice({ kind: "error", text: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE });
      return;
    }
    setCancelingId(target.orderId);
    setCancelNotice(null);
    try {
      const query = new URLSearchParams({
        accountId: target.accountId,
        generation: target.generation,
      });
      const res = await fetch(
        `/api/trading-desk/tradezero/order/${encodeURIComponent(target.orderId)}?${query.toString()}`,
        {
          method: "DELETE",
        },
      );
      const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      setConfirmCancelOrder(null);
      if (!res.ok || !body?.ok) {
        setCancelNotice({ kind: "error", text: body?.message || "Couldn't cancel that order." });
        if (res.status === 409) onRefresh();
        return;
      }
      setCancelNotice({ kind: "ok", text: `Cancel submitted for order ${target.orderId}.` });
      onOrderCancelled(target.orderId);
      onRefresh();
    } catch {
      setCancelNotice({ kind: "error", text: "Couldn't cancel that order right now." });
    } finally {
      setCancelingId(null);
    }
  };

  const handleCancelAll = async (target: CancelAllConfirmation) => {
    if (cancelingAll) return;
    if (hasConnectionBindingChanged(target, { accountId, generation })) {
      setConfirmCancelAll(null);
      setCancelNotice({ kind: "error", text: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE });
      return;
    }
    setCancelingAll(true);
    setCancelNotice(null);
    try {
      const res = await fetch("/api/trading-desk/tradezero/orders/cancel-all", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accountId: target.accountId,
          generation: target.generation,
          count: target.count,
        }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      setConfirmCancelAll(null);
      if (!res.ok || !body?.ok) {
        setCancelNotice({ kind: "error", text: body?.message || "Couldn't cancel open orders." });
        if (res.status === 409) onRefresh();
        return;
      }
      setCancelNotice({ kind: "ok", text: body.message || "Cancel request submitted." });
      onRefresh();
    } catch {
      setCancelNotice({ kind: "error", text: "Couldn't cancel open orders right now." });
    } finally {
      setCancelingAll(false);
    }
  };

  const confirmOne = (activeConfirm: CancelOrderConfirmation, label: string, prompt: string) => (
    <span className={styles.confirmInline} role="group" aria-label={`Cancel ${label} order`}>
      <span className={styles.confirmPrompt}>{prompt}</span>
      <button
        type="button"
        className={styles.cancelConfirmBtn}
        disabled={cancelingId === activeConfirm.orderId}
        onClick={() => void handleCancelOne(activeConfirm)}
        data-desk-cancel-confirm={activeConfirm.orderId}
      >
        {cancelingId === activeConfirm.orderId ? "…" : "Confirm"}
      </button>
      <button
        type="button"
        className={styles.inlineBtn}
        disabled={cancelingId === activeConfirm.orderId}
        onClick={() => setConfirmCancelOrder(null)}
      >
        Keep
      </button>
    </span>
  );
  const unread = desk.readAt?.orders === null;
  const openCount = unread ? null : desk.orders.length;

  return (
    <section className={styles.panel} aria-labelledby="desk-orders" data-desk-section="orders" data-desk-unavailable={unread ? "orders" : undefined}>
      <div className={styles.panelHead}>
        <h3 className={styles.heading} id="desk-orders">
          Open orders {openCount !== null && <span className={styles.count}>{openCount}</span>}
        </h3>
        {canTrade && (Boolean(openCount) || confirmCancelAll !== null) && (
          <div className={styles.cancelAllWrap}>
            {confirmCancelAll ? (
              <div className={styles.confirmInline} role="group" aria-label="Confirm cancel all">
                <span className={styles.confirmPrompt}>
                  {unread ? "Cancel all open orders? The current count is unavailable." :
                    `Cancel all ${confirmCancelAll.count} open ${confirmCancelAll.count === 1 ? "order" : "orders"}?`}
                </span>
                <button
                  type="button"
                  className={styles.cancelConfirmBtn}
                  disabled={cancelingAll}
                  onClick={() => void handleCancelAll(confirmCancelAll)}
                  data-desk-cancel-all-confirm
                >
                  {cancelingAll ? "Canceling…" : "Confirm"}
                </button>
                <button
                  type="button"
                  className={styles.inlineBtn}
                  disabled={cancelingAll}
                  onClick={() => setConfirmCancelAll(null)}
                >
                  Keep
                </button>
              </div>
            ) : (
              <button
                type="button"
                className={styles.cancelAllBtn}
                disabled={cancelingAll || !accountId || !generation}
                onClick={() => {
                  if (!accountId || !generation || !openCount) return;
                  setConfirmCancelOrder(null);
                  setConfirmCancelAll({ accountId, generation, count: openCount });
                }}
                data-desk-cancel-all
              >
                Cancel all
              </button>
            )}
          </div>
        )}
      </div>
      {cancelNotice && (
        <p
          className={cancelNotice.kind === "error" ? styles.ticketAlert : styles.cancelOkNote}
          role={cancelNotice.kind === "error" ? "alert" : "status"}
        >
          {cancelNotice.text}
        </p>
      )}
      {unread ? (
        <>
          {canTrade && confirmCancelOrder && confirmOne(confirmCancelOrder, confirmCancelOrder.orderId, `Cancel order ${confirmCancelOrder.orderId}?`)}
          <p className={styles.staleNote} role="status">
            TradeZero isn&apos;t answering. Your orders can&apos;t be shown right now. Check them in TradeZero.
          </p>
        </>
      ) : (
      <div className={styles.frame} tabIndex={0} aria-label="Open orders, scrolls">
        <table className={styles.table}>
          <thead>
            <tr>
              <th className={styles.symbol} scope="col">Symbol</th>
              <th scope="col">Side</th>
              <th scope="col">Type</th>
              <th scope="col">TIF</th>
              <th className={styles.right} scope="col">Qty</th>
              <th className={styles.right} scope="col">Filled / left</th>
              <th className={styles.right} scope="col">Price</th>
              <th scope="col">Route</th>
              <th scope="col">Status</th>
              <th className={styles.right} scope="col">Placed</th>
              <th scope="col">By</th>
              {canTrade && <th className={styles.right} scope="col">Action</th>}
            </tr>
          </thead>
          <tbody>
            {desk.orders.map((o: DeskOrder) => {
              const cancellable = canCancelOrderStatus(o.status);
              const activeConfirm = confirmCancelOrder && confirmCancelOrder.orderId === o.id ? confirmCancelOrder : null;
              const isCanceling = cancelingId === o.id;
              return (
                <tr key={o.id} data-desk-order={o.type ?? "unknown"}>
                  <th className={styles.symbol} scope="row">{o.symbol}</th>
                  <td><Side side={o.side} /></td>
                  <td>{o.type ?? <Missing />}</td>
                  <td className={styles.num}>{o.tif ?? <Missing />}</td>
                  <td className={`${styles.right} ${styles.num}`}>{formatShares(o.qty)}</td>
                  <td className={`${styles.right} ${styles.num}`}>
                    <span className={o.filled > 0 ? undefined : styles.muted}>{formatShares(o.filled)}</span>
                    <span className={styles.muted}> / </span>
                    {formatShares(o.remaining)}
                  </td>
                  <td className={`${styles.right} ${styles.num} ${styles.price}`} data-desk-price>{o.price}</td>
                  <td className={`${styles.num} ${styles.muted}`}>{o.route}</td>
                  <td>
                    <span
                      className={styles.status}
                      data-status={
                        o.status === "Partially filled"
                          ? "partial"
                          : o.status === "Pending cancel"
                            ? "pending"
                            : o.status.toLowerCase()
                      }
                    >
                      {o.status}
                    </span>
                  </td>
                  <td className={`${styles.right} ${styles.num} ${styles.muted}`}>{deskClock(o.placedAt, now)}</td>
                  <td><By who={o.placedBy} /></td>
                  {canTrade && (
                    <td className={styles.right}>
                      {!cancellable ? (
                        <span className={styles.muted}>
                          {o.status === "Pending cancel" ? "Canceling…" : "—"}
                        </span>
                      ) : activeConfirm ? (
                        confirmOne(activeConfirm, o.symbol, "Cancel this order?")
                      ) : (
                        <span className={styles.rowActions}>
                          <button
                            type="button"
                            className={styles.editRowBtn}
                            disabled={cancelingAll || isCanceling || !accountId || !generation}
                            data-active={editingOrderId === o.id || undefined}
                            onClick={() => {
                              setConfirmCancelAll(null);
                              setConfirmCancelOrder(null);
                              onEditOrder(o);
                            }}
                            data-desk-edit-order={o.id}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className={styles.cancelRowBtn}
                            disabled={cancelingAll || isCanceling || !accountId || !generation}
                            onClick={() => {
                              if (!accountId || !generation) return;
                              setConfirmCancelAll(null);
                              setConfirmCancelOrder({ orderId: o.id, accountId, generation });
                            }}
                            data-desk-cancel-order={o.id}
                          >
                            Cancel
                          </button>
                        </span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      )}
    </section>
  );
}

function doneStatusAttr(status: DeskDoneOrder["status"]): string {
  switch (status) {
    case "Filled":
      return "filled";
    case "Cancelled (partly filled)":
      return "cancelled-partial";
    case "Cancelled":
      return "cancelled";
    case "Rejected":
      return "rejected";
    case "Expired":
      return "expired";
    case "Done":
      return "done";
  }
}

function DoneOrdersTable({ desk }: { desk: DeskView }) {
  if (desk.readAt?.orders === null) return null;
  const doneOrders = Array.isArray(desk.doneOrders) ? desk.doneOrders : [];
  return (
    <section className={styles.panel} aria-labelledby="desk-done-orders" data-desk-section="done-orders">
      <h3 className={styles.heading} id="desk-done-orders">
        Today&apos;s orders <span className={styles.count}>{doneOrders.length}</span>
      </h3>
      <div className={styles.frame} tabIndex={0} aria-label="Today's orders, scrolls">
        {doneOrders.length === 0 ? (
          <p className={styles.emptyState} data-desk-done-empty>
            No finished orders yet today.
          </p>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th className={styles.symbol} scope="col">Symbol</th>
                <th scope="col">Side</th>
                <th className={styles.right} scope="col">Shares</th>
                <th className={styles.right} scope="col">Filled</th>
                <th className={styles.right} scope="col">Avg price</th>
                <th scope="col">Type</th>
                <th scope="col">TIF</th>
                <th scope="col">Route</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {doneOrders.map((o: DeskDoneOrder, i: number) => (
                <tr key={`${o.id}-${i}`} data-desk-done-order={o.symbol}>
                  <td className={`${styles.num} ${styles.muted}`}>
                    {o.at ? <time dateTime={o.at}>{deskOrderTime(o.at)}</time> : <Missing />}
                  </td>
                  <th className={styles.symbol} scope="row">{o.symbol}</th>
                  <td><Side side={o.side} /></td>
                  <td className={`${styles.right} ${styles.num}`}>
                    {o.qty > 0 ? formatShares(o.qty) : <Missing />}
                  </td>
                  <td className={`${styles.right} ${styles.num}`}>
                    <span className={o.filled > 0 ? undefined : styles.muted}>{formatShares(o.filled)}</span>
                  </td>
                  <td className={`${styles.right} ${styles.num} ${styles.price}`}>
                    {o.avgPrice !== null ? formatPrice(o.avgPrice) : <Missing />}
                  </td>
                  <td>{o.type ?? <Missing />}</td>
                  <td className={styles.num}>{o.tif ?? <Missing />}</td>
                  <td className={`${styles.num} ${styles.muted}`}>
                    {o.route && o.route !== "—" ? o.route : <Missing />}
                  </td>
                  <td>
                    <span className={styles.status} data-done-status={doneStatusAttr(o.status)}>
                      {o.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

const KIND_LABEL = { fill: "Fill", cancel: "Cancel", placed: "Order", "stop-moved": "Stop" } as const;

function ActivityFeed({ desk, now }: { desk: DeskView; now: Date }) {
  return (
    <section className={`${styles.panel} ${styles.activity}`} aria-labelledby="desk-activity" data-desk-section="activity">
      <h3 className={styles.heading} id="desk-activity">
        Today&rsquo;s activity <span className={styles.count}>{desk.activity.length}</span>
      </h3>
      <ol className={styles.feed}>
        {desk.activity.map((line, i) => (
          <li key={`${line.at}-${i}`} data-desk-activity={line.kind}>
            <time className={`${styles.num} ${styles.muted}`} dateTime={line.at}>
              {deskClock(line.at, now)}
            </time>
            <span className={styles.kind} data-kind={line.kind}>
              {KIND_LABEL[line.kind]}
            </span>
            <span className={styles.line}>{line.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function TradeZeroConnectionBar({ tradezero, accountType, owner, onRefresh }: { tradezero?: DeskTradeZeroMeta; accountType: "Paper" | "Live" | null; owner: boolean; onRefresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!tradezero || !tradezero.configured) return null;

  const handlePickAccount = async (accountId: string) => {
    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch("/api/trading-desk/tradezero/account", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accountId }),
      });
      if (res.status === 429) {
        setActionError(TRADING_DESK_SLOW_DOWN_MESSAGE);
        return;
      }
      if (!res.ok) throw new Error("account_switch_failed");
      onRefresh();
    } catch {
      setActionError("Couldn't switch accounts right now.");
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch("/api/trading-desk/tradezero/disconnect", { method: "POST" });
      if (!res.ok) throw new Error("disconnect_failed");
      onRefresh();
    } catch {
      setActionError("Couldn't disconnect right now.");
    } finally {
      setBusy(false);
    }
  };

  if (tradezero.status === "disconnected") {
    return (
      <section className={styles.tzCard} aria-label="Connect TradeZero" data-desk-tz-status="disconnected">
        <div className={styles.tzRow}>
          <div className={styles.tzCopy}>
            <strong className={styles.tzTitle}>Connect your TradeZero account</strong>
            <span className={styles.tzHint}>Sign in with your own TradeZero account, paper or real money. Orders you place here go to that account, and the desk shows which one it is.</span>
          </div>
          <div className={styles.tzControls}>
            <a
              className={styles.tzConnectBtn}
              href="/api/trading-desk/tradezero/connect?env=paper"
              data-desk-tz-connect
            >
              Connect TradeZero
            </a>
          </div>
        </div>
      </section>
    );
  }

  // 12-08: the badge shows what TradeZero says the account is. The Paper/Live sign-in button does not
  // decide it: a paper sign-in can still open a real-money account.
  const typeLabel = deskAccountTypeLabel(accountType);
  const typeAttr = accountType === "Paper" ? "paper" : "live";

  if (tradezero.status === "reconnect") {
    return (
      <section className={`${styles.tzCard} ${styles.tzReconnect}`} aria-label="Reconnect TradeZero" data-desk-tz-status="reconnect">
        <div className={styles.tzRow}>
          <div className={styles.tzCopy}>
            <div className={styles.tzBadgeRow}>
              <strong className={styles.tzTitle}>TradeZero session expired</strong>
            </div>
            <span className={styles.tzHint} data-desk-tz-reconnect-note>
              {owner
                ? "Sign in again to resume viewing and trading on your TradeZero account. You can also remove this app\u2019s access on TradeZero\u2019s side."
                : "Your TradeZero connection needs to be renewed. Nothing here is live until you reconnect."}
            </span>
          </div>
          <div className={styles.tzControls}>
            <a
              className={styles.tzConnectBtn}
              href={`/api/trading-desk/tradezero/connect?env=${tradezero.env ?? "paper"}`}
              data-desk-tz-reconnect
            >
              Reconnect TradeZero
            </a>
            <button
              type="button"
              className={styles.tzDisconnectBtn}
              disabled={busy}
              onClick={handleDisconnect}
              data-desk-tz-disconnect
            >
              Disconnect
            </button>
          </div>
        </div>
        {actionError && <p className={styles.tzError} role="alert">{actionError}</p>}
      </section>
    );
  }

  return (
    <section className={styles.tzCard} aria-label="TradeZero connection" data-desk-tz-status="connected">
      <div className={styles.tzRow}>
        <div className={styles.tzCopy}>
          <div className={styles.tzBadgeRow}>
            <span className={styles.accountType} data-desk-account-type={typeAttr} data-desk-tz-type={accountType ?? "unknown"}>
              {typeLabel}
            </span>
            {tradezero.accounts.length > 1 ? (
              <label className={styles.tzPickerLabel}>
                <span className={styles.muted}>Account</span>
                <select
                  className={styles.tzSelect}
                  value={tradezero.accountId ?? ""}
                  disabled={busy}
                  onChange={(e) => void handlePickAccount(e.target.value)}
                  data-desk-tz-account-picker
                >
                  {tradezero.accounts.map((acc) => (
                    <option key={acc.accountId} value={acc.accountId}>
                      {acc.accountId} ({deskAccountTypeLabel(acc.accountId === tradezero.accountId ? accountType : acc.accountType)})
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              tradezero.accountId && (
                <span className={`${styles.num} ${styles.muted}`} data-desk-tz-account>
                  Account {tradezero.accountId}
                </span>
              )
            )}
          </div>
          <span className={styles.tzHint}>
            Disconnecting removes your saved sign-in here. You can also remove this app&rsquo;s access on TradeZero&rsquo;s side.
          </span>
        </div>
        <div className={styles.tzControls}>
          <button
            type="button"
            className={styles.tzDisconnectBtn}
            disabled={busy}
            onClick={handleDisconnect}
            data-desk-tz-disconnect
          >
            Disconnect
          </button>
        </div>
      </div>
      {actionError && <p className={styles.tzError} role="alert">{actionError}</p>}
    </section>
  );
}

export default function TradingDesk({ compact = false }: { compact?: boolean }) {
  const { state, refresh } = useDesk();
  const nowMs = useNow();
  const [selectedPositionId, setSelectedPositionId] = useState<string | null>(null);
  const [selectedGainerSymbol, setSelectedGainerSymbol] = useState<string | null>(null);
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [ticketFill, setTicketFill] = useState<TicketFillEvent | null>(null);
  const [locateFill, setLocateFill] = useState<LocatesFillEvent | null>(null);
  const [locateNoticesByAccount, setLocateNoticesByAccount] = useState<Record<string, LiftedLocateNotice>>({});
  const fillSeqRef = useRef(0);
  const locateFillSeqRef = useRef(0);
  const handledLocateKeysRef = useRef<ReadonlySet<string>>(new Set<string>());
  const ticketSectionRef = useRef<HTMLElement | null>(null);
  const locatesSectionRef = useRef<HTMLElement | null>(null);

  const readyTradezero = state.kind === "ready" ? state.tradezero : undefined;
  const activeAccountId = readyTradezero?.accountId ?? null;
  const activeGeneration = readyTradezero?.generation ?? null;
  const activeAccountIdRef = useRef<string | null>(null);
  const activeGenerationRef = useRef<string | null>(null);
  activeAccountIdRef.current = activeAccountId;
  activeGenerationRef.current = activeGeneration;

  useEffect(() => {
    setSelectedPositionId(null);
    setSelectedGainerSymbol(null);
    setEditingOrderId(null);
    setTicketFill(null);
    setLocateFill(null);
  }, [activeAccountId, activeGeneration]);

  const scrollTicketIntoView = useCallback((alwaysIfOffscreen = false) => {
    const el = ticketSectionRef.current;
    if (!el || typeof el.scrollIntoView !== "function") return;
    const isPhone =
      (typeof window !== "undefined" && window.matchMedia?.("(max-width: 720px)").matches) ||
      (el.parentElement ? el.parentElement.clientWidth <= 560 : false);
    if (isPhone) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (alwaysIfOffscreen) {
      const rect = el.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > (window.innerHeight || 0)) {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  }, []);

  const handleSelectPosition = useCallback(
    (position: DeskPosition) => {
      setSelectedPositionId(position.id);
      setEditingOrderId(null);
      setTicketFill({
        kind: "position",
        seq: ++fillSeqRef.current,
        fill: positionToTicketFill(position),
      });
      scrollTicketIntoView(false);
    },
    [scrollTicketIntoView],
  );

  const handleEditOrder = useCallback(
    (order: DeskOrder) => {
      const draft = openOrderToTicketDraft(order);
      setSelectedPositionId(null);
      setEditingOrderId(draft.editingOrderId);
      setTicketFill({
        kind: "edit",
        seq: ++fillSeqRef.current,
        draft,
      });
      scrollTicketIntoView(true);
    },
    [scrollTicketIntoView],
  );

  const handleStopEditing = useCallback(() => {
    setEditingOrderId(null);
  }, []);

  const handleOrderCancelled = useCallback((orderId: string) => {
    setEditingOrderId((prev) => (prev === orderId ? null : prev));
  }, []);

  const handleTicketFillConsumed = useCallback((seq: number) => {
    setTicketFill((prev) => (prev && prev.seq === seq ? null : prev));
  }, []);

  const handleClearSelectedPosition = useCallback(() => {
    setSelectedPositionId(null);
  }, []);

  const handleLocateFillConsumed = useCallback((seq: number) => {
    setLocateFill((prev) => (prev && prev.seq === seq ? null : prev));
  }, []);

  const handleLocateAccepted = useCallback((event: LocateAcceptedEvent) => {
    if (
      event.accountId !== activeAccountIdRef.current ||
      event.generation !== activeGenerationRef.current
    ) {
      return;
    }
    setTicketFill({
      kind: "locate",
      seq: ++fillSeqRef.current,
      acceptKey: event.acceptKey,
      symbol: event.symbol,
    });
  }, []);

  const handleSelectGainer = useCallback((rawSymbol: string) => {
    const sym = rawSymbol.trim().toUpperCase();
    if (!sym) return;
    setSelectedGainerSymbol(sym);
    setLocateFill({
      symbol: sym,
      seq: ++locateFillSeqRef.current,
    });
    setTicketFill({
      kind: "gainer",
      seq: ++fillSeqRef.current,
      symbol: sym,
    });
  }, []);

  const handleLocateNotice = useCallback((notice: LiftedLocateNotice) => {
    setLocateNoticesByAccount((prev) => ({
      ...prev,
      [notice.accountId]: notice,
    }));
  }, []);

  const dismissLocateNotice = useCallback((noticeAccountId: string) => {
    setLocateNoticesByAccount((prev) => {
      if (!(noticeAccountId in prev)) return prev;
      const next = { ...prev };
      delete next[noticeAccountId];
      return next;
    });
  }, []);

  const handleNeedLocate = useCallback((ticketSymbol: string, ticketShares: string) => {
    setLocateFill({
      symbol: ticketSymbol.trim().toUpperCase(),
      shares: roundUpToLocateShares(ticketShares),
      seq: ++locateFillSeqRef.current,
    });
    const el = locatesSectionRef.current;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  if (state.kind !== "ready")
    return (
      <div className={styles.scroll} data-trading-desk data-desk-state={state.kind}>
        <p className={styles.message} role="status">
          {state.kind === "loading" ? "Loading the desk…" : state.kind === "missing" ? "This page isn't available." : "The desk couldn't be read. It will try again."}
        </p>
      </div>
    );
  const { desk, skew, owner, canReadGainers, tradezero, unconfirmedOrder } = state;
  // Ages come from the server's clock, so a browser clock that is off doesn't make the data look stale.
  const freshness = (at: string) => deskFreshness(nowMs - skew - Date.parse(at), desk.source, desk.staleAfterMs);
  const fresh = desk.updatedAt ? freshness(desk.updatedAt) : null;
  // Group equal ages, but name the sections when a partial read leaves a mix of ages.
  const ages = new Map<string, string[]>();
  const splitAges = splitDeskAges(desk.readAt);
  if (splitAges && desk.readAt) {
    for (const [key, at] of Object.entries(desk.readAt)) {
      if (!at) continue;
      const label = freshness(at).label;
      ages.set(label, [...(ages.get(label) ?? []), key === "pnl" ? "P&L" : key]);
    }
  }
  const now = new Date(nowMs - skew);
  const tzConnected =
    tradezero?.status === "connected" &&
    Boolean(tradezero.accountId) &&
    Boolean(tradezero.generation) &&
    tradezero.source === "tradezero";
  // The label is what TradeZero itself says this account is (never the sign-in that was used).
  // Orders go to whichever account is connected, paper or real money (Rob 12-08).
  const tzAccountType = tzConnected && !desk.sample ? desk.accountType : null;
  const canTrade = tzConnected;
  const canLocate = Boolean(canTrade && tradezero?.canLocate && tradezero.accountId && tradezero.generation);
  // The list only fills the ticket, so it shows only where the ticket does.
  const showDeskGainers = canSubscribeDeskGainers({
    canTrade: Boolean(canTrade && tradezero?.accountId && tradezero.generation),
    canReadGainers,
  });
  // Anyone but the owner with no live connection (never connected, or it needs renewing) gets an
  // empty desk: the Connect or Reconnect bar and nothing else. The server sends them no positions,
  // orders, activity or figures either (app/api/chat/trading-desk/route.ts).
  const emptyDesk = !owner && tradezero?.status !== "connected";
  const liftedLocateNotices = Object.values(locateNoticesByAccount).filter(
    (notice) => !activeAccountId || notice.accountId === activeAccountId,
  );
  if (emptyDesk)
    return (
      <div className={styles.scroll} data-trading-desk data-desk-state="ready" data-desk-empty data-compact={compact || undefined}>
        <div className={styles.desk}>
          <header className={styles.head}>
            <div className={styles.titleRow}>
              <h2 className={styles.title}>TradeZero</h2>
            </div>
          </header>
          <TradeZeroConnectionBar tradezero={tradezero} accountType={null} owner={false} onRefresh={refresh} />
          {!tradezero?.configured && (
            <p className={styles.footnote} data-desk-not-configured>
              Connecting a TradeZero account isn&rsquo;t available right now.
            </p>
          )}
          {unconfirmedOrder && (
            <div className={styles.ticketFeedback} data-feedback-kind="uncertain" role="status" data-ticket-unresolved>
              <p className={styles.unresolvedCopy}>{formatUnresolvedOrderBannerMessage(unconfirmedOrder.id)}</p>
            </div>
          )}
        </div>
      </div>
    );
  return (
    <div className={styles.scroll} data-trading-desk data-desk-state="ready" data-compact={compact || undefined}>
      <div className={styles.desk} data-desk-stale={fresh?.stale || undefined}>
        <header className={styles.head}>
          <div className={styles.titleRow}>
            <h2 className={styles.title}>TradeZero</h2>
            {desk.sample ? (
              <span className={styles.sample} data-desk-sample title="Made-up numbers and tickers: the home computer hasn't sent TradeZero's numbers yet">
                Sample data
              </span>
            ) : (
              desk.accountType && (
                <span className={styles.accountType} data-desk-account-type={desk.accountType.toLowerCase()} title={desk.accountType === "Live" ? "TradeZero says this is a real-money account" : "TradeZero says this is a paper account"}>
                  {desk.accountType === "Live" ? "Real money" : "Paper"}
                </span>
              )
            )}
          </div>
          <div className={styles.meta}>
            {owner && (
              <span
                className={styles.pill}
                data-desk-automation={desk.automation}
                title="Read only: the bot is run from the home computer"
              >
                <i className={styles.dot} aria-hidden="true" />
                Automated · {desk.automation === "running" ? "Running" : desk.automation === "paused" ? "Paused" : "Off"}
              </span>
            )}
            {fresh && !splitAges && (
              <span className={styles.updated} data-desk-updated role="status" aria-live="off">
                {fresh.stale && <i className={styles.warnMark} aria-hidden="true">!</i>}
                {fresh.label}
              </span>
            )}
            {owner && (
              <a
                className={styles.stripLink}
                href="/chat/desk-strip"
                target="_blank"
                rel="noopener noreferrer"
                data-desk-strip-link
              >
                Open desk strip
              </a>
            )}
          </div>
        </header>
        <TradeZeroConnectionBar tradezero={tradezero} accountType={tzAccountType} owner={owner} onRefresh={refresh} />
        {splitAges && Array.from(ages, ([label, sections]) => (
          <div key={label} className={styles.updated} style={{ whiteSpace: "normal" }} data-desk-updated>{sections.join(", ")} · {label}</div>
        ))}
        {fresh?.stale && (
          <p className={styles.staleNote} data-desk-stale-note>
            {splitAges
              ? `Some readings are over ${staleLimitLabel(desk.staleAfterMs)} old. What you see may be out of date.`
              : `No fresh numbers from the ${desk.source} for over ${staleLimitLabel(desk.staleAfterMs)}. What you see may be out of date.`}
          </p>
        )}
        {desk.feedErrors.length > 0 && (
          <p className={styles.staleNote} data-desk-feed-error role="status">
            Reading TradeZero: {desk.feedErrors.join(" · ")}
          </p>
        )}
        <AccountStrip desk={desk} />
        {canTrade && tradezero?.accountId && tradezero.generation ? (
          <OrderTicket
            env={tzAccountType === "Paper" ? "paper" : tzAccountType === "Live" ? "live" : "unknown"}
            typeLabel={deskAccountTypeLabel(tzAccountType)}
            accountId={tradezero.accountId}
            generation={tradezero.generation}
            canLocate={canLocate}
            serverUnconfirmedOrder={unconfirmedOrder ?? null}
            editingOrderId={editingOrderId}
            ticketFill={ticketFill}
            handledLocateKeysRef={handledLocateKeysRef}
            sectionRef={ticketSectionRef}
            onNeedLocate={handleNeedLocate}
            onTicketFillConsumed={handleTicketFillConsumed}
            onClearSelectedPosition={handleClearSelectedPosition}
            onStopEditing={handleStopEditing}
            onOrderPlaced={refresh}
          />
        ) : (
          unconfirmedOrder && (
            <div
              className={styles.ticketFeedback}
              data-feedback-kind="uncertain"
              role="status"
              data-ticket-unresolved
            >
              <p className={styles.unresolvedCopy}>
                {formatUnresolvedOrderBannerMessage(unconfirmedOrder.id)}
              </p>
            </div>
          )
        )}
        {liftedLocateNotices.map((notice) =>
          notice.kind === "not_confirmed" ? (
            <div
              key={notice.accountId}
              className={styles.ticketFeedback}
              data-feedback-kind="uncertain"
              role="alert"
              data-locates-not-confirmed
              data-locates-notice-account={notice.accountId}
            >
              <div className={styles.ticketFeedbackText}>
                <span>{notice.message}</span>
                {notice.reconnectHint && <span className={styles.muted}>{notice.reconnectHint}</span>}
              </div>
              <button
                type="button"
                className={styles.inlineBtn}
                onClick={() => dismissLocateNotice(notice.accountId)}
                data-locates-not-confirmed-dismiss
              >
                Dismiss
              </button>
            </div>
          ) : (
            <div
              key={notice.accountId}
              className={styles.ticketFeedback}
              data-feedback-kind="ok"
              role="status"
              data-locates-accepted
              data-locates-notice-account={notice.accountId}
            >
              <div className={styles.ticketFeedbackText}>
                <span>{notice.message}</span>
              </div>
              <button
                type="button"
                className={styles.inlineBtn}
                onClick={() => dismissLocateNotice(notice.accountId)}
                data-locates-accepted-dismiss
              >
                Dismiss
              </button>
            </div>
          ),
        )}
        <div className={styles.grid} data-desk-no-activity={owner ? undefined : ""}>
          <div className={styles.tables}>
            <PositionsTable
              desk={desk}
              now={now}
              canTrade={canTrade}
              selectedPositionId={selectedPositionId}
              onSelectPosition={handleSelectPosition}
            />
            <div className={styles.orderPanels}>
              <OrdersTable
                desk={desk}
                now={now}
                canTrade={canTrade}
                accountId={tradezero?.accountId ?? null}
                generation={tradezero?.generation ?? null}
                editingOrderId={editingOrderId}
                onEditOrder={handleEditOrder}
                onOrderCancelled={handleOrderCancelled}
                onRefresh={refresh}
              />
              <DoneOrdersTable desk={desk} />
            </div>
            {(showDeskGainers || (canLocate && tradezero?.accountId && tradezero.generation)) && (
              <div className={styles.locatesCluster} data-desk-locates-cluster>
                {showDeskGainers && (
                  <DeskGainersPanel
                    enabled={showDeskGainers}
                    selectedSymbol={selectedGainerSymbol}
                    onSelectSymbol={handleSelectGainer}
                  />
                )}
                {canLocate && tradezero?.accountId && tradezero.generation && (
                  <LocatesPanel
                    accountId={tradezero.accountId}
                    generation={tradezero.generation}
                    accountType={tzAccountType}
                    fill={locateFill}
                    onFillConsumed={handleLocateFillConsumed}
                    sectionRef={locatesSectionRef}
                    onLocateNotice={handleLocateNotice}
                    onLocateAccepted={handleLocateAccepted}
                    onChanged={refresh}
                  />
                )}
              </div>
            )}
          </div>
          {/* The activity is the home computer's bot log: Rob's alone. */}
          {owner && <ActivityFeed desk={desk} now={now} />}
        </div>
        <p className={styles.footnote}>
          {canTrade
            ? "Orders are sent through the TradeZero relay. Times are New York."
            : "Connect a TradeZero account to place or cancel orders. Times are New York."}
        </p>
      </div>
    </div>
  );
}
