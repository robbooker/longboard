-- Boardroom: a member's own session writes only what the Boardroom page lets a member write.
--
-- Three Boardroom tables are written with the member's own session, and their policies let a
-- direct write set more than the page does:
--  - boardroom_feature_requests, insert: the policy checks who submits and the cohort, not the
--    vote count, so a new request could arrive with any number of votes already on it.
--  - boardroom_feature_request_votes, insert: the policy checks only that the vote is the
--    caller's own, so a session outside a cohort could vote on that cohort's requests.
--  - boardroom_tasks, update: the creator or the assignee may update a task, and nothing keeps
--    its creator, so the assignee could put their own name on it (and then delete it). A move to
--    a cohort the member is not in is already refused, because the row must stay readable to
--    them; a member in two cohorts could still move one.
--
-- What this changes:
--  1. "members insert feature requests for own cohort": the same check, plus upvote_count = 0.
--     The count is only ever set by the server, from the votes.
--  2. "users insert own votes": the same check, plus the request must belong to a cohort the voter
--     is in. A new helper, public.boardroom_request_in_my_cohort(uuid), answers that (it reads the
--     request's cohort and the caller's own tags; it says nothing else about the request).
--  3. A new trigger on boardroom_tasks, boardroom_tasks_pin_fields: an update from a signed-in
--     session that changes cohort or created_by is refused ('a task keeps its cohort and its
--     creator'). Title, status, assignee, category, description and due date stay editable by the
--     creator or the assignee, as before.
--
-- What stays the same: submitting a request, voting and un-voting, adding, editing and deleting
-- tasks from the Boardroom page; every read; and the server (service role) and SQL run by hand,
-- which carry no member sign-in and are not checked. No data is changed.
-- Independent of the deploy: either order. Safe to run twice.
--
-- Rollback: supabase/rollbacks/20270205120100_boardroom_member_writes.down.sql
begin;
set local lock_timeout = '5s';

-- 1. A new request starts with no votes.
drop policy if exists "members insert feature requests for own cohort" on public.boardroom_feature_requests;
create policy "members insert feature requests for own cohort"
  on public.boardroom_feature_requests for insert
  to authenticated
  with check (
    submitted_by = auth.uid()
    and upvote_count = 0
    and exists (
      select 1 from public.user_tags
      where user_tags.user_id = auth.uid()
        and user_tags.tag = 'boardroom-' || cohort
    )
  );

-- 2. A vote counts only on a request in the voter's own cohort.
create or replace function public.boardroom_request_in_my_cohort(p_request uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.boardroom_feature_requests r
    join public.user_tags t on t.tag = 'boardroom-' || r.cohort
    where r.id = p_request
      and t.user_id = auth.uid()
  );
$$;

revoke all on function public.boardroom_request_in_my_cohort(uuid) from public, anon;
grant execute on function public.boardroom_request_in_my_cohort(uuid) to authenticated, service_role;

drop policy if exists "users insert own votes" on public.boardroom_feature_request_votes;
create policy "users insert own votes"
  on public.boardroom_feature_request_votes for insert
  to authenticated
  with check (
    user_id = auth.uid()
    and public.boardroom_request_in_my_cohort(request_id)
  );

-- 3. A task keeps its cohort and its creator.
create or replace function public.boardroom_tasks_pin_fields()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- The server and SQL run by hand carry no member sign-in.
  if auth.uid() is null then return new; end if;
  if new.cohort is distinct from old.cohort or new.created_by is distinct from old.created_by then
    raise exception 'a task keeps its cohort and its creator';
  end if;
  return new;
end;
$$;

revoke all on function public.boardroom_tasks_pin_fields() from public, anon, authenticated;

drop trigger if exists boardroom_tasks_pin_fields on public.boardroom_tasks;
create trigger boardroom_tasks_pin_fields
  before update on public.boardroom_tasks
  for each row
  execute function public.boardroom_tasks_pin_fields();

commit;
