import { isChatAdmin } from "@/lib/chatRole";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { APP_ORIGIN } from "@/lib/chatOrigins";
import { canBringAi } from "./access";

// PostgreSQL jsonb rejects NUL and unpaired UTF-16 surrogates.
export const validText = (value: string) => !/[\0\uD800-\uDFFF]/u.test(value);

export const issuer = "https://chat.robbooker.com";
export const resource = issuer + "/api/ai/mcp";
export const discovery = issuer + "/.well-known/oauth-protected-resource/api/ai/mcp";
export const admins = () => process.env.BRING_AI_AUDIENCE === "admins";
export const cold = () => !admins() && process.env.BRING_AI_AUDIENCE !== "members";
export const missing = () => new Response(null, { status: 404 });
export const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store", ...headers } });
export const bad = (error = "invalid_request", status = 400) => json({ error }, status);
export function route(
  fn: (req: Request) => Promise<Response> | Response,
  failed = () => bad("temporarily_unavailable", 503),
) {
  return async (req: Request) => {
    if (cold()) return missing();
    try {
      return await fn(req);
    } catch {
      return failed();
    }
  };
}
export const unsupported = route(() => new Response(null, { status: 405 }));
export const options = route(
  () =>
    new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
      },
    }),
);

export function db() {
  const client = createChatAdminClient();
  if (!client) throw Error("Unavailable");
  return client;
}
export async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await db().rpc(name, args);
  if (error) throw Error("Unavailable");
  return data;
}
export function sameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  return (
    origin === issuer ||
    // The app's other address, only for requests made to that address.
    (origin === APP_ORIGIN && new URL(req.url).origin === APP_ORIGIN) ||
    (process.env.NODE_ENV !== "production" &&
      origin === new URL(req.url).origin &&
      ["localhost", "127.0.0.1"].includes(new URL(req.url).hostname))
  );
}
export async function browser(req: Request, requireAdmin = false) {
  if (req.headers.has("authorization")) return 403;
  const auth = await requireChatUser(undefined, undefined, { fresh: true });
  if (!auth.ok) return auth.status;
  if (auth.apiToken || auth.agent) return 403;
  if (admins() && !auth.access.admin) return 404;
  if (requireAdmin && !isChatAdmin(auth)) return 403;
  return {
    actor: auth.user.id,
    session_longboard: auth.access.longboard === true,
    session_eligible: canBringAi(auth.access),
  };
}
export const settings = (session: Exclude<Awaited<ReturnType<typeof browser>>, number>, patch: unknown, bot?: string) =>
  rpc("chat_ai_settings", { ...session, admins: admins(), ...(bot && { bot }), patch });
export async function form(req: Request) {
  if (req.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") return null;
  const body = await req.text();
  return body.length <= 16384 ? params(new URLSearchParams(body)) : null;
}
export function params(query: URLSearchParams) {
  if (new Set(query.keys()).size !== query.size) return null;
  return Object.fromEntries(query);
}
