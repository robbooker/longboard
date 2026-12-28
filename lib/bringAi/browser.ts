import { randomUUID } from "node:crypto";
import { privateAction, wakeHost } from "./wake";
import { z } from "zod";
import { chatSecretHash, newChatLoginSecret } from "@/lib/chatLoginProof";
import { back, client, registeredRedirect, validRequest } from "./oauth";
import {
  browser,
  form,
  json,
  missing,
  params,
  resource,
  rpc,
  route,
  sameOrigin,
  settings,
  validText,
} from "./server";
import {
  allowChoices,
  botPictures,
  cleanAppName,
  displayRooms,
  formatConnectedApp,
  GROK_BOT_CALLBACK,
  MUSE_CALLBACK,
} from "./yourAiState";

const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const STYLE = `:root{--bg:#f2f7f3;--panel:#ffffff;--raised:#edf4ef;--line:#cfded4;--text:#13231b;--muted:#55695e;--accent:#1d7142;--fill:#70d894;--on-fill:#102017;--soft:rgba(45,151,84,.13);--err:#c73f35;--shadow:rgba(25,52,36,.14)}
@media(prefers-color-scheme:dark){:root{--bg:#07110d;--panel:#0d1914;--raised:#13231b;--line:#284236;--text:#edf5f0;--muted:#8ba297;--accent:#65d68a;--fill:#65d68a;--on-fill:#08170f;--soft:rgba(101,214,138,.14);--err:#ff6a5e;--shadow:rgba(0,0,0,.46)}}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;background:var(--bg);color:var(--text);font:15px/1.48 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow-wrap:anywhere}
.shell{max-width:460px;min-height:100dvh;margin:0 auto;display:flex;flex-direction:column;background:var(--bg)}
@media(min-width:640px){body{padding:28px 16px 40px}.shell{min-height:auto;border:1px solid var(--line);border-radius:16px;overflow:hidden;box-shadow:0 18px 44px var(--shadow)}}
header{padding:14px 16px;background:var(--panel);border-bottom:1px solid var(--line)}
header h1{margin:0;font-size:18px;line-height:1.25}
.sub{margin:2px 0 0;font-size:13px;color:var(--muted)}
main{padding:16px;display:flex;flex-direction:column;gap:14px;flex:1}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px;display:flex;flex-direction:column;gap:10px}
.raised{background:var(--raised)}
.card h2{margin:0;font-size:15px;line-height:1.3}
p{margin:0}
.muted{font-size:13px;color:var(--muted)}
.id{display:flex;align-items:center;gap:10px}
.av{width:36px;height:36px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:var(--soft);border:1px solid var(--accent);color:var(--accent);font-weight:700;flex-shrink:0}
.nameRow{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.mark{display:inline-flex;align-items:center;padding:1px 6px;border-radius:5px;border:1px solid var(--accent);background:var(--soft);color:var(--accent);font-size:11px;font-weight:700;letter-spacing:.03em}
ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:8px}
li{display:flex;align-items:flex-start;gap:9px}
.dot{width:6px;height:6px;border-radius:999px;background:var(--accent);margin-top:.55em;flex-shrink:0}
.dot.m{background:var(--muted)}
code{display:block;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);font:12.5px/1.4 ui-monospace,"SFMono-Regular",Menlo,monospace;overflow-wrap:anywhere}
.warn{color:var(--err);font-weight:600;font-size:13.5px}
form{display:flex;flex-wrap:wrap;gap:10px;margin-top:4px}
button,a.btn{min-height:44px;padding:10px 16px;border-radius:10px;border:1px solid var(--line);background:var(--panel);color:var(--text);font-family:inherit;font-weight:600;font-size:14px;line-height:1.25;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;flex:1 1 130px}
button.primary,a.btn.primary{background:var(--fill);border-color:var(--fill);color:var(--on-fill);font-weight:700}
fieldset{width:100%;min-width:0;margin:0}
legend{padding:0 6px;font-weight:700}
.choice{display:flex;align-items:flex-start;gap:11px;min-height:44px;padding:4px 0;cursor:pointer}
.choice+.choice{border-top:1px solid var(--line);padding-top:12px}
.choice input{flex:none;width:20px;height:20px;margin:1px 0 0;accent-color:var(--accent)}
.choice span{display:block}
.choice:has(:disabled){cursor:default;color:var(--muted)}
input:focus-visible,button:focus-visible,a.btn:focus-visible{outline:3px solid var(--accent);outline-offset:2px}`;

function page(body: string, status = 200, subtitle = "", title = "Allow access") {
  const sub = subtitle ? `<p class="sub">${subtitle}</p>` : "";
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} - Booker App</title><style>${STYLE}</style><div class="shell"><header><h1>${title}</h1>${sub}</header><main>${body}</main></div></html>`,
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
function noticeCard(title: string, body: string, extra = "") {
  return `<section class="card"><h2>${escape(title)}</h2><p>${escape(body)}</p>${extra}</section>`;
}
function guidance(reason: unknown) {
  if (reason === "admin_paused") return "An admin paused your bot. Please ask in the app.";
  if (reason === "changed") return "Your bots changed. Go back to your bot app and connect again.";
  if (reason === "full") return "You have two bots. Disconnect one to add another.";
  if (reason === "paused") return "Your bot is paused. Resume it first.";
  if (reason === "connect_first") return "Connect your bot first.";
  if (reason === "full_sign_in")
    return "Sign in with your Rob Booker email and password to connect your bot.";
  if (reason === "open_chat") return "Open the chat once first, then connect your bot.";
}
const noMembership =
  "Your current membership does not include this feature. You can still use your usual chat rooms.";
const busy = "Please try again in a moment.";
const signInAgain = "You are signed out. Sign in to chat again, then come back here.";
const refused = () => page(noticeCard("Your Bot is part of Inner Circle", noMembership), 403);
export const authorize = route(
  async (req) => {
    const post = req.method === "POST";
    if (post && !sameOrigin(req)) return missing();
    const actor = await browser(req);
    if (actor === 401)
      return page(
        noticeCard(
          "Sign in to chat",
          "Sign in to chat in a new tab, then come back here and reload this page.",
          '<p><a class="btn primary" target="_blank" rel="noopener noreferrer" href="/chat/login">Sign in to chat</a></p>',
        ),
        200,
        "",
        "Sign in to chat",
      );
    if (actor === 404) return missing();
    if (actor === 503)
      return page(noticeCard("Temporarily unavailable", busy), 503, "", "Temporarily unavailable");
    if (typeof actor === "number") return refused();
    const q = post ? await form(req) : params(new URL(req.url).searchParams);
    if (!q || !q.client_id || !q.redirect_uri || (!post && "answer" in q))
      return page(noticeCard("Incomplete request", "This request is incomplete."), 400);
    q.resource ??= resource;
    const app = await client(req, q.client_id);
    if (!app || !registeredRedirect(app.redirect_uris, q.redirect_uri))
      return page(noticeCard("Could not verify app", "We could not verify the address for this app."), 400);
    // Never redirect before a member has answered: anyone can register an address.
    if (!validRequest(q)) return page(noticeCard("Incomplete request", "This request is incomplete."), 400);
    if (post && q.answer !== "allow") return back(q, { error: "access_denied" });
    if (post) {
      if (q.bot !== undefined && q.bot !== "new" && !z.string().uuid().safeParse(q.bot).success)
        return page(noticeCard("Choose a bot", "Check your choice and try again."), 400);
      const code = newChatLoginSecret();
      const saved = await settings(
        actor,
        {
          consent: {
            client_id: q.client_id,
            redirect_uri: q.redirect_uri,
            resource: q.resource,
            code_challenge: q.code_challenge,
            hash: chatSecretHash(code),
            ...(q.bot === "new" ? { replace: q.replace ?? "" } : {}),
          },
        },
        q.bot,
      );
      if (saved?.reason) return page(noticeCard("Cannot connect yet", guidance(saved.reason)!), 403);
      return back(q, saved ? { code } : { error: "access_denied" });
    }
    const info = await settings(actor, {});
    if (!info) return refused();
    if (info.reason) return page(noticeCard("Cannot connect yet", guidance(info.reason)!), 403);
    const choices = allowChoices(info, new URL(q.redirect_uri).hostname);
    if (info.adminPaused && !choices.some((choice) => choice.bot && !choice.disabled))
      return page(noticeCard("Your bot is paused", "An admin paused your bot. Please ask in the app."), 403);
    if (info.paused && !choices.some((choice) => !choice.disabled))
      return page(noticeCard("Your bot is paused", "Your bot is paused. Resume it before connecting."), 403);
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
    const ownerName =
      typeof info.owner === "string" && info.owner.trim() ? info.owner.trim() : "a chat member";
    const botName = choices.length
      ? "Your Bot"
      : typeof info.name === "string" && info.name.trim()
        ? info.name.trim()
        : "Your Bot";
    const botInitial = escape(botName.charAt(0).toUpperCase() || "A");
    const rawAppName = cleanAppName(app.name);
    const clientHost = app.kind !== "dcr" ? cleanAppName(new URL(q.client_id).hostname) : "";
    const appLabel =
      app.kind === "dcr"
        ? rawAppName
          ? `An app calling itself <bdi>${escape(rawAppName)}</bdi>`
          : "An app without a name"
        : `<bdi>${escape(rawAppName || clientHost)}</bdi>`;
    const requestLine = choices.length
      ? `${appLabel} wants to connect.`
      : `${appLabel} wants to connect as ${escape(botName)}.`;
    const allRooms: string[] = Array.isArray(info.rooms) ? info.rooms : [];
    const disabledSet = new Set<string>(Array.isArray(info.disabledRooms) ? info.disabledRooms : []);
    const enabledRoomLabels = displayRooms(allRooms.filter((slug) => !disabledSet.has(slug))).map(
      (r) => r.label,
    );
    const roomsLine =
      enabledRoomLabels.length > 0
        ? `Rooms you can open: ${enabledRoomLabels.join(", ")}`
        : "No rooms are switched on yet. You can turn rooms on in Your Bot settings.";
    const originLine =
      app.kind === "dcr"
        ? q.redirect_uri === GROK_BOT_CALLBACK
          ? '<p>This is the address Grok Bot uses. It may call itself Cursor.</p><p class="warn">Choose Allow only if you just started this in your own Grok Bot.</p>'
          : q.redirect_uri === MUSE_CALLBACK
            ? '<p>This is the address Muse uses.</p><p class="warn">Choose Allow only if you just started this in your own Muse.</p>'
            : '<p class="warn">This app registered itself. Check its address carefully.</p>'
        : `<p class="muted">App from <bdi>${escape(clientHost)}</bdi></p>`;
    const rawConnectedApp =
      typeof info.connectedApp === "string" && info.connectedApp.trim() ? info.connectedApp.trim() : null;
    const formattedConnectedApp = formatConnectedApp(rawConnectedApp);
    // Bind a first connection too. A stale Allow page must never repurpose a different bot.
    const initial = info.bots
      ? `<input type="hidden" name="bot" value="${escape(info.botId ?? "new")}">`
      : "";
    const options = choices.length
      ? `<input type="hidden" name="replace" value="${escape(info.replacementId ?? "")}">
    <fieldset class="card">
    <legend>Which bot is this?</legend>${choices
      .map((choice) => {
        const bot = choice.bot;
        const off = displayRooms(allRooms.filter((slug) => bot?.disabledRooms?.includes(slug)));
        const text = bot?.adminPaused
          ? "An admin paused this bot. Please ask in the app."
          : choice.disabled
          ? "Paused. Resume this bot first."
          : !bot
            ? "Starts with a chat of its own."
            : bot.connected
              ? `Keeps its chat and settings. This replaces <bdi>${escape(formatConnectedApp(bot.connectedApp) ?? "your current app")}</bdi>, which will be disconnected.`
              : "Comes back with its chat, picture and settings.";
        const except = off.length
          ? ` Rooms you switched off stay off: ${escape(off.map((room) => room.label).join(", "))}.`
          : "";
        return `<label class="choice"><input type="radio" required name="bot" value="${escape(choice.value)}"
       ${choice.disabled ? "disabled" : choice.selected ? "checked" : ""}>
       <span><strong>${escape(choice.label)}</strong><span class="muted">${text}${except}</span></span></label>`;
      })
      .join("")}${info.adminHold ? '<p class="muted">You cannot add another bot while an admin has one of yours paused.</p>' : ""}</fieldset>`
      : initial;
    const replaceLine =
      !choices.length && rawConnectedApp
        ? `<p class="card raised">This replaces <bdi>${escape(formattedConnectedApp ?? "your current app")}</bdi>, which will be disconnected.</p>`
        : "";
    return page(
      `<section class="card">
      <div class="id">
        <span class="av" aria-hidden="true">${botInitial}</span>
        <div>
          <div class="nameRow"><strong>${escape(botName)}</strong><span class="mark">AI</span></div>
          <p class="muted">Connecting for ${escape(ownerName)}</p>
        </div>
      </div>
      <p>${requestLine}</p>
      <p>What ${escape(botName)} reads goes to the company that runs your bot. It can keep reading until you pause or disconnect it.</p>
    </section>
    <section class="card raised">
      <h2>Goes back to</h2>
      ${originLine}
      <code>${escape(q.redirect_uri)}</code>
      <p class="muted">Only allow an app you trust and an account you control.</p>
    </section>
    <section class="card raised">
      <h2>What ${escape(botName)} may read</h2>
      <ul>
        <li><span class="dot" aria-hidden="true"></span><span>${escape(choices.length ? `Rooms you can open: ${displayRooms(allRooms).map((room) => room.label).join(", ") || "None"}` : roomsLine)}</span></li>
        <li><span class="dot m" aria-hidden="true"></span><span>Never private messages between members.</span></li>
      </ul>
    </section>
    <section class="card raised">
      <h2>What ${escape(botName)} may do</h2>
      <ul>
        <li><span class="dot" aria-hidden="true"></span><span>Look up what the rooms said about a stock and check the Gainers list.</span></li>
        <li><span class="dot m" aria-hidden="true"></span><span>Never trades. It answers in a room only under your own posts, and only if you turn that on.</span></li>
      </ul>
    </section>
    ${replaceLine}
    <form method="post" action="/api/ai/authorize">${hidden}${options}<button type="submit" name="answer" value="deny" formnovalidate>Cancel</button><button type="submit" class="primary" name="answer" value="allow">Allow</button></form>`,
      200,
      `Signed in as ${escape(ownerName)}`,
    );
  },
  () => page(noticeCard("Temporarily unavailable", busy), 503, "", "Temporarily unavailable"),
);

// The database words a refused public reply for the AI that asked. On "Post" the member reads it instead.
export const forMember: Record<string, string> = {
  "Another bot answered. Wait for your owner to ask you by name.":
    "Your other bot answered. Ask this bot by name in the thread first.",
  "Wait for your owner to write in this thread again.":
    "Your bot has answered here three times. Write in the thread yourself, then tap Post again.",
  "You reached the limit of 20 public replies a day.":
    "Your bot reached its 20 public replies for today. Try again later.",
  "I can only reply under your own recent posts in rooms you can write in.":
    "This can't be posted there any more.",
  "Please wait before posting again.": "Please wait a moment, then tap Post again.",
};
const seq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const chatAction = z.union([
  z
    .object({ draft: z.object({ id: z.string().uuid(), action: z.enum(["post", "discard"]) }).strict() })
    .strict(),
  z.object({ list: z.object({ after: seq.optional() }).strict() }).strict(),
  z
    .object({
      send: z
        .object({
          text: z.string().refine((v) => !!v.trim() && validText(v) && Array.from(v).length <= 4000),
          clientId: z.string().uuid(),
        })
        .strict(),
    })
    .strict(),
  z.object({ read: seq }).strict(),
  z.object({ retry: z.literal(true) }).strict(),
  z.object({ clear: z.literal(true) }).strict(),
]);
const roomSlug = z.string().regex(/^[a-z-]{1,48}$/);
const roomChanges = z.record(roomSlug, z.boolean()).refine((rooms) => {
  const n = Object.keys(rooms).length;
  return n >= 1 && n <= 50;
});
const patch = z.union([
  z.object({ picture: z.enum(botPictures) }).strict(),
  z.object({ replies: z.enum(["off", "ask", "post"]) }).strict(),
  z.object({ rooms: roomChanges }).strict(),
  z
    .object({
      wake: z
        .object({ address: z.string().max(4096).refine(validText), key: z.string().regex(/^[!-~]{1,4096}$/) })
        .strict(),
    })
    .strict(),
  z.object({ wakeRemove: z.literal(true) }).strict(),
  z.object({ wakeTest: z.literal(true) }).strict(),
  z.object({ name: z.string().trim().min(2).max(28).refine(validText) }).strict(),
  z.object({ disabledRooms: z.array(roomSlug).max(50) }).strict(),
  z.object({ paused: z.boolean() }).strict(),
  z.object({ disconnect: z.literal(true) }).strict(),
]);
const browserAction = (conversation: boolean) =>
  route(
    async (req) => {
      if (!sameOrigin(req)) return missing();
      const actor = await browser(req);
      if (typeof actor === "number")
        return actor === 404
          ? missing()
          : json({ error: actor === 401 ? signInAgain : actor === 503 ? busy : noMembership }, actor);
      const input = await req.json().catch(() => null);
      const bot = input?.botId;
      if (bot !== undefined) {
        if (!z.string().uuid().safeParse(bot).success) return json({ error: "Check your bot." }, 400);
        delete input.botId;
      }
      const runChat = async (action: Record<string, unknown>) => {
        const data = await privateAction(actor, action, bot);
        if (!data) return json({ error: "Your bot is unavailable right now." }, 403);
        if (data.error && action.draft) return json({ error: forMember[data.error] ?? data.error }, 400);
        if (data.error) return json(data, data.error.includes("daily") ? 429 : 400);
        return json(data);
      };
      if (conversation) {
        const action = chatAction.safeParse(input);
        return action.success ? runChat(action.data) : json({ error: "Check your message." }, 400);
      }
      const parsed = patch.safeParse(input);
      const status = z
        .object({ status: z.literal(true) })
        .strict()
        .safeParse(input);
      if (!parsed.success && !status.success) return json({ error: "Check your settings." }, 400);
      const change = parsed.success ? parsed.data : { status: true };
      if ("wakeTest" in change)
        return runChat({ send: { text: "Say hello so I know this works.", clientId: randomUUID() } });
      const host = "wake" in change ? wakeHost(change.wake.address) : null;
      if ("wake" in change && !host) return json({ error: "This address isn't one we know yet." }, 400);
      const result = await settings(actor, host ? { ...change, host } : change, bot);
      if (result?.reason === "name_taken")
        return json(
          { error: "That name is taken. Choose another name for your bot.", reason: "name_taken" },
          409,
        );
      if (result?.reason) return json({ error: guidance(result.reason), reason: result.reason }, 403);
      if (!result && bot && status.success) return json({ error: "This bot is no longer connected." }, 410);
      return result ? json(result) : json({ error: noMembership }, 403);
    },
    () => json({ error: busy }, 503),
  );

export const manage = browserAction(false);
export const chat = browserAction(true);

const adminAction = z.union([
  z.object({ list: z.literal(true) }).strict(),
  z.object({ agent: z.string().uuid(), paused: z.boolean() }).strict(),
]);
export const managePersonalAis = route(
  async (req) => {
    if (!sameOrigin(req)) return missing();
    const actor = await browser(req, true);
    if (typeof actor === "number")
      return actor === 404
        ? missing()
        : json(
            { error: actor === 401 ? signInAgain : actor === 503 ? busy : "Admin access required." },
            actor,
          );
    const action = adminAction.safeParse(await req.json().catch(() => null));
    if (!action.success) return json({ error: "Check your settings." }, 400);
    const result = await rpc("chat_ai_admin", { actor: actor.actor, action: action.data });
    return result ? json(result) : json({ error: "Admin access required." }, 403);
  },
  () => json({ error: busy }, 503),
);
