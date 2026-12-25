// The smallest run record for the few scheduled jobs whose failure nobody would otherwise see:
// one row per job in public.ops_cron_runs, overwritten on each real run. The watchdog
// (lib/opsWatchdog.ts) reads it. Recording never throws and never changes a job's answer.
import type { SupabaseClient } from "@supabase/supabase-js";

export type CronRun = { job: string; last_run_at: string; last_status: string; last_ok_at: string | null };

export async function recordCronRun(db: SupabaseClient | null, job: string, ok: boolean, now = new Date()): Promise<void> {
  if (!db) return;
  const stamp = now.toISOString();
  try {
    // A failed run leaves last_ok_at as it was.
    const row = ok ? { job, last_run_at: stamp, last_status: "ok", last_ok_at: stamp } : { job, last_run_at: stamp, last_status: "failed" };
    const { error } = await db.from("ops_cron_runs").upsert(row, { onConflict: "job" });
    if (error) console.error(`[cron-runs] ${job}: not recorded`);
  } catch {
    console.error(`[cron-runs] ${job}: not recorded`);
  }
}

/** A job's record, or null when there is none or it cannot be read. */
export async function readCronRun(db: SupabaseClient, job: string): Promise<CronRun | null> {
  try {
    const { data, error } = await db.from("ops_cron_runs").select("job,last_run_at,last_status,last_ok_at").eq("job", job).maybeSingle();
    return error ? null : ((data as CronRun | null) ?? null);
  } catch {
    return null;
  }
}
