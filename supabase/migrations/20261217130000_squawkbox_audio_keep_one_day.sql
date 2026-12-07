-- #606: keep one day of squawkbox TTS clips instead of seven, pruned every 6 hours.
-- The table held ~1,500 clips (763 MB) at seven days. The clips are a cache: the relay
-- re-uploads any clip it needs again before it points the playout at it
-- (docs/squawkbox-audio-retention.md), and anything named in the live feed/playout state is
-- never pruned. sounds/... (bells, cues, shows) and the health probe are never pruned.
-- Batches of 200 rows per transaction keep each night's delete small.
-- Rollback: supabase/rollbacks/20261217130000_squawkbox_audio_keep_one_day.down.sql.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $q$select cron.unschedule(jobid) from cron.job where jobname = 'squawkbox-audio-prune'$q$;
    execute $q$select cron.schedule('squawkbox-audio-prune', '30 3,9,15,21 * * *', $c$select public.squawkbox_audio_prune(interval '1 day', 200)$c$)$q$;
  end if;
end;
$$;
