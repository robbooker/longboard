set local lock_timeout = '5s';
alter table public.member_people add column shortscout_id uuid unique;
alter table public.member_login_codes add column choice_hash text unique, add column choice_offers jsonb;

-- A lookup and a sign-in use the same current binding. No identity is moved or created here.
create function public.member_open_provider_session(p_email text, p_expected jsonb default null, p_session_hash text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 sub uuid; source_id uuid; target uuid; linked uuid; offer jsonb;
 refused constant jsonb := '{"status":"no_access"}';
begin
 select shortscout_id into sub from public.member_people
 where email=lower(btrim(p_email)) and shortscout_id is not null for share;
 if not found then return refused; end if;
 select i.account_id into source_id from public.chat_provider_identities i
 where i.provider='shortscout' and i.subject=sub for share;
 if not found then return refused; end if;
 select l.lb_account_id into linked from public.chat_shortscout_membership_links l
 where l.source_account_id=source_id and l.subject=sub and l.revoked_at is null for share;
 target:=source_id;
 if linked is not null and not exists(select from public.longboard_chat_members where user_id=source_id) then
  target:=linked;
 end if;
 if exists(select from public.profiles p left join auth.users u on u.id=p.id
   where lower(btrim(p.email))=lower(btrim(p_email))
    and (p.role is distinct from 'user' or u.id is null or u.deleted_at is not null or u.banned_until>now()
     or exists(select from public.chat_member_managers where user_id=p.id)
     or exists(select from public.chat_bot_accounts where account_id=p.id)))
 or exists(select from public.chat_bot_accounts where account_id in (source_id,linked))
 or exists(select from public.chat_accounts a where a.id in (source_id,linked)
   and a.longboard_user_id is not null and not exists (
    select from auth.users u join public.profiles p on p.id=u.id
    where u.id=a.longboard_user_id and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
    and p.role='user' and not exists(select from public.chat_member_managers where user_id=u.id)))
 -- A lookup only needs the connection: the saved answer may be old, and ShortScout is asked next.
 -- Opening a session needs the fresh "allow" that came back.
 or (case when p_session_hash is null then public.chat_shortscout_binding(target)
   else public.chat_shortscout_authorized_identity(target) end->>'subject') is distinct from sub::text
 then return refused; end if;
 offer:=jsonb_build_object('account',target,'subject',sub,'source',source_id);
 if p_session_hash is null then return offer; end if;
 if p_session_hash !~ '^[0-9a-f]{64}$' or offer is distinct from p_expected then return refused; end if;
 insert into public.chat_sessions(token_hash,account_id,expires_at,shortscout_only)
 values(p_session_hash,target,now()+interval '30 days',true);
 return jsonb_build_object('status','ok','member',exists(select from public.longboard_chat_members where user_id=target));
end $$;

create function public.member_closed_session(p_email text,p_keys text[],p_expected jsonb default null,p_session_hash text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare person_id uuid; target uuid; entitlement text; offer jsonb; refused constant jsonb := '{"status":"no_access"}';
begin
 select id,chat_account_id into person_id,target from public.member_people where email=p_email for update;
 if not found then return refused; end if;
 select k into entitlement from unnest(p_keys) k where k=any(public.member_email_entitlements(p_email)) limit 1;
 if entitlement is null
 or exists(select from public.profiles where lower(btrim(email))=p_email)
 or exists(select from public.chat_accounts where id=target and longboard_user_id is not null)
 or exists(select from public.chat_bot_accounts where account_id=target)
 or public.chat_shortscout_binding(target) is not null
 then return refused; end if;
 offer:=jsonb_build_object('account',target,'person',person_id,'entitlement',entitlement);
 if p_session_hash is null then return offer; end if;
 if p_session_hash !~ '^[0-9a-f]{64}$' or offer is distinct from p_expected then return refused; end if;
 return public.member_open_chat_session(p_email,p_session_hash,now()+interval '30 days');
end $$;

revoke all on function public.member_open_provider_session(text,jsonb,text),public.member_closed_session(text,text[],jsonb,text) from public,anon,authenticated;
grant execute on function public.member_open_provider_session(text,jsonb,text),public.member_closed_session(text,text[],jsonb,text) to service_role;
