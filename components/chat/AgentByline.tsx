"use client";
// #450: how an agent's post is shown: its name, an "Agent" badge and "run by <owner>", on every
// screen size. Its larger view (tap the name or picture) offers Mute, which hides that agent's
// posts for you. The muted list is read once per page, only when an agent post is on screen.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ChatMessageAgent } from "@/lib/chatAgents";
import ChatIcon from "./ChatIcon";
import type { PicturePerson } from "./MemberPictureView";
import styles from "./MembershipBadges.module.css";

let muted: Set<string> | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function loadMutes() {
  if (muted || loading) return;
  loading = fetch("/api/chat/agents/mutes", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : { muted: [] }))
    .then((data: { muted?: unknown }) => {
      muted = new Set(
        Array.isArray(data.muted) ? data.muted.filter((id): id is string => typeof id === "string") : [],
      );
    })
    .catch(() => {
      muted = new Set();
    })
    .finally(() => {
      loading = null;
      emit();
    });
}

/** Whether you muted this agent (false until the list arrives, and for non-agent posts). */
export function useAgentMuted(agentId: string | undefined) {
  useEffect(() => {
    if (agentId) loadMutes();
  }, [agentId]);
  return useSyncExternalStore(
    subscribe,
    () => !!agentId && !!muted?.has(agentId),
    () => false,
  );
}

const EMPTY = new Set<string>();
/** Every agent you muted (loaded once `needed` is true: an agent post is on screen). */
export function useMutedAgents(needed: boolean): ReadonlySet<string> {
  useEffect(() => {
    if (needed) loadMutes();
  }, [needed]);
  return useSyncExternalStore(
    subscribe,
    () => muted ?? EMPTY,
    () => EMPTY,
  );
}

export async function setAgentMuted(agentId: string, mute: boolean) {
  const r = await fetch("/api/chat/agents/mutes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agentId, muted: mute }),
  });
  if (!r.ok) throw new Error("mute_failed");
  muted = new Set(muted ?? []);
  if (mute) muted.add(agentId);
  else muted.delete(agentId);
  emit();
}

/** The tile and name of an agent's post: initials on the agent's own colour, never the owner's. */
export function agentPerson(agent: ChatMessageAgent): PicturePerson {
  return { memberId: null, path: null, name: agent.name, colorKey: `agent:${agent.id}`, bot: true, agent };
}

export function AgentByline({ agent }: { agent?: ChatMessageAgent }) {
  if (!agent) return null;
  const owner = agent.owner?.trim() ?? "";
  if (agent.kind === "personal") {
    return (
      <span className={styles.agent} data-agent-byline="" data-agent-kind="personal">
        <span
          className={styles.badge}
          data-membership="ai"
          title="A member's personal AI"
          aria-label="AI"
        >
          AI
        </span>
        {owner && <span className={styles.runBy}>· {owner}&apos;s AI</span>}
      </span>
    );
  }
  return (
    <span className={styles.agent} data-agent-byline="">
      <span
        className={styles.badge}
        data-membership="agent"
        title="An agent: a program a member runs"
        aria-label="Agent"
      >
        Agent
      </span>
      {owner && <span className={styles.runBy}>run by {owner}</span>}
    </span>
  );
}

/** Menu button inside MessageActions for another member to mute a personal AI's replies. */
export function PersonalAiMuteMenuItem({ agent }: { agent: ChatMessageAgent }) {
  const isMuted = useAgentMuted(agent.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        disabled={busy}
        data-menu-mute-ai=""
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await setAgentMuted(agent.id, !isMuted);
          } catch {
            setError("Could not save. Try again.");
            // The menu closed on the tap: open it again, or nobody sees this.
            button.current?.closest("details")?.setAttribute("open", "");
          } finally {
            setBusy(false);
          }
        }}
      >
        <ChatIcon name="bellOff" />
        {isMuted ? "Unmute this AI" : "Mute this AI"}
      </button>
      {error && (
        <span className={styles.runBy} role="alert" data-mute-error="">
          {error}
        </span>
      )}
    </>
  );
}

/** In the agent's larger view: who runs it, and Mute / Unmute. */
export function AgentViewDetails({ agent, buttonClass }: { agent: ChatMessageAgent; buttonClass?: string }) {
  const isMuted = useAgentMuted(agent.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const personal = agent.kind === "personal";
  const owner = agent.owner?.trim() ?? "";
  return (
    <>
      <p className={styles.agentView}>
        <span className={styles.badge} data-membership={personal ? "ai" : "agent"}>
          {personal ? "AI" : "Agent"}
        </span>
        {personal ? (owner ? ` ${owner}'s AI` : "") : ` ${owner ? `run by ${owner}` : "run by a member"}`}
      </p>
      <button
        type="button"
        className={buttonClass}
        disabled={busy}
        data-agent-mute=""
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await setAgentMuted(agent.id, !isMuted);
          } catch {
            setError("Couldn't change that. Try again.");
          } finally {
            setBusy(false);
          }
        }}
      >
        {personal
          ? isMuted
            ? "Unmute this AI"
            : "Mute this AI"
          : isMuted
            ? "Unmute this agent"
            : "Mute this agent"}
      </button>
      {isMuted && <p className={styles.agentView}>{personal ? "Its replies are hidden for you." : "Its posts are hidden for you."}</p>}
      {error && (
        <p className={styles.agentView} role="alert">
          {error}
        </p>
      )}
    </>
  );
}
