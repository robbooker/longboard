// TEMPORARY (#666 probe): what the artifact service really does. Removed before the work is done.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { artifactStore } from './browser-artifacts.mjs';
const shard = Number(process.argv[2]), attempt = Number(process.env.GITHUB_RUN_ATTEMPT), out = process.argv[3];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (k, v) => console.log(`PROBE ${JSON.stringify({ shard, attempt, k, ...v })}`);
const cpu = readFileSync('/proc/cpuinfo', 'utf8');
const bench = () => { const t = process.hrtime.bigint(); let h = Buffer.alloc(64), x = 0; for (let i = 0; i < 150000; i++) h = createHash('sha256').update(h).digest(); for (let i = 0; i < 3e7; i++) x = (x * 31 + i) % 1000003; const a = []; for (let i = 0; i < 300000; i++) a.push({ i, s: 'k' + i }); a.sort((p, q) => (p.s < q.s ? -1 : 1)); return Number(process.hrtime.bigint() - t) / 1e6; };
log('cpu', { model: cpu.match(/model name\s*:\s*(.*)/)?.[1], n: (cpu.match(/^processor/gm) ?? []).length, mhz: cpu.match(/cpu MHz\s*:\s*(.*)/)?.[1], bench: [bench(), bench(), bench()].map(Math.round) });
const store = artifactStore();
if (!store) { log('nostore', {}); process.exit(2); }
const timed = async fn => { const t = Date.now(); try { return { r: await fn(), ms: Date.now() - t }; } catch (e) { return { err: String(e.message).slice(0, 200), ms: Date.now() - t }; } };
log('me', { job: store.job });
log('marker', await timed(() => store.create(`shard-a${attempt}-s${shard}`, JSON.stringify({ shard, attempt }))));
let l = await timed(() => store.list());
log('list0', { ms: l.ms, err: l.err, n: l.r?.length, sample: l.r?.slice(0, 2) });
if (attempt > 1) {
  const mine = l.r.filter(a => a.name.endsWith(`-s${shard}`) && a.name.startsWith('shard-'));
  log('myMarkers', { mine, sameJobId: mine.some(a => a.name.startsWith('shard-a1-') && a.job === store.job) });
  log('recreateOldName', await timed(() => store.create(`race-a1-r1`, 'again')));
  log('recreateOwnOldMarker', await timed(() => store.create(`shard-a1-s${shard}`, 'again')));
}
// Everyone goes for the same names at the same wall-clock moments.
const base = (Math.floor(Date.now() / 60000) + 1) * 60000 + 15000;
for (let r = 1; r <= 6; r++) {
  await sleep(Math.max(0, base + r * 4000 - Date.now()));
  // rounds 4-6: the raw call, and the winner waits before it uploads (is the name taken at Create?)
  if (r <= 3) log('race', { r, ...(await timed(() => store.create(`race-a${attempt}-r${r}`, JSON.stringify({ shard })))) });
  else {
    const c = await timed(() => store.call('CreateArtifact', { name: `race-a${attempt}-r${r}`, version: 4 }));
    log('rawrace', { r, ms: c.ms, status: c.r?.status, ok: c.r?.json?.ok, msg: c.r?.json?.msg ?? c.r?.json?.code ?? (c.r?.status === 200 ? '' : c.r?.text), err: c.err });
  }
}
await sleep(3000);
l = await timed(() => store.list());
log('list1', { ms: l.ms, n: l.r?.length, races: l.r?.filter(a => a.name.startsWith('race-')).map(a => `${a.name}@${a.job === store.job ? 'me' : a.job.slice(0, 6)}`) });
if (shard === 5) log('delete', await timed(() => store.remove(`shard-a${attempt}-s5`)));
if (shard === 6) log('deleteOther', await timed(() => store.remove(`shard-a${attempt}-s7`)));
// twenty claims one after the other: what a claim costs
const ts = []; for (let i = 0; i < 20; i++) { const c = await timed(() => store.create(`lat-a${attempt}-s${shard}-${i}`, '{}')); ts.push(c.err ? c.err : c.ms); }
log('latency', { ts });
l = await timed(() => store.list()); log('list2', { ms: l.ms, n: l.r?.length });
mkdirSync(out, { recursive: true }); writeFileSync(`${out}/results.json`, JSON.stringify({ shard, attempt }));
process.exit(attempt === 1 && shard <= 3 ? 1 : 0);
