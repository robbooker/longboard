// The address a request came from, read from the reverse proxy's headers. Shared: it belongs to no
// chat area (the sign-in doors, the webinar routes and Rob Booker TV all use it). Moved as it was
// from lib/members/join.ts. No imports, no database, no network.

/** Extract client IP from reverse-proxy headers (same order as newsletter & csp-report routes). */
export function clientIpFromHeaders(headers: Pick<Headers, "get">): string {
  const forwarded = headers.get("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  return first || headers.get("x-real-ip")?.trim() || "unknown";
}
