import { useEffect, useRef, type ReactNode } from "react";
import { chooseDualView } from "@/lib/chatDualView";
import type { ChatMember } from "@/lib/chatDirectMessages";
import type { PublicChatMessage } from "@/lib/publicChat";
import { AvatarTile } from "../ChatAvatar";
import ChatHeaderMenu from "../ChatHeaderMenu";
import ChatActivityBell from "../ChatActivityBell";
import { useSharedChatActivity } from "../ChatActivityContext";
import Icon from "./Icon";
import { recentOnline } from "./layout";
import { layoutStyles } from "./styles";

type Guard = () => boolean;
export function Brand({ guard, theme }: { guard?: Guard; theme?: string }) {
  const s = layoutStyles(theme);
  return (
    <a
      className={s.logo}
      href="/chat"
      data-juniper-logo
      onClick={(e) => {
        if (guard && !guard()) e.preventDefault();
        else chooseDualView(false);
      }}
    >
      <i>
        {theme === "alder" ? "BA" : theme === "rowan" ? "B" : <Icon name="chat" />}
      </i>
      Booker App
    </a>
  );
}
export function Face({ member, theme }: { member?: ChatMember | null; theme?: string }) {
  const s = layoutStyles(theme);
  return (
    <>
      <Icon name="menu" />
      <AvatarTile
        className={s.face}
        memberId={member?.id}
        path={member?.avatar_path}
        colorKey={member?.id ?? "guest"}
        name={member?.display_name || "Guest"}
      />
    </>
  );
}
export function Members({
  theme,
  online,
  count,
  messages,
}: {
  theme?: string;
  online: Set<string>;
  count?: number;
  messages: readonly PublicChatMessage[];
}) {
  const s = layoutStyles(theme);
  const faces = recentOnline(online, messages, 4).map(([id, m]) => (
    <AvatarTile key={id} className={s.face} name={m.author_label} memberId={id} path={m.author_avatar} colorKey={id} />
  ));
  return (
    <>
      <span className={s.faces}>{faces}</span>
      {theme === "rowan" && count !== undefined ? count + " online" : <><Icon name="club" />Members</>}
    </>
  );
}
export function Card({ name, theme, number }: { name: string; theme: string; number: number }) {
  const s = layoutStyles(theme);
  return (
    <>
      {theme === "juniper" ? <Icon name={name} /> : <span className={s.number}>{number}</span>}
      <span className={s.typing}>
        <Icon name="edit" size={14} />
        Typing here
      </span>
    </>
  );
}
function Bell({ updates, superstar }: { updates: boolean; superstar: boolean }) {
  const a = useSharedChatActivity();
  return (
    <ChatActivityBell
      data={a.data}
      error={a.error}
      read={a.read}
      productUpdates={updates}
      canAccessSuperstar={superstar}
    />
  );
}
type Props = {
  theme: string;
  locationLabel?: string;
  jump?: () => void;
  view: "Single" | "Dual" | "Quad" | "Six";
  guard?: Guard;
  member?: ChatMember | null;
  children?: ReactNode;
  actions?: ReactNode;
  search?: (q: string) => void;
  updates?: boolean;
  superstar?: boolean;
};
export default function Bar({ theme, locationLabel, jump, view, guard, member, children, actions, search, updates, superstar }: Props) {
  const s = layoutStyles(theme);
  const field = useRef<HTMLInputElement>(null);
  const initial = useRef(search);
  useEffect(() => {
    if (!initial.current || !location.hash.startsWith("#search-messages=")) return;
    const query = new URLSearchParams(location.hash.slice(1)).get("search-messages") ?? "";
    history.replaceState(history.state, "", location.pathname + location.search);
    initial.current(query);
  }, []);
  return (
    <div className={s.bar} data-juniper-bar={view}>
      {(theme !== "rowan" || view !== "Single") && <div className={s.brandSlot}>
        <Brand theme={theme} guard={guard} />
      </div>}
      {theme === "rowan" && <div className={s.crumb}>
        {view === "Single" ? <><span>Rooms</span> › {locationLabel}</> : <><Icon name={view} size={15} />{view} view</>}
      </div>}
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const query = field.current?.value ?? "";
          if (search) search(query);
          else if (!guard || guard())
            location.assign("/chat#" + new URLSearchParams({ "search-messages": query }));
        }}
      >
        <input maxLength={200} ref={field} aria-label="Search messages" placeholder={theme === "rowan" ? "Search or jump to" : "Search messages"} />
        <button aria-label="Open message search">
          <Icon name="search" size={17} />
        </button>
        {theme === "rowan" && jump && <button type="button" onClick={jump} aria-label="Jump to room">
          <kbd>Ctrl</kbd><kbd>K</kbd>
        </button>}
      </form>
      <nav aria-label="Chat view">
        {(["Single", "Dual", "Quad", "Six"] as const).map((v) => (
          <a
            key={v}
            aria-current={view === v ? "page" : undefined}
            href={v === "Single" ? "/chat" : "/chat/" + v.toLowerCase()}
            onClick={(e) => {
              if (v === view || (guard && !guard())) e.preventDefault();
              else if (v === "Single") chooseDualView(false);
            }}
          >
            {theme === "rowan" && <Icon name={v} size={14} />}{v}
          </a>
        ))}
      </nav>
      {member && view !== "Six" && view !== "Single" && <Bell updates={!!updates} superstar={!!superstar} />}
      {children}
      {actions && (
        <div className={s.account}>
          <ChatHeaderMenu trigger={<Icon name="menu" />}>
            {(close) => (
              <div className={s.actions} onClick={close}>
                {actions}
              </div>
            )}
          </ChatHeaderMenu>
          <div className={s.profile}>
            <button
              aria-label="Profile settings"
              onClick={() => window.dispatchEvent(new Event("chat-open-profile-settings"))}
            >
              Profile settings
            </button>
            <AvatarTile
              className={s.face}
              memberId={member?.id}
              path={member?.avatar_path}
              colorKey={member?.id ?? "guest"}
              name={member?.display_name || "Guest"}
            />
          </div>
        </div>
      )}
    </div>
  );
}
