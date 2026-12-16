"use client";
// Short-locate quote, offer acceptance, and daily inventory panel for the Trading Desk.
// Live TradeZero accounts only; never auto-accepts; renders TradeZero text as plain text only.
// Accept requests are never aborted on unmount/generation change and always deliver their outcome
// to the lifted notice area in TradingDesk.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import { formatShares } from "@/lib/tradingDesk";
import type { LocateInventoryRow, LocateOfferRow } from "@/lib/tradeZeroLocates";
import {
  LOCATE_ACCEPT_UNCONFIRMED_MESSAGE,
  LOCATE_API_ENDPOINTS,
  LOCATE_CANCEL_NO_ANSWER_VIEW,
  LOCATE_CANCEL_TIMEOUT_MS,
  LOCATE_DECLINED_MESSAGE,
  LOCATE_DECLINING_MESSAGE,
  LOCATE_FETCH_TIMEOUT_MS,
  LOCATE_LIVE_ONLY_MESSAGE,
  LOCATE_MIN_QUANTITY,
  LOCATE_NETWORK_ERROR_MESSAGE,
  LOCATE_NO_OFFER_MESSAGE,
  LOCATE_POLL_INTERVAL_MS,
  LOCATE_POLL_MAX_DURATION_MS,
  applyLocateOfferPatch,
  classifyLocateAcceptReply,
  classifyLocateCancelReply,
  classifyLocateInventoryReply,
  classifyLocateOffersReply,
  classifyLocateQuoteReply,
  formatLocateAcceptPrompt,
  formatLocateKindLabel,
  formatLocatePricePerShare,
  formatLocateStatusLabel,
  formatLocateTotalCost,
  getLocateOfferCountdownView,
  isLocateAcceptAttemptUsed,
  reconcileLocateAcceptConfirmation,
  updateOfferedCountdowns,
  validateLocateFormInput,
  type LiftedLocateNotice,
  type LocateAcceptConfirmation,
  type LocateOfferCountdownState,
  type LocateOfferCountdownView,
} from "@/lib/tradingDeskLocates";
import { normalizeLocateAcceptedSymbol } from "@/lib/tradingDeskSpeed";
import styles from "./TradingDesk.module.css";

export type LocatesFillEvent = {
  symbol: string;
  shares?: string;
  seq: number;
};

export type LocateAcceptedEvent = {
  acceptKey: string;
  accountId: string;
  generation: string;
  symbol: string;
};

export type LocatesPanelProps = {
  accountId: string;
  generation: string;
  accountType: "Paper" | "Live" | null;
  fill?: LocatesFillEvent | null;
  onFillConsumed?: (seq: number) => void;
  sectionRef?: RefObject<HTMLElement | null>;
  onLocateNotice?: (notice: LiftedLocateNotice) => void;
  onLocateAccepted?: (event: LocateAcceptedEvent) => void;
  onChanged: () => void;
};

type ActiveQuote = {
  quoteReqId: string;
  symbol: string;
  quantity: number;
  attemptUsed: boolean;
};

type QuoteBanner =
  | { kind: "etb"; message: string }
  | { kind: "uncertain"; message: string }
  | { kind: "accepted"; message: string }
  | {
      kind: "error";
      outcome: string;
      message: string;
      retryHint?: string | null;
      reconnectHint?: string | null;
    };

type InventoryError = {
  message: string;
  reconnectHint: string | null;
};

type TimedFetchResult =
  | { ok: true; response: Response }
  | { ok: false; aborted: boolean; timedOut: boolean };

/**
 * Fetches JSON POST with a hard per-request timeout (10 s for quote/offers/inventory),
 * linked to an external parent AbortController so unmount/account switches still abort cleanly.
 */
async function postJsonWithTimeout(
  url: string,
  payload: Record<string, unknown>,
  parentController: AbortController,
  timeoutMs = LOCATE_FETCH_TIMEOUT_MS,
): Promise<TimedFetchResult> {
  const reqController = new AbortController();
  let timedOut = false;

  const onParentAbort = () => reqController.abort();
  if (parentController.signal.aborted) {
    return { ok: false, aborted: true, timedOut: false };
  }
  parentController.signal.addEventListener("abort", onParentAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    reqController.abort();
  }, timeoutMs);

  try {
    const response = await fetch(url, {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: reqController.signal,
    });
    return { ok: true, response };
  } catch {
    return {
      ok: false,
      aborted: parentController.signal.aborted && !timedOut,
      timedOut,
    };
  } finally {
    clearTimeout(timer);
    parentController.signal.removeEventListener("abort", onParentAbort);
  }
}

export default function LocatesPanel({
  accountId,
  generation,
  accountType,
  fill,
  onFillConsumed,
  sectionRef,
  onLocateNotice,
  onLocateAccepted,
  onChanged,
}: LocatesPanelProps) {
  const isLive = accountType === "Live";

  const [symbol, setSymbol] = useState("");
  const [shares, setShares] = useState(String(LOCATE_MIN_QUANTITY));
  const [validationError, setValidationError] = useState<string | null>(null);

  const [quoting, setQuoting] = useState(false);
  const [activeQuote, setActiveQuote] = useState<ActiveQuote | null>(null);
  const [polling, setPolling] = useState(false);
  const [offers, setOffers] = useState<LocateOfferRow[]>([]);
  const [hasPendingSibling, setHasPendingSibling] = useState(false);
  const [offeredCountdowns, setOfferedCountdowns] = useState<
    Record<string, LocateOfferCountdownState>
  >({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [confirmAccept, setConfirmAccept] = useState<LocateAcceptConfirmation | null>(null);
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);
  // Quote whose decline may have reached TradeZero without being confirmed. The server will refuse
  // an Accept for it, so Accept is not offered again; only "Decline again".
  const [declineUnconfirmedFor, setDeclineUnconfirmedFor] = useState<string | null>(null);
  const [quoteBanner, setQuoteBanner] = useState<QuoteBanner | null>(null);

  const [inventory, setInventory] = useState<LocateInventoryRow[]>([]);
  const [totalLocateCosts, setTotalLocateCosts] = useState<number | null>(null);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [inventoryLoaded, setInventoryLoaded] = useState(false);
  const inventoryLoadedRef = useRef(false);
  const [inventoryError, setInventoryError] = useState<InventoryError | null>(null);

  const mountedRef = useRef(true);
  const currentAccountIdRef = useRef(accountId);
  const currentGenerationRef = useRef(generation);
  currentAccountIdRef.current = accountId;
  currentGenerationRef.current = generation;

  const lastFillSeqRef = useRef<number>(0);
  const quoteInFlightRef = useRef(false);
  const acceptInFlightRef = useRef(false);
  const declineInFlightRef = useRef(false);
  const activeQuoteReqIdRef = useRef<string | null>(null);
  activeQuoteReqIdRef.current = activeQuote?.quoteReqId ?? null;
  const offersRef = useRef<LocateOfferRow[]>(offers);
  offersRef.current = offers;
  const pollSessionRef = useRef(0);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollDeadlineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quoteAbortRef = useRef<AbortController | null>(null);
  const cancelAbortRef = useRef<AbortController | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);
  const inventoryAbortRef = useRef<AbortController | null>(null);
  const inventorySeqRef = useRef(0);

  const stopPolling = useCallback(() => {
    pollSessionRef.current += 1;
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (pollDeadlineTimerRef.current !== null) {
      clearTimeout(pollDeadlineTimerRef.current);
      pollDeadlineTimerRef.current = null;
    }
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    if (mountedRef.current) {
      setPolling(false);
    }
  }, []);

  const fetchInventory = useCallback(async () => {
    if (!isLive) return;
    inventoryAbortRef.current?.abort();
    const controller = new AbortController();
    inventoryAbortRef.current = controller;
    const mySeq = ++inventorySeqRef.current;

    setInventoryLoading(true);
    setInventoryError(null);
    try {
      const fetched = await postJsonWithTimeout(
        LOCATE_API_ENDPOINTS.inventory,
        { accountId, generation },
        controller,
      );
      if (!fetched.ok) {
        if (fetched.aborted || !mountedRef.current || mySeq !== inventorySeqRef.current) return;
        setInventoryError({ message: LOCATE_NETWORK_ERROR_MESSAGE, reconnectHint: null });
        return;
      }
      const res = fetched.response;
      const body = await res.json().catch(() => null);
      if (controller.signal.aborted || !mountedRef.current || mySeq !== inventorySeqRef.current) return;

      // The server's flood guard refused this read: keep the inventory already on screen.
      if (res.status === 429 && inventoryLoadedRef.current) return;

      const classified = classifyLocateInventoryReply({ httpStatus: res.status, body });
      if (classified.kind === "ok") {
        setInventory(classified.inventory);
        setTotalLocateCosts(classified.totalLocateCosts);
        inventoryLoadedRef.current = true;
        setInventoryLoaded(true);
        setInventoryError(null);
        return;
      }
      if (classified.kind === "error") {
        setInventoryError({
          message: classified.message,
          reconnectHint: classified.reconnectHint,
        });
        return;
      }
      setInventoryError({ message: classified.message, reconnectHint: null });
    } finally {
      if (!controller.signal.aborted && mountedRef.current && mySeq === inventorySeqRef.current) {
        setInventoryLoading(false);
      }
    }
  }, [accountId, generation, isLive]);

  // Mount/unmount cleanup: abort quote, offers, and inventory ONLY. Never abort an accept in flight.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pollSessionRef.current += 1;
      if (pollTimerRef.current !== null) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      if (pollDeadlineTimerRef.current !== null) {
        clearTimeout(pollDeadlineTimerRef.current);
        pollDeadlineTimerRef.current = null;
      }
      quoteAbortRef.current?.abort();
      cancelAbortRef.current?.abort();
      pollAbortRef.current?.abort();
      inventoryAbortRef.current?.abort();
    };
  }, []);

  // Reset per-account panel state on account, generation, or accountType change; never clears
  // lifted notices in TradingDesk and never aborts an accept in flight.
  useEffect(() => {
    stopPolling();
    quoteAbortRef.current?.abort();
    cancelAbortRef.current?.abort();
    inventoryAbortRef.current?.abort();
    quoteInFlightRef.current = false;
    declineInFlightRef.current = false;

    setQuoting(false);
    setDeclining(false);
    setDeclineUnconfirmedFor(null);
    setActiveQuote(null);
    setOffers([]);
    setHasPendingSibling(false);
    setOfferedCountdowns({});
    setConfirmAccept(null);
    setQuoteBanner(null);
    setValidationError(null);
    setInventory([]);
    setTotalLocateCosts(null);
    inventoryLoadedRef.current = false;
    setInventoryLoaded(false);
    setInventoryError(null);

    if (isLive) {
      void fetchInventory();
    }
  }, [accountId, generation, isLive, stopPolling, fetchInventory]);

  // Prefill from the order ticket's "Need a locate?" link and clear it in TradingDesk once consumed.
  useEffect(() => {
    if (!fill || fill.seq === lastFillSeqRef.current) return;
    lastFillSeqRef.current = fill.seq;
    if (fill.symbol.trim()) {
      setSymbol(fill.symbol.trim().toUpperCase());
    }
    if (fill.shares !== undefined) {
      setShares(fill.shares);
    }
    setValidationError(null);
    onFillConsumed?.(fill.seq);
  }, [fill, onFillConsumed]);

  // 1-second tick while any offered row still has an active advisory countdown.
  const hasActiveCountdown = useMemo(
    () => Object.values(offeredCountdowns).some((entry) => !entry.confirmedStillOffered),
    [offeredCountdowns],
  );
  useEffect(() => {
    if (!hasActiveCountdown) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [hasActiveCountdown]);

  const locallyExpiredIds = useMemo(() => {
    const expired = new Set<string>();
    for (const offer of offers) {
      if (offer.status !== "offered") continue;
      const view = getLocateOfferCountdownView(offeredCountdowns[offer.id], nowMs);
      if (view.expired) expired.add(offer.id);
    }
    return expired;
  }, [offers, offeredCountdowns, nowMs]);

  // Auto-close inline confirmation if price, quantity, status, expiry, attemptUsed, or account/gen changes.
  useEffect(() => {
    setConfirmAccept((prev) => {
      if (!prev) return null;
      const reconciled = reconcileLocateAcceptConfirmation(prev, {
        accountId,
        generation,
        quoteReqId: activeQuote?.quoteReqId ?? null,
        offers,
        locallyExpiredIds,
        attemptUsed: activeQuote?.attemptUsed ?? false,
      });
      return reconciled.confirmation;
    });
  }, [accountId, generation, activeQuote?.quoteReqId, activeQuote?.attemptUsed, offers, locallyExpiredIds]);

  // Escape closes an open inline confirmation, EXCEPT while an accept is in flight.
  useEffect(() => {
    if (!confirmAccept) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !acceptInFlightRef.current) {
        setConfirmAccept(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmAccept]);

  const startPolling = useCallback(
    (quoteReqId: string) => {
      stopPolling();
      const session = pollSessionRef.current;
      const startedAt = Date.now();
      let receivedAnyOffer = false;
      setPolling(true);

      // Enforce the 45-second cap with a hard timer (not only after a reply arrives).
      pollDeadlineTimerRef.current = setTimeout(() => {
        if (!mountedRef.current || pollSessionRef.current !== session) return;
        stopPolling();
        if (!receivedAnyOffer) {
          setQuoteBanner({ kind: "error", outcome: "timeout", message: LOCATE_NO_OFFER_MESSAGE });
        }
      }, LOCATE_POLL_MAX_DURATION_MS);

      const finishOnCap = () => {
        stopPolling();
        if (!receivedAnyOffer) {
          setQuoteBanner({ kind: "error", outcome: "timeout", message: LOCATE_NO_OFFER_MESSAGE });
        }
      };

      const pollOnce = async () => {
        if (!mountedRef.current || pollSessionRef.current !== session) return;

        const controller = new AbortController();
        pollAbortRef.current = controller;

        const fetched = await postJsonWithTimeout(
          LOCATE_API_ENDPOINTS.offers,
          { accountId, generation, quoteReqId },
          controller,
        );
        if (!mountedRef.current || pollSessionRef.current !== session) return;

        if (!fetched.ok) {
          if (fetched.aborted) return;
          if (fetched.timedOut) {
            // Timed-out poll counts as a failed poll; continue until the 45 s cap.
            if (Date.now() - startedAt >= LOCATE_POLL_MAX_DURATION_MS) {
              finishOnCap();
              return;
            }
            pollTimerRef.current = setTimeout(() => void pollOnce(), LOCATE_POLL_INTERVAL_MS);
            return;
          }
          stopPolling();
          setQuoteBanner({
            kind: "error",
            outcome: "network",
            message: LOCATE_NETWORK_ERROR_MESSAGE,
          });
          return;
        }

        const res = fetched.response;
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted || !mountedRef.current || pollSessionRef.current !== session) {
          return;
        }

        const classified = classifyLocateOffersReply({ httpStatus: res.status, body });

        if (classified.kind === "rate_limited") {
          const elapsed = Date.now() - startedAt;
          if (elapsed + classified.retryDelayMs > LOCATE_POLL_MAX_DURATION_MS) {
            finishOnCap();
            return;
          }
          pollTimerRef.current = setTimeout(() => void pollOnce(), classified.retryDelayMs);
          return;
        }

        if (classified.kind === "ok") {
          const seenNow = Date.now();
          if (classified.offers.length > 0) {
            receivedAnyOffer = true;
          }
          setNowMs(seenNow);
          setOffers(classified.offers);
          setHasPendingSibling(classified.hasPendingSibling);
          setOfferedCountdowns((prev) => updateOfferedCountdowns(prev, classified.offers, seenNow));

          if (classified.offers.length > 0) {
            setQuoteBanner((prev) => (prev?.kind === "uncertain" ? null : prev));
          }

          if (classified.keepPolling) {
            if (Date.now() - startedAt >= LOCATE_POLL_MAX_DURATION_MS) {
              finishOnCap();
              return;
            }
            pollTimerRef.current = setTimeout(() => void pollOnce(), LOCATE_POLL_INTERVAL_MS);
          } else {
            stopPolling();
          }
          return;
        }

        if (classified.kind === "error") {
          stopPolling();
          setQuoteBanner({
            kind: "error",
            outcome: classified.error ?? "error",
            message: classified.message,
            reconnectHint: classified.reconnectHint,
          });
          return;
        }

        stopPolling();
        setQuoteBanner({
          kind: "error",
          outcome: "unreadable",
          message: classified.message,
        });
      };

      void pollOnce();
    },
    [accountId, generation, stopPolling],
  );

  const handleQuoteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isLive || quoteInFlightRef.current || acceptInFlightRef.current || declineInFlightRef.current) return;

    const validated = validateLocateFormInput({ symbol, shares });
    if (!validated.ok) {
      setValidationError(validated.message);
      return;
    }

    setValidationError(null);
    stopPolling();
    quoteAbortRef.current?.abort();
    cancelAbortRef.current?.abort();
    const controller = new AbortController();
    quoteAbortRef.current = controller;

    quoteInFlightRef.current = true;
    setQuoting(true);
    setDeclining(false);
    setDeclineUnconfirmedFor(null);
    setActiveQuote(null);
    setOffers([]);
    setHasPendingSibling(false);
    setOfferedCountdowns({});
    setConfirmAccept(null);
    setQuoteBanner(null);

    try {
      const fetched = await postJsonWithTimeout(
        LOCATE_API_ENDPOINTS.quote,
        {
          accountId,
          generation,
          symbol: validated.symbol,
          quantity: validated.quantity,
        },
        controller,
      );
      if (!fetched.ok) {
        if (fetched.aborted || !mountedRef.current) return;
        setQuoteBanner({
          kind: "error",
          outcome: "network",
          message: LOCATE_NETWORK_ERROR_MESSAGE,
        });
        return;
      }

      const res = fetched.response;
      const body = await res.json().catch(() => null);
      if (controller.signal.aborted || !mountedRef.current) return;

      const classified = classifyLocateQuoteReply({
        httpStatus: res.status,
        body,
        requestedSymbol: validated.symbol,
        requestedQuantity: validated.quantity,
      });

      if (classified.kind === "etb") {
        setQuoteBanner({ kind: "etb", message: classified.message });
        return;
      }

      if (classified.kind === "quoted") {
        setActiveQuote({
          quoteReqId: classified.quoteReqId,
          symbol: classified.symbol,
          quantity: classified.quantity,
          attemptUsed: false,
        });
        if (classified.uncertain && classified.notice) {
          setQuoteBanner({ kind: "uncertain", message: classified.notice });
        }
        startPolling(classified.quoteReqId);
        return;
      }

      if (classified.kind === "error") {
        setQuoteBanner({
          kind: "error",
          outcome: classified.outcome,
          message: classified.message,
          retryHint: classified.retryHint,
          reconnectHint: classified.reconnectHint,
        });
        return;
      }

      setQuoteBanner({
        kind: "error",
        outcome: "unreadable",
        message: classified.message,
      });
    } finally {
      if (quoteAbortRef.current === controller) {
        quoteAbortRef.current = null;
      }
      quoteInFlightRef.current = false;
      if (mountedRef.current) {
        setQuoting(false);
      }
    }
  };

  const handleConfirmAccept = async (target: LocateAcceptConfirmation) => {
    if (acceptInFlightRef.current || declineInFlightRef.current) return;
    const checked = reconcileLocateAcceptConfirmation(target, {
      accountId,
      generation,
      quoteReqId: activeQuote?.quoteReqId ?? null,
      offers,
      locallyExpiredIds,
      attemptUsed: activeQuote?.attemptUsed ?? false,
    });
    if (!checked.confirmation) {
      setConfirmAccept(null);
      return;
    }

    acceptInFlightRef.current = true;
    setAcceptingId(target.acceptId);
    setQuoteBanner(null);
    stopPolling();

    const markQuoteAttemptUsed = () => {
      setActiveQuote((prev) =>
        prev && prev.quoteReqId === target.quoteReqId ? { ...prev, attemptUsed: true } : prev,
      );
    };

    try {
      // Never attach an AbortController or timeout to accept: it must run to completion and deliver
      // its result to the lifted notice area even if the panel unmounts or generation changes.
      const res = await fetch(LOCATE_API_ENDPOINTS.accept, {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accountId: target.accountId,
          generation: target.generation,
          quoteReqId: target.quoteReqId,
          acceptId: target.acceptId,
          shownPrice: target.pricePerShare,
        }),
      });
      const body = await res.json().catch(() => null);
      const classified = classifyLocateAcceptReply({
        httpStatus: res.status,
        body,
        fallbackSymbol: target.symbol,
        fallbackQuantity: target.quantity,
      });

      const stillSameContext =
        mountedRef.current &&
        currentAccountIdRef.current === target.accountId &&
        currentGenerationRef.current === target.generation;

      if (stillSameContext) {
        setConfirmAccept(null);
        if (isLocateAcceptAttemptUsed(classified)) {
          markQuoteAttemptUsed();
        }
      }

      if (classified.kind === "accepted") {
        if (stillSameContext) {
          setOffers((prev) =>
            classified.offer
              ? prev.map((row) => (row.id === target.acceptId ? classified.offer! : row))
              : applyLocateOfferPatch(prev, target.acceptId, { status: "filled" }),
          );
          setOfferedCountdowns((prev) => {
            const next = { ...prev };
            delete next[target.acceptId];
            return next;
          });
          setQuoteBanner({ kind: "accepted", message: classified.message });
          void fetchInventory();
        } else {
          onLocateNotice?.({
            kind: "accepted",
            accountId: target.accountId,
            message: classified.message,
          });
        }
        const acceptedSymbol = normalizeLocateAcceptedSymbol(target.symbol);
        if (acceptedSymbol) {
          onLocateAccepted?.({
            acceptKey: `${target.accountId}:${classified.acceptId ?? target.acceptId}`,
            accountId: target.accountId,
            generation: target.generation,
            symbol: acceptedSymbol,
          });
        }
        onChanged();
        return;
      }

      if (classified.kind === "not_confirmed") {
        onLocateNotice?.({
          kind: "not_confirmed",
          accountId: target.accountId,
          message: classified.message,
          reconnectHint: classified.reconnectHint,
        });
        if (stillSameContext) {
          void fetchInventory();
        }
        onChanged();
        return;
      }

      if (!stillSameContext) {
        return;
      }

      if (classified.kind === "price_changed") {
        setOffers((prev) =>
          applyLocateOfferPatch(prev, target.acceptId, { pricePerShare: classified.pricePerShare }),
        );
        setQuoteBanner({
          kind: "error",
          outcome: classified.outcome,
          message: classified.message,
        });
        return;
      }

      if (classified.kind === "quantity_changed") {
        setOffers((prev) =>
          applyLocateOfferPatch(prev, target.acceptId, { quantity: classified.quantity }),
        );
        setQuoteBanner({
          kind: "error",
          outcome: classified.outcome,
          message: classified.message,
        });
        return;
      }

      if (
        classified.offerStatus === "expired" ||
        classified.offerStatus === "rejected" ||
        classified.offerStatus === "filled" ||
        classified.offerStatus === "canceled"
      ) {
        const status = classified.offerStatus;
        setOffers((prev) => applyLocateOfferPatch(prev, target.acceptId, { status }));
      }
      setQuoteBanner({
        kind: "error",
        outcome: classified.outcome,
        message: classified.message,
        reconnectHint: classified.reconnectHint,
      });
    } catch {
      const stillSameContext =
        mountedRef.current &&
        currentAccountIdRef.current === target.accountId &&
        currentGenerationRef.current === target.generation;

      if (stillSameContext) {
        setConfirmAccept(null);
        markQuoteAttemptUsed();
        void fetchInventory();
      }
      onLocateNotice?.({
        kind: "not_confirmed",
        accountId: target.accountId,
        message: LOCATE_ACCEPT_UNCONFIRMED_MESSAGE,
        reconnectHint: null,
      });
      onChanged();
    } finally {
      acceptInFlightRef.current = false;
      if (mountedRef.current) {
        setAcceptingId(null);
      }
    }
  };

  const handleDecline = async () => {
    if (declineInFlightRef.current || acceptInFlightRef.current || !activeQuote || activeQuote.attemptUsed) {
      return;
    }
    const liveOffers = offers.filter((row) => row.status === "offered" && !locallyExpiredIds.has(row.id));
    if (liveOffers.length === 0) return;

    const targetAccountId = accountId;
    const targetGeneration = generation;
    const targetQuoteReqId = activeQuote.quoteReqId;

    declineInFlightRef.current = true;
    setDeclining(true);
    setConfirmAccept(null);
    setQuoteBanner(null);
    stopPolling();

    cancelAbortRef.current?.abort();
    const controller = new AbortController();
    cancelAbortRef.current = controller;

    const isStillCurrent = () =>
      !controller.signal.aborted &&
      mountedRef.current &&
      currentAccountIdRef.current === targetAccountId &&
      currentGenerationRef.current === targetGeneration &&
      activeQuoteReqIdRef.current === targetQuoteReqId;

    let shouldResumePolling = false;
    try {
      const fetched = await postJsonWithTimeout(
        LOCATE_API_ENDPOINTS.cancel,
        {
          accountId: targetAccountId,
          generation: targetGeneration,
          quoteReqId: targetQuoteReqId,
        },
        controller,
        LOCATE_CANCEL_TIMEOUT_MS,
      );
      if (!fetched.ok) {
        if (fetched.aborted || !isStillCurrent()) return;
        // No answer (network failure or timeout): the decline may have been sent.
        setDeclineUnconfirmedFor(targetQuoteReqId);
        setQuoteBanner({
          kind: "error",
          outcome: "network",
          message: LOCATE_CANCEL_NO_ANSWER_VIEW.message,
        });
        shouldResumePolling = offersRef.current.some((row) => row.status === "offered");
        return;
      }

      const res = fetched.response;
      const body = await res.json().catch(() => null);
      if (!isStillCurrent()) return;

      const classified = classifyLocateCancelReply({ httpStatus: res.status, body });

      if (classified.kind === "canceled" || classified.kind === "expired" || classified.kind === "rejected") {
        setOffers(classified.offers);
        setOfferedCountdowns({});
        setQuoteBanner(null);
        return;
      }

      if (classified.kind === "already_accepted") {
        if (classified.offers) {
          setOffers(classified.offers);
        }
        setOfferedCountdowns({});
        setActiveQuote((prev) =>
          prev && prev.quoteReqId === targetQuoteReqId ? { ...prev, attemptUsed: true } : prev,
        );
        setQuoteBanner({
          kind: "error",
          outcome: "already_accepted",
          message: classified.message,
        });
        void fetchInventory();
        onChanged();
        return;
      }

      if (!classified.canAccept) setDeclineUnconfirmedFor(targetQuoteReqId);
      setQuoteBanner({
        kind: "error",
        outcome: classified.outcome,
        message: classified.message,
        reconnectHint: classified.reconnectHint,
      });
      shouldResumePolling = offersRef.current.some((row) => row.status === "offered");
    } finally {
      if (cancelAbortRef.current === controller) {
        cancelAbortRef.current = null;
      }
      declineInFlightRef.current = false;
      if (mountedRef.current) {
        setDeclining(false);
        if (shouldResumePolling && isStillCurrent()) {
          startPolling(targetQuoteReqId);
        }
      }
    }
  };

  if (!isLive) {
    return (
      <section ref={sectionRef} className={styles.panel} aria-labelledby="desk-locates" data-desk-locates>
        <h3 className={styles.heading} id="desk-locates">
          Locates
        </h3>
        <div className={styles.locatesCard}>
          <p className={styles.locatesLiveOnly} data-locates-live-only>
            {LOCATE_LIVE_ONLY_MESSAGE}
          </p>
        </div>
      </section>
    );
  }

  const showPendingSiblingPlaceholder = hasPendingSibling && offers.length < 2;
  const firstOfferedId = offers.find((row) => row.status === "offered")?.id ?? null;
  // "Declined. Nothing was charged." must never show while any row of this quote is Filled
  // (accepting one half of a two-row pair can leave the other half Canceled).
  const quoteHasFill = offers.some((row) => row.status === "filled");
  const acceptBlocked = activeQuote !== null && declineUnconfirmedFor === activeQuote.quoteReqId;

  return (
    <section ref={sectionRef} className={styles.panel} aria-labelledby="desk-locates" data-desk-locates>
      <div className={styles.panelHead}>
        <h3 className={styles.heading} id="desk-locates">
          Locates
        </h3>
      </div>

      <div className={styles.locatesCard}>
        <form className={styles.locatesForm} onSubmit={handleQuoteSubmit} noValidate>
          <label className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>Symbol</span>
            <input
              type="text"
              className={`${styles.input} ${styles.inputSymbol}`}
              value={symbol}
              maxLength={12}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              placeholder="AAPL"
              onChange={(e) => {
                setSymbol(e.target.value.toUpperCase());
                setValidationError(null);
              }}
              data-locates-symbol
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
              data-locates-shares
            />
          </label>

          <div className={styles.locatesSubmitWrap}>
            <button
              type="submit"
              className={styles.reviewBtn}
              disabled={quoting || acceptingId !== null || declining}
              data-locates-quote
            >
              {quoting ? "Quoting…" : "Get quote"}
            </button>
          </div>
        </form>

        {validationError && (
          <p className={styles.ticketAlert} role="alert" data-locates-validation>
            {validationError}
          </p>
        )}

        {activeQuote && (
          <div className={`${styles.frame} ${styles.locatesOffersFrame}`} tabIndex={0} aria-label="Locate offers">
            <table className={`${styles.table} ${styles.locatesOffersTable}`}>
              {/* What a member acts on comes first: the cost, then Accept / Decline, then the countdown;
                  shares and the locate type last. */}
              <colgroup>
                <col className={styles.locatesColTotal} />
                <col className={styles.locatesColPrice} />
                <col className={styles.locatesColAction} />
                <col className={styles.locatesColStatus} />
                <col className={styles.locatesColShares} />
                <col className={styles.locatesColType} />
              </colgroup>
              <thead>
                <tr>
                  <th className={styles.right} scope="col">Total cost</th>
                  <th className={styles.right} scope="col">Price per share</th>
                  <th scope="col">Action</th>
                  <th scope="col">Status</th>
                  <th className={styles.right} scope="col">Shares</th>
                  <th scope="col">Type</th>
                </tr>
              </thead>
              <tbody>
                {offers.length === 0 && !showPendingSiblingPlaceholder && (
                  <tr className={styles.locatesOfferRow}>
                    <td colSpan={6} className={styles.muted}>
                      {polling ? "Waiting for offer…" : "No offers."}
                    </td>
                  </tr>
                )}
                {offers.map((row) => {
                  const isOffered = row.status === "offered";
                  const countdown = isOffered
                    ? getLocateOfferCountdownView(offeredCountdowns[row.id], nowMs)
                    : null;
                  const locallyExpired = Boolean(countdown?.expired);
                  const displayStatus = locallyExpired ? "Expired" : formatLocateStatusLabel(row.status);
                  const displayStatusKey = locallyExpired ? "expired" : row.status;
                  const activeConfirm =
                    confirmAccept && confirmAccept.acceptId === row.id ? confirmAccept : null;
                  const isAccepting = acceptingId === row.id;

                  return (
                    <FragmentOfferRows
                      key={row.id}
                      row={row}
                      activeQuote={activeQuote}
                      isOffered={isOffered}
                      showDecline={row.id === firstOfferedId}
                      quoteHasFill={quoteHasFill}
                      acceptBlocked={acceptBlocked}
                      countdown={countdown}
                      locallyExpired={locallyExpired}
                      displayStatus={displayStatus}
                      displayStatusKey={displayStatusKey}
                      activeConfirm={activeConfirm}
                      isAccepting={isAccepting}
                      anyAccepting={acceptingId !== null}
                      declining={declining}
                      onOpenConfirm={() => {
                        if (
                          row.pricePerShare === null ||
                          locallyExpired ||
                          activeQuote.attemptUsed ||
                          declining ||
                          acceptBlocked
                        ) {
                          return;
                        }
                        setConfirmAccept({
                          accountId,
                          generation,
                          quoteReqId: activeQuote.quoteReqId,
                          acceptId: row.id,
                          symbol: activeQuote.symbol,
                          quantity: row.quantity,
                          pricePerShare: row.pricePerShare,
                          totalCost: row.totalCost,
                        });
                      }}
                      onCancelConfirm={() => setConfirmAccept(null)}
                      onConfirm={(target) => void handleConfirmAccept(target)}
                      onDecline={() => void handleDecline()}
                    />
                  );
                })}
                {showPendingSiblingPlaceholder && (
                  <tr className={styles.locatesOfferRow} data-locates-pending-sibling>
                    <td colSpan={6} className={styles.muted}>
                      Second offer pending…
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {quoteBanner?.kind === "etb" && (
          <p className={styles.cancelOkNote} role="status" data-locates-etb>
            {quoteBanner.message}
          </p>
        )}

        {quoteBanner?.kind === "accepted" && (
          <p className={styles.cancelOkNote} role="status" data-locates-accepted>
            {quoteBanner.message}
          </p>
        )}

        {quoteBanner?.kind === "uncertain" && (
          <div
            className={styles.ticketFeedback}
            data-feedback-kind="uncertain"
            role="status"
            data-locates-uncertain
          >
            <span>{quoteBanner.message}</span>
          </div>
        )}

        {quoteBanner?.kind === "error" && (
          <div
            className={styles.ticketAlert}
            role="alert"
            data-locates-error
            data-locates-outcome={quoteBanner.outcome}
          >
            <span className={styles.locatesErrorBody}>
              <span>{quoteBanner.message}</span>
              {quoteBanner.retryHint && <span className={styles.muted}> {quoteBanner.retryHint}</span>}
              {quoteBanner.reconnectHint && (
                <span className={styles.muted}> {quoteBanner.reconnectHint}</span>
              )}
            </span>
          </div>
        )}

        <div className={styles.locatesInventorySection}>
          <div className={styles.panelHead}>
            <h4 className={styles.locatesSubheading}>Your locates</h4>
            <button
              type="button"
              className={styles.inlineBtn}
              disabled={inventoryLoading}
              onClick={() => void fetchInventory()}
              data-locates-inventory-refresh
            >
              {inventoryLoading ? "Refreshing…" : "Refresh"}
            </button>
          </div>

          {inventoryError && (
            <p className={styles.ticketAlert} role="alert" data-locates-inventory-error>
              <span>{inventoryError.message}</span>
              {inventoryError.reconnectHint && (
                <span className={styles.muted}> {inventoryError.reconnectHint}</span>
              )}
            </p>
          )}

          <div
            className={`${styles.frame} ${styles.locatesInventoryFrame}`}
            tabIndex={0}
            aria-label="Your locates, scrolls"
            data-locates-inventory
          >
            {inventory.length === 0 ? (
              <p className={styles.emptyState} data-locates-inventory-empty>
                {inventoryLoading && !inventoryLoaded ? "Loading locates…" : "No locates today."}
              </p>
            ) : (
              <table className={`${styles.table} ${styles.locatesInventoryTable}`}>
                <thead>
                  <tr>
                    <th className={styles.symbol} scope="col">Symbol</th>
                    <th className={styles.right} scope="col">Available</th>
                    <th className={styles.right} scope="col">Sold</th>
                    <th className={styles.right} scope="col">To be sold</th>
                    <th className={styles.right} scope="col">Unavailable</th>
                    <th scope="col">Type</th>
                  </tr>
                </thead>
                <tbody>
                  {inventory.map((item, idx) => (
                    <tr key={`${item.symbol}-${item.locateType}-${idx}`} data-locates-inventory-row={item.symbol}>
                      <th className={styles.symbol} scope="row">{item.symbol}</th>
                      <td className={`${styles.right} ${styles.num}`} data-label="Available">{formatShares(item.available)}</td>
                      <td className={`${styles.right} ${styles.num}`} data-label="Sold">{formatShares(item.sold)}</td>
                      <td className={`${styles.right} ${styles.num}`} data-label="To be sold">{formatShares(item.toBeSold)}</td>
                      <td className={`${styles.right} ${styles.num}`} data-label="Unavailable">{formatShares(item.unavailable)}</td>
                      <td data-label="Type">{formatLocateKindLabel(item.locateType)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <p className={styles.locatesTotalCosts} data-locates-total-costs>
            Locate costs today:{" "}
            <span className={styles.num}>{formatLocateTotalCost(totalLocateCosts)}</span>
          </p>
        </div>
      </div>
    </section>
  );
}

function FragmentOfferRows({
  row,
  activeQuote,
  isOffered,
  showDecline,
  quoteHasFill,
  acceptBlocked,
  countdown,
  locallyExpired,
  displayStatus,
  displayStatusKey,
  activeConfirm,
  isAccepting,
  anyAccepting,
  declining,
  onOpenConfirm,
  onCancelConfirm,
  onConfirm,
  onDecline,
}: {
  row: LocateOfferRow;
  activeQuote: ActiveQuote;
  isOffered: boolean;
  showDecline: boolean;
  quoteHasFill: boolean;
  acceptBlocked: boolean;
  countdown: LocateOfferCountdownView | null;
  locallyExpired: boolean;
  displayStatus: string;
  displayStatusKey: string;
  activeConfirm: LocateAcceptConfirmation | null;
  isAccepting: boolean;
  anyAccepting: boolean;
  declining: boolean;
  onOpenConfirm: () => void;
  onCancelConfirm: () => void;
  onConfirm: (target: LocateAcceptConfirmation) => void;
  onDecline: () => void;
}) {
  const canShowAccept = isOffered && !activeQuote.attemptUsed;
  const isCanceled = row.status === "canceled" && !quoteHasFill;
  const showAcceptBtn = canShowAccept && !acceptBlocked;
  const showsActionButtons = canShowAccept && (showAcceptBtn || showDecline) && !isCanceled;
  const hasActionContent = showsActionButtons || isCanceled;

  return (
    <>
      <tr className={styles.locatesOfferRow} data-locates-offer={row.id}>
        <td className={`${styles.right} ${styles.num}`} data-label="Total cost">
          {formatLocateTotalCost(row.totalCost)}
        </td>
        <td className={`${styles.right} ${styles.num}`} data-label="Price per share">
          {formatLocatePricePerShare(row.pricePerShare)}
        </td>
        <td
          className={`${styles.locatesActionTd}${hasActionContent ? "" : ` ${styles.locatesActionEmpty}`}`}
          data-label={showsActionButtons ? undefined : "Action"}
        >
          {isCanceled ? (
            <span className={styles.locatesDeclinedNote} role="status" data-locates-declined={row.id}>
              {LOCATE_DECLINED_MESSAGE}
            </span>
          ) : !canShowAccept || (!showAcceptBtn && !showDecline) ? (
            <span className={styles.muted}>—</span>
          ) : activeConfirm && showAcceptBtn ? (
            <span
              className={styles.confirmInline}
              role="group"
              aria-label={`Confirm ${activeQuote.symbol} locate`}
            >
              <span className={styles.confirmPrompt}>
                {formatLocateAcceptPrompt({
                  symbol: activeConfirm.symbol,
                  quantity: activeConfirm.quantity,
                  totalCost: activeConfirm.totalCost,
                })}
              </span>
              <button
                type="button"
                className={styles.cancelConfirmBtn}
                disabled={anyAccepting || locallyExpired || declining}
                onClick={() => onConfirm(activeConfirm)}
                data-locates-accept-confirm={row.id}
              >
                {isAccepting ? "Accepting…" : "Confirm"}
              </button>
              <button
                type="button"
                className={styles.inlineBtn}
                disabled={anyAccepting || declining}
                onClick={onCancelConfirm}
                data-locates-accept-back={row.id}
              >
                Back
              </button>
            </span>
          ) : (
            <span className={styles.locatesActionGroup}>
              {showAcceptBtn && (
                <button
                  type="button"
                  className={styles.locatesAcceptBtn}
                  disabled={locallyExpired || row.pricePerShare === null || anyAccepting || declining}
                  onClick={onOpenConfirm}
                  data-locates-accept={row.id}
                >
                  Accept
                </button>
              )}
              {showDecline && (
                <button
                  type="button"
                  className={styles.locatesDeclineBtn}
                  disabled={locallyExpired || anyAccepting || declining}
                  onClick={onDecline}
                  aria-label={`Decline this locate offer for ${activeQuote.symbol}`}
                  data-locates-decline={row.id}
                >
                  {acceptBlocked ? "Decline again" : "Decline"}
                </button>
              )}
            </span>
          )}
        </td>
        <td className={styles.locatesStatusTd} data-label="Status">
          <span className={styles.locatesStatusCell}>
            {isOffered && !declining && countdown?.showCountdown && countdown.label ? (
              <span
                className={styles.locatesCountdown}
                role="timer"
                aria-label={countdown.ariaLabel ?? undefined}
                data-urgent={countdown.urgent || undefined}
                data-locates-countdown={row.id}
              >
                {countdown.label}
              </span>
            ) : null}
            <span className={styles.status} data-locate-status={displayStatusKey}>
              {displayStatus}
            </span>
            {isOffered && declining ? (
              <span className={styles.muted} role="status" data-locates-declining={row.id}>
                {LOCATE_DECLINING_MESSAGE}
              </span>
            ) : null}
          </span>
        </td>
        <td className={`${styles.right} ${styles.num}`} data-label="Shares">
          {row.quantity !== null ? formatShares(row.quantity) : <span className={styles.muted}>—</span>}
        </td>
        <td data-label="Type">{formatLocateKindLabel(row.kind)}</td>
      </tr>
      {row.text && !isCanceled && (
        <tr className={styles.locatesReasonRow}>
          <td colSpan={6}>
            <span className={styles.locatesReasonText} data-locates-reason>
              {row.text}
            </span>
          </td>
        </tr>
      )}
    </>
  );
}
