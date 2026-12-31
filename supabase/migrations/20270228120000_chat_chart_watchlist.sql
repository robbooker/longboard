-- The live chart's watchlist, kept on the member's account beside their theme and text size so it
-- follows them to other devices: up to 50 symbols, in the order they were added. Null: never used.
-- Until this runs the list still works on each device; saving it to the account is refused and the
-- chart carries on.
begin;
set local lock_timeout = '5s';
alter table public.chat_activity_preferences
  add column if not exists chart_watchlist text[];
alter table public.chat_activity_preferences
  drop constraint if exists chat_activity_preferences_chart_watchlist_check;
alter table public.chat_activity_preferences
  add constraint chat_activity_preferences_chart_watchlist_check
  check (chart_watchlist is null or cardinality(chart_watchlist) <= 50);
commit;
