import { z } from "zod";
import { chatLoginChallenge, chatSecretHash, newChatLoginSecret } from "@/lib/chatLoginProof";
import { admins, bad, db, form, issuer, json, resource, route, rpc } from "./server";

export const grants = ["authorization_code", "refresh_token"];
const scope = "chat.read";
const hosts = ["grok.com", "x.ai", "cursor.com", "claude.ai", "claude.com", "chatgpt.com"];
export function documentAllowed(id: string) {
  try {
    const u = new URL(id);
    return (
      id === u.href &&
      hosts.includes(u.hostname) &&
      u.protocol === "https:" &&
      !u.port &&
      !u.username &&
      !u.password &&
      !/[?#]/.test(id) &&
      u.pathname.length > 1
    );
  } catch {
    return false;
  }
}
function callback(raw: string) {
  try {
    const u = new URL(raw);
    return (
      !/[\s#\\\u0000-\u001f\u007f-\uffff]/.test(raw) &&
      !u.username &&
      !u.password &&
      (raw.startsWith("https://" + u.host + "/") ||
        raw === "https://" + u.host ||
        (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))) &&
      !["iss", "code", "state", "error"].some((k) => u.searchParams.has(k))
    );
  } catch {
    return false;
  }
}
// Keep the raw path and query intact. URL normalization would loosen exact matching.
function loopbackAddress(raw: string) {
  const match = /^(http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))(?::\d{1,5})?([/?].*|)$/.exec(raw);
  return match && callback(raw) ? match[1] + match[2] : null;
}
export function registeredRedirect(uris: string[], requested: string) {
  if (uris.includes(requested)) return requested;
  const address = loopbackAddress(requested);
  return address && uris.find((uri) => loopbackAddress(uri) === address);
}
const metadata = z.object({
  client_name: z.string().trim().max(100).optional(),
  redirect_uris: z.array(z.string().max(2048).refine(callback)).min(1).max(12),
});
async function register(req: Request, cid: string, data: z.infer<typeof metadata>) {
  const addr =
    req.headers.get("x-vercel-forwarded-for") ??
    req.headers.get("x-real-ip") ??
    req.headers.get("x-forwarded-for")?.split(",").at(-1) ??
    "local";
  return rpc("chat_ai_register", {
    cid,
    label: data.client_name ?? "",
    uris: data.redirect_uris,
    addr: chatSecretHash(addr.trim()),
  });
}
export const registration = route(async (req) => {
  const body = await req.text();
  if (body.length > 32000) return bad("invalid_client_metadata");
  let raw;
  try {
    raw = JSON.parse(body);
  } catch {
    return bad("invalid_client_metadata");
  }
  const meta = metadata.safeParse(raw);
  if (!meta.success) return bad("invalid_client_metadata");
  const id = "ai_" + newChatLoginSecret();
  if (!(await register(req, id, meta.data))) return bad("temporarily_unavailable", 429);
  return json(
    {
      ...meta.data,
      client_id: id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      token_endpoint_auth_method: "none",
      grant_types: grants,
      response_types: ["code"],
    },
    201,
    { "Access-Control-Allow-Origin": "*" },
  );
});

export async function client(req: Request, id: string) {
  if (documentAllowed(id)) {
    const response = await fetch(id, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok || Number(response.headers.get("content-length")) > 32000) return null;
    const raw = await response.text();
    if (raw.length > 32000) return null;
    const meta = metadata.extend({ client_id: z.literal(id) }).safeParse(JSON.parse(raw));
    if (!meta.success || !(await register(req, id, meta.data))) return null;
    return { kind: "cimd", name: meta.data.client_name, redirect_uris: meta.data.redirect_uris };
  }
  if (!/^ai_[\w-]{43}$/.test(id)) return null;
  const { data, error } = await db()
    .from("chat_ai_clients")
    .select("kind,name,redirect_uris")
    .eq("client_id", id)
    .eq("kind", "dcr")
    .maybeSingle();
  return error ? null : data;
}

export function validRequest(q: Record<string, string>) {
  return (
    q.response_type === "code" &&
    q.code_challenge_method === "S256" &&
    /^[\w-]{43}$/.test(q.code_challenge ?? "") &&
    q.resource === resource &&
    (!q.scope || q.scope.split(" ").every((s) => [scope, "offline_access"].includes(s)))
  );
}
export function back(q: Record<string, string>, answer: { code: string } | { error: string }) {
  const u = new URL(q.redirect_uri);
  for (const [key, value] of Object.entries({ ...answer, iss: issuer })) u.searchParams.set(key, value);
  if (q.state !== undefined) u.searchParams.set("state", q.state);
  return new Response(null, {
    status: 303,
    headers: { Location: u.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export const exchange = route(async (req) => {
  const q = await form(req);
  if (!q || !q.client_id) return bad();
  const target = q.resource ?? resource;
  if (!grants.includes(q.grant_type)) return bad("unsupported_grant_type");
  const code = q.grant_type === "authorization_code";
  if (!code && target !== resource) return bad("invalid_target");
  // A malformed proof still consumes the named code for this client.
  const proof =
    code && /^[\w.~-]{43,128}$/.test(q.code_verifier ?? "") ? chatLoginChallenge(q.code_verifier) : null;
  const secret = code ? q.code : q.refresh_token;
  if (!/^[\w-]{43}$/.test(secret ?? "")) return bad("invalid_grant");
  const access_token = newChatLoginSecret(),
    refresh_token = newChatLoginSecret();
  const ok = await rpc("chat_ai_exchange", {
    admins: admins(),
    cid: q.client_id,
    resource_uri: target,
    grant_hash: chatSecretHash(secret),
    redirect_to: code ? (q.redirect_uri ?? "") : null,
    proof,
    access_hash: chatSecretHash(access_token),
    refresh_hash: chatSecretHash(refresh_token),
  });
  if (target !== resource) return bad("invalid_target");
  return ok
    ? json({ access_token, refresh_token, token_type: "Bearer", expires_in: 3600, scope }, 200, {
        "Access-Control-Allow-Origin": "*",
      })
    : bad("invalid_grant");
});

const cors = { "Access-Control-Allow-Origin": "*" };
export const serverInfo = route(() =>
  json(
    {
      issuer,
      authorization_endpoint: issuer + "/api/ai/authorize",
      token_endpoint: issuer + "/api/ai/token",
      registration_endpoint: issuer + "/api/ai/register",
      response_types_supported: ["code"],
      grant_types_supported: grants,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      scopes_supported: [scope, "offline_access"],
    },
    200,
    cors,
  ),
);
export const resourceInfo = route(() =>
  json(
    {
      resource,
      authorization_servers: [issuer],
      scopes_supported: [scope],
      bearer_methods_supported: ["header"],
      resource_name: "Rob Booker Chat",
    },
    200,
    cors,
  ),
);
