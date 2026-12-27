export const BUSY_MSG = "Please try again in a moment.";
export const SIGNED_OUT_MSG = "You are signed out. Sign in to chat again, then come back here.";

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
): Promise<YourAiApiResult<T>> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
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
      return { kind: "error", message: "" };
    }
    return { kind: "error", message: "Could not reach the Booker App. Try again." };
  }
}
