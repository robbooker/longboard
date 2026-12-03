-- NEON-595: Daily per-account counts of which parts of the chat members open.
--
--  * public.chat_feature_usage_daily: one row per (US Central day, account_id, feature).
--    Holds only account_id, a fixed feature key (or room:<slug>, device:phone/desktop),
--    daily open count (capped at 10,000), first_at, and last_at. No URLs, text, user agents,
--    or IPs. No foreign key to chat_accounts or auth.users so account deletes are never blocked.
--  * Supporting date-range indexes on existing tables queried by /admin/usage:
--      - chat_message_reaction_choices (updated_at)
--      - longboard_chat_reactions (updated_at)
--      - chat_stage_broadcasts (started_at)
--      - longboard_chat_direct_messages (created_at)
--  * RLS enabled with no policies; service_role only (no grants to public, anon, authenticated).
--  * public.record_chat_feature_usage: security-invoker upsert used by POST /api/chat/usage.
--  * Read-only SQL aggregation functions (security invoker, service_role only) so /admin/usage
--    and the Desk Strip always count in Postgres with zero pre-aggregation row caps:
--      - chat_usage_feature_totals(p_from, p_to)
--      - chat_usage_summary(p_from, p_to, p_from_ts, p_to_ts)
--      - chat_usage_room_totals(p_from_ts, p_to_ts)
--      - chat_usage_webinar_totals(p_from_ts, p_to_ts)
--      - chat_usage_top_features(p_day, p_limit)
--      - chat_usage_day_members(p_day)
--
-- Rollback: supabase/rollbacks/20261215120000_chat_feature_usage.down.sql

set lock_timeout = '5s';

create table public.chat_feature_usage_daily (
  day date not null,
  account_id uuid not null,
  feature text not null
    constraint chat_feature_usage_daily_feature_check
    check (feature ~ '^(room:[a-z0-9-]{2,40}|device:(phone|desktop)|[a-z0-9-]{2,40})$'),
  opens integer not null default 1
    constraint chat_feature_usage_daily_opens_check
    check (opens between 1 and 10000),
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  primary key (day, account_id, feature)
);

create index chat_feature_usage_daily_day_feature_idx
  on public.chat_feature_usage_daily (day, feature);

-- Supporting date-range indexes for /admin/usage summary & webinar queries (none exist earlier).
create index if not exists chat_message_reaction_choices_updated_at_idx
  on public.chat_message_reaction_choices (updated_at);
create index if not exists longboard_chat_reactions_updated_at_idx
  on public.longboard_chat_reactions (updated_at);
create index if not exists chat_stage_broadcasts_started_at_idx
  on public.chat_stage_broadcasts (started_at);
create index if not exists longboard_chat_direct_messages_created_at_idx
  on public.longboard_chat_direct_messages (created_at);

alter table public.chat_feature_usage_daily enable row level security;
revoke all on table public.chat_feature_usage_daily from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.chat_feature_usage_daily to service_role;

-- Record up to 10 distinct feature opens for one account on a US Central day.
-- Security invoker only; called exclusively via service_role from POST /api/chat/usage.
-- Server-side 30-minute de-duplication: the first open of a US Central day inserts opens = 1;
-- subsequent hits for the same (day, account_id, feature) only increment opens and advance
-- last_at when at least 30 minutes have elapsed since the last COUNTED open (last_at).
-- Because the primary key includes the US Central day, a new Central day starts a new row.
create function public.record_chat_feature_usage(
  p_account_id uuid,
  p_features text[],
  p_day date default null
) returns integer
language sql security invoker set search_path = '' as $$
  with keys as (
    select distinct f
    from unnest(coalesce(p_features, '{}'::text[])) as t(f)
    where f is not null and f <> ''
    limit 10
  ),
  upserted as (
    insert into public.chat_feature_usage_daily (day, account_id, feature, opens, first_at, last_at)
    select
      coalesce(p_day, (now() at time zone 'America/Chicago')::date),
      p_account_id,
      k.f,
      1,
      now(),
      now()
    from keys k
    on conflict (day, account_id, feature)
    do update set
      opens = least(public.chat_feature_usage_daily.opens + 1, 10000),
      last_at = now()
    where public.chat_feature_usage_daily.last_at < now() - interval '30 minutes'
    returning 1
  )
  select count(*)::integer from upserted;
$$;

revoke all on function public.record_chat_feature_usage(uuid, text[], date) from public, anon, authenticated, service_role;
grant execute on function public.record_chat_feature_usage(uuid, text[], date) to service_role;

-- 1. Feature opens aggregated in Postgres over an inclusive US Central date window.
create function public.chat_usage_feature_totals(
  p_from date,
  p_to date
) returns table (
  feature text,
  members bigint,
  opens bigint
)
language sql stable security invoker set search_path = '' as $$
  select
    u.feature,
    count(distinct u.account_id)::bigint as members,
    coalesce(sum(u.opens), 0)::bigint as opens
  from public.chat_feature_usage_daily u
  where u.day >= p_from
    and u.day <= p_to
    and not exists (
      select 1 from public.chat_bot_accounts b where b.account_id = u.account_id
    )
  group by u.feature
  order by members desc, opens desc, u.feature asc
  limit 60;
$$;

revoke all on function public.chat_usage_feature_totals(date, date) from public, anon, authenticated, service_role;
grant execute on function public.chat_usage_feature_totals(date, date) to service_role;

-- 2. Single-row top summary counts for /admin/usage (counts only; never reads DM bodies).
create function public.chat_usage_summary(
  p_from date,
  p_to date,
  p_from_ts timestamptz,
  p_to_ts timestamptz
) returns table (
  members_with_profile bigint,
  members_who_posted bigint,
  members_who_opened bigint,
  dms_sent bigint,
  reactions_given bigint
)
language sql stable security invoker set search_path = '' as $$
  select
    (
      select count(*)::bigint
      from public.longboard_chat_members m
      where m.merged_into is null
        and not exists (
          select 1 from public.chat_bot_accounts b where b.account_id = m.user_id
        )
    ) as members_with_profile,
    (
      select count(distinct msg.member_id)::bigint
      from public.longboard_chat_messages msg
      left join public.longboard_chat_members cm on cm.id = msg.member_id
      left join public.chat_bot_accounts b on b.account_id = cm.user_id
      where msg.created_at >= p_from_ts
        and msg.created_at <= p_to_ts
        and not msg.removed
        and msg.deleted_at is null
        and msg.bot_slug is null
        and msg.agent_id is null
        and msg.member_id is not null
        and b.account_id is null
    ) as members_who_posted,
    (
      select count(distinct u.account_id)::bigint
      from public.chat_feature_usage_daily u
      where u.day >= p_from
        and u.day <= p_to
        and not exists (
          select 1 from public.chat_bot_accounts b where b.account_id = u.account_id
        )
    ) as members_who_opened,
    (
      select count(*)::bigint
      from public.longboard_chat_direct_messages d
      where d.created_at >= p_from_ts
        and d.created_at <= p_to_ts
        and d.deleted_at is null
    ) as dms_sent,
    (
      (
        select count(*)::bigint
        from public.chat_message_reaction_choices rc
        where rc.active
          and rc.updated_at >= p_from_ts
          and rc.updated_at <= p_to_ts
      )
      +
      (
        select count(*)::bigint
        from public.longboard_chat_reactions lr
        where lr.active
          and lr.updated_at >= p_from_ts
          and lr.updated_at <= p_to_ts
      )
    ) as reactions_given;
$$;

revoke all on function public.chat_usage_summary(date, date, timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.chat_usage_summary(date, date, timestamptz, timestamptz) to service_role;

-- 3. Per-room posting, message, and bot/agent alert counts over a timestamp range.
create function public.chat_usage_room_totals(
  p_from_ts timestamptz,
  p_to_ts timestamptz
) returns table (
  room_slug text,
  posters bigint,
  messages bigint,
  bot_messages bigint
)
language sql stable security invoker set search_path = '' as $$
  select
    msg.room_slug,
    count(distinct msg.member_id) filter (
      where msg.member_id is not null
        and msg.bot_slug is null
        and msg.agent_id is null
        and b.account_id is null
    )::bigint as posters,
    count(*) filter (
      where msg.bot_slug is null
        and msg.agent_id is null
        and b.account_id is null
    )::bigint as messages,
    count(*) filter (
      where msg.bot_slug is not null
        or msg.agent_id is not null
        or b.account_id is not null
    )::bigint as bot_messages
  from public.longboard_chat_messages msg
  left join public.longboard_chat_members cm on cm.id = msg.member_id
  left join public.chat_bot_accounts b on b.account_id = cm.user_id
  where msg.created_at >= p_from_ts
    and msg.created_at <= p_to_ts
    and not msg.removed
    and msg.deleted_at is null
  group by msg.room_slug
  order by messages desc, bot_messages desc, msg.room_slug asc;
$$;

revoke all on function public.chat_usage_room_totals(timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.chat_usage_room_totals(timestamptz, timestamptz) to service_role;

-- 4. Per-room webinar sessions, distinct non-admin viewers, and average minutes watched.
-- Averages strictly over non-admin attendee rows (empty webinars contribute NULL, never 0),
-- includes live ongoing viewing from active_joined_at capped at each broadcast's duration,
-- and returns NULL avg_minutes when there are no eligible viewers.
create function public.chat_usage_webinar_totals(
  p_from_ts timestamptz,
  p_to_ts timestamptz
) returns table (
  room_slug text,
  sessions bigint,
  viewers bigint,
  avg_minutes numeric
)
language sql stable security invoker set search_path = '' as $$
  select
    b.room_slug,
    count(distinct b.notice_id)::bigint as sessions,
    count(distinct a.account_id)::bigint as viewers,
    round(
      avg(
        case
          when a.account_id is null then null
          else least(
            greatest(a.total_seconds, 0)::numeric
              + case
                  when a.active_joined_at is not null then
                    greatest(
                      0,
                      extract(epoch from (least(now(), coalesce(b.ended_at, now())) - a.active_joined_at))
                    )::numeric
                  else 0
                end,
            greatest(
              0,
              extract(epoch from (least(now(), coalesce(b.ended_at, now())) - b.started_at))
            )::numeric
          )
        end
      ) / 60.0,
      1
    )::numeric as avg_minutes
  from public.chat_stage_broadcasts b
  left join public.chat_stage_attendees a
    on a.notice_id = b.notice_id
    and not a.is_admin
    and not exists (
      select 1 from public.chat_bot_accounts bot where bot.account_id = a.account_id
    )
  where b.started_at >= p_from_ts
    and b.started_at <= p_to_ts
  group by b.room_slug
  order by viewers desc, sessions desc, b.room_slug asc;
$$;

revoke all on function public.chat_usage_webinar_totals(timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.chat_usage_webinar_totals(timestamptz, timestamptz) to service_role;

-- 5. Top non-device features used on a single US Central day for the Desk Strip tile.
create function public.chat_usage_top_features(
  p_day date,
  p_limit integer default 5
) returns table (
  feature text,
  members bigint,
  opens bigint
)
language sql stable security invoker set search_path = '' as $$
  select
    u.feature,
    count(distinct u.account_id)::bigint as members,
    coalesce(sum(u.opens), 0)::bigint as opens
  from public.chat_feature_usage_daily u
  where u.day = p_day
    and u.feature not in ('device:phone', 'device:desktop')
    and not exists (
      select 1 from public.chat_bot_accounts b where b.account_id = u.account_id
    )
  group by u.feature
  order by members desc, opens desc, u.feature asc
  limit greatest(1, least(coalesce(p_limit, 5), 50));
$$;

revoke all on function public.chat_usage_top_features(date, integer) from public, anon, authenticated, service_role;
grant execute on function public.chat_usage_top_features(date, integer) to service_role;

-- 6. Total distinct non-bot members active on a single US Central day (including device-only rows).
create function public.chat_usage_day_members(
  p_day date
) returns table (
  members bigint
)
language sql stable security invoker set search_path = '' as $$
  select count(distinct u.account_id)::bigint as members
  from public.chat_feature_usage_daily u
  where u.day = p_day
    and not exists (
      select 1 from public.chat_bot_accounts b where b.account_id = u.account_id
    );
$$;

revoke all on function public.chat_usage_day_members(date) from public, anon, authenticated, service_role;
grant execute on function public.chat_usage_day_members(date) to service_role;
