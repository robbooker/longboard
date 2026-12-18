-- Rollback of supabase/migrations/20270117120000_chat_mgmt_room.sql (the private Mgmt chat room).
-- Restores the 8 replaced functions and 8 check constraints to their exact earlier definitions.
--
-- WARNING: this deletes the Mgmt chat room and everything posted in it (the old check constraints do
-- not accept the slug, so no row naming 'mgmt' can stay). Save the conversation first if it matters.
-- 'mgmt-team' entitlements and a bot's allowed_rooms entry are left as they are: with the room
-- gone they open nothing. Remove them by hand if wanted.

-- 1. Restore the 8 replaced functions.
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
 when p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts') or p_room is null then false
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
  or public.chat_account_has_ss_mastermind(p_account)
  -- #384: Booker Stock Club members; #597: IC Short Sellers ('ic') also get Gainers. Read only when the rules above said no.
  or (p_room='gainers' and (public.member_account_has_entitlement(p_account,'gainers') or public.member_account_has_entitlement(p_account,'ic')))
  -- #386: Booker Stock Club room: the club-room entitlement, or the Gainers rule (also the 'gainers'
  -- entitlement), so every current Gainers member keeps it.
  -- #537: Webinars and the club's recordings room have exactly the club's rule.
  or (p_room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
 -- #541: the two Rockwell rooms; #567: The Options Guy Alerts reuses the exact Rockwell rule.
 when p_room in ('rockwell','rockwell-announcements','options-alerts') then public.chat_account_has_rockwell(p_account)
 -- #550: the three IC Short Sellers rooms kept to IC + SS Mastermind (public.chat_account_has_ic).
 when p_room in ('ic-chat','ic-announcements','short-selling-news') then public.chat_account_has_ic(p_account)
 -- IC Short Sellers Webinar: everyone who has IC Short Sellers PLUS every Longboard member (including Boardroom).
 when p_room='ic-webinar' then public.chat_account_has_ic(p_account) or exists(select 1 from public.profiles where id=p_account)
 -- #549: Public Webinar: every signed-in non-bot with a membership or active entitlement.
 when p_room='public-webinar' then public.chat_account_has_public_webinar(p_account)
 -- #580: a verified mastermind membership (read once above), or SS Mastermind given by hand.
 when p_room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then exists(select 1 from tier where value='mastermind') or public.chat_account_has_ss_mastermind(p_account)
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
 when p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts') or p_room is null then false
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
  or public.chat_account_has_ss_mastermind(p_account,true)
  -- #384: Booker Stock Club members; #597: IC Short Sellers ('ic') also get Gainers.
  or (p_room='gainers' and (public.member_account_has_entitlement(p_account,'gainers') or public.member_account_has_entitlement(p_account,'ic')))
  -- #386: Booker Stock Club room: the club-room entitlement, or the Gainers rule (also the 'gainers'
  -- entitlement), so every current Gainers member keeps it.
  -- #537: Webinars and the club's recordings room have exactly the club's rule.
  or (p_room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
 -- #541: the two Rockwell rooms; #567: The Options Guy Alerts reuses the exact Rockwell rule.
 when p_room in ('rockwell','rockwell-announcements','options-alerts') then public.chat_account_has_rockwell(p_account,true)
 -- #550: the three IC Short Sellers rooms kept to IC + SS Mastermind. Recipient form of the rule.
 when p_room in ('ic-chat','ic-announcements','short-selling-news') then public.chat_account_has_ic(p_account,true)
 -- IC Short Sellers Webinar: recipient form of IC + SS Mastermind + every Longboard member (including Boardroom).
 when p_room='ic-webinar' then public.chat_account_has_ic(p_account,true) or exists(select 1 from public.profiles where id=p_account)
 -- #549: Public Webinar: recipient form of the rule.
 when p_room='public-webinar' then public.chat_account_has_public_webinar(p_account,true)
 -- #580: a verified mastermind membership, or SS Mastermind given by hand.
 when p_room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then coalesce(public.chat_shortscout_recipient_identity(p_account)->>'membership_level','')='mastermind' or public.chat_account_has_ss_mastermind(p_account,true)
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
 -- #580: the SS Mastermind rule (public.chat_account_has_ss_mastermind), read once.
 ss_mastermind as materialized (select public.chat_account_has_ss_mastermind(p_account) yes),
 -- #541: the Rockwell rule (public.chat_account_has_rockwell), read once and only if a Rockwell or Options room is asked for.
 rockwell as materialized (select public.chat_account_has_rockwell(p_account) yes),
 -- #550: the IC Short Sellers rule (public.chat_account_has_ic), read once.
 ic as materialized (select public.chat_account_has_ic(p_account) yes),
 -- #549: the Public Webinar rule (public.chat_account_has_public_webinar), read once.
 public_webinar as materialized (select public.chat_account_has_public_webinar(p_account) yes)
 select coalesce(array(select u.room from unnest(p_rooms) with ordinality u(room,ord) where case
  when u.room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts') or u.room is null then false
  -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
  when u.room='admins' then not exists(select 1 from bot) and (select yes from admin)
  -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
  when exists(select 1 from bot) then exists(select 1 from bot where u.room=any(bot.allowed_rooms))
  when (select yes from admin) then true
  when u.room in ('main','lb-announcements','lb-recordings') then (select yes from cohort)
  when u.room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then (select yes from profile)
   or exists(select 1 from tier where value in ('monthly','annual','lifetime','mastermind'))
   or (select yes from ss_mastermind)
   -- #384: Booker Stock Club members; #597: IC Short Sellers ('ic') also get Gainers. Read only when the rules above said no.
   or (u.room='gainers' and (public.member_account_has_entitlement(p_account,'gainers') or public.member_account_has_entitlement(p_account,'ic')))
   -- #386: the club-room entitlement, or the Gainers rule (also the 'gainers' entitlement).
   -- #537: Webinars and the club's recordings room have exactly the club's rule.
   or (u.room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
  -- #541: the two Rockwell rooms; #567: The Options Guy Alerts reuses the exact Rockwell rule.
  when u.room in ('rockwell','rockwell-announcements','options-alerts') then (select yes from rockwell)
  -- #550: the three IC Short Sellers rooms kept to IC + SS Mastermind.
  when u.room in ('ic-chat','ic-announcements','short-selling-news') then (select yes from ic)
  -- IC Short Sellers Webinar: IC + SS Mastermind + every Longboard member (including Boardroom).
  when u.room='ic-webinar' then (select yes from ic) or (select yes from profile)
  -- #549: Public Webinar.
  when u.room='public-webinar' then (select yes from public_webinar)
  when u.room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then exists(select 1 from tier where value='mastermind') or (select yes from ss_mastermind)
  else false end
  order by u.ord),'{}'::text[])
 );
end
$function$
;

CREATE OR REPLACE FUNCTION public.longboard_chat_room_member_count(p_user_id uuid, p_room text)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare actor uuid; total bigint;
begin
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts') then raise exception 'invalid_room'; end if;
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
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts') then raise exception 'invalid_room'; end if;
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
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts') then raise exception 'invalid_room'; end if;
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
 if p_room is null or p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts') then raise exception 'invalid_room'; end if;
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
  -- #569: and The Options Guy Alerts (fresh posts that rang the bell; muted and mentions-only stay quiet).
  if new.room_slug not in ('main','social','shortscout','developers','lb-review','runner-watch','admins','ai-insights','webinars','rockwell','public-webinar','ic-chat','ic-webinar','options-alerts')
   and not (new.room_slug='club' and exists(select 1 from public.chat_stage_broadcasts b where b.notice_id=new.message_id))
  then return new;end if;
  insert into public.chat_push_jobs(subscription_id,kind,source_id) select id,'room',new.id from public.chat_push_subscriptions where account_id=new.account_id
   and not exists(select 1 from public.chat_room_notification_levels p where p.account_id=new.account_id and p.room_slug=new.room_slug and (p.level='muted' or (new.room_slug='options-alerts' and p.level='mentions')))
  on conflict do nothing;
 else
  select m.user_id into recipient from public.longboard_chat_conversations c join public.longboard_chat_members m on m.id=case when c.requester_id=new.sender_id then c.recipient_id else c.requester_id end where c.id=new.conversation_id and c.status='accepted';
  insert into public.chat_push_jobs(subscription_id,kind,source_id) select id,'dm',new.id from public.chat_push_subscriptions where account_id=recipient on conflict do nothing;
 end if;return new;
end $function$
;

-- 2. Remove rows naming 'mgmt', then restore the 8 check constraints.
delete from public.chat_push_jobs j where j.kind='room' and exists(select 1 from public.chat_room_mentions n where n.id=j.source_id and n.room_slug='mgmt');
delete from public.chat_room_mentions where room_slug='mgmt';
delete from public.chat_message_actions where room_slug='mgmt';
delete from public.longboard_chat_messages where room_slug='mgmt';
delete from public.chat_room_reads where room_slug='mgmt';
delete from public.chat_favorites where room_slug='mgmt';
delete from public.chat_conversation_pins where room_slug='mgmt';
delete from public.chat_room_notification_levels where room_slug='mgmt';
delete from public.chat_login_requests where return_room='mgmt';
delete from public.chat_attachments where room_slug='mgmt';
delete from public.chat_room_message_pins where room_slug='mgmt';
delete from public.longboard_chat_admin_events where room_slug='mgmt';
delete from public.longboard_chat_room_event_tombstones where room_slug='mgmt';
delete from public.longboard_chat_room_reaction_events where room_slug='mgmt';
delete from public.longboard_chat_room_event_heads where room_slug='mgmt';
delete from public.longboard_chat_room_state where room_slug='mgmt';

alter table public.longboard_chat_room_state drop constraint if exists longboard_chat_room_slug_check;
alter table public.longboard_chat_room_state add constraint longboard_chat_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text, 'options-alerts'::text])));

alter table public.chat_room_reads drop constraint if exists chat_room_reads_room_slug_check;
alter table public.chat_room_reads add constraint chat_room_reads_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text, 'options-alerts'::text])));

alter table public.chat_favorites drop constraint if exists chat_favorites_room_slug_check;
alter table public.chat_favorites add constraint chat_favorites_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text, 'options-alerts'::text])));

alter table public.chat_conversation_pins drop constraint if exists chat_conversation_pins_room_slug_check;
alter table public.chat_conversation_pins add constraint chat_conversation_pins_room_slug_check
 CHECK (((room_slug IS NULL) OR (room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text, 'options-alerts'::text]))));

alter table public.chat_room_notification_levels drop constraint if exists chat_room_notification_levels_room_slug_check;
alter table public.chat_room_notification_levels add constraint chat_room_notification_levels_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'gainers'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text, 'options-alerts'::text])));

alter table public.chat_login_requests drop constraint if exists chat_login_requests_return_room_check;
alter table public.chat_login_requests add constraint chat_login_requests_return_room_check
 CHECK ((return_room = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'gainers'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'club'::text, 'runner-watch'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text, 'options-alerts'::text])));

alter table public.chat_attachments drop constraint if exists chat_attachments_room_slug_check;
alter table public.chat_attachments add constraint chat_attachments_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'whats-new'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'runner-watch'::text, 'club'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text, 'options-alerts'::text])));

alter table public.chat_room_mentions drop constraint if exists chat_room_mentions_room_slug_check;
alter table public.chat_room_mentions add constraint chat_room_mentions_room_slug_check
 CHECK ((room_slug = ANY (ARRAY['main'::text, 'social'::text, 'shortscout'::text, 'lb-announcements'::text, 'ss-announcements'::text, 'lb-recordings'::text, 'ss-recordings'::text, 'developers'::text, 'admins'::text, 'lb-review'::text, 'runner-watch'::text, 'club'::text, 'ai-insights'::text, 'webinars'::text, 'club-recordings'::text, 'rockwell'::text, 'rockwell-announcements'::text, 'public-webinar'::text, 'ic-chat'::text, 'ic-webinar'::text, 'ic-announcements'::text, 'short-selling-news'::text, 'options-alerts'::text])));
