begin;
set local lock_timeout='5s';
drop function public.change_rockwell_journal(text,jsonb);
drop table public.rockwell_journal_log, public.rockwell_journal_meetings, public.rockwell_journal_trades;
commit;
