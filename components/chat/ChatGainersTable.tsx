"use client";
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AFTER_HOURS_TAG,
  AFTER_HOURS_WORDS,
  CFP,
  CFP_WORDS,
  GAINERS_COLUMNS,
  GAINERS_DETAIL_COLUMNS,
  GAINERS_PHONE_COLUMNS,
  cashLabel,
  cashLines,
  changeLabel,
  changeTone,
  countryBlock,
  countryCode,
  floatLabel,
  instOwnLabel,
  isLookingUp,
  localClock,
  marketCapLabel,
  minutesSince,
  nextSort,
  parseSort,
  priceLabel,
  sortRows,
  updatedAt,
  updatedTitle,
  volumeLabel,
  type GainersColumnKey,
  type GainersSort,
  type GainersSortKey,
  type GainersTableData,
  type GainersTableRow,
} from "@/lib/chatGainersFacts";
import { BORROW_CHECKING, BORROW_LIMIT, borrowTableLabel, borrowTitle } from "@/lib/chatGainersBorrow";
import { nexusWords, type GainersNexus } from "@/lib/chatGainersNexus";
import { GainersHead, GainersIconKey } from "./ChatGainersTableHead";
import GainersTableAbout from "./ChatGainersTableAbout";
import GainersRowLevels, { useGainersRowLevels } from "./ChatGainersRowLevels";
import GainersRowNews, { useGainersRowNews } from "./ChatGainersRowNews";
import pageStyles from "./ChatPageView.module.css";
import styles from "./ChatGainersTable.module.css";

// #371 Gainers Table: a channel that is a table, not messages. One row per stock that alerted in
// the Gainers room today (Eastern), newest alert first, with its country, cash left and
// institutional ownership. Facts the lookup hasn't saved yet show "looking up…" and fill in on a
// later read. New alerts and facts arrive by reading again every 15 seconds while the tab is shown;
// the minutes count up on their own in between.
// #372: price, % today (green up, red down) and volume today from Polygon's snapshot, refreshed on
// the same 15-second read; "—" when the snapshot couldn't be read.
// #373: Borrow at TZ, TradeZero's cost to borrow per share: "ETB", "$0.04", "None", or "checking…"
// before the first check; the cell's title says when it was checked ("checked 9:42"). #480: or "TZ daily
// limit reached" (muted) when TradeZero's quotes for the day ran out before the stock was checked.
// #376: IB overnight fee (annual %) and IB avail (shares Interactive Brokers can lend) right after
// Borrow at TZ, from IB's public file; the title says when IB wrote it. A phone (720px or less)
// shows only Symbol, % today, Volume and Borrow at TZ, with no sideways scroll; tapping a stock
// opens a details line under it with the rest, Price first. Open rows stay open across the 15-second reads.
// #394: Cash left says "CFP" for cash flow positive; hovering it (title) or tapping it shows "Cash Flow Positive".
// #398: a phone's row shows Symbol, Price, % today, Country and Borrow at TZ (#451: Country is now a
// block under the symbol; Rob's most important
// columns, in that order); the rest (Volume, IB overnight fee, IB avail, Min since alert, Cash left,
// Inst Own %) are in the details, each with its name beside it. A computer's table is as before.
// The columns live in lib/chatGainersFacts.ts (GAINERS_COLUMNS, GAINERS_PHONE_COLUMNS).
// #412: tapping or clicking a heading sorts by that column (again reverses, a third time goes back
// to newest alert first); the choice is remembered on the device. A stock that alerts again moves back
// to the top of the default order and its minutes count from that latest alert. Borrow at TZ drops
// the dollar sign and leading zero (".0045"). IB avail is gone; Updated says when the row's facts or
// borrow were last checked, in the viewer's own time (the alert's time until then). After-hours
// alerts count now; a row whose latest alert was after hours has a small "AH" tag beside its symbol.
// #661: every stock that alerts today is listed (the old 150,000-share rule is gone).
// #429: tighter columns: "IB overnight fee" is headed "ON fee" and "Updated" is headed "Time"; a
// country name longer than "China" shows a short form ("Singapore" → "SG", "Cayman Islands" → "CYM")
// with the whole name in the cell's title (countryShort in lib/chatGainersFacts.ts).
// #442: Market Cap in place of ON fee (on a computer and in a phone's details): the price the row
// shows times the shares outstanding from Polygon ("$12.4M"), "—" when either is missing.
// #433: a stock that alerted only after hours while still below yesterday's close is left off (the
// route decides; the intro says so).
// #437: clicking a row on a computer opens a panel right under it with that stock's press releases
// from the last 30 days (ChatGainersRowNews.tsx); clicking it again closes it, one row at a time.
// On a phone the releases are in the row's details, below the facts. Read when a row opens.
// #445: the headings stay at the top of the table while its rows scroll under them: the table's
// frame is the scroll area (both ways), and the headings are sticky inside it.
// #451: no Country column (computer or phone): a small two-letter block under the symbol says where
// the company is (ISO codes: CN, HK, SG, KY…), red for China, Hong Kong and Macau, grey for any other
// country (#452: the U.S. too, a grey "US" named "United States"); an unknown country has none, and
// "…" shows while it is looked up.
// Hovering it shows the whole name (title); tapping or clicking it shows the name under it, like
// "CFP", without opening the row. A remembered sort by Country opens newest first instead.
// #458: a U.S.-listed company that Short Check's filings read says is run or controlled from abroad
// (AIMD: a Houston address, operations in Taiwan, control in the Cayman Islands) has a small amber
// globe marker with the first of those countries' codes right after its "US" block. Hovering shows
// "Operates overseas: … Source: Short Check" (title); tapping or clicking shows the same words under
// it with a link to the SEC filing, like the country's tip, without opening the row.
// #466: "Market Cap" is headed "Mkt Cap", and Float follows it: the shares free to trade from the
// same DilutionTracker page as the other company facts (saved by the lookup with them, so a re-read
// costs nothing), shortened like Mkt Cap ("12.4M"), "—" when not known. Min and Time are the last two
// columns now (Time last); in a phone's details too. Float sorts like Mkt Cap.
// #475: Cash left is two lines, the amount on top and the months left under it ("304 mo", smaller
// and quieter, never split), so the column is only as wide as the longer line; "$850K" and "CFP"
// the same way. In a phone's details too.

const PHONE_QUERY = "(max-width: 720px)";

const READ_EVERY_MS = 15_000;
/** #412: this device's chosen order. */
const SORT_STORAGE = "longboard-gainers-table-sort-v1";

function readSort(): GainersSort {
  try {
    return parseSort(window.localStorage.getItem(SORT_STORAGE));
  } catch {
    return null;
  }
}

function saveSort(sort: GainersSort) {
  try {
    if (sort) window.localStorage.setItem(SORT_STORAGE, JSON.stringify(sort));
    else window.localStorage.removeItem(SORT_STORAGE);
  } catch {
    // Private windows and blocked storage: the order just isn't remembered.
  }
}
const TICK_MS = 5_000;

const classes = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ") || undefined;

/** #412: "AH" beside the symbol: the stock's latest alert was after hours. */
function AfterHoursTag() {
  return (
    <abbr className={styles.ahTag} title={AFTER_HOURS_WORDS} aria-label={AFTER_HOURS_WORDS} data-after-hours>
      {AFTER_HOURS_TAG}
    </abbr>
  );
}

function Fact({ label }: { label: string }) {
  const waiting = isLookingUp(label);
  return (
    <span className={waiting ? styles.lookingUp : undefined} data-looking-up={waiting || undefined}>
      {label}
    </span>
  );
}

/** #394: "CFP", which says "Cash Flow Positive" on hover (title) and to screen readers (aria-label), and
 * shows the words under it when tapped or clicked (tap again, tap elsewhere or Escape hides them). Its
 * tap never reaches the row, so it doesn't open or close a phone row's details. */
/** A small tip shown by a tap or click: tap again, tap elsewhere or Escape hides it. */
function useTapTip() {
  const [shown, setShown] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const tipId = useId();
  useEffect(() => {
    if (!shown) return;
    const away = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setShown(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShown(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [shown]);
  return { shown, setShown, ref, tipId };
}

function Cfp() {
  const { shown, setShown, ref, tipId } = useTapTip();
  return (
    <span ref={ref} className={styles.cfp} data-cfp={shown ? "shown" : "hidden"}>
      <button
        type="button"
        className={styles.cfpButton}
        title={CFP_WORDS}
        aria-label={CFP_WORDS}
        aria-expanded={shown}
        aria-describedby={shown ? tipId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setShown((current) => !current);
        }}
      >
        <abbr title={CFP_WORDS}>{CFP}</abbr>
      </button>
      {shown && (
        <span id={tipId} role="tooltip" className={styles.cfpWords} data-cfp-words>
          {CFP_WORDS}
        </span>
      )}
    </span>
  );
}

/** #451: the country block under a symbol. Its tap never reaches the row (no details, no press releases). */
function CountryMark({ row }: { row: GainersTableRow }) {
  const { shown, setShown, ref, tipId } = useTapTip();
  const block = countryBlock(row);
  if (!block) return null;
  if (block.kind === "lookingUp")
    return (
      <span className={styles.countryWait} title="Looking up the country" data-country-block="looking">
        …
      </span>
    );
  const nexus = block.code === "US" ? row.nexus : null;
  return (
    <span
      className={styles.countryMark}
      data-country-block={block.code}
      data-country-red={block.red || undefined}
    >
      <span ref={ref} className={styles.countryOne}>
        <button
          type="button"
          className={classes(styles.countryCode, block.red && styles.countryRed)}
          title={block.name}
          aria-label={`Country: ${block.name}`}
          aria-expanded={shown}
          aria-describedby={shown ? tipId : undefined}
          onClick={(event) => {
            event.stopPropagation();
            setShown((current) => !current);
          }}
        >
          {block.code}
        </button>
        {shown && (
          <span id={tipId} role="tooltip" className={styles.countryTip} data-country-tip>
            {block.name}
          </span>
        )}
      </span>
      {nexus && <NexusMark nexus={nexus} />}
    </span>
  );
}

/** #458: the overseas marker after a "US" block: a globe and the first country's code ("TW", with
 * "+1" for each more), the words on hover (title) and to screen readers, and on a tap or click the
 * words under it with the SEC filing's link. Its tap never reaches the row. */
function NexusMark({ nexus }: { nexus: GainersNexus }) {
  const { shown, setShown, ref, tipId } = useTapTip();
  const words = nexusWords(nexus);
  const more = nexus.countries.length - 1;
  return (
    <span ref={ref} className={styles.nexusMark} data-nexus={nexus.countries.join("|")}>
      <button
        type="button"
        className={styles.nexusButton}
        title={words}
        aria-label={words}
        aria-expanded={shown}
        aria-describedby={shown ? tipId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setShown((current) => !current);
        }}
      >
        <svg className={styles.nexusGlobe} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <circle cx="8" cy="8" r="6.5" />
          <path d="M1.5 8h13M8 1.5c2 2 2.8 4.2 2.8 6.5S10 12.5 8 14.5M8 1.5C6 3.5 5.2 5.7 5.2 8S6 12.5 8 14.5" />
        </svg>
        <span aria-hidden="true">
          {countryCode(nexus.countries[0])}
          {more > 0 && `+${more}`}
        </span>
      </button>
      {shown && (
        <span
          id={tipId}
          className={styles.nexusTip}
          data-nexus-tip
          onClick={(event) => event.stopPropagation()}
        >
          {words}
          {nexus.evidenceUrl && (
            <>
              {" "}
              <a
                href={nexus.evidenceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.nexusLink}
                data-nexus-link
              >
                SEC filing
              </a>
            </>
          )}
        </span>
      )}
    </span>
  );
}

/** The cash left value: like Fact, with its "CFP" (if any) as Cfp. #475: two lines, the amount on top
 * and the months left (or CFP) under it, smaller and quieter; "—" and "looking up…" as before. */
function CashFact({ row }: { row: GainersTableRow }) {
  const lines = cashLines(row);
  if (!lines) return <Fact label={cashLabel(row)} />;
  return (
    <span className={styles.cashLines}>
      {lines.amount && (
        <span className={styles.cashAmount} data-cash-amount>
          {lines.amount}
        </span>
      )}
      {lines.months && (
        <span className={styles.cashMonths} data-cash-months>
          {lines.months}
        </span>
      )}
      {lines.cfp && <Cfp />}
    </span>
  );
}

/** Whether the screen is phone width (the same 720px as the stylesheet). */
function usePhone() {
  const [phone, setPhone] = useState(
    () => typeof window !== "undefined" && window.matchMedia(PHONE_QUERY).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(PHONE_QUERY);
    const update = () => setPhone(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return phone;
}

type Cell = { className?: string; attrs?: Record<string, string | number | undefined>; content: ReactNode };

/** One value of a row: its classes and data attributes (the same in the row and in a phone's details). */
function cell(key: GainersColumnKey, row: GainersTableRow, minutes: number, now: number): Cell {
  switch (key) {
    case "price":
      return { attrs: { "data-price": "" }, content: priceLabel(row.quote) };
    case "change": {
      const tone = changeTone(row.quote);
      return {
        className: tone === "up" ? styles.up : tone === "down" ? styles.down : undefined,
        attrs: { "data-change": tone ?? undefined },
        content: changeLabel(row.quote),
      };
    }
    case "volume":
      return { attrs: { "data-volume": "" }, content: volumeLabel(row.quote) };
    case "borrow": {
      const borrow = borrowTableLabel(row.borrow);
      return {
        attrs: { "data-borrow": row.borrow?.status ?? "checking", title: borrowTitle(row.borrow) },
        // #480: "TZ daily limit reached" is muted like "checking…", and wraps so the column stays narrow.
        content:
          borrow === BORROW_CHECKING ? (
            <span className={styles.lookingUp}>{borrow}</span>
          ) : borrow === BORROW_LIMIT ? (
            <span className={`${styles.lookingUp} ${styles.borrowLimit}`}>{borrow}</span>
          ) : (
            borrow
          ),
      };
    }
    case "marketCap":
      return { attrs: { "data-market-cap": "" }, content: marketCapLabel(row) };
    case "float":
      return { attrs: { "data-float": "" }, content: floatLabel(row) };
    case "minutes":
      return { attrs: { "data-minutes": minutes }, content: minutes };
    case "updated": {
      const at = updatedAt(row);
      return { attrs: { "data-updated": at, title: updatedTitle(at) }, content: localClock(at) };
    }
    case "cash":
      return { attrs: { "data-cash": "" }, content: <CashFact row={row} /> };
    case "instOwn":
      return { content: <Fact label={instOwnLabel(row)} /> };
  }
}

export default function ChatGainersTable({ layout }: { layout?: string | null }) {
  const [data, setData] = useState<GainersTableData | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  // #437: the computer's one row whose press releases are showing.
  const [newsOpen, setNewsOpen] = useState<string | null>(null);
  const [news, loadNews] = useGainersRowNews();
  const [sort, setSort] = useState<GainersSort>(() => (typeof window === "undefined" ? null : readSort()));
  const rows = useMemo(() => (data ? sortRows(data.rows, sort) : []), [data, sort]);
  const sortBy = (key: GainersSortKey) => {
    const next = nextSort(sort, key);
    setSort(next);
    saveSort(next);
  };
  const sortedDir = (key: GainersSortKey) => (sort?.key === key ? sort.dir : null);
  const phone = usePhone();
  // #398: a phone's row has its own columns, in its own order; the rest go in the details.
  const columns = phone ? GAINERS_PHONE_COLUMNS : GAINERS_COLUMNS;
  const openLevelSyms = useMemo(() => {
    const present = new Set(rows.map((row) => row.sym));
    if (phone) return [...open].filter((sym) => present.has(sym));
    return newsOpen && present.has(newsOpen) ? [newsOpen] : [];
  }, [phone, open, newsOpen, rows]);
  const levels = useGainersRowLevels(openLevelSyms);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      clearTimeout(timer);
      fetch("/api/chat/gainers/table", { cache: "no-store", signal: controller.signal })
        .then((response) =>
          response.ok ? response.json() : Promise.reject(new Error(String(response.status))),
        )
        .then((body: GainersTableData) => {
          if (controller.signal.aborted || !Array.isArray(body?.rows)) return;
          setFailed(false);
          setNow(Date.now());
          // Nothing changed: keep the same object, so the table doesn't redraw for a re-read.
          setData((current) => (JSON.stringify(current) === JSON.stringify(body) ? current : body));
        })
        .catch(() => {
          // A failed re-read keeps what is on screen.
          if (!controller.signal.aborted) setFailed(true);
        })
        .finally(() => {
          if (!controller.signal.aborted && document.visibilityState === "visible")
            timer = setTimeout(read, READ_EVERY_MS);
        });
    };
    read();
    const onVisible = () => {
      if (document.visibilityState === "visible") read();
      else clearTimeout(timer);
    };
    document.addEventListener("visibilitychange", onVisible);
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const toggle = (sym: string) => {
    if (!open.has(sym)) loadNews(sym);
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(sym)) next.add(sym);
      return next;
    });
  };
  const selected = layout === "rowan" && !phone && newsOpen ? rows.find(r => r.sym === newsOpen) : undefined;
  const toggleNews = (sym: string) => {
    if (newsOpen !== sym) loadNews(sym);
    setNewsOpen((current) => (current === sym ? null : sym));
  };

  if (!data)
    return (
      <div className={pageStyles.page}>
        <p className={failed ? pageStyles.error : pageStyles.empty} role="status">
          {failed
            ? "The Gainers Table is unavailable right now. Trying again…"
            : "Opening the Gainers Table…"}
        </p>
      </div>
    );

  return (
    <div className={pageStyles.page} data-gainers-table data-day={data.day}>
      <div className={styles.column}>
        {layout === "rowan" && <div className={styles.overview}>
          <strong>Gainers Table</strong>
          <span>{rows.length} {rows.length === 1 ? "stock" : "stocks"}</span>
          {sort && <span>Sorted by {[{ key: "symbol", name: "symbol" }, ...GAINERS_COLUMNS].find(c => c.key === sort.key)?.name ?? sort.key} {sort.dir === "desc" ? "↓" : "↑"}</span>}
        </div>}
        {/* #476: the heading folds into one slim "About this table" bar (ChatGainersTableAbout.tsx). */}
        <GainersTableAbout>
          <p className={styles.intro}>
            Every stock that alerted in Gainers today (pre-market, regular and
            after hours; AH means its latest alert was after hours), newest alert first; an alert again moves
            a stock back to the top. A stock that alerted only after hours while still below yesterday’s close
            is left off. Tap a heading to sort (again to reverse, a third time for newest first). Company
            facts and Float from DilutionTracker; borrow cost per share from TradeZero; Mkt Cap is the price
            now times the shares outstanding from Polygon. Time: when a row’s facts or borrow were last
            checked, in your time. The letters under a symbol are the company’s country (red: China or Hong
            Kong); hover or tap them for the name.
            <span className={styles.computerOnly}>
              {" "}
              Click a stock for its price levels and its press releases from the last 30 days.
            </span>
            <span className={styles.phoneOnly}>
              {" "}
              Tap a stock for the rest, its price levels and its press releases.
            </span>
          </p>
          {data.rows.length > 0 && (
            <GainersIconKey columns={GAINERS_PHONE_COLUMNS.map(({ key, name }) => [key, name])} />
          )}
        </GainersTableAbout>
        {failed && (
          <p className={pageStyles.error} role="status">
            Couldn’t refresh just now. Trying again…
          </p>
        )}
        {data.rows.length === 0 ? (
          <p className={pageStyles.empty} data-gainers-table-empty>
            No gainers have alerted yet today.
          </p>
        ) : (
          <div className={styles.frame}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <GainersHead
                    name="Symbol"
                    className={styles.symbol}
                    sorted={sortedDir("symbol")}
                    onSort={() => sortBy("symbol")}
                  />
                  {columns.map(({ key, name, number, title }) => (
                    <GainersHead
                      key={key}
                      icon={key}
                      name={name}
                      title={title}
                      number={number}
                      sorted={sortedDir(key)}
                      onSort={() => sortBy(key)}
                    />
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const minutes = minutesSince(row.lastAlertAt, now);
                  const expanded = phone && open.has(row.sym);
                  const detailsId = `gainers-details-${row.sym.replace(/[^A-Z]/g, "_")}`;
                  const newsShown = !phone && newsOpen === row.sym;
                  const newsId = `gainers-news-${row.sym.replace(/[^A-Z]/g, "_")}`;
                  return (
                    <Fragment key={row.sym}>
                      {/* The whole row is the tap or click target (on a phone its details, #437 on a
                          computer its press releases); the symbol's button (same click) is the keyboard and
                          screen-reader way in. */}
                      <tr
                        data-gainers-row={row.sym}
                        data-open={expanded || newsShown || undefined}
                        className={styles.tappable}
                        onClick={() => (phone ? toggle(row.sym) : toggleNews(row.sym))}
                      >
                        <th scope="row" className={styles.symbol}>
                          {phone ? (
                            <button
                              type="button"
                              className={styles.rowToggle}
                              aria-expanded={expanded}
                              aria-controls={expanded ? detailsId : undefined}
                              aria-label={`${row.sym}: ${expanded ? "hide" : "show"} details`}
                              data-gainers-toggle={row.sym}
                            >
                              <span className={styles.chevron} aria-hidden="true">
                                {expanded ? "▾" : "▸"}
                              </span>
                              {row.sym}
                              {row.lastAfterHours && <AfterHoursTag />}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className={styles.newsToggle}
                              aria-expanded={newsShown}
                              aria-controls={newsShown ? newsId : undefined}
                              aria-label={`${row.sym}: ${newsShown ? "hide" : "show"} levels and press releases`}
                              data-gainers-news-toggle={row.sym}
                            >
                              {row.sym}
                              {row.lastAfterHours && <AfterHoursTag />}
                            </button>
                          )}
                          <CountryMark row={row} />
                          {layout === "rowan" && phone && <span className={styles.summary}>
                            Vol {volumeLabel(row.quote)} · Float {floatLabel(row)}
                          </span>}
                        </th>
                        {columns.map(({ key, number }) => {
                          const { className, attrs, content } = cell(key, row, minutes, now);
                          return (
                            <td key={key} className={classes(number && styles.number, className)} {...attrs}>
                              {layout && key === "change" && className === styles.up ? <span className={styles.gain}>{content}</span> : content}
                            </td>
                          );
                        })}
                      </tr>
                      {expanded && (
                        <tr className={styles.detailsRow} data-gainers-details={row.sym}>
                          <td colSpan={columns.length + 1} id={detailsId}>
                            <dl className={styles.details}>
                              {GAINERS_DETAIL_COLUMNS.map(({ key, name }) => {
                                const { className, attrs, content } = cell(key, row, minutes, now);
                                return (
                                  <div key={key} data-detail={key}>
                                    <dt>{name}</dt>
                                    <dd>
                                      <span className={className} {...attrs}>
                                        {content}
                                      </span>
                                    </dd>
                                  </div>
                                );
                              })}
                            </dl>
                            <GainersRowLevels sym={row.sym} state={levels[row.sym]} phone />
                            <GainersRowNews sym={row.sym} state={news[row.sym]} now={now} phone />
                          </td>
                        </tr>
                      )}
                      {newsShown && (
                        <tr className={styles.newsRow} data-gainers-news={row.sym}>
                          <td colSpan={columns.length + 1} id={newsId}>
                            <div className={styles.rowPanel}>
                              <GainersRowLevels sym={row.sym} state={levels[row.sym]} />
                              <GainersRowNews sym={row.sym} state={news[row.sym]} now={now} />
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {selected && <aside className={styles.facts} aria-label={selected.sym + " properties"}>
        <h2>${selected.sym}</h2>
        <strong>{priceLabel(selected.quote)}</strong>
        <span data-change={changeTone(selected.quote)}>{changeLabel(selected.quote)}</span>
        <h3>Properties</h3>
        <dl>
          <dt>Volume</dt><dd>{volumeLabel(selected.quote)}</dd>
          <dt>Float</dt><dd>{floatLabel(selected)}</dd>
          <dt>Country</dt><dd>{selected.country || "Unknown"}</dd>
          <dt>Institutional ownership</dt><dd>{instOwnLabel(selected)}</dd>
          <dt>Borrow cost</dt><dd>{borrowTableLabel(selected.borrow)}</dd>
        </dl>
      </aside>}
    </div>
  );
}
