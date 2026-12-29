"use client";
import StyledText from "./StyledText";
import { chatTimestamp, chatTimestampTitle } from "@/lib/chatTimestamp";
import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { stageNoticeAuthor } from "@/lib/chatStageNotice";
import { CHAT_ROOMS, type ChatRoom } from "@/lib/publicChat";
import { chatSearchScopes } from "@/lib/chatSearchScopes";
import styles from "./ChatSearch.module.css";
import MessageFold from "./MessageFold";
import { useChatNameLabel, useChatTimeZone } from "./ChatUpdates";
import type { ChatMessageAgent } from "@/lib/chatAgents";
import { AgentByline, agentPerson } from "./AgentByline";
import { PictureName } from "./MemberPictureView";
type Message = {
  id: string;
  member_id?: string | null;
  bot_slug?: string | null;
  agent?: ChatMessageAgent;
  room_slug: string;
  author_label: string;
  /** #410: the author's picture name, sent with the result when they have one. */
  author_avatar?: string;
  body: string;
  created_at: string;
};
// One-tap starting points for an empty search (UI-STATES).
const SEARCH_EXAMPLES = ["taking profits", "earnings", "short squeeze", "Fed"];

// A tap or click anywhere on a result opens it, except on its own buttons or while selecting text.
function openOnClick(event: MouseEvent<HTMLElement>, open: () => void) {
  if ((event.target as HTMLElement).closest("button, a, input, select, textarea")) return;
  if (window.getSelection()?.toString()) return;
  open();
}

export default function ChatSearch({
  room,
  allowedRooms,
  request,
  onRequestTaken,
  canUseSemanticSearch = true,
  onOpen,
  canOpen,
}: {
  request?: { query: string; run?: boolean };
  onRequestTaken: (request: { query: string }) => void;
  room: ChatRoom;
  allowedRooms: readonly ChatRoom[];
  /** #549: false for public-webinar-only sign-ins (keyword search only, no paid embeddings). */
  canUseSemanticSearch?: boolean;
  /** Opens the room (or thread) a result came from at that message. */
  onOpen?: (message: Message) => void;
  canOpen?: (room: string) => boolean;
}) {
  const queryId = useId();
  const options = chatSearchScopes(allowedRooms);
  const nameLabel = useChatNameLabel();
  const timeZone = useChatTimeZone();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<string>(
    options.some((option) => option.value === room) ? room : (options[0]?.value ?? "social"),
  );
  const [mode, setMode] = useState(canUseSemanticSearch ? "meaning" : "keywords");
  const [searched, setSearched] = useState<{ q: string; room: string; mode: string } | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [context, setContext] = useState<{ id: string; messages: Message[] } | null>(null);
  const [contextBusy, setContextBusy] = useState(false);
  // #414: a result's author name opens the larger view of that person (it does not open the result).
  const author = (m: Message) => {
    const agent = m.bot_slug ? undefined : m.agent;
    if (agent) {
      return (
        <>
          <PictureName className={styles.author} person={agentPerson(agent)}>
            {agent.name}
          </PictureName>
          <AgentByline agent={agent} />
        </>
      );
    }
    const name = nameLabel(m.bot_slug ? null : m.member_id, stageNoticeAuthor(m.bot_slug, m.body) ?? m.author_label);
    return (
      <PictureName
        className={styles.author}
        person={{
          memberId: m.bot_slug ? null : m.member_id,
          path: m.author_avatar,
          bot: !!m.bot_slug,
          buddy: m.bot_slug === "buddy",
          name,
          colorKey: m.member_id ?? m.author_label,
        }}
      />
    );
  };
  const controller = useRef<AbortController | null>(null);
  const contextController = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      controller.current?.abort();
      contextController.current?.abort();
    },
    [],
  );
  function changeScope(value: string) {
    controller.current?.abort();
    contextController.current?.abort();
    setScope(value);
    setSearched(null);
    setMessages([]);
    setMore(false);
    setContext(null);
    setBusy(false);
    setContextBusy(false);
    setError("");
    if (searched) void search(false, { q: searched.q, room: value, mode });
  }
  async function search(append = false, selected?: { q: string; room: string; mode: string }) {
    const request = selected ?? (append ? searched : { q: query.trim(), room: scope, mode });
    if (!request || request.q.length < 2 || !options.some((option) => option.value === request.room)) return;
    controller.current?.abort();
    contextController.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError("");
    setContext(null);
    setContextBusy(false);
    if (!append) {
      setMessages([]);
      setMore(false);
      setSearched(request);
    }
    const params = new URLSearchParams(request);
    const last = append ? messages.at(-1) : null;
    if (last) {
      params.set("before", last.created_at);
      params.set("beforeId", last.id);
    }
    try {
      const response = await fetch(`/api/chat/search?${params}`, { signal: abort.signal, cache: "no-store" });
      if (!response.ok)
        throw new Error(
          response.status === 429
            ? "You’ve reached the hourly limit for meaning searches. Try Words & phrases, or come back later."
            : response.status === 401
              ? "Please sign in again to search."
              : "Search is unavailable. Please try again.",
        );
      const data = await response.json();
      if (abort.signal.aborted) return;
      setMessages((old) => (append ? [...old, ...data.messages] : data.messages));
      setMore(data.hasMore);
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : "Search failed.");
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }
  // The newest search(), for the effect below: it runs a query handed in from outside once, with
  // the scope and mode on screen at that moment.
  const runRequested = useRef<(q: string) => void>(() => {});
  runRequested.current = (q: string) => {
    void search(false, { q, room: scope, mode });
  };
  const consumed = useRef<typeof request>(undefined);
  useEffect(() => {
    if (!request || consumed.current === request) return;
    setQuery(request.query);
    document.getElementById(queryId)?.focus();
    if (!request.run) return;
    const timer = window.setTimeout(() => {
      consumed.current = request;
      runRequested.current(request.query);
      onRequestTaken(request);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [request, queryId, onRequestTaken]);

  async function showContext(id: string) {
    contextController.current?.abort();
    const abort = new AbortController();
    contextController.current = abort;
    setContext({ id, messages: [] });
    setContextBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/chat/search/context?id=${id}`, {
        signal: abort.signal,
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Could not load the conversation. Please try again.");
      const data = await response.json();
      if (!abort.signal.aborted) setContext({ id, messages: data.messages });
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : "Could not load conversation.");
    } finally {
      if (!abort.signal.aborted) setContextBusy(false);
    }
  }
  const openable = (m: Message) => !!onOpen && (canOpen?.(m.room_slug) ?? true);
  // Results stay as they are, so reopening search returns to them.
  const goTo = (m: Message) => onOpen?.(m);
  function submit(event: FormEvent) {
    event.preventDefault();
    void search();
  }
  return (
    <section className={styles.search} aria-label="Search chat">
      <form onSubmit={submit} className={styles.form}>
        <label htmlFor={queryId}>Search conversations</label>
        <div className={styles.controls}>
          <input
            id={queryId}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            minLength={2}
            maxLength={200}
            required
            placeholder={
              mode === "meaning"
                ? "What were people saying about taking profits?"
                : "Ticker, member, or phrase…"
            }
          />
          {canUseSemanticSearch ? (
            <select aria-label="Search method" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="meaning">Meaning + words</option>
              <option value="keywords">Words &amp; phrases</option>
            </select>
          ) : null}
          <select aria-label="Search room" value={scope} onChange={(e) => changeScope(e.target.value)}>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button disabled={busy || !options.length || query.trim().length < 2}>Search</button>
        </div>
        <p>
          {mode === "meaning"
            ? "Find up to 20 relevant messages using AI-assisted search. New messages may take a few minutes to appear. Use Words & phrases for exact terms."
            : "Search saved messages in the selected rooms by words or phrases."}{" "}
          Private messages are excluded.
        </p>
      </form>
      <div className={styles.results} aria-busy={busy || contextBusy}>
        {error ? <p role="alert">{error}</p> : null}
        {context ? (
          <>
            <button
              type="button"
              onClick={() => {
                contextController.current?.abort();
                setContextBusy(false);
                setContext(null);
              }}
            >
              ← Back to results
            </button>
            <h2>Conversation around this message</h2>
            {contextBusy ? (
              <p role="status">Loading conversation…</p>
            ) : !context.messages.length ? (
              <p>This message is no longer available.</p>
            ) : (
              context.messages.map((m) => (
                <article
                  key={m.id}
                  data-target={m.id === context.id}
                  data-openable={openable(m) || undefined}
                  onClick={openable(m) ? (event) => openOnClick(event, () => goTo(m)) : undefined}
                >
                  <small>
                    {author(m)} · {CHAT_ROOMS.find((room) => room.slug === m.room_slug)?.label ?? m.room_slug}{" "}
                    ·{" "}
                    <time dateTime={m.created_at} title={chatTimestampTitle(m.created_at, timeZone)}>
                      {chatTimestamp(m.created_at, undefined, timeZone ? { timeZone } : undefined)}
                    </time>
                  </small>
                  <MessageFold body={m.body}><StyledText text={m.body} /></MessageFold>
                  {m.id === context.id && openable(m) ? (
                    <button type="button" onClick={() => goTo(m)}>
                      Go to message in chat
                    </button>
                  ) : null}
                </article>
              ))
            )}
          </>
        ) : (
          <>
            <p role="status">
              {busy
                ? "Searching…"
                : searched
                  ? `${messages.length}${more ? "+" : ""} results for “${searched.q}”`
                  : "Find a conversation from earlier today—or months ago."}
            </p>
            {!busy && !searched && (
              <div className={styles.examples} aria-label="Example searches">
                {SEARCH_EXAMPLES.map((example) => (
                  <button
                    key={example}
                    type="button"
                    disabled={!options.length}
                    onClick={() => {
                      setQuery(example);
                      void search(false, { q: example, room: scope, mode });
                    }}
                  >
                    {example}
                  </button>
                ))}
              </div>
            )}
            {messages.map((m) => (
              <article
                key={m.id}
                data-openable={openable(m) || undefined}
                onClick={openable(m) ? (event) => openOnClick(event, () => goTo(m)) : undefined}
              >
                <small>
                  {author(m)} · {CHAT_ROOMS.find((room) => room.slug === m.room_slug)?.label ?? m.room_slug} ·{" "}
                  <time dateTime={m.created_at} title={chatTimestampTitle(m.created_at, timeZone)}>
                    {chatTimestamp(m.created_at, undefined, timeZone ? { timeZone } : undefined)}
                  </time>
                </small>
                <MessageFold body={m.body}><StyledText text={m.body} /></MessageFold>
                <div className={styles.actions}>
                  <button type="button" onClick={() => void showContext(m.id)}>
                    View conversation →
                  </button>
                  {openable(m) ? (
                    <button type="button" onClick={() => goTo(m)}>
                      Go to message
                    </button>
                  ) : null}
                </div>
              </article>
            ))}
            {more ? (
              <button type="button" disabled={busy} onClick={() => void search(true)}>
                Load more
              </button>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
