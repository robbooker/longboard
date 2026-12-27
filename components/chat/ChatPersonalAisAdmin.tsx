"use client";
import { useCallback, useEffect, useId, useState } from "react";
import {
  applyAdminPauseFallback,
  formatConnectedApp,
  formatLastSeen,
  normalizeReplyMode,
  replyModeLabel,
  type YourAiAdminAgent,
} from "@/lib/bringAi/yourAiState";
import { BUSY_MSG, postYourAi } from "./yourAi/request";
import styles from "./ChatPersonalAisAdmin.module.css";

export default function ChatPersonalAisAdmin() {
  const [state, setState] = useState<"loading" | "hidden" | "ready" | "error">("loading");
  const [agents, setAgents] = useState<YourAiAdminAgent[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const headingId = useId();

  const loadList = useCallback(async (signal?: AbortSignal, preserveOnError = false) => {
    const res = await postYourAi<{ agents: YourAiAdminAgent[] }>("/api/ai/admin", { list: true }, signal);
    if (signal?.aborted) return { ok: false as const, message: "" };
    if (res.kind === "not_found" || res.kind === "forbidden" || res.kind === "unauthorized") {
      setState("hidden");
      return { ok: false as const, message: "" };
    }
    if (res.kind === "ok") {
      setAgents(Array.isArray(res.data.agents) ? res.data.agents : []);
      setState("ready");
      return { ok: true as const };
    }
    const msg = res.message || BUSY_MSG;
    setNote(msg);
    if (!preserveOnError) setState("error");
    return { ok: false as const, message: msg };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => controller.abort();
  }, [loadList]);

  async function togglePause(agent: YourAiAdminAgent) {
    if (busyId) return;
    setBusyId(agent.id);
    setNote("");
    const nextPaused = !agent.adminPaused;
    const res = await postYourAi<{ status?: string }>("/api/ai/admin", {
      agent: agent.id,
      paused: nextPaused,
    });
    if (res.kind === "ok") {
      const refreshed = await loadList(undefined, true);
      if (refreshed.ok) {
        setNote(nextPaused ? `${agent.name} paused.` : `${agent.name} resumed.`);
      } else {
        setAgents((cur) => applyAdminPauseFallback(cur, agent.id, nextPaused));
        setNote(`${agent.name} ${nextPaused ? "paused" : "resumed"}. The list could not refresh.`);
      }
    } else if (res.kind === "not_found" || res.kind === "forbidden" || res.kind === "unauthorized") {
      setState("hidden");
    } else {
      setNote(res.message || BUSY_MSG);
    }
    setBusyId(null);
  }

  if (state === "loading" || state === "hidden") return null;

  return (
    <section className={styles.section} aria-labelledby={headingId} data-personal-ais-admin="">
      <div className={styles.headRow}>
        <h3 id={headingId} className={styles.title}>
          Personal AIs
        </h3>
        <p className={styles.privacy}>Status and counts only. Private chats are never shown here.</p>
      </div>

      {state === "error" ? (
        <p className={styles.statusLine} role="status">
          {note || "Could not load personal AIs."}
        </p>
      ) : agents.length === 0 ? (
        <p className={styles.privacy}>No member has connected a personal AI yet.</p>
      ) : (
        <ul className={styles.list}>
          {agents.map((agent) => {
            const mode = normalizeReplyMode(agent.replies);
            const appLabel = formatConnectedApp(agent.connectedApp) ?? "Not connected";
            const statusLabel = agent.adminPaused
              ? "Paused by admin"
              : agent.paused
                ? `${replyModeLabel(mode)} (paused by owner)`
                : replyModeLabel(mode);
            const isOn = !agent.adminPaused && !agent.paused && mode !== "off";
            const replyCountLabel =
              agent.replies7d === 1 ? "1 reply in 7 days" : `${agent.replies7d} replies in 7 days`;
            return (
              <li key={agent.id} className={styles.row} data-personal-ai-row={agent.name}>
                <div className={styles.info}>
                  <div className={styles.topLine}>
                    <strong>{agent.owner}</strong>
                    <span>· {agent.name}</span>
                    <span className={styles.aiMark}>AI</span>
                    <span className={`${styles.pill} ${isOn ? styles.pillOn : ""}`}>{statusLabel}</span>
                  </div>
                  <div className={styles.metaLine}>
                    <span>{appLabel}</span>
                    <span>· {replyCountLabel}</span>
                    <span>· {formatLastSeen(agent.lastSeen)}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className={`${styles.actionBtn} ${agent.adminPaused ? styles.actionBtnPrimary : ""}`}
                  disabled={busyId !== null}
                  data-personal-ai-toggle={agent.name}
                  onClick={() => void togglePause(agent)}
                >
                  {agent.adminPaused ? "Resume" : "Pause"}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {state === "ready" && note && (
        <p className={styles.statusLine} role="status">
          {note}
        </p>
      )}
    </section>
  );
}
