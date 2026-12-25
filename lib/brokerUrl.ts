/**
 * The only addresses the server will save or call for a member's broker settings.
 *
 * Alpaca: the paper and live trading hosts, over https.
 * TradeZero: TradeZero's own API host, webapi.tradezero.com (any path); or a Supabase function
 * named exactly "tradezero-proxy" (the shape the settings page asks for, on any project, no other
 * function path); or the exact address in the server setting TZ_PROXY_URL. All https. No other
 * tradezero.com host is allowed: the repo's other two (partner.tradezero.com, tradezero.com) are
 * web pages, not addresses this code calls.
 *
 * Checked when a value is saved AND every time one is used, so a value saved before this rule is
 * refused at use time. Callers also turn redirects off, so an allowed host cannot pass the request
 * on to another one.
 */
export type BrokerUrlKind = "alpaca" | "tradezero";

export const ALPACA_HOSTS: readonly string[] = ["paper-api.alpaca.markets", "api.alpaca.markets"];
export const TRADEZERO_HOSTS: readonly string[] = ["webapi.tradezero.com"];
export const TZ_PROXY_ENV = "TZ_PROXY_URL";

const SUPABASE_FUNCTION_HOST = /^[a-z0-9]{20}\.supabase\.co$/;
const SUPABASE_FUNCTION_PATH = /^\/functions\/v1\/tradezero-proxy\/?$/;
const SUPABASE_LEGACY_FUNCTION_HOST = /^[a-z0-9]{20}\.functions\.supabase\.co$/;
const SUPABASE_LEGACY_FUNCTION_PATH = /^\/tradezero-proxy\/?$/;

export const BROKER_URL_MESSAGES: Record<BrokerUrlKind, string> = {
  alpaca: "Check your Alpaca address in Settings, Broker API Keys. It must be https://paper-api.alpaca.markets/v2 or https://api.alpaca.markets/v2.",
  tradezero: "Check your TradeZero address in Settings, Broker API Keys. It must be https://webapi.tradezero.com or the https address of your tradezero-proxy function.",
};

/** Thrown when a saved address is refused at use time. The message is plain words for the person
 *  whose setting it is: the broker pages show it as their error line. */
export class BrokerAddressRefusedError extends Error {
  readonly code = "broker_address_refused";
  constructor(message: string) {
    super(message);
    this.name = "BrokerAddressRefusedError";
  }
}

export type BrokerUrlCheck = { ok: true; url: URL } | { ok: false; message: string };

function parseHttps(raw: string): URL | null {
  if (typeof raw !== "string") return null;
  // Spaces around the address are dropped, as the address parser always did.
  const value = raw.trim();
  if (value.length === 0 || value.length > 500) return null;
  // No backslashes, spaces or control characters: they are read differently by different parsers.
  if (/[\\\s\u0000-\u001f\u007f]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port !== "") return null;
  if (url.hash) return null;
  return url;
}

const stripSlash = (path: string) => path.replace(/\/+$/, "");

function isConfiguredProxy(url: URL, env: Record<string, string | undefined>): boolean {
  const configured = parseHttps((env[TZ_PROXY_ENV] ?? "").trim());
  if (!configured) return false;
  return url.hostname === configured.hostname && stripSlash(url.pathname) === stripSlash(configured.pathname);
}

/** Is this an address the server may save and call for that broker? */
export function checkBrokerUrl(kind: BrokerUrlKind, value: string, env: Record<string, string | undefined> = process.env): BrokerUrlCheck {
  const refused: BrokerUrlCheck = { ok: false, message: BROKER_URL_MESSAGES[kind] };
  const url = parseHttps(value);
  if (!url) return refused;
  const host = url.hostname.toLowerCase();
  if (kind === "alpaca") {
    if (url.search) return refused;
    return ALPACA_HOSTS.includes(host) ? { ok: true, url } : refused;
  }
  if (TRADEZERO_HOSTS.includes(host)) return { ok: true, url };
  if (isConfiguredProxy(url, env)) return { ok: true, url };
  if (SUPABASE_FUNCTION_HOST.test(host) && SUPABASE_FUNCTION_PATH.test(url.pathname)) return { ok: true, url };
  if (SUPABASE_LEGACY_FUNCTION_HOST.test(host) && SUPABASE_LEGACY_FUNCTION_PATH.test(url.pathname)) return { ok: true, url };
  return refused;
}

/** The checked address, or an error. For the places that are about to call it. */
export function requireBrokerUrl(kind: BrokerUrlKind, value: string, env: Record<string, string | undefined> = process.env): URL {
  const check = checkBrokerUrl(kind, value, env);
  if (!check.ok) throw new BrokerAddressRefusedError(check.message);
  return check.url;
}

/**
 * The full Alpaca address for one request: the saved base with the request path added, exactly as
 * before, then checked again as a whole so the path cannot move the request to another host.
 */
export function alpacaRequestUrl(baseUrl: string, path: string, env: Record<string, string | undefined> = process.env): string {
  const base = requireBrokerUrl("alpaca", baseUrl, env);
  const full = new URL(`${baseUrl}${path}`);
  if (full.protocol !== "https:" || full.hostname !== base.hostname || full.port !== "" || full.username || full.password) {
    throw new BrokerAddressRefusedError(BROKER_URL_MESSAGES.alpaca);
  }
  return `${baseUrl}${path}`;
}

/** Which saved label of which broker holds an address. */
export function brokerUrlKindFor(broker: string, label: string): BrokerUrlKind | null {
  if (broker === "alpaca" && label === "base_url") return "alpaca";
  if (broker === "tradezero" && label === "proxy_url") return "tradezero";
  return null;
}
