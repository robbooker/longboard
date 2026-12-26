#!/usr/bin/env node
// Live DMs (lib/chatRealtimeDm.ts): checks against the REAL Ably service that a member's token
// can hear only its own DM signal channel. It never touches a member: every id here is made up
// on the spot, and the only thing it sends is one content-free test message on a made-up channel.
//
//   node scripts/tests/ably-dm-capability-check.mjs [--env <file>] [--persistence]
//
// The key comes from CHAT_ABLY_API_KEY or ABLY_API_KEY in the environment, or from the env file
// (default: .env.local beside the repo's package.json). It is NEVER printed, nor is any token:
// the output is pass/fail lines and Ably error codes only.
//
// What it does, with a token of the exact shape an ordinary member gets (room "main" subscribe,
// room typing, and subscribe on inbox.<A> for a random uuid A):
//   1. attach to inbox.<A>                        must succeed
//   2. attach to inbox.<B> (another random uuid)  must be refused, code 40160
//   3. attach to "private:chat:room:inbox.*"      must be refused, code 40160
//   4. publish on inbox.<A> with the token        must be refused, code 40160
//   5. the server key publishes one signal to inbox.<A>   the token's connection must receive it
//   6. history of inbox.<A> with the token        must be refused or empty
// It also prints the key's own capability (what a token without a capability gets), and with
// --persistence waits 150 s and reads the channel's history with the key, to see whether the
// namespace stores messages (Ably keeps two minutes in memory whatever the setting).
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const root = resolve(new URL('../..', import.meta.url).pathname);
function keyFrom(file) {
  if (!file || !existsSync(file)) return undefined;
  const found = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?(CHAT_ABLY_API_KEY|ABLY_API_KEY)\s*=\s*(.*)$/);
    if (m) found[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return found.CHAT_ABLY_API_KEY || found.ABLY_API_KEY || undefined;
}
const key = process.env.CHAT_ABLY_API_KEY || process.env.ABLY_API_KEY || keyFrom(opt('--env') ?? resolve(root, '.env.local'));
if (!key) { console.log('SKIP no Ably key found (CHAT_ABLY_API_KEY / ABLY_API_KEY in the environment or the env file). Nothing was sent.'); process.exit(2); }

// Never let a key or token reach the output, whatever an error message holds.
const secrets = new Set([key, key.split(':')[1]].filter(Boolean));
const safe = text => { let s = String(text); for (const secret of secrets) s = s.split(secret).join('[hidden]'); return s; };
const code = e => e?.code ?? e?.statusCode ?? 'no code';
let failed = 0;
const line = (ok, what, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${detail ? ` (${safe(detail)})` : ''}`); };
const note = text => console.log(`INFO ${safe(text)}`);
const within = (promise, ms, what) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error(`timed out: ${what}`), { code: 'timeout' })), ms))]);

const { createHttpClient } = await import('@ably/pubsub-server');
const { createClient } = await import('@ably/pubsub-device');
const A = randomUUID(), B = randomUUID(), member = randomUUID();
const inbox = id => `private:chat:room:inbox.${id}`;
// The shape lib/chatTyping.ts builds for an ordinary member (made-up ids).
const capability = {
  'private:chat:room:main': ['subscribe'],
  'private:chat:room:main.typing': ['publish', 'subscribe'],
  [inbox(A)]: ['subscribe'],
};
const rest = createHttpClient({ key });
let realtime;
try {
  // The key's own capability: a token asked for with no capability gets all of the key's.
  try {
    const whole = await within(rest.auth.requestToken({ ttl: 60_000 }), 15000, 'key capability');
    note(`the key's own capability: ${whole.capability}`);
    secrets.add(whole.token);
  } catch (e) { note(`the key's own capability could not be read (code ${code(e)})`); }

  let details;
  try {
    details = await within(rest.auth.requestToken({ clientId: `chat:m:${member}`, capability: JSON.stringify(capability), ttl: 5 * 60_000 }), 15000, 'token');
    secrets.add(details.token);
  } catch (e) { line(false, 'a member-shaped token is issued by this key', `code ${code(e)}`); throw e; }
  const granted = JSON.parse(details.capability || '{}');
  line(JSON.stringify(granted[inbox(A)]) === '["subscribe"]', 'the token carries subscribe on its own inbox channel (the key allows the name)', `granted: ${JSON.stringify(granted[inbox(A)] ?? null)}`);
  line(!Object.keys(granted).some(name => name.includes('*') || name === inbox(B)), 'the token carries no pattern and no other inbox');

  realtime = createClient({ tokenDetails: details, authCallback: (_p, cb) => cb('no renewal in this check', null), closeOnUnload: false });
  await within(new Promise((yes, no) => { realtime.connection.once('connected', yes); realtime.connection.once('failed', change => no(change.reason)); }), 20000, 'connect');
  line(true, 'connected with the member-shaped token');

  const own = realtime.channels.get(inbox(A));
  const received = [];
  try { await within(own.subscribe(message => received.push(message)), 15000, 'attach own'); line(own.state === 'attached', 'attach to its own inbox channel', `state ${own.state}`); }
  catch (e) { line(false, 'attach to its own inbox channel', `code ${code(e)}`); }

  for (const [name, what] of [[inbox(B), "another member's inbox channel"], ['private:chat:room:inbox.*', 'the inbox pattern'], [`private:chat:room:dm.${randomUUID()}.typing`, 'a DM typing channel it was not granted']]) {
    const other = realtime.channels.get(name);
    try { await within(other.attach(), 15000, `attach ${what}`); line(false, `attach to ${what} is refused`, 'it ATTACHED'); }
    catch (e) { line(code(e) === 40160, `attach to ${what} is refused`, `code ${code(e)}`); }
  }

  try { await within(own.publish('dm', { kind: 'dm', conversationId: randomUUID(), change: 'message' }), 15000, 'token publish'); line(false, 'publishing on its own inbox channel with the token is refused', 'it was ACCEPTED'); }
  catch (e) { line(code(e) === 40160, 'publishing on its own inbox channel with the token is refused', `code ${code(e)}`); }

  // The one message this check sends: a content-free signal, on the made-up channel, from the server key.
  const conversationId = randomUUID();
  try {
    await within(rest.channels.get(inbox(A)).publish('dm', { kind: 'dm', conversationId, change: 'message' }), 15000, 'server publish');
    line(true, 'the server key may publish to an inbox channel');
    const end = Date.now() + 10000;
    while (Date.now() < end && !received.some(m => m.data?.conversationId === conversationId)) await new Promise(r => setTimeout(r, 100));
    const got = received.find(m => m.data?.conversationId === conversationId);
    line(!!got, "the server's signal reaches the member's connection");
    if (got) line(JSON.stringify(Object.keys(got.data).sort()) === '["change","conversationId","kind"]', 'the signal arrives with only kind, conversationId and change');
  } catch (e) { line(false, 'the server key may publish to an inbox channel', `code ${code(e)}`); }

  try {
    const page = await within(own.history({ limit: 10 }), 15000, 'token history');
    line(page.items.length === 0, 'history of its own inbox channel with the token is refused or empty', `${page.items.length} message(s) readable`);
  } catch (e) { line(true, 'history of its own inbox channel with the token is refused or empty', `refused, code ${code(e)}`); }

  if (args.includes('--persistence')) {
    note('waiting 150 s to see whether the namespace stores messages (Ably keeps two minutes in memory regardless)');
    await new Promise(r => setTimeout(r, 150000));
    try {
      const page = await within(rest.channels.get(inbox(A)).history({ limit: 10 }), 15000, 'key history');
      note(page.items.length ? `PERSISTED: the test signal is still in history after 150 s (${page.items.length} message(s)); the namespace stores messages` : 'not persisted: history is empty after 150 s');
    } catch (e) { note(`the key cannot read history (code ${code(e)}); persistence is a dashboard check`); }
  } else note('persistence of the namespace was not checked (run with --persistence, or look at the app\'s channel rules in the Ably dashboard)');
} catch (e) {
  line(false, 'the check ran to the end', `${e?.message ?? e} (code ${code(e)})`);
} finally {
  try { realtime?.close(); } catch {}
}
console.log(failed ? `RESULT ${failed} check(s) failed` : 'RESULT all checks passed');
process.exit(failed ? 1 : 0);
