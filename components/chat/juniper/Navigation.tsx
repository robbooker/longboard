import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { createPortal } from "react-dom";
import { isStageRoom } from "@/lib/chatStageLive";
import { stageWatchLink, stageWatchClick } from "@/lib/chatStageWindow";
import { AvatarTile } from "../ChatAvatar";
import type { ChatRoom, PublicChatMessage } from "@/lib/publicChat";
import {
  changeLabel,
  changeTone,
  priceLabel,
  sortRows,
  type GainersTableData,
} from "@/lib/chatGainersFacts";
import { useStageLiveRooms } from "../hooks/useStageLiveRooms";
import { liveRoom, pieces } from "./layout";
import Icon from "./Icon";
import { layoutStyles } from "./styles";

type Row = { slug: ChatRoom; label: string };
type Props = {
  theme?: string;
  onlineRows?: [string, PublicChatMessage][];
  rows: Row[];
  room: ChatRoom;
  active: boolean;
  navRef: RefObject<HTMLElement | null>;
  onLive: (room?: ChatRoom) => void;
  gainers: boolean;
  stage: boolean;
  here: boolean;
  known: Partial<Record<ChatRoom, boolean>>;
  watchHere?: () => void;
  showRail: boolean;
  phone: boolean;
  host: HTMLElement | null;
  table: () => void;
};
function Gainers({ show, theme }: { show: () => void; theme?: string }) {
  const s = layoutStyles(theme);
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
          {theme === "alder" ? "Full table" : theme === "rowan" ? "View all" : "Show all" + (data ? " " + data.rows.length : "")}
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
  const s = layoutStyles(p.theme);
  const { navRef, onLive } = p;
  const width = useSyncExternalStore(
    subscribeWidth,
    () => window.innerWidth,
    () => 0,
  );
  const [navWidth, setNavWidth] = useState(240);
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || p.phone) return;
    const measure = () => setNavWidth(nav.getBoundingClientRect().width);
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    measure();
    return () => observer.disconnect();
  }, [navRef, p.phone]);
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
  const { desktop, studio, table, phoneWatch } = pieces(width, p.phone, p.active, p.gainers || !!p.onlineRows?.length, live, navWidth, p.theme);
  // Which rooms are live is asked again when a room opens: keep the last answer until this one is in.
  useEffect(() => {
    if (!desktop || live) return onLive(desktop ? live : undefined);
    const timer = setTimeout(() => onLive(undefined), 3000);
    return () => clearTimeout(timer);
  }, [desktop, live, onLive]);
  const people = table ? p.onlineRows : undefined;
  const watch =
    live && p.phone && live === p.room && p.watchHere ? (
      <button data-juniper-watch onClick={p.watchHere}>
        Watch
      </button>
    ) : (
      live && (
        <a data-juniper-watch data-layout-watch={p.theme !== "juniper" || undefined} {...stageWatchLink(live)} onClick={(e) => stageWatchClick(e, live)}>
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
      {p.showRail && (studio || (table && p.gainers) || !!people?.length) && (
        <aside className={s.rail} data-juniper-rail data-layout-rail={p.theme !== "juniper" || undefined}>
          {studio && (
            <section>
              <div className={s.screen}>
                {(live === p.room || p.theme === "rowan") && <b>On air</b>}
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
          {table && p.gainers && <Gainers theme={p.theme} show={p.table} />}
          {!!people?.length && <section className={s.online}>
            <header>Online now</header>
            {people.map(([id, m]) => <div key={id}>
              <AvatarTile className={s.face} name={m.author_label} memberId={id} path={m.author_avatar} colorKey={id} />
              {m.author_label}
            </div>)}
          </section>}
        </aside>
      )}
    </>
  );
}
