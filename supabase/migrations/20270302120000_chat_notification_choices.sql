begin;
set local lock_timeout = '5s';
do $migration$
begin
 if to_regclass('public.chat_push_subscriptions') is null
 or to_regclass('public.chat_push_jobs') is null
 or to_regprocedure('public.queue_chat_club_pick_push(uuid)') is null then return; end if;

 -- Live traffic takes jobs before subscriptions. Take them in the same order, or the two can deadlock.
 lock table public.chat_push_jobs, public.chat_push_subscriptions in access exclusive mode;

 alter table public.chat_push_subscriptions
  add column if not exists dm boolean not null default true,
  add column if not exists room boolean not null default true,
  add column if not exists club_pick boolean not null default true,
  add column if not exists chart boolean not null default false;
 alter table public.chat_push_jobs
  add column if not exists chart_event jsonb,
  drop constraint if exists chat_push_jobs_kind_check,
  add constraint chat_push_jobs_kind_check check(kind in ('dm','room','club_pick','gainers','chart'));

-- One gate for every existing producer, after all its own eligibility checks.
create or replace function public.filter_chat_push_job() returns trigger
language plpgsql set search_path to '' as $fn$
begin
 if exists(select 1 from public.chat_push_subscriptions s where s.id=new.subscription_id
  and case new.kind when 'dm' then s.dm when 'room' then s.room when 'club_pick' then s.club_pick
   when 'gainers' then s.gainers when 'chart' then s.chart else true end)
 then return new; end if;
 return null;
end $fn$;
drop trigger if exists filter_chat_push_job on public.chat_push_jobs;
create trigger filter_chat_push_job before insert on public.chat_push_jobs
 for each row execute function public.filter_chat_push_job();

create or replace function public.set_chat_push_choice(actor uuid,p_endpoint text,p_kind text,p_enabled boolean)
returns boolean language plpgsql set search_path to '' as $fn$
begin
 if p_enabled is null or p_kind is null or p_kind not in ('dm','room','club_pick','chart') then
  raise exception 'invalid_choice';
 end if;
 update public.chat_push_subscriptions set
  dm=case when p_kind='dm' then p_enabled else dm end,
  room=case when p_kind='room' then p_enabled else room end,
  club_pick=case when p_kind='club_pick' then p_enabled else club_pick end,
  chart=case when p_kind='chart' then p_enabled else chart end,
  updated_at=now()
 where account_id=actor and endpoint=p_endpoint;
 return found;
end $fn$;

-- The winning watcher supplies an immutable snapshot. A later re-arm cannot
-- change a pending job, and retries of this firing share the same source id.
create or replace function public.queue_chat_chart_push(actor uuid,p_alert uuid,p_armed text,p_fired text,p_symbol text,p_price numeric)
returns void language sql set search_path to '' as $fn$
 insert into public.chat_push_jobs(subscription_id,kind,source_id,chart_event)
 select s.id,'chart',md5(concat_ws('/',p_alert,p_armed,p_fired))::uuid,
  jsonb_build_object('account',actor,'symbol',p_symbol,'price',p_price)
 from public.chat_push_subscriptions s where s.account_id=actor and s.chart
 on conflict(subscription_id,kind,source_id) do nothing;
$fn$;
-- A suspended or deleted sign-in cannot open the app, so it gets no chart alerts. auth.users is closed to
-- service_role, so this answers yes or no for one account and nothing else.
create or replace function public.chat_push_signin_open(p_account uuid) returns boolean
language plpgsql stable security definer set search_path to '' as $fn$
begin
 return not exists(select 1 from public.chat_accounts a join auth.users u on u.id=a.longboard_user_id
  where a.id=p_account and (u.deleted_at is not null or u.banned_until>now()));
end $fn$;
revoke all on function public.chat_push_signin_open(uuid), public.filter_chat_push_job(), public.set_chat_push_choice(uuid,text,text,boolean),
 public.queue_chat_chart_push(uuid,uuid,text,text,text,numeric) from public,anon,authenticated;
grant execute on function public.chat_push_signin_open(uuid), public.filter_chat_push_job(), public.set_chat_push_choice(uuid,text,text,boolean),
 public.queue_chat_chart_push(uuid,uuid,text,text,text,numeric) to service_role;

-- CREATE OR REPLACE retains the deployed owners and ACLs.
CREATE OR REPLACE FUNCTION public.save_chat_push_subscription(actor uuid, p_endpoint text, p_p256dh text, p_auth text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare latest public.chat_push_subscriptions;
begin
 perform pg_advisory_xact_lock(hashtextextended(actor::text,7));
 if exists(select 1 from public.chat_push_subscriptions where endpoint=p_endpoint and account_id<>actor) then raise exception 'endpoint_owned';end if;
 if exists(select 1 from public.chat_push_subscriptions where account_id=actor and updated_at>now()-interval '2 seconds') then raise exception 'push_rate_limited';end if;
 if (select count(*) from public.chat_push_subscriptions where account_id=actor)>=10 and not exists(select 1 from public.chat_push_subscriptions where account_id=actor and endpoint=p_endpoint) then raise exception 'device_limit';end if;
 select * into latest from public.chat_push_subscriptions where account_id=actor order by updated_at desc limit 1;
 insert into public.chat_push_subscriptions(account_id,endpoint,p256dh,auth,dm,room,club_pick,gainers,chart)
 values(actor,p_endpoint,p_p256dh,p_auth,coalesce(latest.dm,true),coalesce(latest.room,true),
  coalesce(latest.club_pick,true),coalesce(latest.gainers,false),coalesce(latest.chart,false))
 on conflict(endpoint) do update set p256dh=excluded.p256dh,auth=excluded.auth,updated_at=now() where chat_push_subscriptions.account_id=actor;
end $function$;

CREATE OR REPLACE FUNCTION public.claim_chat_push_job(worker uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare j public.chat_push_jobs;s public.chat_push_subscriptions;destination text;
begin
 -- Expired events cannot create stale notification storms; prune finished rows.
 delete from public.chat_push_jobs where created_at<now()-interval '7 days';
 for j in select * from public.chat_push_jobs where completed_at is null and available_at<=now() and (lease_until is null or lease_until<now()) order by available_at for update skip locked limit 30 loop
  select * into s from public.chat_push_subscriptions where id=j.subscription_id;
  destination:=case
  when j.kind='chart' and s.chart and j.chart_event->>'account'=s.account_id::text then '/chat'
  when (j.kind='dm' and s.dm) or (j.kind='room' and s.room) or (j.kind='club_pick' and s.club_pick)
   or (j.kind='gainers' and s.gainers) then public.chat_push_target(j.kind,j.source_id,s.account_id)
 end;
  if destination is null or j.attempts>=5 or j.created_at<now()-interval '5 minutes' then update public.chat_push_jobs set completed_at=now() where id=j.id;continue;end if;
  update public.chat_push_jobs set lease_token=worker,lease_until=now()+interval '90 seconds',attempts=attempts+1 where id=j.id;
  return jsonb_build_object('id',j.id,'url',destination,'subscription',jsonb_build_object('endpoint',s.endpoint,'keys',jsonb_build_object('p256dh',s.p256dh,'auth',s.auth)));
 end loop;return null;
end $function$;

CREATE OR REPLACE FUNCTION public.prepare_chat_push_job(job_id uuid, worker uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare j public.chat_push_jobs;s public.chat_push_subscriptions;destination text;sender text;message text;attachments boolean;room text;category text;pick jsonb;result jsonb;
begin
 select * into j from public.chat_push_jobs where id=job_id and lease_token=worker and lease_until>now() and completed_at is null and created_at>now()-interval '5 minutes';
 if j.id is null then return null;end if;
 select * into s from public.chat_push_subscriptions where id=j.subscription_id;
 if s.id is null then return null;end if;
 
 destination:=case
  when j.kind='chart' and s.chart and j.chart_event->>'account'=s.account_id::text then '/chat'
  when (j.kind='dm' and s.dm) or (j.kind='room' and s.room) or (j.kind='club_pick' and s.club_pick)
   or (j.kind='gainers' and s.gainers) then public.chat_push_target(j.kind,j.source_id,s.account_id)
 end;
 if destination is null then return null;end if;
 result:=jsonb_build_object('url',destination,'kind',j.kind,'preview',s.preview_mode,'subscription',jsonb_build_object('endpoint',s.endpoint,'keys',jsonb_build_object('p256dh',s.p256dh,'auth',s.auth)));
 if j.kind='chart' then
  -- Read the recipient's current profile, verified tier and active grants at send time.
  if exists(select 1 from public.chat_bot_accounts b where b.account_id=s.account_id)
   or not public.chat_push_signin_open(s.account_id) then return null; end if;
  return result||jsonb_build_object('chart',j.chart_event,'access',jsonb_build_object(
   'longboard',exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=s.account_id),
   'admin',false,'shortscout',public.chat_account_has_ss_mastermind(s.account_id,true),
   'member',public.member_account_entitlements(s.account_id)));
 end if;
 if j.kind='gainers' then
  select left(d.body,600) into message from public.longboard_chat_messages d where d.id=j.source_id;
  return result||jsonb_build_object('body',message);
 end if;
 if j.kind='club_pick' then
  select jsonb_build_object('ticker',p.ticker,'price',p.data->'price','changePct',p.data->'changePct') into pick
  from public.chat_club_picks p where p.message_id=j.source_id;
  if pick is null then return null;end if;
  return result||jsonb_build_object('pick',pick,'sourceId',j.source_id);
 end if;
 if s.preview_mode not in ('sender','message') or s.preview_mode is null then return result;end if;
 if j.kind='dm' then
  select left(m.display_name,100),case when s.preview_mode='message' then left(d.body,2000) end,cardinality(d.attachment_ids)>0 into sender,message,attachments
  from public.longboard_chat_direct_messages d join public.longboard_chat_members m on m.id=d.sender_id where d.id=j.source_id and d.deleted_at is null;
 else
  select left(coalesce(m.display_name,d.author_label),100),case when s.preview_mode='message' then left(d.body,2000) end,cardinality(d.attachment_ids)>0,n.room_slug,n.category into sender,message,attachments,room,category
  from public.chat_room_mentions n join public.longboard_chat_messages d on d.id=n.message_id left join public.longboard_chat_members m on m.id=d.member_id where n.id=j.source_id and n.account_id=s.account_id;
 end if;
 if not found then return null;end if;
 result:=result||jsonb_build_object('sender',sender);
 if j.kind='room' then result:=result||jsonb_build_object('room',room,'category',category);end if;
 if s.preview_mode='message' then result:=result||jsonb_build_object('body',message,'hasAttachments',coalesce(attachments,false));end if;
 return result;
end $function$;
-- Keep the original phone installation FAQ's menu directions in sync.
 if to_regclass('public.chat_faq_items') is not null then
  update public.chat_faq_items set answer=replace(answer,'choose Phone notifications.','choose Notifications.')
  where question='How do I turn on phone notifications?' and strpos(answer,'choose Phone notifications.')>0;
 end if;
end $migration$;
commit;
