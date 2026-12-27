export const BUSY_MSG = "Please try again in a moment.";
export const SIGNED_OUT_MSG = "You are signed out. Sign in to chat again, then come back here.";
export const DEFAULT_TIMEOUT_MS = 15_000;
export const SEND_TIMEOUT_MS = 20_000;

export type YourAiApiResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "unauthorized"; message: string }
  | { kind: "forbidden"; message: string; step: boolean }
  | { kind: "not_found" }
  | { kind: "error"; message: string; status?: number; reason?: string };

const DEFAULT_FORBIDDEN = "Your current membership does not include this feature.";

export async function postYourAi<T>(
  path: "/api/ai/settings" | "/api/ai/chat" | "/api/ai/admin",
  body: Record<string, unknown>,
  signal?: AbortSignal,
  fallbackForbidden = DEFAULT_FORBIDDEN,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<YourAiApiResult<T>> {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) return { kind: "error", message: "" };
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (res.status === 404) return { kind: "not_found" };
    const data = await res.json().catch(() => null);
    if (res.status === 401) {
      const msg =
        typeof data?.error === "string" && data.error.trim() && data.error !== "temporarily_unavailable"
          ? data.error
          : SIGNED_OUT_MSG;
      return { kind: "unauthorized", message: msg };
    }
    if (res.status === 403) {
      const msg = typeof data?.error === "string" && data.error.trim() ? data.error : fallbackForbidden;
      return { kind: "forbidden", message: msg, step: typeof data?.reason === "string" };
    }
    if (!res.ok || !data || typeof data !== "object") {
      const raw = typeof data?.error === "string" ? data.error.trim() : "";
      const reason = typeof data?.reason === "string" ? data.reason : undefined;
      return {
        kind: "error",
        message: !raw || raw === "temporarily_unavailable" ? BUSY_MSG : raw,
        status: res.status,
        reason,
      };
    }
    return { kind: "ok", data: data as T };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      if (timedOut && !signal?.aborted) {
        return { kind: "error", message: "Could not reach the Booker App. Try again." };
      }
      return { kind: "error", message: "" };
    }
    return { kind: "error", message: "Could not reach the Booker App. Try again." };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onExternalAbort);
  }
}
