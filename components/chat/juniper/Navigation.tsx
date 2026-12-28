import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { CHAT_SHOW_DMS_EVENT, readUnreadDms, subscribeUnreadDms } from "@/lib/chatUnreadDms";
import { isStageRoom } from "@/lib/chatStageLive";
import { stageWatchLink, stageWatchClick } from "@/lib/chatStageWindow";
import type { ChatRoom } from "@/lib/publicChat";
import {
  changeLabel,
  changeTone,
  priceLabel,
  sortRows,
  type GainersTableData,
} from "@/lib/chatGainersFacts";
import { useStageLiveRooms } from "../hooks/useStageLiveRooms";
import { fitRooms, liveRoom, pieces } from "./layout";
import Icon from "./Icon";
import s from "./Juniper.module.css";

type Row = { slug: ChatRoom; label: string };
type Props = {
  rows: Row[];
  room: ChatRoom;
  active: boolean;
  counts?: Partial<Record<ChatRoom, number>>;
  dms: boolean;
  studio?: ChatRoom;
  gainers: boolean;
  stage: boolean;
  here: boolean;
  known: Partial<Record<ChatRoom, boolean>>;
  watchHere?: () => void;
  showRail: boolean;
  phone: boolean;
  host: HTMLElement | null;
  open: boolean;
  show: (open: boolean) => void;
  select: (event: MouseEvent<HTMLAnchorElement>, room: ChatRoom) => void;
  table: () => void;
};
function Gainers({ show }: { show: () => void }) {
  const [data, setData] = useState<GainersTableData | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>,
      next = 0;
    const schedule = () => {
      clearTimeout(timer);
      if (!controller.signal.aborted && document.visibilityState === "visible")
        timer = setTimeout(read, Math.max(0, next - Date.now()));
    };
    async function read() {
      next = Infinity;
      try {
        const r = await fetch("/api/chat/gainers/table", { cache: "no-store", signal: controller.signal });
        if (!r.ok) throw Error();
        const body = await r.json();
        if (!Array.isArray(body?.rows)) throw Error();
        setData({ ...body, rows: sortRows(body.rows, { key: "change", dir: "desc" }) });
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        next = Date.now() + 15000;
        schedule();
      }
    }
    const visible = () => {
      if (Number.isFinite(next)) schedule();
    };
    schedule();
    document.addEventListener("visibilitychange", visible);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  return (
    <section className={s.table} data-juniper-gainers>
      <header>
        <strong>Top gainers</strong>
        <a
          href="/chat?page=gainers-table"
          data-chat-gainers-table
          onClick={(e) => {
            e.preventDefault();
            show();
          }}
        >
          Show all{data ? " " + data.rows.length : ""}
        </a>
      </header>
      {!data
        ? failed
          ? "Gainers unavailable"
          : "Loading…"
        : !data.rows.length
          ? "No gainers yet"
          : data.rows.slice(0, 5).map((row, i) => (
              <div key={row.sym}>
                <small>{i + 1}</small>
                <b>${row.sym}</b>
                <span>{priceLabel(row.quote)}</span>
                <strong data-change={changeTone(row.quote)}>{changeLabel(row.quote)}</strong>
              </div>
            ))}
    </section>
  );
}
function subscribeWidth(update: () => void) {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}
export default function Navigation(p: Props) {
  const { show, open } = p;
  const width = useSyncExternalStore(
    subscribeWidth,
    () => window.innerWidth,
    () => 0,
  );
  const dm = useSyncExternalStore(subscribeUnreadDms, readUnreadDms, () => 0);
  const rooms = p.rows.map((r) => r.slug);
  const unknown = p.stage
    ? rooms.filter((r) => r !== p.room && isStageRoom(r) && p.known[r] === undefined)
    : [];
  // The status endpoint takes at most eight stage rooms per request.
  const first = useStageLiveRooms(unknown.slice(0, 8));
  const rest = useStageLiveRooms(unknown.slice(8));
  const live = p.stage
    ? liveRoom(
        rooms,
        p.room,
        p.here,
        (r) => r !== p.room && (p.known[r] ?? (first.live.has(r) || rest.live.has(r))),
      )
    : undefined;
  const label = live === "main" ? "LB Room" : p.rows.find((r) => r.slug === live)?.label;
  const { desktop, studio, table, phoneWatch } = pieces(width, p.phone, p.active, p.gainers, live);
  const order = rooms.join(",");
  const elsewhere = live && (!p.active || live !== p.room);
  const list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [fit, setFit] = useState(0);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const items = Array.from(node.children) as HTMLElement[];
    const strip = node.parentElement!;
    const controls = Array.from(strip.children).filter((item) => item !== node);
    const measure = () => {
      const css = getComputedStyle(strip);
      const reserved = controls.reduce((sum, item) => sum + item.getBoundingClientRect().width, 0);
      const available =
        strip.clientWidth -
        parseFloat(css.paddingLeft) -
        parseFloat(css.paddingRight) -
        parseFloat(css.columnGap) * controls.length -
        reserved -
        1;
      setFit(
        fitRooms(
          items.map((item) => item.getBoundingClientRect().width),
          available,
        ),
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    controls.forEach((item) => observer.observe(item));
    items.forEach((item) => observer.observe(item));
    measure();
    return () => observer.disconnect();
  }, [desktop, order, elsewhere, p.dms, p.studio]);
  useEffect(() => {
    if (!desktop) return;
    const reveal = () => show(true);
    window.addEventListener(CHAT_SHOW_DMS_EVENT, reveal);
    return () => window.removeEventListener(CHAT_SHOW_DMS_EVENT, reveal);
  }, [desktop, show]);
  useEffect(() => {
    if (!desktop || !open) return;
    const nav = more.current?.closest("main")?.querySelector<HTMLElement>("nav#chat-room-navigation");
    nav?.querySelector<HTMLElement>("button,a")?.focus({ preventScroll: true });
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        show(false);
        more.current?.focus();
      }
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [desktop, open, show]);
  const watch =
    live && p.phone && live === p.room && p.watchHere ? (
      <button data-juniper-watch onClick={p.watchHere}>
        Watch
      </button>
    ) : (
      live && (
        <a data-juniper-watch {...stageWatchLink(live)} onClick={(e) => stageWatchClick(e, live)}>
          Watch
        </a>
      )
    );
  if (!desktop)
    return phoneWatch && p.host
      ? createPortal(
          <div className={s.phone}>
            <b>On air</b>
            <span>· {label}</span>
            {watch}
          </div>,
          p.host,
        )
      : null;
  return (
    <>
      <nav className={s.strip} aria-label="Room shortcuts" data-juniper-strip>
        <div className={s.rooms} ref={list}>
          {p.rows.map(({ slug, label }, i) => (
            <a
              key={slug}
              href={"/chat?room=" + slug}
              data-room-link={slug}
              data-unread={!!p.counts?.[slug] || undefined}
              aria-current={p.active && slug === p.room ? "page" : undefined}
              aria-hidden={i >= fit || undefined}
              tabIndex={i >= fit ? -1 : 0}
              title={label}
              onClick={(e) => p.select(e, slug)}
            >
              <Icon name={slug} />
              <span>{slug === "main" ? "LB Room" : label}</span>
            </a>
          ))}
        </div>
        {p.dms && (
          <button
            onClick={() => {
              show(true);
              requestAnimationFrame(() => window.dispatchEvent(new Event(CHAT_SHOW_DMS_EVENT)));
            }}
          >
            <Icon name="chat" />
            Direct messages{dm > 0 && <b>{dm}</b>}
          </button>
        )}
        {p.studio && (
          <a href={"/chat/studio?room=" + p.studio}>
            <Icon name="video" />
            The Studio
          </a>
        )}
        <button
          ref={more}
          aria-expanded={open}
          aria-controls="chat-room-navigation"
          onClick={() => show(!open)}
        >
          <Icon name="more" />
          More
        </button>
        {live && elsewhere && (
          <a className={s.live} href={"/chat?room=" + live} onClick={(e) => p.select(e, live)}>
            <span>On air in {label}</span>
          </a>
        )}
      </nav>
      {open && (
        <button
          className={s.shade}
          aria-label="Close room list"
          onClick={() => {
            show(false);
            more.current?.focus();
          }}
        />
      )}
      {p.showRail && (studio || table) && (
        <aside className={s.rail} data-juniper-rail>
          {studio && (
            <section>
              <div className={s.screen}>
                {!elsewhere && <b>On air</b>}
                <Icon name="video" size={38} />
              </div>
              <footer>
                <div>
                  <strong>The Studio</strong>
                  <br />
                  Live in {label}
                </div>
                {watch}
              </footer>
            </section>
          )}
          {table && <Gainers show={p.table} />}
        </aside>
      )}
    </>
  );
}
