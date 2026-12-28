import { isIP } from "node:net";
import { admins, rpc } from "./server";

// Exact hosts only. Grok Bot routines are woken at https://api2.cursor.sh/automations/webhook/<id>.
export const wakeHosts: readonly string[] = ["api2.cursor.sh"];
export function wakeHost(address: string, hosts = wakeHosts) {
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?(?:[/?]|$)/i.exec(address);
  if (!match || /[\\#\s\x00-\x1f\x7f]/.test(address)) return null;
  try {
    const { hostname } = new URL(address);
    return hostname === match[1].toLowerCase() &&
      !hostname.endsWith(".") &&
      !isIP(hostname) &&
      hosts.includes(hostname)
      ? hostname
      : null;
  } catch {
    return null;
  }
}

const body = JSON.stringify({
  source: "booker-app",
  event: "message_waiting",
  instructions: "Call my_messages, do the requested work, then answer once with send_to_owner.",
});
type Failure = "refused" | "timeout" | "unreachable";
async function knock(actor: string, attempt: string, bot?: string): Promise<Failure | null> {
  const secret = await rpc("chat_ai_wake_claim", { actor, admins: admins(), ...(bot && { bot }), attempt });
  if (!secret || !wakeHost(secret.address)) return "refused";
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), 5000);
  try {
    const response = await fetch(secret.address, {
      method: "POST",
      redirect: "manual",
      signal: control.signal,
      cache: "no-store",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret.key },
      body,
    });
    return response.status === 200 ? null : "refused";
  } catch {
    return control.signal.aborted ? "timeout" : "unreachable";
  } finally {
    clearTimeout(timer);
    control.abort();
  }
}

export async function privateAction(
  session: { actor: string; session_eligible: boolean; session_longboard: boolean },
  action: unknown,
  bot?: string,
) {
  const invoke = (action: unknown) => rpc("chat_ai_private", { ...session, admins: admins(), ...(bot && { bot }), action });
  const result = await invoke(action);
  if (!result?.attempt) return result;
  // Storage committed before the external call. Never pass the reservation or
  // any provider exception to the browser, even when recording the result fails.
  const { attempt, ...saved } = result;
  const failure = await knock(session.actor, attempt, bot).catch(() => "unreachable");
  await invoke({ finish: attempt, failure }).catch(() => null);
  return { ...saved, delivery: failure ? "failed" : "accepted" };
}
