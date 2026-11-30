-- #550 IC Short Sellers: four rooms under their own sidebar heading ("IC Short Sellers"),
-- plus the 'ic' entitlement and closed email-code door (/join/ic).
--
-- Rooms (room_state ids 21–24):
--  * 'ic-chat' (id 21, "IC Short Sellers Chat"): open chat room, searchable, embeddings, summaries,
--    push alerts on replies/@mentions.
--  * 'ic-webinar' (id 22, "IC Short Sellers Webinar"): live-video stage room with open chat,
--    searchable, embeddings, summaries, push alerts. Live notice copies silently ONLY into
--    'ic-chat' and 'ic-announcements' (never 'short-selling-news', never any non-IC room).
--  * 'ic-announcements' (id 23, "IC Short Sellers Announcements"): admin posts only, members read
--    and react, bell alert once per post (notify_chat_announcement), quieted by "Mentions only",
--    also holds recordings of 'ic-webinar'. No search, embeddings or summaries.
--  * 'short-selling-news' (id 24, "Short Selling News"): read-only for members (read & react, no
--    posting or replies). Admins AND bot accounts whose allowed_rooms include 'short-selling-news'
--    may post (and edit/delete their own posts). Up to 10,000 characters (covering 6,000-char
--    weekday digests; #367 already widened longboard_chat_messages_body_check to 10,000 for all
--    non-gainers rooms). Bell alert once per post via notify_chat_announcement, quieted by
--    "Mentions only". No search, embeddings or summaries.
--
-- Access (one SQL helper: public.chat_account_has_ic(p_account, p_recipient)):
--  * Active 'ic' entitlement OR ShortScout 'mastermind' tier (matching 'shortscout'), plus admins
--    (decided before the helper) and bots only via their allowed_rooms list.
--
-- Isolation:
--  * chat_stage_broadcast_copy_post enforces that 'ic-webinar' copies ONLY into 'ic-chat' and
--    'ic-announcements', and no non-IC broadcast ('webinars', 'public-webinar', 'rockwell', etc.)
--    ever copies into any of the four IC rooms.
--
-- Rollback: supabase/rollbacks/20261201120000_chat_ic_short_sellers.down.sql.

-- Fail before changing anything if any replaced function, constraint or policy moved since #549.
do $$
declare
 fn record;
 chk record;
 actual text;
begin
 for fn in
  select * from (values
   ('chat_account_has_room',               '87d6fc71e0d6807e6349a30a56542cfa', false),
   ('chat_account_room_recipient_eligible','2967257ed05a776dd9c367c29afdb278', false),
   ('chat_account_rooms',                  '58bea75ae6f29c1d1e3ab06b390eb9d5', false),
   ('longboard_chat_room_member_count',    '1309f2f16ea0c5c36265b257d712a849', false),
   ('longboard_chat_room_member_names',    '6443a1ca82cb7a55228c133d3d769435', false),
   ('longboard_chat_room_members',         'c38ce77699bccf6f480609311577a779', false),
   ('longboard_chat_room_members_ordered', '9aabba35072ed76da4724062d7464b91', false),
   ('queue_chat_push',                     'e0af328b4c2e009088c5bf989df65b0c', false),
   ('search_longboard_chat',               '42395f44888238a6ae52dc2abf3a180f', false),
   ('search_longboard_chat_semantic',      '129b49a00d40188e5b114d856b8062e7', true),
   ('queue_longboard_chat_embedding',      'b6d62dc6560559ff2aee085a3ab65960', false),
   ('claim_longboard_chat_embeddings',     '2a5ecbd23e509c17e5c509a0e2fb68e6', false),
   ('notify_chat_announcement',            '3cfd5db8f9b8e94c4d2c6c2464cdb53b', false),
   ('enforce_chat_announcement_writer',    '495ba8cde718892b9d04f4c94e92b0bd', false),
   ('change_chat_message',                 'd7adce3db8eefbad9c6f09a94c8658db', false),
   ('record_chat_room_mentions',           'b18aa35dcc122d0fdf603617a03e726e', false),
   ('chat_activity_counts',                '4c85914392d845d1c82c30a847068799', false),
   ('chat_activity_inbox',                 'a07146c1eee4d67fd9038ac7f18756db', false),
   ('chat_stage_broadcast_copy_post',      'ae271a44d9a2fe01fbebae7aee2a8641', false)
  ) as expected(name, hash, normalize_vector)
 loop
  select case when fn.normalize_vector
   then md5(replace(pg_get_functiondef(p.oid),'extensions.vector','vector'))
   else md5(pg_get_functiondef(p.oid)) end
  into actual
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname=fn.name;
  if actual is distinct from fn.hash then
   raise exception '20261201120000_chat_ic_short_sellers: % is not the expected definition (got %, expected %)', fn.name, actual, fn.hash;
  end if;
 end loop;

 for chk in
  select * from (values
   ('longboard_chat_room_state',      'longboard_chat_room_slug_check',                'cc7beae9fc14af5f9582a9dbd1b07e96'),
   ('chat_room_reads',                'chat_room_reads_room_slug_check',               'cc7beae9fc14af5f9582a9dbd1b07e96'),
   ('chat_favorites',                 'chat_favorites_room_slug_check',                'cc7beae9fc14af5f9582a9dbd1b07e96'),
   ('chat_conversation_pins',         'chat_conversation_pins_room_slug_check',        '741ed912948a373a1b25241af503f3ab'),
   ('chat_room_notification_levels',  'chat_room_notification_levels_room_slug_check', '5b48a0fe348c87784af8b4d61fe95483'),
   ('chat_login_requests',            'chat_login_requests_return_room_check',         '0069d7da80cfbad50bb53f00f9e2f987'),
   ('chat_attachments',               'chat_attachments_room_slug_check',              '651f85da1f409e16b68e9c69a2161002'),
   ('chat_room_mentions',             'chat_room_mentions_room_slug_check',            '248ecf07e6161a26ba43be40988ea364'),
   ('chat_room_summary_cache',        'chat_room_summary_cache_room_slug_check',       'cadeffa33e4a20095e47a22659aee8e2'),
   ('chat_summary_deliveries',        'chat_summary_deliveries_room_slug_check',       'cadeffa33e4a20095e47a22659aee8e2')
  ) as expected(tbl, con, hash)
 loop
  select md5(pg_get_constraintdef(c.oid)) into actual
  from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace
  where n.nspname='public' and t.relname=chk.tbl and c.conname=chk.con;
  if actual is distinct from chk.hash then
   raise exception '20261201120000_chat_ic_short_sellers: %.% is not the expected definition (got %, expected %)', chk.tbl, chk.con, actual, chk.hash;
  end if;
 end loop;

 select md5(qual) into actual from pg_policies
 where schemaname='public' and tablename='longboard_chat_messages' and policyname='members read chat messages';
 if actual is distinct from 'c6ddeb633f56d339899663002eb73d29' then
  raise exception '20261201120000_chat_ic_short_sellers: policy "members read chat messages" is not the expected definition (got %)', actual;
 end if;
end $$;

-- 1. Room-slug check constraints: add the four IC Short Sellers rooms (summaries take 'ic-chat' & 'ic-webinar' only).
alter table public.longboard_chat_room_state drop constraint longboard_chat_room_slug_check;
alter table public.longboard_chat_room_state add constraint longboard_chat_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text])));

alter table public.chat_room_reads drop constraint chat_room_reads_room_slug_check;
alter table public.chat_room_reads add constraint chat_room_reads_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text])));

alter table public.chat_favorites drop constraint chat_favorites_room_slug_check;
alter table public.chat_favorites add constraint chat_favorites_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text])));

alter table public.chat_conversation_pins drop constraint chat_conversation_pins_room_slug_check;
alter table public.chat_conversation_pins add constraint chat_conversation_pins_room_slug_check
 CHECK (((room_slug IS NULL) OR (room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text]))));

alter table public.chat_room_notification_levels drop constraint chat_room_notification_levels_room_slug_check;
alter table public.chat_room_notification_levels add constraint chat_room_notification_levels_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'gainers'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text])));

alter table public.chat_login_requests drop constraint chat_login_requests_return_room_check;
alter table public.chat_login_requests add constraint chat_login_requests_return_room_check
 CHECK ((return_room = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text])));

alter table public.chat_attachments drop constraint chat_attachments_room_slug_check;
alter table public.chat_attachments add constraint chat_attachments_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'runner-watch'::text, 'club'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text])));

alter table public.chat_room_mentions drop constraint chat_room_mentions_room_slug_check;
alter table public.chat_room_mentions add constraint chat_room_mentions_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'runner-watch'::text, 'club'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text])));

alter table public.chat_room_summary_cache drop constraint chat_room_summary_cache_room_slug_check;
alter table public.chat_room_summary_cache add constraint chat_room_summary_cache_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'runner-watch'::text, 'webinars'::text, 'rockwell'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text])));

alter table public.chat_summary_deliveries drop constraint chat_summary_deliveries_room_slug_check;
alter table public.chat_summary_deliveries add constraint chat_summary_deliveries_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'runner-watch'::text, 'webinars'::text, 'rockwell'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text])));

insert into public.longboard_chat_room_state(id,room_slug) values
 (21,'ic-chat'),
 (22,'ic-webinar'),
 (23,'ic-announcements'),
 (24,'short-selling-news');

-- 2. Entitlement seed for 'ic' (granted by hand on /admin/members, like 'rockwell').
insert into public.member_products(key,name) values('ic','IC Short Sellers') on conflict (key) do nothing;
insert into public.member_product_entitlements(product_key,entitlement_key) values('ic','ic') on conflict do nothing;

-- 3. RLS read policy on longboard_chat_messages: add IC rooms to the admins' list only (not the general Longboard profile list).
drop policy "members read chat messages" on public.longboard_chat_messages;
create policy "members read chat messages" on public.longboard_chat_messages for select to authenticated using (
 exists (
  select 1 from public.profiles p
  where p.id = (select auth.uid())
   and (
    (p.role = 'admin' and room_slug = any(array['main','social','shortscout','lb-announcements','ss-announcements','gainers','lb-recordings','ss-recordings','whats-new','developers','admins','lb-review','club','runner-watch','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news']))
    or room_slug = any(array['social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','public-webinar'])
    or (room_slug = 'main' and exists (
     select 1 from public.user_tags t
     where t.user_id = p.id and t.tag = any(array['boardroom-cohort-1','boardroom-cohort-2'])
    ))
   )
 )
);

-- 4. One SQL helper for IC Short Sellers access: active 'ic' entitlement OR ShortScout mastermind.
-- Admins are handled before this helper; bots follow only their explicit allowed_rooms list.
-- The app's copy of the rule: icRoomAccess in lib/chatAccess.ts.
create function public.chat_account_has_ic(p_account uuid, p_recipient boolean default false) returns boolean
language sql stable security invoker set search_path='' as $$
 select not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account)
  and (
   'ic' = any(public.member_account_entitlements(p_account))
   or coalesce(
    case when p_recipient then public.chat_shortscout_recipient_identity(p_account)
         else public.chat_shortscout_identity(p_account) end->>'membership_level',
    ''
   ) = 'mastermind'
  );
$$;

revoke all on function public.chat_account_has_ic(uuid,boolean) from public,anon,authenticated;
grant execute on function public.chat_account_has_ic(uuid,boolean) to service_role;

-- 5. Room access functions: wire the four IC rooms through public.chat_account_has_ic.
CREATE OR REPLACE FUNCTION public.chat_account_has_room(p_account uuid, p_room text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 return (
with tier as (select public.chat_shortscout_identity(p_account)->>'membership_level' value) select case
 when p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news') or p_room is null then false
 -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
 when p_room='admins' then not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) and exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin')
 -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
 when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account and p_room=any(b.allowed_rooms))
 when exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin') then true
 when p_room in ('main','lb-announcements','lb-recordings') then exists(
  select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
  where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2'))
 when p_room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then exists(select 1 from public.profiles where id=p_account)
  or exists(select 1 from tier where value in ('monthly','annual','lifetime','mastermind'))
  -- #384: Booker Stock Club members. Read only when the rules above said no.
  or (p_room='gainers' and public.member_account_has_entitlement(p_account,'gainers'))
  -- #386: Booker Stock Club room: the club-room entitlement, or the Gainers rule (also the 'gainers'
  -- entitlement), so every current Gainers member keeps it.
  -- #537: Webinars and the club's recordings room have exactly the club's rule.
  or (p_room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
 -- #541: the two Rockwell rooms. One rule for both, kept in public.chat_account_has_rockwell.
 when p_room in ('rockwell','rockwell-announcements') then public.chat_account_has_rockwell(p_account)
 -- #550: the four IC Short Sellers rooms. One rule for all four, kept in public.chat_account_has_ic.
 when p_room in ('ic-chat','ic-webinar','ic-announcements','short-selling-news') then public.chat_account_has_ic(p_account)
 -- #549: Public Webinar: every signed-in non-bot with a membership or active entitlement.
 when p_room='public-webinar' then public.chat_account_has_public_webinar(p_account)
 when p_room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then exists(select 1 from tier where value='mastermind')
 else false end
 );
end
$function$
;

CREATE OR REPLACE FUNCTION public.chat_account_room_recipient_eligible(p_account uuid, p_room text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select case
 when p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news') or p_room is null then false
 -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
 when p_room='admins' then not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) and exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin')
 -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
 when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account and p_room=any(b.allowed_rooms))
 when exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin') then true
 when p_room in ('main','lb-announcements','lb-recordings') then exists(
  select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
  where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2'))
 when p_room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then exists(select 1 from public.profiles where id=p_account)
  or coalesce(public.chat_shortscout_recipient_identity(p_account)->>'membership_level','') in ('monthly','annual','lifetime','mastermind')
  -- #384: Booker Stock Club members.
  or (p_room='gainers' and public.member_account_has_entitlement(p_account,'gainers'))
  -- #386: Booker Stock Club room: the club-room entitlement, or the Gainers rule (also the 'gainers'
  -- entitlement), so every current Gainers member keeps it.
  -- #537: Webinars and the club's recordings room have exactly the club's rule.
  or (p_room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
 -- #541: the two Rockwell rooms. One rule for both, kept in public.chat_account_has_rockwell.
 when p_room in ('rockwell','rockwell-announcements') then public.chat_account_has_rockwell(p_account,true)
 -- #550: the four IC Short Sellers rooms. Recipient form of the rule.
 when p_room in ('ic-chat','ic-webinar','ic-announcements','short-selling-news') then public.chat_account_has_ic(p_account,true)
 -- #549: Public Webinar: recipient form of the rule.
 when p_room='public-webinar' then public.chat_account_has_public_webinar(p_account,true)
 when p_room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then coalesce(public.chat_shortscout_recipient_identity(p_account)->>'membership_level','')='mastermind'
 else false end;
$function$
;

CREATE OR REPLACE FUNCTION public.chat_account_rooms(p_account uuid, p_rooms text[])
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 -- The rooms of p_rooms that chat_account_has_room(p_account, room) allows, in order. The same rule
 -- as chat_account_has_room; each fact is read once, and only if a room needs it.
 return (
 with tier as materialized (select public.chat_shortscout_identity(p_account)->>'membership_level' value),
 bot as materialized (select b.allowed_rooms from public.chat_bot_accounts b where b.account_id=p_account),
 admin as materialized (select exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin') yes),
 cohort as materialized (select exists(
  select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
  where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2')) yes),
 profile as materialized (select exists(select 1 from public.profiles where id=p_account) yes),
 -- #541: the Rockwell rule (public.chat_account_has_rockwell), read once and only if a Rockwell room is asked for.
 rockwell as materialized (select public.chat_account_has_rockwell(p_account) yes),
 -- #550: the IC Short Sellers rule (public.chat_account_has_ic), read once.
 ic as materialized (select public.chat_account_has_ic(p_account) yes),
 -- #549: the Public Webinar rule (public.chat_account_has_public_webinar), read once.
 public_webinar as materialized (select public.chat_account_has_public_webinar(p_account) yes)
 select coalesce(array(select u.room from unnest(p_rooms) with ordinality u(room,ord) where case
  when u.room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news') or u.room is null then false
  -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
  when u.room='admins' then not exists(select 1 from bot) and (select yes from admin)
  -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
  when exists(select 1 from bot) then exists(select 1 from bot where u.room=any(bot.allowed_rooms))
  when (select yes from admin) then true
  when u.room in ('main','lb-announcements','lb-recordings') then (select yes from cohort)
  when u.room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then (select yes from profile)
   or exists(select 1 from tier where value in ('monthly','annual','lifetime','mastermind'))
   -- #384: Booker Stock Club members. Read only when the rules above said no.
   or (u.room='gainers' and public.member_account_has_entitlement(p_account,'gainers'))
   -- #386: the club-room entitlement, or the Gainers rule (also the 'gainers' entitlement).
   -- #537: Webinars and the club's recordings room have exactly the club's rule.
   or (u.room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
  -- #541: the two Rockwell rooms. One rule for both.
  when u.room in ('rockwell','rockwell-announcements') then (select yes from rockwell)
  -- #550: the four IC Short Sellers rooms. One rule for all four.
  when u.room in ('ic-chat','ic-webinar','ic-announcements','short-selling-news') then (select yes from ic)
  -- #549: Public Webinar.
  when u.room='public-webinar' then (select yes from public_webinar)
  when u.room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then exists(select 1 from tier where value='mastermind')
  else false end
  order by u.ord),'{}'::text[])
 );
end
$function$
;

-- 6. Roster functions: accept the four IC room slugs.
CREATE OR REPLACE FUNCTION public.longboard_chat_room_member_count(p_user_id uuid, p_room text)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare actor uuid; total bigint;
begin
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news') then raise exception 'invalid_room'; end if;
 if not public.chat_account_has_room(p_user_id,p_room) then raise exception 'room_access_required'; end if;
 select m.id into actor from public.longboard_chat_members m where m.user_id=p_user_id;
 if actor is null then raise exception 'member_required'; end if;
 select count(*) into total from public.longboard_chat_members m
 where public.chat_account_room_recipient_eligible(m.user_id,p_room)
   and not exists(select 1 from public.chat_bot_accounts bot where bot.account_id=m.user_id)
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=actor and b.blocked_id=m.id) or (b.blocker_id=m.id and b.blocked_id=actor));
 return total;
end $function$
;

CREATE OR REPLACE FUNCTION public.longboard_chat_room_member_names(p_user_id uuid, p_room text, p_ids uuid[])
 RETURNS TABLE(id uuid, display_name text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare actor uuid;
begin
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news') then raise exception 'invalid_room'; end if;
 if p_ids is null or cardinality(p_ids) > 50 then raise exception 'invalid_query'; end if;
 if not public.chat_account_has_room(p_user_id,p_room) then raise exception 'room_access_required'; end if;
 select m.id into actor from public.longboard_chat_members m where m.user_id=p_user_id;
 if actor is null then raise exception 'member_required'; end if;
 return query
 select m.id, m.display_name from public.longboard_chat_members m
 where m.id = any(p_ids)
   and public.chat_account_room_recipient_eligible(m.user_id,p_room)
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=actor and b.blocked_id=m.id) or (b.blocker_id=m.id and b.blocked_id=actor))
 order by m.id;
end $function$
;

CREATE OR REPLACE FUNCTION public.longboard_chat_room_members(p_user_id uuid, p_room text, p_cursor uuid DEFAULT NULL::uuid, p_query text DEFAULT ''::text)
 RETURNS TABLE(id uuid, display_name text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare actor uuid;
begin
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news') then raise exception 'invalid_room'; end if;
 if p_query is null or char_length(p_query)>28 then raise exception 'invalid_query'; end if;
 if not public.chat_account_has_room(p_user_id,p_room) then raise exception 'room_access_required'; end if;
 select m.id into actor from public.longboard_chat_members m where m.user_id=p_user_id;
 if actor is null then raise exception 'member_required'; end if;
 return query
 select m.id,m.display_name from public.longboard_chat_members m
 where (p_cursor is null or m.id>p_cursor)
   and strpos(lower(m.display_name),lower(btrim(p_query)))>0
   and public.chat_account_room_recipient_eligible(m.user_id,p_room)
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=actor and b.blocked_id=m.id) or (b.blocker_id=m.id and b.blocked_id=actor))
 -- UUID keysets remain stable across name edits; the UI sorts the loaded names.
 order by m.id limit 51;
end $function$
;

CREATE OR REPLACE FUNCTION public.longboard_chat_room_members_ordered(p_user_id uuid, p_room text, p_query text DEFAULT ''::text, p_online_ids uuid[] DEFAULT '{}'::uuid[], p_after_rank integer DEFAULT NULL::integer, p_after_name text DEFAULT NULL::text, p_after_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, display_name text, sort_rank integer, sort_name text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare actor uuid;
begin
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news') then raise exception 'invalid_room'; end if;
 if p_query is null or char_length(p_query)>28 or p_online_ids is null or cardinality(p_online_ids)>5000 then raise exception 'invalid_query'; end if;
 if ((p_after_rank is null and p_after_name is null and p_after_id is null) or
   (p_after_rank in (0,1) and p_after_name is not null and p_after_id is not null)) is not true then raise exception 'invalid_cursor'; end if;
 if not public.chat_account_has_room(p_user_id,p_room) then raise exception 'room_access_required'; end if;
 select m.id into actor from public.longboard_chat_members m where m.user_id=p_user_id;
 if actor is null then raise exception 'member_required'; end if;
 return query
 select m.id,m.display_name,case when m.id=any(p_online_ids) then 0 else 1 end,lower(m.display_name)
 from public.longboard_chat_members m
 where strpos(lower(m.display_name),lower(btrim(p_query)))>0
   and public.chat_account_room_recipient_eligible(m.user_id,p_room)
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=actor and b.blocked_id=m.id) or (b.blocker_id=m.id and b.blocked_id=actor))
   and (p_after_id is null or
     (case when m.id=any(p_online_ids) then 0 else 1 end,lower(m.display_name) collate "C",m.id) >
     (p_after_rank,p_after_name collate "C",p_after_id))
 order by case when m.id=any(p_online_ids) then 0 else 1 end,lower(m.display_name) collate "C",m.id
 limit 51;
end $function$
;

-- 7. Push, search and embeddings: 'ic-chat' & 'ic-webinar' only (not announcements/news).
CREATE OR REPLACE FUNCTION public.queue_chat_push()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare recipient uuid;
begin
 if tg_table_name='chat_room_mentions' then
  -- Announcements are a later opt-in; only personal alerts in the first version.
  -- #524: and, in Booker Stock Club, the bell entries of a live-video notice (nothing else there).
  if new.room_slug not in ('main','social','shortscout','developers','lb-review','runner-watch','admins','ai-insights','webinars','rockwell','public-webinar','ic-chat','ic-webinar')
   and not (new.room_slug='club' and exists(select 1 from public.chat_stage_broadcasts b where b.notice_id=new.message_id))
  then return new;end if;
  insert into public.chat_push_jobs(subscription_id,kind,source_id) select id,'room',new.id from public.chat_push_subscriptions where account_id=new.account_id
   and not exists(select 1 from public.chat_room_notification_levels p where p.account_id=new.account_id and p.room_slug=new.room_slug and p.level='muted')
  on conflict do nothing;
 else
  select m.user_id into recipient from public.longboard_chat_conversations c join public.longboard_chat_members m on m.id=case when c.requester_id=new.sender_id then c.recipient_id else c.requester_id end where c.id=new.conversation_id and c.status='accepted';
  insert into public.chat_push_jobs(subscription_id,kind,source_id) select id,'dm',new.id from public.chat_push_subscriptions where account_id=recipient on conflict do nothing;
 end if;return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.search_longboard_chat(p_query text, p_room text DEFAULT 'main'::text, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, room_slug text, author_label text, body text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 select m.id,m.room_slug,m.author_label,m.body,m.created_at from public.longboard_chat_messages m
 where not m.removed and m.deleted_at is null and char_length(btrim(p_query)) between 2 and 200
 and m.room_slug in ('main','social','shortscout','developers','lb-review','runner-watch','webinars','rockwell','public-webinar','ic-chat','ic-webinar','admins') and m.room_slug=any(case p_room when 'all' then array['main','social'] when 'lb-social' then array['main','social'] when 'ss-social' then array['shortscout','social'] else array[p_room] end)
 and m.search_document @@ websearch_to_tsquery('simple',p_query)
 and (p_before is null or (m.created_at,m.id)<(p_before,p_before_id))
 order by m.created_at desc,m.id desc limit 21;
$function$
;

CREATE OR REPLACE FUNCTION public.search_longboard_chat_semantic(p_query text, p_embedding extensions.vector, p_room text DEFAULT 'main'::text)
 RETURNS TABLE(id uuid, room_slug text, author_label text, body text, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
 with semantic as (
  select m.id,row_number() over(order by e.embedding <=> p_embedding,m.id) as rank
  from public.longboard_chat_embeddings e join public.longboard_chat_messages m on m.id=e.message_id
  where not m.removed and m.deleted_at is null and e.embedding is not null and e.model='text-embedding-3-small'
   and m.room_slug in ('main','social','shortscout','developers','lb-review','runner-watch','webinars','rockwell','public-webinar','ic-chat','ic-webinar','admins') and m.room_slug=any(case p_room when 'all' then array['main','social'] when 'lb-social' then array['main','social'] when 'ss-social' then array['shortscout','social'] else array[p_room] end)
   and e.content_hash=md5(m.author_label || E'\n' || m.body)
   and e.embedding <=> p_embedding < 0.75
  order by e.embedding <=> p_embedding,m.id limit 40
 ), keywords as (
  select m.id,row_number() over(order by ts_rank_cd(m.search_document,websearch_to_tsquery('simple',p_query)) desc,m.created_at desc,m.id) as rank
  from public.longboard_chat_messages m
  where not m.removed and m.deleted_at is null and m.room_slug in ('main','social','shortscout','developers','lb-review','runner-watch','webinars','rockwell','public-webinar','ic-chat','ic-webinar','admins') and m.room_slug=any(case p_room when 'all' then array['main','social'] when 'lb-social' then array['main','social'] when 'ss-social' then array['shortscout','social'] else array[p_room] end)
   and m.search_document @@ websearch_to_tsquery('simple',p_query)
  order by ts_rank_cd(m.search_document,websearch_to_tsquery('simple',p_query)) desc,m.created_at desc,m.id limit 40
 ), scores as (
  select coalesce(s.id,k.id) id,coalesce(1.0/(60+s.rank),0)+coalesce(1.0/(60+k.rank),0) score
  from semantic s full join keywords k on k.id=s.id
 ) select m.id,m.room_slug,m.author_label,m.body,m.created_at
 from scores s join public.longboard_chat_messages m on m.id=s.id
 where not m.removed and m.deleted_at is null and char_length(btrim(p_query)) between 2 and 200
 order by s.score desc,m.created_at desc,m.id limit 20;
$function$
;

CREATE OR REPLACE FUNCTION public.queue_longboard_chat_embedding()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
 if new.deleted_at is not null or new.removed or new.room_slug not in ('main','social','shortscout','developers','lb-review','runner-watch','webinars','rockwell','public-webinar','ic-chat','ic-webinar','admins') then
  delete from public.longboard_chat_embeddings where message_id=new.id;
 else
  insert into public.longboard_chat_embeddings(message_id,content_hash)
  values(new.id,md5(new.author_label || E'\n' || new.body))
  on conflict(message_id) do update set content_hash=excluded.content_hash,embedding=null,
   lease_id=null,available_at=now(),attempts=0,indexed_at=null,input_tokens=0;
 end if;
 return new;
end; $function$
;

CREATE OR REPLACE FUNCTION public.claim_longboard_chat_embeddings()
 RETURNS TABLE(message_id uuid, content_hash text, lease_id uuid, content text)
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
 with pending as (
  select e.message_id from public.longboard_chat_embeddings e
  join public.longboard_chat_messages m on m.id=e.message_id
  where not m.removed and m.deleted_at is null and m.room_slug in ('main','social','shortscout','developers','lb-review','runner-watch','webinars','rockwell','public-webinar','ic-chat','ic-webinar','admins')
   and e.content_hash=md5(m.author_label || E'\n' || m.body) and e.embedding is null and e.attempts<8 and e.available_at<=now()
  order by e.available_at,e.message_id limit 32 for update of e skip locked
 ), claimed as (
  update public.longboard_chat_embeddings e set lease_id=gen_random_uuid(),
   available_at=now()+interval '5 minutes',attempts=e.attempts+1
  from pending p where e.message_id=p.message_id
  returning e.message_id,e.content_hash,e.lease_id
 ) select c.message_id,c.content_hash,c.lease_id,m.author_label || E'\n' || m.body
 from claimed c join public.longboard_chat_messages m on m.id=c.message_id;
$function$
;

-- 8. Announcements, write rules (allowing listed bot accounts in 'short-selling-news'), mentions,
--    activity quiet lists, and stage-notice copy isolation.
CREATE OR REPLACE FUNCTION public.notify_chat_announcement()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if new.room_slug not in ('lb-announcements','lb-recordings','ss-announcements','ss-recordings','club-recordings','rockwell-announcements','ic-announcements','short-selling-news') then return new; end if;
 -- #537: the copy of a Webinars live notice is silent: no bell entry here. Only
 -- public.chat_stage_broadcast_copy_post names a message in this setting, for its own transaction.
 if new.bot_slug='longboard' and new.guest_id is null and new.member_id is null
  and coalesce(current_setting('chat.stage_copy',true),'')=new.id::text then return new; end if;
 insert into public.chat_room_mentions(account_id,message_id,room_slug)
 select a.id,new.id,new.room_slug from public.chat_accounts a
 where public.chat_account_room_recipient_eligible(a.id,new.room_slug)
 on conflict(account_id,message_id) do nothing;
 return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.enforce_chat_announcement_writer()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare target_room text; target_member uuid;
begin
 if tg_table_name='longboard_chat_reactions' then
  select room_slug into target_room from public.longboard_chat_messages where id=new.message_id;
  target_member:=new.guest_id;
 else target_room:=new.room_slug; target_member:=new.member_id;
  -- #302: automatic What's New notes (checked against their ledger by enforce_chat_whats_new_note).
  -- Also the trigger on chat_attachments, whose rows have no bot_slug: check the table first.
  if tg_table_name='longboard_chat_messages' then
   if new.room_slug='whats-new' and new.bot_slug='whats-new' and new.member_id is null then return new; end if;
   -- #413: Longboard Bot announcements (only the service role writes bot rows).
   if new.bot_slug='longboard' and new.member_id is null and new.guest_id is null then return new; end if;
  end if;
  -- #443: pictures for the automatic notes (only the service role writes chat_attachments).
  if tg_table_name='chat_attachments' then
   if new.room_slug='whats-new' and new.member_id is null and new.whats_new_pr is not null then return new; end if;
  end if;
 end if;
 if target_room in ('lb-announcements','lb-recordings','ss-announcements','ss-recordings','whats-new','club-recordings','rockwell-announcements','ic-announcements') and not exists (
  select 1 from public.longboard_chat_members m join public.profiles p on p.id=m.user_id
  where m.id=target_member and p.role='admin'
 ) then raise exception 'announcement_admin_only'; end if;
 -- #550: Short Selling News allows admins AND bot accounts whose allowed_rooms include it.
 if target_room='short-selling-news' and not exists (
  select 1 from public.longboard_chat_members m join public.profiles p on p.id=m.user_id
  where m.id=target_member and p.role='admin'
 ) and not exists (
  select 1 from public.longboard_chat_members m join public.chat_bot_accounts b on b.account_id=m.user_id
  where m.id=target_member and 'short-selling-news'=any(b.allowed_rooms)
 ) then raise exception 'announcement_admin_only'; end if;
 return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.change_chat_message(p_actor uuid, p_message uuid, p_room text, p_action text, p_body text DEFAULT NULL::text, p_expected_body text DEFAULT NULL::text, p_admin boolean DEFAULT false, p_expected_revision integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare m public.longboard_chat_messages; ancestor public.longboard_chat_messages; own boolean; moderator boolean; parent_id uuid; note_edit boolean;
begin
 if p_action not in ('edit','delete') or p_action is null then raise exception 'invalid_action'; end if;
 if p_room in ('lb-announcements','lb-recordings','ss-announcements','ss-recordings','whats-new','club-recordings','rockwell-announcements','ic-announcements') and not exists(select 1 from public.profiles where id=p_actor and role='admin') then raise exception 'message_forbidden'; end if;
 if p_room='short-selling-news' and not exists(select 1 from public.profiles where id=p_actor and role='admin') and not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_actor and 'short-selling-news'=any(b.allowed_rooms)) then raise exception 'message_forbidden'; end if;
 if not public.chat_account_has_room(p_actor,p_room) then raise exception 'room_forbidden'; end if;
 perform public.lock_chat_message_ancestors(p_message,p_room);
 select * into m from public.longboard_chat_messages where id=p_message and room_slug=p_room for update;
 if not found then raise exception 'message_not_found'; end if;
 own:=m.member_id is not null and exists(select 1 from public.longboard_chat_members where id=m.member_id and user_id=p_actor);
 moderator:=p_admin and exists(select 1 from public.profiles where id=p_actor and role='admin');
 -- #302: admins can also edit the automatic What's New notes (Booker Chat Updates).
 note_edit:=p_action='edit' and moderator and p_room='whats-new' and m.bot_slug='whats-new' and m.member_id is null;
 if not own and not note_edit and not (p_action='delete' and moderator) then raise exception 'message_forbidden'; end if;
 -- Existing administrator moderation stays separate from members' own-message actions.
 if not own and not note_edit then
  delete from public.longboard_chat_messages where id=m.id;
  insert into public.chat_message_actions(message_id,room_slug,actor_id,action) values(m.id,m.room_slug,p_actor,'admin_delete');
  -- Moderation can remove the final child of a member-deleted parent too.
  parent_id:=m.reply_to_id;
  while parent_id is not null loop
   select * into ancestor from public.longboard_chat_messages where id=parent_id for update;
   exit when not found or ancestor.deleted_at is null or ancestor.removed or exists(select 1 from public.longboard_chat_messages where reply_to_id=ancestor.id and not removed);
   update public.longboard_chat_messages set removed=true,revision=revision+1 where id=ancestor.id;
   parent_id:=ancestor.reply_to_id;
  end loop;
  return jsonb_build_object('deletedId',m.id,'message',null);
 end if;
 if p_action='delete' and m.deleted_at is not null then return jsonb_build_object('deletedId',m.id,'message',to_jsonb(m)); end if;
 if m.removed then raise exception 'message_not_found'; end if;
 if p_expected_revision is not null and m.revision<>p_expected_revision then raise exception 'message_changed'; end if;
 if p_action='edit' then
  if m.bot_slug is not null and not note_edit then raise exception 'message_forbidden'; end if;
  if not exists(select 1 from public.longboard_chat_room_state where room_slug=p_room and is_open) then raise exception 'chat_paused'; end if;
  if p_body is null or char_length(btrim(p_body)) not between 1 and 10000 then raise exception 'invalid_message'; end if;
  if p_expected_body is null or m.body<>p_expected_body or (m.deleted_at is not null and p_expected_revision is distinct from m.revision) then raise exception 'message_changed'; end if;
  if m.body=btrim(p_body) and m.deleted_at is null then return to_jsonb(m); end if;
  update public.longboard_chat_messages set body=btrim(p_body),edited_at=clock_timestamp(),deleted_at=null,revision=revision+1 where id=m.id returning * into m;
 else
  update public.longboard_chat_messages set body='Message deleted',deleted_at=clock_timestamp(),attachment_ids='{}',buddy_status=null,
   removed=not exists(select 1 from public.longboard_chat_messages r where r.reply_to_id=m.id and not r.removed),revision=revision+1
   where id=m.id returning * into m;
  delete from public.chat_attachments where room_message_id=m.id;
  delete from public.longboard_chat_reactions where message_id=m.id;
  delete from public.chat_message_reaction_choices where room_message_id=m.id;
  delete from public.chat_room_mentions where message_id=m.id;
  delete from public.chat_buddy_jobs where message_id=m.id;
  -- A deleted ancestor stops occupying space when its last surviving reply disappears.
  parent_id:=m.reply_to_id;
  while m.removed and parent_id is not null loop
   select * into ancestor from public.longboard_chat_messages where id=parent_id for update;
   exit when not found or ancestor.deleted_at is null or ancestor.removed or exists(select 1 from public.longboard_chat_messages where reply_to_id=ancestor.id and not removed);
   update public.longboard_chat_messages set removed=true,revision=revision+1 where id=ancestor.id;
   parent_id:=ancestor.reply_to_id;
  end loop;
 end if;
 insert into public.chat_message_actions(message_id,room_slug,actor_id,action) values(m.id,m.room_slug,p_actor,p_action);
 if p_action='delete' then return jsonb_build_object('deletedId',m.id,'message',to_jsonb(m)); end if;
 return to_jsonb(m);
end $function$
;

CREATE OR REPLACE FUNCTION public.record_chat_room_mentions()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare person record; recipients uuid[]:='{}'; recipient uuid;
begin
 -- #302: What's New never alerts anyone, not even for an @name in an admin note.
 if new.room_slug in ('lb-announcements','lb-recordings','ss-announcements','ss-recordings','whats-new','club-recordings','rockwell-announcements','ic-announcements','short-selling-news') then return new; end if;
 if new.member_id is not null then
  for person in select distinct m.id,m.user_id from chat_message_tags t join longboard_chat_members m on m.id=t.member_id where t.message_id=new.id loop
   if person.id<>new.member_id and public.chat_account_room_recipient_eligible(person.user_id,new.room_slug) and not exists(select 1 from longboard_chat_blocks b where (b.blocker_id=person.id and b.blocked_id=new.member_id) or (b.blocked_id=person.id and b.blocker_id=new.member_id)) then recipients:=array_append(recipients,person.user_id); end if;
  end loop;
 end if;
 delete from chat_room_mentions where message_id=new.id and category='mention' and not(account_id=any(recipients));
 foreach recipient in array recipients loop
  insert into chat_room_mentions(account_id,message_id,room_slug) values(recipient,new.id,new.room_slug) on conflict(account_id,message_id) do nothing;
 end loop;
 return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.chat_activity_counts(actor uuid, rooms text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 return (
 with access as materialized (
  -- DMs need Social. Social in the list was checked by the app; without it, the inbox's own check.
  select case when 'social'=any(rooms) then true else public.chat_account_has_room(actor,'social') end social_ok
 ),
 levels as materialized (
  select coalesce(jsonb_object_agg(p.room_slug,p.level),'{}'::jsonb) room_levels,
   coalesce(array_agg(p.room_slug) filter (where p.level='muted' or (p.level='mentions' and p.room_slug in ('lb-announcements','ss-announcements','lb-recordings','ss-recordings','club-recordings','rockwell-announcements','ic-announcements','short-selling-news'))),'{}'::text[]) quiet_mentions,
   coalesce(array_agg(p.room_slug) filter (where p.level in ('muted','mentions')),'{}'::text[]) quiet_reactions
  from public.chat_room_notification_levels p where p.account_id=actor and p.room_slug=any(rooms)
 ),
 counters as materialized (select t.kind,t.scope,t.unread,t.through_seq from public.chat_activity_counters t where t.account_id=actor),
 mentions as (
  select c.scope room,c.unread,c.through_seq from counters c
  where c.kind='mention' and c.scope=any(rooms) and c.scope<>all((select quiet_mentions from levels)::text[])
 ),
 reactions as (
  select c.unread,c.through_seq from counters c
  where (c.kind='room_reaction' and c.scope=any(rooms) and c.scope<>all((select quiet_reactions from levels)::text[]))
   or (c.kind='dm_reaction' and (select social_ok from access))
 ),
 dms as (select c.scope,c.unread,c.through_seq from counters c where c.kind='dm' and (select social_ok from access)),
 me as (select id from public.longboard_chat_members where user_id=actor),
 pinned as (
  -- Same rule as the inbox: accepted, not blocked either way, recipient still eligible for Social.
  select p.conversation_id id,coalesce(d.unread,0) unread
  from public.chat_conversation_pins p join me on true
  join public.longboard_chat_conversations c on c.id=p.conversation_id and c.status='accepted' and me.id in (c.requester_id,c.recipient_id)
  join public.longboard_chat_members other on other.id=case when c.requester_id=me.id then c.recipient_id else c.requester_id end
  left join dms d on d.scope=c.id::text
  where p.account_id=actor and (select social_ok from access)
   and not exists(select 1 from public.longboard_chat_blocks b where (b.blocker_id=me.id and b.blocked_id=other.id) or (b.blocker_id=other.id and b.blocked_id=me.id))
   and public.chat_account_room_recipient_eligible(other.user_id,'social')
  order by p.id limit 50
 )
 select jsonb_build_object(
  'roomLevels',(select room_levels from levels),
  'replyNotifications',coalesce((select replies from public.chat_activity_preferences where account_id=actor),true),
  'mentionCount',coalesce((select sum(unread) from mentions),0),'mentionThrough',coalesce((select max(through_seq) from mentions),0),
  'roomCounts',coalesce((select jsonb_object_agg(room,unread) from mentions),'{}'::jsonb),
  'roomThrough',coalesce((select jsonb_object_agg(room,through_seq) from mentions),'{}'::jsonb),
  'pinnedDmUnread',coalesce((select jsonb_object_agg(id,unread) from pinned),'{}'::jsonb),
  'dmCount',coalesce((select sum(unread) from dms),0),'dmThrough',coalesce((select max(through_seq) from dms),0),
  'reactionCount',coalesce((select sum(unread) from reactions),0),'reactionThrough',coalesce((select max(through_seq) from reactions),0)
 )
 );
end
$function$
;

CREATE OR REPLACE FUNCTION public.chat_activity_inbox(actor uuid, rooms text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 return (
 -- HEALTH-2026-11-09-1: one access call for every requested room plus Social (DMs need Social
 -- whether or not it was asked for). Social, when it was not asked for, never reaches a room list:
 -- every room read below also requires the room to be in rooms.
 with access as materialized (
  select allowed_rooms,'social'=any(allowed_rooms) social_ok
  from (select public.chat_account_rooms(actor,case when 'social'=any(rooms) then rooms else array_append(rooms,'social') end) allowed_rooms) checked
 ),
 me as (select id from public.longboard_chat_members where user_id=actor),
 -- Members this person blocked or is blocked by, read once (was one blocks probe per listed row).
 blocked as materialized (
  select coalesce(array_agg(case when b.blocker_id=me.id then b.blocked_id else b.blocker_id end),'{}'::uuid[]) ids
  from public.longboard_chat_blocks b join me on b.blocker_id=me.id or b.blocked_id=me.id
 ),
 -- ROOM-NOTIFY: one primary-key read of this person's room levels. "quiet_mentions" leaves the
 -- bell: muted rooms, and mentions-only announcement/recordings rooms (their rows are a post
 -- for everyone, never a personal mention). "quiet_reactions" also drops mentions-only rooms.
 levels as materialized (
  select coalesce(jsonb_object_agg(p.room_slug,p.level),'{}'::jsonb) room_levels,
   coalesce(array_agg(p.room_slug) filter (where p.level='muted' or (p.level='mentions' and p.room_slug in ('lb-announcements','ss-announcements','lb-recordings','ss-recordings','club-recordings','rockwell-announcements','ic-announcements','short-selling-news'))),'{}'::text[]) quiet_mentions,
   coalesce(array_agg(p.room_slug) filter (where p.level in ('muted','mentions')),'{}'::text[]) quiet_reactions
  from public.chat_room_notification_levels p where p.account_id=actor and p.room_slug=any(rooms)
 ),
 -- HEALTH-2026-11-09-1: the unread mentions, counted per room in one pass. Only the room and number
 -- are read (no author, no text), room by room from the partial index on unread rows (the generic
 -- plan used to read every alert the person ever had and drop the read ones). Each room once,
 -- even if rooms names it twice. A reply-to message is read only when someone is blocked.
 unread_mention_rooms as materialized (
  select r.room,count(*) total,max(n.seq) latest
  from (select distinct a.room from unnest((select allowed_rooms from access)::text[]) a(room)
   where a.room=any(rooms) and a.room<>all((select quiet_mentions from levels)::text[])) r
  join public.chat_room_mentions n on n.account_id=actor and n.room_slug=r.room and n.read_at is null
  join public.longboard_chat_messages m on m.id=n.message_id
  where m.deleted_at is null and not m.removed
   and not coalesce(m.member_id=any((select ids from blocked)::uuid[]),false)
   and (cardinality((select ids from blocked)::uuid[])=0 or not exists(select 1 from public.longboard_chat_messages parent
    where parent.id=n.thread_root_id and parent.member_id=any((select ids from blocked)::uuid[])))
  group by r.room
 ),
 -- HEALTH-2026-11-02-1: the newest 50, walking this person's alerts newest first and stopping at
 -- 50 that qualify. OFFSET 0 keeps the message checks above the ordered read, so a busy person no
 -- longer pays for every alert they ever had. seq is unique: the same 50 rows as before.
 listed_mentions as (
  select n.id,n.seq,n.message_id,n.room_slug,n.category,n.thread_root_id,n.read_at,n.created_at,left(coalesce(sender.display_name,m.author_label),100) author_label,m.body,
   case when parent.deleted_at is null then parent.body else null end parent_body
  from (
   select x.* from public.chat_room_mentions x
   where x.account_id=actor and x.room_slug=any(rooms)
    and x.room_slug=any((select allowed_rooms from access)::text[])
    and x.room_slug<>all((select quiet_mentions from levels)::text[])
   order by x.seq desc offset 0
  ) n join public.longboard_chat_messages m on m.id=n.message_id
  left join public.longboard_chat_members sender on sender.id=m.member_id and m.bot_slug is null
  left join public.longboard_chat_messages parent on parent.id=n.thread_root_id
  where m.deleted_at is null and not m.removed
   and not coalesce(m.member_id=any((select ids from blocked)::uuid[]),false)
   and not coalesce(parent.member_id=any((select ids from blocked)::uuid[]),false)
  order by n.seq desc limit 50
 ), conversations as (
  select c.*,me.id as my_id,left(other.display_name,100) as other_name,other.user_id as other_account,
   case when c.requester_id=me.id then c.requester_read_seq else c.recipient_read_seq end as read_seq
  from me join public.longboard_chat_conversations c on c.requester_id=me.id or c.recipient_id=me.id
  join public.longboard_chat_members other on other.id=case when c.requester_id=me.id then c.recipient_id else c.requester_id end
  where c.status<>'declined' and (select social_ok from access)
   and other.id<>all((select ids from blocked)::uuid[])
 ), dm_counts as (
  select c.id,c.other_name,c.status,d.unread,d.through_seq,d.latest_at
  from conversations c cross join lateral (
   select count(*) unread,max(d.seq) through_seq,max(d.created_at) latest_at
   from public.longboard_chat_direct_messages d
   where d.conversation_id=c.id and d.sender_id<>c.my_id and d.seq>c.read_seq and d.deleted_at is null
  ) d where d.unread>0
 ), latest_incoming as (
  select c.id,c.other_name,c.status,d.seq,d.created_at,d.id message_id,d.body,d.attachment_ids from conversations c
  cross join lateral (
   select d.seq,d.created_at,d.id,d.body,d.attachment_ids from public.longboard_chat_direct_messages d
   where d.conversation_id=c.id and d.sender_id<>c.my_id and d.deleted_at is null
   order by d.seq desc limit 1
  ) d
 ), dms as (
  select c.id,c.other_name,c.status,coalesce(unread.unread,0) unread,c.seq through_seq,c.created_at latest_at,c.message_id,left(case when c.body='' and cardinality(c.attachment_ids)>0 then 'Shared an attachment' else c.body end,240) preview
  from latest_incoming c
  left join dm_counts unread on unread.id=c.id
 ), pinned_candidates as materialized (
  -- HEALTH-2026-10-19-3: join the pins first so the recipient check below runs only for pinned
  -- conversations (it used to run for every conversation before the pin join).
  select p.id pin_id,c.id,c.other_account
  from public.chat_conversation_pins p join conversations c on c.id=p.conversation_id
  where p.account_id=actor and c.status='accepted'
 ), pinned_dms as (
  -- Same actor, participant, accepted-state, blocks and recipient policy as chat_pins.
  -- Join before the preview limit; zero is explicit, never inferred from a missing preview.
  select c.id,coalesce(d.unread,0) unread
  from pinned_candidates c
  left join dm_counts d on d.id=c.id
  where public.chat_account_room_recipient_eligible(c.other_account,'social')
  order by c.pin_id limit 50
 ), -- HEALTH-2026-11-02-1: the newest 50 of each kind, walking newest first and stopping at 50. The
 -- newest 50 overall are among them (seq is unique), so the list is the same rows as before.
 reactions as materialized (
  select * from (
   (select n.id,n.seq,'room'::text kind,m.room_slug room,null::uuid conversation_id,m.id message_id,
     left(reactor.display_name,100) author,n.emoji,left(case when m.body='' and cardinality(m.attachment_ids)>0 then 'Shared an attachment' else m.body end,240) preview,n.created_at,n.read_at is not null as read
    from (select x.* from public.chat_reaction_notifications x where x.account_id=actor and x.room_message_id is not null order by x.seq desc offset 0) n
    join me on true
    join public.longboard_chat_messages m on m.id=n.room_message_id and m.member_id=me.id
    join public.longboard_chat_members reactor on reactor.id=n.reactor_member_id
    where m.deleted_at is null and not m.removed
     and m.room_slug=any(rooms) and m.room_slug=any((select allowed_rooms from access)::text[])
     and m.room_slug<>all((select quiet_reactions from levels)::text[])
     and reactor.id<>all((select ids from blocked)::uuid[])
    order by n.seq desc limit 50)
   union all
   (select n.id,n.seq,'dm'::text,null::text,c.id,m.id,left(reactor.display_name,100),n.emoji,
     left(case when m.body='' and cardinality(m.attachment_ids)>0 then 'Shared an attachment' else m.body end,240),n.created_at,n.read_at is not null
    from (select x.* from public.chat_reaction_notifications x where x.account_id=actor and x.dm_message_id is not null order by x.seq desc offset 0) n
    join me on true
    join public.longboard_chat_direct_messages m on m.id=n.dm_message_id and m.sender_id=me.id
    join public.longboard_chat_conversations c on c.id=m.conversation_id and me.id in(c.requester_id,c.recipient_id)
    join public.longboard_chat_members reactor on reactor.id=n.reactor_member_id and reactor.id in(c.requester_id,c.recipient_id)
    where m.deleted_at is null and c.status='accepted'
     and (select social_ok from access)
     and reactor.id<>all((select ids from blocked)::uuid[])
    order by n.seq desc limit 50)
  ) both_kinds order by seq desc limit 50
 ),
 -- The unread count and cursor: only unread rows, from the partial index on them.
 -- HEALTH-2026-11-09-1: the reactor's member row is not read here. reactor_member_id is NOT NULL
 -- with a foreign key to longboard_chat_members (ON DELETE CASCADE), so that join never dropped a
 -- row; the blocks and participant checks use the same id.
 unread_reactions as materialized (
  select n.seq
  from (select x.* from public.chat_reaction_notifications x where x.account_id=actor and x.read_at is null and x.room_message_id is not null offset 0) n join me on true
  join public.longboard_chat_messages m on m.id=n.room_message_id and m.member_id=me.id
  where m.deleted_at is null and not m.removed
   and m.room_slug=any(rooms) and m.room_slug=any((select allowed_rooms from access)::text[])
   and m.room_slug<>all((select quiet_reactions from levels)::text[])
   and n.reactor_member_id<>all((select ids from blocked)::uuid[])
  union all
  select n.seq
  from (select x.* from public.chat_reaction_notifications x where x.account_id=actor and x.read_at is null and x.dm_message_id is not null offset 0) n join me on true
  join public.longboard_chat_direct_messages m on m.id=n.dm_message_id and m.sender_id=me.id
  join public.longboard_chat_conversations c on c.id=m.conversation_id and me.id in(c.requester_id,c.recipient_id)
  where m.deleted_at is null and c.status='accepted' and n.reactor_member_id in(c.requester_id,c.recipient_id)
   and (select social_ok from access)
   and n.reactor_member_id<>all((select ids from blocked)::uuid[])
 )
 select jsonb_build_object(
  'roomLevels',(select room_levels from levels),
  'replyNotifications',coalesce((select replies from public.chat_activity_preferences where account_id=actor),true),
  'mentions',coalesce((select jsonb_agg(item order by seq desc) from (select seq,jsonb_build_object('id',id,'seq',seq,'messageId',message_id,'room',room_slug,'author',author_label,'preview',left(body,240),'createdAt',created_at,'category',category,'parentPreview',left(parent_body,96),'threadRootId',thread_root_id,'read',read_at is not null) item from listed_mentions) listed),'[]'::jsonb),
  'mentionCount',(select coalesce(sum(total),0)::bigint from unread_mention_rooms),'mentionThrough',coalesce((select max(latest) from unread_mention_rooms),0),
  'roomCounts',(select coalesce(jsonb_object_agg(room,total),'{}'::jsonb) from unread_mention_rooms),
  'roomThrough',(select coalesce(jsonb_object_agg(room,latest),'{}'::jsonb) from unread_mention_rooms),
  'dms',coalesce((select jsonb_agg(item order by latest_at desc) from (select latest_at,jsonb_build_object('id',id,'name',other_name,'unread',unread,'throughSeq',through_seq,'pending',status='pending','messageId',message_id,'preview',preview,'createdAt',latest_at) item from dms order by latest_at desc limit 100) listed),'[]'::jsonb),
  'pinnedDmUnread',coalesce((select jsonb_object_agg(id,unread) from pinned_dms),'{}'::jsonb),
  'dmCount',coalesce((select sum(unread) from dm_counts),0),'dmThrough',coalesce((select max(through_seq) from dm_counts),0),
  'reactions',coalesce((select jsonb_agg(item order by seq desc) from (select seq,jsonb_strip_nulls(jsonb_build_object('id',id,'seq',seq,'kind',kind,'room',room,'conversationId',conversation_id,'messageId',message_id,'author',author,'emoji',emoji,'preview',preview,'createdAt',created_at,'read',read)) item from reactions) listed),'[]'::jsonb),
  'reactionCount',(select count(*) from unread_reactions),'reactionThrough',coalesce((select max(seq) from unread_reactions),0)
 )
 );
end
$function$
;

CREATE OR REPLACE FUNCTION public.chat_stage_broadcast_copy_post(p_id uuid, p_rooms text[], p_ids uuid[], p_body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare b public.chat_stage_broadcasts; i integer; posted text[]:='{}';
begin
 if p_id is null or p_rooms is null or p_ids is null or cardinality(p_rooms) not between 1 and 40
  or cardinality(p_ids)<>cardinality(p_rooms) or p_body is null or char_length(btrim(p_body)) not between 1 and 4000
 then raise exception 'invalid_stage_notice'; end if;
 select * into b from public.chat_stage_broadcasts where notice_id=p_id for update;
 if not found or b.ended_at is not null then return jsonb_build_object('rooms',posted); end if;
 for i in 1..cardinality(p_rooms) loop
  continue when p_rooms[i] is null or p_ids[i] is null or p_rooms[i]=b.room_slug
   -- #541: not every member has the Rockwell rooms. A Rockwell broadcast is copied only into Rockwell's
   -- announcement room, and no other room's broadcast is ever copied into a Rockwell room.
   or (b.room_slug='rockwell' and p_rooms[i]<>'rockwell-announcements')
   or (b.room_slug<>'rockwell' and p_rooms[i] in ('rockwell','rockwell-announcements'))
   -- #550: IC Short Sellers isolation. An ic-webinar broadcast is copied ONLY into ic-chat and
   -- ic-announcements (never short-selling-news, never any non-IC room), and no non-IC broadcast
   -- is ever copied into any of the four IC rooms.
   or (b.room_slug='ic-webinar' and p_rooms[i] not in ('ic-chat','ic-announcements'))
   or (b.room_slug<>'ic-webinar' and p_rooms[i] in ('ic-chat','ic-webinar','ic-announcements','short-selling-news'))
   or exists(select 1 from public.chat_stage_broadcast_copies c where c.notice_id=p_id and c.room_slug=p_rooms[i]);
  begin
   perform set_config('chat.stage_copy',p_ids[i]::text,true);
   if coalesce((public.post_chat_longboard_announcement(p_ids[i],p_rooms[i],p_body)->>'posted')::boolean,false) then
    insert into public.chat_stage_broadcast_copies(message_id,notice_id,room_slug) values(p_ids[i],p_id,p_rooms[i]);
    posted:=posted||p_rooms[i];
   end if;
  exception when others then null;
  end;
 end loop;
 perform set_config('chat.stage_copy','',true);
 return jsonb_build_object('rooms',posted);
end $function$
;
