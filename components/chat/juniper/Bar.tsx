import { useEffect, useRef, type ReactNode } from "react";
import { chooseDualView } from "@/lib/chatDualView";
import type { ChatMember } from "@/lib/chatDirectMessages";
import type { PublicChatMessage } from "@/lib/publicChat";
import { AvatarTile } from "../ChatAvatar";
import ChatHeaderMenu from "../ChatHeaderMenu";
import ChatActivityBell from "../ChatActivityBell";
import { useSharedChatActivity } from "../ChatActivityContext";
import Icon from "./Icon";
import s from "./Juniper.module.css";

type Guard = () => boolean;
export function Brand({ guard }: { guard?: Guard }) {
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
        <Icon name="chat" />
      </i>
      Booker App
    </a>
  );
}
export function Face({ member }: { member?: ChatMember | null }) {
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
  online,
  messages,
}: {
  online: Set<string>;
  messages: readonly PublicChatMessage[];
}) {
  const seen = new Set<string>();
  const faces = [];
  for (let i = messages.length - 1; i >= 0 && faces.length < 4; i--) {
    const m = messages[i],
      id = m.member_id;
    if (!id || m.bot_slug || m.agent || !online.has(id) || seen.has(id)) continue;
    seen.add(id);
    faces.push(
      <AvatarTile
        key={id}
        className={s.face}
        name={m.author_label}
        memberId={id}
        path={m.author_avatar}
        colorKey={id}
      />,
    );
  }
  return (
    <>
      <span className={s.faces}>{faces}</span>
      <Icon name="club" />
      Members
    </>
  );
}
export function Card({ name }: { name: string }) {
  return (
    <>
      <Icon name={name} />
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
  view: "Single" | "Dual" | "Quad" | "Six";
  guard?: Guard;
  member?: ChatMember | null;
  children?: ReactNode;
  actions?: ReactNode;
  search?: (q: string) => void;
  updates?: boolean;
  superstar?: boolean;
};
export default function Bar({ view, guard, member, children, actions, search, updates, superstar }: Props) {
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
      <div className={s.brandSlot}>
        <Brand guard={guard} />
      </div>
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
        <input maxLength={200} ref={field} aria-label="Search messages" placeholder="Search messages" />
        <button aria-label="Open message search">
          <Icon name="search" size={17} />
        </button>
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
            {v}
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
