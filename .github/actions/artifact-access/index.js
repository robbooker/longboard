// See action.yml. No packages: an output is a line in the file GITHUB_OUTPUT names.
const { appendFileSync } = require('node:fs');
const token = process.env.ACTIONS_RUNTIME_TOKEN ?? '', url = process.env.ACTIONS_RESULTS_URL ?? '';
if (token) console.log(`::add-mask::${token}`);
// Neither value has a line break (a JWT and a URL); one that did is left out, and the runner then works without.
const safe = v => (/[\r\n]/.test(v) ? '' : v);
appendFileSync(process.env.GITHUB_OUTPUT, `token=${safe(token)}\nurl=${safe(url)}\n`);
console.log(token && url ? 'artifact credentials passed on' : 'no artifact credentials in this job: the tests run on the fixed plan');
