import { z } from "zod";
import { chatSecretHash, newChatLoginSecret } from "@/lib/chatLoginProof";
import { back, client, registeredRedirect, validRequest } from "./oauth";
import { browser, form, json, missing, params, resource, route, sameOrigin, settings } from "./server";

const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
function page(body: string, status = 200, title = "Your AI") {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
 <style>body{max-width:32rem;margin:10vh auto;padding:1rem;font:18px/1.5 system-ui;color:#172838;overflow-wrap:anywhere}button,a{font:inherit;padding:.6rem 1rem;border:0;border-radius:.4rem;background:#154672;color:white;cursor:pointer}button+button{margin-left:.6rem;background:#eef2f5;color:#172838}code{display:block;background:#eef2f5;padding:.75rem}</style>
 <main><h1>${title}</h1>${body}</main></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "same-origin",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}
function guidance(reason: unknown) {
  if (reason === "full_sign_in") return "Sign in with your Rob Booker email and password to connect your AI.";
  if (reason === "open_chat") return "Open the chat once first, then connect your AI.";
}
const refused = () =>
  page("Your current membership doesn’t include this feature. You can still use your usual chat rooms.", 403);
export const authorize = route(async (req) => {
  const post = req.method === "POST";
  if (post && !sameOrigin(req)) return missing();
  const actor = await browser(req);
  if (actor === 404) return missing();
  if (actor === 401)
    return page(
      '<p>Sign in to chat in a new tab, then come back here and reload this page.</p><a href="/chat/login" target="_blank" rel="noopener noreferrer">Sign in to chat</a>',
      200,
      "Sign in to chat",
    );
  if (actor === 503) return page("Please try again in a moment.", 503);
  if (typeof actor === "number") return refused();
  const q = post ? await form(req) : params(new URL(req.url).searchParams);
  if (!q || !q.client_id || !q.redirect_uri || (!post && "answer" in q))
    return page("This request is incomplete.", 400);
  q.resource ??= resource;
  const app = await client(req, q.client_id);
  if (!app || !registeredRedirect(app.redirect_uris, q.redirect_uri))
    return page("We couldn’t verify the address for this app.", 400);
  // Never redirect before a member has answered: anyone can register an address.
  if (!validRequest(q)) return page("This request is incomplete.", 400);
  if (post && q.answer !== "allow") return back(q, { error: "access_denied" });
  if (post) {
    const code = newChatLoginSecret();
    const saved = await settings(actor, {
      consent: {
        client_id: q.client_id,
        redirect_uri: q.redirect_uri,
        resource: q.resource,
        code_challenge: q.code_challenge,
        hash: chatSecretHash(code),
      },
    });
    if (saved?.reason) return page(guidance(saved.reason)!, 403);
    return back(q, saved ? { code } : { error: "access_denied" });
  }
  const info = await settings(actor, {});
  if (!info) return refused();
  if (info.reason) return page(guidance(info.reason)!, 403);
  if (info.paused || info.adminPaused) return page("Your AI is paused. Resume it before connecting.", 403);
  const hidden = [
    "client_id",
    "redirect_uri",
    "state",
    "code_challenge",
    "response_type",
    "code_challenge_method",
    "resource",
    "scope",
  ]
    .filter((k) => q[k] !== undefined)
    .map((k) => `<input type="hidden" name="${k}" value="${escape(q[k])}">`)
    .join("");
  return page(`<p>Signed in as <strong>${escape(info.owner || "a chat member")}</strong>.</p>
 <p>${app.kind === "dcr" ? "This app registered itself. Check its address carefully." : "App from " + escape(new URL(q.client_id).hostname)} Connection address</p><code>${escape(q.redirect_uri)}</code>
 ${info.connectedApp ? `<p>Allowing this app will replace your connection to <strong>${escape(info.connectedApp)}</strong>.</p>` : ""}
 <p>Allow this app to read and search messages in your enabled rooms, catch you up and research stocks? It can keep reading until you disconnect it. It can’t post or trade.</p>
 <p>Only allow an app you trust and an account you control.</p>
 <form method="post" action="/api/ai/authorize">${hidden}<button name="answer" value="allow">Allow</button><button name="answer" value="deny">Cancel</button></form>`);
});

const patch = z.union([
  z.object({ name: z.string().trim().min(2).max(28) }).strict(),
  z.object({ disabledRooms: z.array(z.string().regex(/^[a-z-]{1,48}$/)).max(50) }).strict(),
  z.object({ paused: z.boolean() }).strict(),
  z.object({ disconnect: z.literal(true) }).strict(),
]);
export const manage = route(async (req) => {
  if (!sameOrigin(req)) return missing();
  const actor = await browser(req);
  if (typeof actor === "number")
    return actor === 404 ? missing() : json({ error: "Sign in with an eligible membership." }, actor);
  const input = await req.json().catch(() => null);
  const parsed = patch.safeParse(input);
  const status = z
    .object({ status: z.literal(true) })
    .strict()
    .safeParse(input);
  if (!parsed.success && !status.success) return json({ error: "Check your settings." }, 400);
  const result = await settings(actor, parsed.success ? parsed.data : { status: true });
  if (result?.reason) return json({ error: guidance(result.reason) }, 403);
  return result ? json(result) : json({ error: "These settings aren’t available." }, 403);
});
