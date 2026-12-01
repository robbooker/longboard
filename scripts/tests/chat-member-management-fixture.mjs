// #574 Member Management browser test fixture (ports 3574 / 54774). Synthetic data only.
import { readFile, writeFile, unlink } from 'node:fs/promises';

const dbPort = process.env.CHAT_FIXTURE_PORT || '54774';
const appPort = process.env.CHAT_APP_PORT || '3574';

const extraSetup = `
await db.exec("alter table public.profiles add column if not exists created_at timestamptz not null default now();");
await db.exec("alter table public.user_tags add column if not exists created_at timestamptz not null default now();");
await db.exec("alter table public.user_tags add column if not exists created_by uuid;");
await db.exec("alter table public.user_tags add primary key (user_id, tag);");
await db.exec("grant select, insert, update, delete on public.user_tags to service_role;");
await db.exec("create table if not exists public.invites(id uuid,email text,invited_by_email text,created_at timestamptz,accepted_at timestamptz,revoked_at timestamptz,status text);");
await db.exec("create table if not exists public.signup_requests(id uuid,email text,message text,status text,created_at timestamptz,reviewed_by uuid,reviewed_at timestamptz,source_ip text,user_agent text);");
await db.exec("grant select on public.invites, public.signup_requests to service_role;");

// Fourth user: Dana is an admin, intentionally NOT in chat_member_managers.
const dana = { id: '00000000-0000-4000-8000-000000000004', email: 'dana@example.test', name: 'Dana Admin' };
await db.query('insert into auth.users(id) values($1) on conflict do nothing', [dana.id]);
await db.query("insert into profiles(id,email,role) values($1,$2,'admin') on conflict do nothing", [dana.id, dana.email]);
await db.query('insert into chat_accounts(id,longboard_user_id) values($1,$1) on conflict do nothing', [dana.id]);
dana.member = (await db.query('select longboard_chat_link_member($1,$2,null) m', [dana.id, dana.name])).rows[0].m;
dana.session = crypto.randomUUID();
await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [dana.session, dana.id]);
dana.token = [{ alg: 'HS256', typ: 'JWT' }, { sub: dana.id, session_id: dana.session, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 86400, aud: 'authenticated' }, 'signature']
  .map((x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url')).join('.');
people.push(dana);
users.set(dana.token, dana);

// Make Alice (the fixture's first admin) a named member manager.
await db.query('insert into public.chat_member_managers(user_id, added_by) values($1, $1) on conflict do nothing', [people[0].id]);

// Seed a buyer with no chat profile so search and card display cover non-chat buyers too.
const claireId = (await db.query("insert into public.member_people(email, name) values('claire@example.test', 'Claire Buyer') returning id")).rows[0].id;
const clairePurchaseId = (await db.query(
  "insert into public.member_purchases(person_id, product_key, kind, status, amount, currency, livemode) values($1, 'booker-stock-club', 'subscription', 'active', 2900, 'usd', false) returning id",
  [claireId],
)).rows[0].id;
await db.query(
  "insert into public.member_entitlements(person_id, entitlement_key, product_key, purchase_id, granted_by) values($1, 'gainers', 'booker-stock-club', $2, 'stripe'), ($1, 'club-room', 'booker-stock-club', $2, 'stripe')",
  [claireId, clairePurchaseId],
);
`;

const target = new URL(`.chat-member-management-fixture-${process.pid}.mjs`, import.meta.url);
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.replaceAll('54404', dbPort).replaceAll('3204', appPort);
source = source.replace('function user(p)', `${extraSetup}\nfunction user(p)`);
source = source.replace(
  "if(url.pathname.startsWith('/auth/v1/')){",
  "if(url.pathname==='/auth/v1/admin/users'&&bearer==='test-service-role')return send({users:people.map(user),aud:'authenticated'});\n if(url.pathname.startsWith('/auth/v1/')){",
);

await writeFile(target, source);
try {
  await import(target.href);
} finally {
  await unlink(target);
}
