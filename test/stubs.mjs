// Runs a workflow's own steps against stub commands, for the tests.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const read = file => fs.readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8');

/** A step's `run: |` script, by the step's name. */
export function step(yaml, name) {
    const lines = yaml.split('\n');
    const at = lines.indexOf(`      - name: ${name}`);
    assert.ok(at >= 0, `no step ${name}`);
    const run = lines.indexOf('        run: |', at);
    const out = [];
    for (const l of lines.slice(run + 1)) {
        if (l.trim() && !l.startsWith('          ')) break;
        out.push(l.slice(10));
    }
    return out.join('\n');
}

// Answers from GH_STATE and logs every call that changes something; --jq runs through the real jq
const GH = `#!/usr/bin/env node
const fs = require('fs'), { spawnSync } = require('child_process');
const a = process.argv.slice(2), s = JSON.parse(fs.readFileSync(process.env.GH_STATE, 'utf8'));
const answer = v => {
  const i = a.indexOf('--jq');
  if (i < 0) return console.log(JSON.stringify(v));
  const r = spawnSync('jq', ['-r', a[i + 1]], { input: JSON.stringify(v), encoding: 'utf8' });
  process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exitCode = r.status;
};
const what = a.slice(0, 2).join(' ');
// runs holds the runs of each workflow; null is a workflow the repo doesn't have, a string is gh's error
if (what === 'run list') {
  const runs = (s.runs || {})[a[a.indexOf('-w') + 1]];
  if (runs === null || typeof runs === 'string') {
    console.error(runs || 'HTTP 404: workflow not found on the default branch'); process.exitCode = 1;
  } else answer(runs || []);
}
else if (what === 'pr list') answer(s.prs);
else if (what === 'issue list') answer(s.listed || Object.keys(s.issues).map(n => ({ number: +n })));
else if (what === 'issue view') answer({ state: 'OPEN', author: { login: 'o' }, labels: [{ name: 'agent' }], body: s.issues[a[2]], ...s.meta });
else if (a[0] === 'api' && a[1].endsWith('/comments')) answer(s.comments);
else if (a[0] === 'api' && a[1].includes('/issues/events')) answer([]);
else if (a[0] === 'api' && a.some(x => x.endsWith('/files'))) answer(s.files.map(filename => ({ filename })));
else if (a[0] === 'api') answer([
  { event: 'labeled', label: { name: 'agent' }, actor: { login: s.labelled_by || 'o' } },
  { event: 'labeled', label: { name: 'workflows' }, actor: { login: s.workflows_by || 'o' } }
]);
else fs.appendFileSync(process.env.GH_LOG, a.join(' ') + '\\n');
`;

export function run(script, state, env = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-'));
    const put = (f, text) => fs.writeFileSync(path.join(dir, f), text, { mode: 0o755 });
    put('gh', GH);
    put('sleep', '#!/bin/sh\n');
    // `date -d` is GNU only. With +%s it gives real seconds, of -d's time if there is one
    put('date', `#!/usr/bin/env node
const a = process.argv.slice(2), d = a.indexOf('-d');
console.log(a.includes('+%s') ? Math.floor((d < 0 ? Date.now() : Date.parse(a[d + 1])) / 1000) : '2026-01-01T00:00:00Z');
`);
    put('state.json', JSON.stringify({ prs: [], issues: {}, comments: [], ...state }));
    put('log', '');
    put('output', '');
    const r = spawnSync('bash', ['-e', '-c', script], {
        encoding: 'utf8',
        env: {
            ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_STATE: `${dir}/state.json`,
            GH_LOG: `${dir}/log`, GITHUB_OUTPUT: `${dir}/output`, GITHUB_REPOSITORY: 'o/r', R: 'o/r', OWNER: 'o', ...env
        }
    });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const text = f => fs.readFileSync(path.join(dir, f), 'utf8');
    return { log: text('log'), output: text('output'), stdout: r.stdout };
}

export const queue = (issues, more = {}, env = {}) =>
    run(step(read('agent-queue.yml'), 'Start the next issue if nothing is in flight'), { issues, ...more }, {
        PROJECTS_TOKEN: '', PROJECT_NUMBER: '0', IMPLEMENT: 'implement.yml', CI_WORKFLOW: 'CI', REPAIR: 'repair.yml', REVISE: 'revise.yml',
        DEFAULT_BRANCH: 'main', EVENT: 'schedule', PR_ACTION: '', PR_MERGED: '', PR_BRANCH: '', ENDED_RUN: '', ...env
    });
