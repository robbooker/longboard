-- Essays: a scheduled essay is readable by admins only until its publish time.
--
-- public.essays is the search index behind /learn (the essay files themselves stay the source of
-- truth). Its one read policy, "authenticated read", lets every signed-in session read every row,
-- scheduled essays included, in full. The app's own routes (app/api/essays, app/api/essays/search)
-- already leave scheduled essays out for members, but they do it in the route, and a read made
-- straight against the table or through search_essays() with a member's own session skips that.
--
-- What this changes: the same policy, same name, now also asks that the essay is out (publish_at
-- is empty or in the past) or that the reader is an admin (public.is_admin, the existing helper).
-- search_essays() runs with the caller's own rights, so it follows the policy without a change:
-- a member who asks it for scheduled essays gets the published ones only.
--
-- What stays the same: published essays for every signed-in session; everything for admins; no
-- access for signed-out sessions; the server (service role), which the app's routes and the sync
-- script use, is not subject to row policies. No data is changed.
-- Independent of the deploy: either order. Safe to run twice.
--
-- Rollback: supabase/rollbacks/20270205120000_essays_scheduled_admin_only.down.sql
begin;
set local lock_timeout = '5s';

drop policy if exists "authenticated read" on public.essays;
create policy "authenticated read" on public.essays
  for select
  using (
    auth.role() = 'authenticated'
    and (
      publish_at is null
      or publish_at <= now()
      or public.is_admin((select auth.uid()))
    )
  );

commit;
