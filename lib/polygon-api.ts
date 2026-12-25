/**
 * How long one Polygon request may take. Every caller of polygonFetch answers a person who is
 * waiting on a page or a button (quotes, level 2, trades, the status check, the alert ticket's
 * price), and a normal answer takes well under a second, so 8 seconds is a slow Polygon, not a
 * busy one. Without a limit a stalled Polygon held the whole request until the platform cut it off.
 */
export const POLYGON_FETCH_TIMEOUT_MS = 8_000;

/** True for the error fetch raises when its AbortSignal.timeout fires (while connecting or reading). */
export function isFetchTimeout(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "TimeoutError" || name === "AbortError";
}

export async function polygonFetch<T>(path: string): Promise<T> {
  const key = process.env.POLYGON_API_KEY;

  if (!key) {
    throw new Error("POLYGON_API_KEY not configured");
  }

  try {
    const res = await fetch(`https://api.polygon.io${path}`, {
      headers: {
        Authorization: `Bearer ${key}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(POLYGON_FETCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Polygon ${path} returned ${res.status}: ${body}`);
    }

    return await res.json();
  } catch (error) {
    // A timeout is thrown as the same plain Error the callers already handle for a failed request.
    if (isFetchTimeout(error))
      throw new Error(`Polygon ${path} timed out after ${POLYGON_FETCH_TIMEOUT_MS / 1000}s`);
    throw error;
  }
}
