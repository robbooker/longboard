// The sign-in door's per-address limits, on the full migration chain from the mobile fixture.
// Synthetic data only. Code requests on closed doors, code entries on every door and status
// lookups by email claim slots from the open door's durable limiter (claim_open_door_code_slot,
// 20261130120000_chat_public_webinar.sql) under their own key per door (lib/members/join.ts
// claimJoinIpSlot). This checks, against the real function:
//  1. every key the app uses is accepted, counts alone, and stops one address at its limit while
//     a second address carries on; a refused claim stores nothing;
//  2. the keys never count against the open door's own key, nor it against them;
//  3. a slot older than the hour no longer counts;
//  4. only the service role can call the function or read the table (no member, no visitor).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db};`;
const target = new URL(`.chat-join-ip-limits-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try { ({ db } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const claim = async (key, ip, limit) => (await one(`select public.claim_open_door_code_slot($1,$2,$3,1000000000,3600) r`, [key, ip, limit])).r;
const stored = async (key) => Number((await one(`select count(*) n from public.member_open_door_code_requests where door=$1`, [key])).n);

// The limits and keys, read from the app's own source so this test follows them.
const join = await readFile(new URL('../../lib/members/join.ts', import.meta.url), 'utf8');
const limit = (name) => { const m = join.match(new RegExp(`export const ${name} = (\\d+);`)); assert(m, `${name} is in lib/members/join.ts`); return Number(m[1]); };
const LIMITS = { code: limit('CODE_REQUESTS_IP_PER_HOUR'), verify: limit('VERIFY_IP_PER_HOUR'), status: limit('STATUS_IP_PER_HOUR'), statusCheckout: limit('STATUS_CHECKOUT_IP_PER_HOUR') };
eq(LIMITS, { code: 10, verify: 20, status: 10, statusCheckout: 120 }, 'the limits in the app');
assert(join.includes('p_door: `${kind}-${door}`'), 'the app keys each limit as <kind>-<door>');

const a = sha256('198.51.100.1'), b = sha256('198.51.100.2');
const KEYS = [
  ['code-club', LIMITS.code], ['code-rockwell', LIMITS.code], ['code-ic', LIMITS.code],
  ['verify-club', LIMITS.verify], ['verify-rockwell', LIMITS.verify], ['verify-ic', LIMITS.verify], ['verify-public', LIMITS.verify],
  ['status-club', LIMITS.statusCheckout], ['status-rockwell', LIMITS.status], ['status-ic', LIMITS.status], ['status-public', LIMITS.status],
];

// 1. Each key: one address is stopped at its limit; a second address is not.
for (const [key, max] of KEYS) {
  for (let i = 0; i < max; i++) assert.equal(await claim(key, a, max), 'ok', `${key}: claim ${i + 1} of ${max}`);
  checks++;
  eq(await claim(key, a, max), 'ip_rate_limited', `${key}: claim ${max + 1} is refused`);
  eq(await claim(key, a, max), 'ip_rate_limited', `${key}: and stays refused`);
  eq(await stored(key), max, `${key}: refused claims store nothing`);
  eq(await claim(key, b, max), 'ok', `${key}: a second address is not affected`);
}

// 2. The open door's own key ('public') is untouched by all of the above, and keeps its own caps.
eq(await stored('public'), 0, 'nothing was counted against the open door');
eq((await one(`select public.claim_open_door_code_slot('public',$1,2,3,3600) r`, [a])).r, 'ok', 'open door: slot 1');
eq((await one(`select public.claim_open_door_code_slot('public',$1,2,3,3600) r`, [a])).r, 'ok', 'open door: slot 2');
eq((await one(`select public.claim_open_door_code_slot('public',$1,2,3,3600) r`, [a])).r, 'ip_rate_limited', 'open door: its per-address cap still holds');
eq(await stored('verify-public'), LIMITS.verify + 1, "the open door's code requests did not count as code entries");

// 3. An hour later the address can try again.
await db.query(`update public.member_open_door_code_requests set created_at=now()-interval '61 minutes' where door='verify-club' and ip_hash=$1`, [a]);
eq(await claim('verify-club', a, LIMITS.verify), 'ok', 'verify-club: old slots no longer count');

// 4. Only a keyed hash is stored, and only the service role can reach any of it.
eq((await one(`select bool_and(ip_hash ~ '^[0-9a-f]{64}$') ok from public.member_open_door_code_requests`)).ok, true, 'only hashes are stored');
for (const role of ['anon', 'authenticated']) {
  eq((await one(`select has_function_privilege($1,'public.claim_open_door_code_slot(text,text,integer,integer,integer)','execute') ok`, [role])).ok, false, `${role} cannot claim slots`);
  for (const priv of ['select', 'insert', 'update', 'delete'])
    eq((await one(`select has_table_privilege($1,'public.member_open_door_code_requests',$2) ok`, [role, priv])).ok, false, `${role} has no ${priv} on the slots`);
}
eq((await one(`select has_function_privilege('service_role','public.claim_open_door_code_slot(text,text,integer,integer,integer)','execute') ok`)).ok, true, 'the service role can claim slots');

console.log(`chat-join-ip-limits-database: ${checks} checks passed`);
process.exit(0);
