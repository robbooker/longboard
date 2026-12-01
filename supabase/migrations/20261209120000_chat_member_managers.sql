-- #574: Member management gate, change log, and a read-only ShortScout lookup.
--
-- What it adds:
--  * public.chat_member_managers: named allow-list of admins who may open /admin/members and call
--    its API routes. Created EMPTY; operators add the two member managers by hand.
--  * public.chat_member_manager_log: append-only record of every tag and access change made from
--    Member Management (who did it, to whom, what, when, and optional note).
--  * public.chat_member_manager_shortscout(account): what the nightly ShortScout copy says about
--    one account, for the member's card. Read-only.
--  No search indexes: the member tables hold a few thousand rows, where a scan takes well under
--  a millisecond. Add trigram indexes if they ever pass ~100,000.
--
-- Both new tables: RLS enabled, no policies, service_role only (no grants to public, anon, or
-- authenticated).
--
-- Rollback: supabase/rollbacks/20261209120000_chat_member_managers.down.sql

create table public.chat_member_managers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now(),
  added_by uuid references auth.users(id) on delete set null
);

alter table public.chat_member_managers enable row level security;
revoke all on table public.chat_member_managers from public, anon, authenticated;
grant select, insert, update, delete on table public.chat_member_managers to service_role;

create table public.chat_member_manager_log (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid not null references auth.users(id) on delete cascade,
  actor_email text,
  target_user_id uuid,
  target_person_id uuid,
  target_chat_account_id uuid,
  target_email text,
  action text not null check (action in ('tag_add', 'tag_remove', 'access_grant', 'access_remove')),
  subject text not null check (char_length(btrim(subject)) between 1 and 120),
  note text check (note is null or char_length(note) <= 500),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index chat_member_manager_log_target_user_idx
  on public.chat_member_manager_log (target_user_id, created_at desc)
  where target_user_id is not null;
create index chat_member_manager_log_target_person_idx
  on public.chat_member_manager_log (target_person_id, created_at desc)
  where target_person_id is not null;
create index chat_member_manager_log_target_email_idx
  on public.chat_member_manager_log (lower(target_email), created_at desc)
  where target_email is not null;
create index chat_member_manager_log_created_idx
  on public.chat_member_manager_log (created_at desc);

alter table public.chat_member_manager_log enable row level security;
revoke all on table public.chat_member_manager_log from public, anon, authenticated;
grant select, insert, update, delete on table public.chat_member_manager_log to service_role;

-- The ShortScout answer for one chat account, as the chat itself reads it from the nightly copy
-- (begin_chat_shortscout_renewal), but without that function's "who is asking" check: a member
-- manager is looking at somebody else's account, so there is no session of theirs to prove.
-- Read-only. Same shape as begin_chat_shortscout_renewal so lib/chatRequestContext.ts reads it.
create function public.chat_member_manager_shortscout(p_account uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare binding jsonb; proof public.chat_shortscout_authorization;
begin
 binding:=public.chat_shortscout_binding(p_account);
 if binding is null then return jsonb_build_object('mode','absent'); end if;
 select * into proof from public.chat_shortscout_authorization where subject=(binding->>'subject')::uuid;
 if proof.decision='deny' or proof.valid_until>clock_timestamp() then
  return jsonb_build_object('mode','ready','decision',proof.decision,'level',proof.membership_level,'binding',binding);
 end if;
 return jsonb_build_object('mode','unavailable','binding',binding);
end $$;
revoke all on function public.chat_member_manager_shortscout(uuid) from public, anon, authenticated;
grant execute on function public.chat_member_manager_shortscout(uuid) to service_role;
