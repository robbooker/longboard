-- Rollback for 20270204120000_broker_key_secret_ownership.sql.
-- Roll the app back first: the newer app calls the app_broker_key_* functions dropped here.
-- Puts back the four original policies and the table-level write grants, and removes the trigger
-- and the owner-checked functions. No row or secret is touched.
begin;
set local lock_timeout = '5s';

drop trigger if exists user_broker_keys_secret_guard on public.user_broker_keys;
drop function if exists public.user_broker_keys_secret_guard();
drop function if exists public.app_broker_key_read_secret(uuid, uuid, text, text, text);
drop function if exists public.app_broker_key_update_secret(uuid, text, uuid, text, text);
drop function if exists public.app_broker_key_delete_secret(uuid, uuid, text, text);
drop function if exists public.broker_key_secret_owned(uuid, uuid, text, text, text);

grant insert, update, delete, truncate on table public.user_broker_keys to anon, authenticated;

drop policy if exists "broker_keys: read own" on public.user_broker_keys;
drop policy if exists "broker_keys: read own or admin" on public.user_broker_keys;
create policy "broker_keys: read own or admin" on public.user_broker_keys
  for select
  using (user_id = auth.uid() or public.is_admin(auth.uid()));

drop policy if exists "broker_keys: user inserts own" on public.user_broker_keys;
create policy "broker_keys: user inserts own" on public.user_broker_keys
  for insert
  with check (user_id = auth.uid());

drop policy if exists "broker_keys: user updates own" on public.user_broker_keys;
create policy "broker_keys: user updates own" on public.user_broker_keys
  for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "broker_keys: user deletes own" on public.user_broker_keys;
create policy "broker_keys: user deletes own" on public.user_broker_keys
  for delete
  using (user_id = auth.uid());

commit;
