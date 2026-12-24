// The few calls the browser-test runner makes to this run's artifact store (#666): make a small
// artifact with a given name, and list the run's artifacts. It is the service actions/upload-artifact
// talks to (github.actions.results.api.v1.ArtifactService), with the job's own credentials
// (.github/actions/artifact-access). An artifact's name is taken once in a run attempt: a second
// "create" with the same name is refused with 409, which is what makes a claim a claim.
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';

/** The run and job ids the service wants, read from the token's `scp` claim ("Actions.Results:<run>:<job>"). */
export function backendIds(token) {
  try {
    const scp = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).scp ?? '';
    const [, run, job] = scp.split(' ').map(s => s.split(':')).find(p => p[0] === 'Actions.Results' && p.length === 3) ?? [];
    return run && job ? { run, job } : null;
  } catch { return null; }
}

/** A zip holding one stored file, so the artifact opens like any other when someone downloads it. */
export function oneFileZip(name, text) {
  const n = Buffer.from(name), data = Buffer.from(text), crc = crc32(data);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}

/**
 * `create(name, text)` answers 'made', 'taken' (the name exists already: someone else has it) or throws
 * (the service could not be asked: the caller decides what that means). `list()` answers
 * [{ name, job, id, createdAt }] for the whole run, earlier attempts included. Null when the job has
 * no credentials. `days`: how long a mark is kept; as long as the shards' results (the workflow's
 * retention-days), since a job run again reads the marks of the attempt before.
 */
export function artifactStore({ token = process.env.ACTIONS_RUNTIME_TOKEN, url = process.env.ACTIONS_RESULTS_URL, days = 7, timeout = 15000, fetch: f = fetch } = {}) {
  const ids = token && url ? backendIds(token) : null;
  if (!ids) return null;
  const who = { workflow_run_backend_id: ids.run, workflow_job_run_backend_id: ids.job };
  async function call(method, body) {
    const res = await f(new URL(`/twirp/github.actions.results.api.v1.ArtifactService/${method}`, url), { method: 'POST', signal: AbortSignal.timeout(timeout),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ...who, ...body }) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text: text.slice(0, 300) };
  }
  return {
    job: ids.job,
    async create(name, text) {
      const made = await call('CreateArtifact', { name, version: 4, expires_at: new Date(Date.now() + days * 86400000).toISOString() });
      if (made.status === 409) return 'taken';
      const to = made.json?.signed_upload_url ?? made.json?.signedUploadUrl;
      if (made.status !== 200 || !made.json?.ok || !to) throw Error(`CreateArtifact ${name}: ${made.status} ${made.text}`);
      const zip = oneFileZip('claim.json', text);
      const put = await f(to, { method: 'PUT', signal: AbortSignal.timeout(timeout), headers: { 'x-ms-blob-type': 'BlockBlob', 'content-type': 'application/zip' }, body: zip });
      if (!put.ok) throw Error(`upload of ${name}: ${put.status}`);
      const done = await call('FinalizeArtifact', { name, size: String(zip.length), hash: `sha256:${createHash('sha256').update(zip).digest('hex')}` });
      if (done.status !== 200 || !done.json?.ok) throw Error(`FinalizeArtifact ${name}: ${done.status} ${done.text}`);
      return 'made';
    },
    async list() {
      const got = await call('ListArtifacts', {});
      if (got.status !== 200 || !got.json) throw Error(`ListArtifacts: ${got.status} ${got.text}`);
      return (got.json.artifacts ?? []).map(a => ({ name: a.name, job: a.workflow_job_run_backend_id ?? a.workflowJobRunBackendId, id: Number(a.database_id ?? a.databaseId), createdAt: a.created_at ?? a.createdAt }));
    },
    async remove(name) {
      const got = await call('DeleteArtifact', { name });
      if (got.status !== 200) throw Error(`DeleteArtifact ${name}: ${got.status} ${got.text}`);
    },
    call,
  };
}
