import { pathToFileURL } from "node:url";
// Local only. The integration suite runs this against a signed-in synthetic server.
// For a standalone local app, pipe the test browser's Cookie header value on stdin.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
export async function smoke(origin, request = fetch, cookie = "") {
  assert.match(origin, /^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
  const send = (path, body, headers = {}) =>
    request(origin + path, { redirect: "manual", method: body ? "POST" : "GET", body, headers });
  const resource = (await (await send("/.well-known/oauth-protected-resource/api/ai/mcp")).json()).resource;
  assert.equal(resource, "https://chat.robbooker.com/api/ai/mcp");
  const redirect_uri = "http://127.0.0.1:8919/callback";
  const { client_id } = await (
    await send("/api/ai/register", JSON.stringify({ client_name: "Local", redirect_uris: [redirect_uri] }), {
      "Content-Type": "application/json",
    })
  ).json();
  assert.ok(client_id);
  const code_verifier = randomBytes(32).toString("base64url");
  const q = {
    client_id,
    redirect_uri,
    resource,
    state: "check",
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(code_verifier).digest("base64url"),
  };
  const browser = { cookie: cookie.trim(), origin };
  const page = await send("/api/ai/authorize?" + new URLSearchParams(q), undefined, browser);
  assert.ok((await page.text()).includes('value="allow"'), "Expected signed-in consent screen");
  const approval = await send("/api/ai/authorize", new URLSearchParams({ ...q, answer: "allow" }), browser);
  assert.equal(approval.status, 303);
  const back = new URL(approval.headers.get("location")).searchParams;
  assert.equal(back.get("iss"), "https://chat.robbooker.com");
  assert.equal(back.get("state"), q.state);
  const grant = async (params) =>
    (await send("/api/ai/token", new URLSearchParams({ client_id, resource, ...params }))).json();
  const first = await grant({
    grant_type: "authorization_code",
    code: back.get("code"),
    redirect_uri,
    code_verifier,
  });
  assert.ok(first.access_token);
  const next = await grant({ grant_type: "refresh_token", refresh_token: first.refresh_token });
  assert.ok(next.access_token && next.refresh_token !== first.refresh_token);
  const call = (method, params) =>
    send("/api/ai/mcp", JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }), {
      Authorization: "Bearer " + next.access_token,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    });
  assert.ok(
    (await (await call("initialize", { protocolVersion: "2025-06-18" })).json()).result.capabilities.tools,
  );
  assert.equal((await (await call("tools/list")).json()).result.tools.length, 11);
  assert.equal((await (await call("tools/call", { name: "whoami" })).json()).result.isError, false);
  await grant({ grant_type: "refresh_token", refresh_token: first.refresh_token });
  assert.equal((await call("ping")).status, 401);
  console.log(
    "PASS discovery, registration, consent, exchange, rotation, initialize, list, whoami, replay revocation",
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let cookie = "";
  if (!process.stdin.isTTY) for await (const chunk of process.stdin) cookie += chunk;
  await smoke(process.argv[2], fetch, cookie);
}
