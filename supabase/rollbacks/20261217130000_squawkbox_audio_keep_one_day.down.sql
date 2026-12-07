-- Undo 20261217130000_squawkbox_audio_keep_one_day: back to seven days, nightly at 09:30 UTC.
-- Clips already pruned are not restored (the relay re-uploads any it needs).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $q$select cron.unschedule(jobid) from cron.job where jobname = 'squawkbox-audio-prune'$q$;
    execute $q$select cron.schedule('squawkbox-audio-prune', '30 9 * * *', 'select public.squawkbox_audio_prune()')$q$;
  end if;
end;
$$;
