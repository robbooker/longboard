// Rob Booker TV: email a new episode to the confirmed subscribers. Run by hand only; there is no cron.
//
//   npm run tv:send-new-episode -- <episode-slug>                 same as --dry
//   npm run tv:send-new-episode -- <episode-slug> --dry           how many would get it, and an HTML
//                                                                 preview (--preview <file>, default
//                                                                 tv-new-episode-<slug>.html in the
//                                                                 temp folder); sends nothing
//   TV_SEND_CONFIRM=<episode-slug> npm run tv:send-new-episode -- <episode-slug> --send
//                                                                 sends it (TV_SEND_CONFIRM must name
//                                                                 the same episode, or nothing goes)
//
// Each subscriber gets each episode at most once: every send is recorded in tv_subscriber_sends
// before it goes, so running --send again only reaches people who have not had it (and retries the
// ones whose send failed). Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (from
// .env.local when present), and RESEND_API_KEY and MEMBERS_FROM_EMAIL for --send. Links point at
// tv.robbooker.com (or TV_SITE_URL; the chat's /tv when TV_AUDIENCE=members). Never prints addresses.
// Each email carries a Resend Idempotency-Key (tv-<subscriber id>-<slug>). Both --dry and the end of
// a --send say how many sends for the episode are stuck in 'sending' (a run that stopped between
// claiming and finishing), with the SQL that marks them 'failed' so the next --send retries them:
// check in Resend's log that those emails really did not go before running it.
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { resendMailer } from "@/lib/members/welcome";
import { tvEpisodeBySlug } from "@/lib/tv/episodes";
import { buildTvNewEpisodeEmail, sendTvNewEpisode, supabaseTvEpisodeSendStore, tvStuckSendsResetSql, TV_STUCK_SEND_MS, type TvEpisodeSendStore } from "@/lib/tv/newEpisodeEmail";
import { tvMailSite, tvUnsubscribeSecret, tvUnsubscribeToken } from "@/lib/tv/subscribe";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function reportStuck(store: TvEpisodeSendStore, slug: string) {
  const stuck = await store.stuckSends(slug, TV_STUCK_SEND_MS);
  console.log(`stuck in 'sending' over 15 minutes: ${stuck}`);
  if (stuck > 0) {
    console.log("after checking in Resend's log that they did not go, mark them failed (the next --send retries them):");
    console.log(`  ${tvStuckSendsResetSql(slug)}`);
  }
}

async function main() {
  const slug = process.argv.slice(2).find((value, i, all) => !value.startsWith("--") && all[i - 1] !== "--preview");
  const episode = slug ? tvEpisodeBySlug(slug) : null;
  if (!slug || !episode) {
    console.error(`usage: send-new-episode <episode-slug> [--dry] [--send] [--preview <file>]${slug ? ` (no episode "${slug}")` : ""}`);
    process.exit(2);
  }
  const send = process.argv.includes("--send");
  if (send && process.argv.includes("--dry")) {
    console.error("send-new-episode: choose --dry or --send, not both");
    process.exit(2);
  }
  if (send && process.env.TV_SEND_CONFIRM !== episode.slug) {
    console.error(`send-new-episode: --send needs TV_SEND_CONFIRM=${episode.slug} (nothing sent)`);
    process.exit(2);
  }

  const site = tvMailSite();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const secret = tvUnsubscribeSecret();
  const db = url && serviceKey ? createClient(url, serviceKey, { auth: { persistSession: false } }) : null;
  console.log(`Rob Booker TV new-episode email: Episode ${episode.number}, ${episode.title}`);
  console.log(`links: ${site.origin}`);

  if (!send) {
    // The preview uses a made-up unsubscribe token (its link works for nobody).
    const sample = buildTvNewEpisodeEmail(episode, site, tvUnsubscribeToken("00000000-0000-4000-8000-000000000000", "preview-only") ?? "");
    const file = arg("preview") ?? join(tmpdir(), `tv-new-episode-${episode.slug}.html`);
    await writeFile(file, sample.html, "utf8");
    console.log(`subject: ${sample.subject}`);
    console.log(`preview: ${file}`);
    if (!db) {
      console.log("would send to: unknown (no database settings)");
      return;
    }
    const store = supabaseTvEpisodeSendStore(db);
    const recipients = await store.recipients(episode.slug);
    console.log(`would send to: ${recipients.length} confirmed subscriber(s) who have not had this episode`);
    await reportStuck(store, episode.slug);
    console.log(`dry run: nothing sent. To send: TV_SEND_CONFIRM=${episode.slug} ... ${episode.slug} --send`);
    return;
  }

  if (!db || !secret) {
    console.error("send-new-episode: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed");
    process.exit(2);
  }
  if (!process.env.RESEND_API_KEY || !process.env.MEMBERS_FROM_EMAIL) {
    console.error("send-new-episode: RESEND_API_KEY and MEMBERS_FROM_EMAIL are needed to send");
    process.exit(2);
  }
  const store = supabaseTvEpisodeSendStore(db);
  const summary = await sendTvNewEpisode(episode, {
    store,
    mailer: resendMailer,
    site,
    secret,
    delayMs: 600,
    log: (line) => console.log(line),
  });
  console.log(`done: ${summary.sent} sent, ${summary.failed} failed, ${summary.skipped} already had it (of ${summary.recipients})`);
  await reportStuck(store, episode.slug);
  if (summary.failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`send-new-episode: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
