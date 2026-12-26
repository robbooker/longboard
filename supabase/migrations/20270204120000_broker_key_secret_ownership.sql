-- Broker keys: a row may only point at a secret that was made for that row's owner.
--
-- public.user_broker_keys holds one row per saved broker value. Each row points at an encrypted
-- secret by id (vault_secret_id). Nothing tied that id to the row's owner, signed-in members could
-- write their own rows directly, and an admin could list every row.
--
-- What this changes:
--  1. public.broker_key_secret_owned(): the one ownership rule.
--     - A person's row (user_id set) owns a secret only when the secret's name is exactly
--       '<user_id>_<broker>_<key_label>'. That is the name the app has always given a person's
--       secret when it creates one (lib/brokerKeys.ts), and secret names are unique.
--     - A strategy's row (strategy_id set, user_id null) may use any secret that is not a person's:
--       the name must not have the '<account id>_<broker>_' form. Strategy secrets are created by
--       hand and carry whatever name they were given, so no fixed name is required of them.
--  2. A trigger on user_broker_keys (insert, or an update that changes the owner, broker, label or
--     secret): the secret must exist, must pass the rule above, and must not already be used by
--     another row. An update that leaves those columns alone (the app's "updated_at" touch) is not
--     checked, so rows that exist today are never re-judged by this trigger.
--  3. Owner-checked versions of read, overwrite and delete for the server:
--     app_broker_key_read_secret, app_broker_key_update_secret, app_broker_key_delete_secret.
--     Each one works only when a row with that owner, broker and label points at the secret AND the
--     rule above passes. Server only (service role), like the app_vault_* functions.
--  4. Signed-in members no longer write rows directly, and an admin no longer reads other people's
--     rows: the insert, update and delete policies go, the read policy becomes "own rows only", and
--     the table-level write grants are removed. The app saves, reads and removes keys through the
--     server (service role), which these do not affect.
--
-- Existing rows: nothing is rewritten, deleted or validated here, so this migration cannot fail on
-- the rows that exist and cannot remove one. The app's use of an existing row is judged by the rule
-- in (1) once the matching deploy is live; run the read-only check in the pull request first.
--
-- Order: apply this BEFORE the deploy that uses the new functions. It is safe on its own with the
-- current app (which keeps using the app_vault_* functions). Safe to run twice.
--
-- Rollback: supabase/rollbacks/20270204120000_broker_key_secret_ownership.down.sql
begin;
set local lock_timeout = '5s';

create or replace function public.broker_key_secret_owned(p_secret uuid, p_user uuid, p_strategy text, p_broker text, p_label text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  if p_secret is null or p_broker is null or p_label is null then return false; end if;
  -- Exactly one owner: a person or a strategy.
  if (p_user is null) = (p_strategy is null) then return false; end if;
  select s.name into v_name from vault.secrets s where s.id = p_secret;
  if not found then return false; end if;
  if p_user is not null then
    return v_name is not null and v_name = p_user::text || '_' || p_broker || '_' || p_label;
  end if;
  return v_name is null
    or v_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_(alpaca|tradezero)_';
end;
$$;

create or replace function public.user_broker_keys_secret_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and new.vault_secret_id = old.vault_secret_id
     and new.user_id is not distinct from old.user_id
     and new.strategy_id is not distinct from old.strategy_id
     and new.broker = old.broker
     and new.key_label = old.key_label
  then
    return new;
  end if;
  if not public.broker_key_secret_owned(new.vault_secret_id, new.user_id, new.strategy_id, new.broker, new.key_label) then
    raise exception 'broker_key_secret_not_owned'
      using hint = 'A broker key row can only point at a secret created for the same owner.';
  end if;
  if exists (select 1 from public.user_broker_keys k where k.vault_secret_id = new.vault_secret_id and k.id <> new.id) then
    raise exception 'broker_key_secret_in_use'
      using hint = 'Another broker key row already points at this secret.';
  end if;
  return new;
end;
$$;

drop trigger if exists user_broker_keys_secret_guard on public.user_broker_keys;
create trigger user_broker_keys_secret_guard
  before insert or update on public.user_broker_keys
  for each row
  execute function public.user_broker_keys_secret_guard();

-- Read one secret for its owner. Null when the secret is gone (as app_vault_read_secret answers);
-- refused when no row of that owner points at it or the ownership rule fails.
create or replace function public.app_broker_key_read_secret(p_id uuid, p_user uuid, p_strategy text, p_broker text, p_label text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret text;
begin
  if not exists (
    select 1 from public.user_broker_keys k
     where k.vault_secret_id = p_id
       and k.user_id is not distinct from p_user
       and k.strategy_id is not distinct from p_strategy
       and k.broker = p_broker and k.key_label = p_label
  ) then
    raise exception 'broker_key_secret_not_owned';
  end if;
  if not exists (select 1 from vault.secrets s where s.id = p_id) then return null; end if;
  if not public.broker_key_secret_owned(p_id, p_user, p_strategy, p_broker, p_label) then
    raise exception 'broker_key_secret_not_owned';
  end if;
  select d.decrypted_secret into v_secret from vault.decrypted_secrets d where d.id = p_id;
  return v_secret;
end;
$$;

-- Overwrite a person's secret. Refused unless that person's row points at it and they own it.
create or replace function public.app_broker_key_update_secret(p_id uuid, p_value text, p_user uuid, p_broker text, p_label text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user is null
     or not exists (
       select 1 from public.user_broker_keys k
        where k.vault_secret_id = p_id and k.user_id = p_user and k.broker = p_broker and k.key_label = p_label
     )
     or not public.broker_key_secret_owned(p_id, p_user, null, p_broker, p_label)
  then
    raise exception 'broker_key_secret_not_owned';
  end if;
  perform vault.update_secret(p_id, p_value);
end;
$$;

-- Delete a person's secret. True when it is gone afterwards (deleted now, or already missing).
-- False, and nothing is deleted, when the secret is not that person's: the caller may still remove
-- its own row, which then points at nothing of theirs.
create or replace function public.app_broker_key_delete_secret(p_id uuid, p_user uuid, p_broker text, p_label text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user is null
     or not exists (
       select 1 from public.user_broker_keys k
        where k.vault_secret_id = p_id and k.user_id = p_user and k.broker = p_broker and k.key_label = p_label
     )
  then
    return false;
  end if;
  if not exists (select 1 from vault.secrets s where s.id = p_id) then return true; end if;
  if not public.broker_key_secret_owned(p_id, p_user, null, p_broker, p_label) then return false; end if;
  delete from vault.secrets s where s.id = p_id;
  return true;
end;
$$;

revoke all on function public.broker_key_secret_owned(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.user_broker_keys_secret_guard() from public, anon, authenticated;
revoke all on function public.app_broker_key_read_secret(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.app_broker_key_update_secret(uuid, text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.app_broker_key_delete_secret(uuid, uuid, text, text) from public, anon, authenticated;

grant execute on function public.broker_key_secret_owned(uuid, uuid, text, text, text) to service_role;
grant execute on function public.app_broker_key_read_secret(uuid, uuid, text, text, text) to service_role;
grant execute on function public.app_broker_key_update_secret(uuid, text, uuid, text, text) to service_role;
grant execute on function public.app_broker_key_delete_secret(uuid, uuid, text, text) to service_role;

-- Members: read your own rows, write nothing directly. Admins: no reading other people's rows.
drop policy if exists "broker_keys: read own or admin" on public.user_broker_keys;
drop policy if exists "broker_keys: read own" on public.user_broker_keys;
create policy "broker_keys: read own" on public.user_broker_keys
  for select
  using (user_id = auth.uid());

drop policy if exists "broker_keys: user inserts own" on public.user_broker_keys;
drop policy if exists "broker_keys: user updates own" on public.user_broker_keys;
drop policy if exists "broker_keys: user deletes own" on public.user_broker_keys;

revoke insert, update, delete, truncate on table public.user_broker_keys from anon, authenticated;

commit;
