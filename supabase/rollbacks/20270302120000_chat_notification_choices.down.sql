begin;
set local lock_timeout = '5s';
do $migration$
begin
 if to_regclass('public.chat_push_subscriptions') is null
 or to_regclass('public.chat_push_jobs') is null
 or to_regprocedure('public.queue_chat_club_pick_push(uuid)') is null then return; end if;
 if not exists(select from pg_attribute where attrelid='public.chat_push_jobs'::regclass and attname='chart_event' and not attisdropped) then return; end if;
 drop trigger if exists filter_chat_push_job on public.chat_push_jobs;
 drop function if exists public.chat_push_signin_open(uuid), public.filter_chat_push_job(), public.set_chat_push_choice(uuid,text,text,boolean),
  public.queue_chat_chart_push(uuid,uuid,text,text,text,numeric);
 delete from public.chat_push_jobs where kind='chart';
 alter table public.chat_push_jobs drop column chart_event, drop constraint chat_push_jobs_kind_check,
  add constraint chat_push_jobs_kind_check check(kind in ('dm','room','gainers','club_pick'));
 alter table public.chat_push_subscriptions drop column dm, drop column room, drop column club_pick, drop column chart;

CREATE OR REPLACE FUNCTION public.save_chat_push_subscription(actor uuid, p_endpoint text, p_p256dh text, p_auth text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 perform pg_advisory_xact_lock(hashtextextended(actor::text,7));
 if exists(select 1 from public.chat_push_subscriptions where endpoint=p_endpoint and account_id<>actor) then raise exception 'endpoint_owned';end if;
 if exists(select 1 from public.chat_push_subscriptions where account_id=actor and updated_at>now()-interval '2 seconds') then raise exception 'push_rate_limited';end if;
 if (select count(*) from public.chat_push_subscriptions where account_id=actor)>=10 and not exists(select 1 from public.chat_push_subscriptions where account_id=actor and endpoint=p_endpoint) then raise exception 'device_limit';end if;
 insert into public.chat_push_subscriptions(account_id,endpoint,p256dh,auth) values(actor,p_endpoint,p_p256dh,p_auth)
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
  destination:=public.chat_push_target(j.kind,j.source_id,s.account_id);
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
 if j.kind='gainers' and not s.gainers then return null;end if;
 destination:=public.chat_push_target(j.kind,j.source_id,s.account_id);
 if destination is null then return null;end if;
 result:=jsonb_build_object('url',destination,'kind',j.kind,'preview',s.preview_mode,'subscription',jsonb_build_object('endpoint',s.endpoint,'keys',jsonb_build_object('p256dh',s.p256dh,'auth',s.auth)));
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
  update public.chat_faq_items set answer=replace(answer,'choose Notifications.','choose Phone notifications.')
  where question='How do I turn on phone notifications?' and strpos(answer,'choose Notifications.')>0;
 end if;
end $migration$;
commit;
