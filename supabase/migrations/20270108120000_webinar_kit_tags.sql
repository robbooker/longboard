-- After the webinar, each registrant is tagged in Kit by what they did (lib/webinar/kitTags.ts).
--
--  * webinar_kit_tags: one row per registration. `segment` is the segment whose tag is on the
--    person in Kit right now (null = none yet), `applied_at` when it went on.
--    `subscriber_synced_at` is set once the person was created or updated in Kit with their
--    first name. `last_error` is a short code such as kit_422_tag (never an email or a name).
--  * Claim before calling Kit: webinar_kit_tag_claim() takes a person for one run only while
--    the tag on record is still the one the run read and no other run holds them, so two
--    overlapping runs cannot both work on the same person. A claim older than 15 minutes (a
--    crashed run; runs stop after 4) can be taken over.
--  * Bought is final: a trigger refuses to move a row off 'bought'.
--  * RLS is enabled with NO policies; anon and authenticated get nothing. Only the service role
--    reads and writes, from the cron route.
--  * No column references public.chat_accounts, so chat_merge_account_columns() is unchanged.
--
-- Rollback: supabase/rollbacks/20270108120000_webinar_kit_tags.down.sql

create table public.webinar_kit_tags (
  registration_id uuid primary key references public.webinar_registrations(id) on delete cascade,
  segment text check (segment in ('bought', 'clicked_offer', 'reached_offer', 'left_early', 'no_show')),
  applied_at timestamptz,
  subscriber_synced_at timestamptz,
  claim_id uuid,
  claimed_at timestamptz,
  failures integer not null default 0 check (failures between 0 and 1000),
  last_error text check (last_error is null or (char_length(last_error) <= 80 and position('@' in last_error) = 0)),
  last_error_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint webinar_kit_tags_applied_check check ((segment is null) = (applied_at is null)),
  constraint webinar_kit_tags_claim_check check ((claim_id is null) = (claimed_at is null))
);

alter table public.webinar_kit_tags enable row level security;

revoke all on public.webinar_kit_tags from public, anon, authenticated, service_role;
grant select, insert, update on public.webinar_kit_tags to service_role;

create function public.webinar_kit_tags_guard() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.segment = 'bought' and new.segment is distinct from 'bought' then
    raise exception 'webinar_kit_tags: bought is final' using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger webinar_kit_tags_guard
  before update on public.webinar_kit_tags
  for each row execute function public.webinar_kit_tags_guard();

revoke all on function public.webinar_kit_tags_guard() from public, anon, authenticated;

-- Take a person for one run. True only when this call got them.
create function public.webinar_kit_tag_claim(
  p_registration_id uuid,
  p_expected_segment text,
  p_claim_id uuid,
  p_now timestamptz default now()
) returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  n integer;
begin
  if p_claim_id is null then
    raise exception 'webinar_kit_tag_claim: claim id required' using errcode = 'null_value_not_allowed';
  end if;
  if p_expected_segment is null then
    insert into public.webinar_kit_tags (registration_id, claim_id, claimed_at)
    values (p_registration_id, p_claim_id, p_now)
    on conflict (registration_id) do nothing;
    get diagnostics n = row_count;
    if n = 1 then
      return true;
    end if;
  end if;
  update public.webinar_kit_tags
     set claim_id = p_claim_id, claimed_at = p_now
   where registration_id = p_registration_id
     and segment is not distinct from p_expected_segment
     and (claim_id is null or claimed_at < p_now - interval '15 minutes');
  get diagnostics n = row_count;
  return n = 1;
end;
$$;

revoke all on function public.webinar_kit_tag_claim(uuid, text, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.webinar_kit_tag_claim(uuid, text, uuid, timestamptz) to service_role;
