// Runs the whole bin/new-project.mjs against a stub `gh`, whose repo is a bare one on disk.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../bin/new-project.mjs', import.meta.url));

export function folder(t, files = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bootstrap-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const [p, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
        fs.writeFileSync(path.join(dir, p), text);
    }
    return dir;
}

// Logs every call with what it got on stdin, as one JSON line. TOPICS, ISSUE, APP_REPOS,
// SETUP_PRS (the open PRs from the setup branch) and REFUSE (part of a call that fails, with the
// status REFUSED) set what GitHub answers; SETUP_BRANCH seeds an earlier run's branch. The repo's
// settings (all, or the one named in SETTING) read as off the first SETTINGS_OFF times, and the repo as private with PRIVATE;
// the read numbered FAIL_READ fails.
const GH = `#!/usr/bin/env node
const { execFileSync } = require('child_process');
const fs = require('fs');
const a = process.argv.slice(2), what = a.slice(0, 2).join(' '), call = a.join(' ');
const { BARE, HAS_COMMITS, GH_LOG, NO_REPO, TOPICS, ISSUE, APP_REPOS, SETUP_PRS, REFUSE, REFUSED, SETTINGS_OFF, SETTING, PRIVATE, FAIL_READ } = process.env;
const out = v => console.log(typeof v === 'string' ? v : JSON.stringify(v));
const stdin = a.includes('-') ? fs.readFileSync(0, 'utf8') : '';
fs.appendFileSync(GH_LOG, JSON.stringify({ call, stdin }) + '\\n');
if (REFUSE && call.includes(REFUSE)) { console.error('gh: HTTP ' + (REFUSED || 403)); process.exit(1); }
if (what === 'repo view') {
  if (NO_REPO) process.exit(1);
  out({ name: 'app', visibility: 'PUBLIC', defaultBranchRef: { name: HAS_COMMITS ? 'main' : '' } });
}
else if (what === 'repo clone') execFileSync('git', ['clone', '-q', BARE, a[3]]);
else if (what === 'project list') out({ projects: [{ title: 'app', number: 7 }] });
else if (what === 'pr list') out(JSON.parse(SETUP_PRS || '[]'));
else if (what === 'pr create') out('https://example.test/pr/1');
else if (what === 'issue create') out('https://example.test/issues/1');
else if (what === 'label list' || what === 'secret list') out([]);
else if (a[0] !== 'api') {}
else if (call.includes('/contents/')) process.exit(1);
else if (call.includes('/git/ref/')) {
  try { out(execFileSync('git', ['-C', BARE, 'rev-parse', '--verify', '-q', 'refs/' + a[1].split('/git/ref/')[1]], { encoding: 'utf8' }).trim()); }
  catch { process.exit(1); }
}
else if (call.includes('user/installations/')) { if (!call.includes('PUT') && APP_REPOS) out(APP_REPOS); }
else if (call.endsWith('/topics')) out({ names: JSON.parse(TOPICS || '[]') });
else if (call.startsWith('api user --jq')) out('o');
else if (call.includes('/issues?')) {
  const issues = ISSUE ? JSON.parse(ISSUE) : [];
  const r = require('child_process').spawnSync('jq', ['-r', a[a.indexOf('--jq') + 1]], { input: JSON.stringify(issues), encoding: 'utf8' });
  process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exitCode = r.status;
}
else if (a[1].endsWith('/rulesets')) out([]);
else if (call.endsWith('--jq .id')) out('42');
else if (!call.includes('-X')) {
  const reads = fs.readFileSync(GH_LOG, 'utf8').split('\\n').filter(l => l.includes('"call":"api repos/o/app"')).length;
  if (reads === +FAIL_READ) { console.error('gh: HTTP 502'); process.exit(1); }
  const on = k => reads > +(SETTINGS_OFF || 0) || !!SETTING && SETTING !== k;
  out({ private: !!PRIVATE, allow_auto_merge: on('allow_auto_merge'), delete_branch_on_merge: on('delete_branch_on_merge'), allow_merge_commit: true });
}
`;

export function bootstrap(t, args = [], more = {}) {
    const dir = folder(t, { log: '' });
    fs.writeFileSync(path.join(dir, 'gh'), GH, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'sleep'), '#!/bin/sh\necho "{\\"call\\":\\"sleep $1\\"}" >> "$GH_LOG"\n', { mode: 0o755 });
    const bare = path.join(dir, 'bare.git');
    const env = {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, BARE: bare, GH_LOG: path.join(dir, 'log'),
        GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test',
        GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test', ...more
    };
    const git = (...a) => execFileSync('git', a, { encoding: 'utf8', env }).trim();
    git('init', '-q', '--bare', '-b', 'main', bare);
    if (more.HAS_COMMITS) {
        const seed = path.join(dir, 'seed');
        git('clone', '-q', bare, seed);
        git('-C', seed, 'switch', '-q', '-c', 'main');
        git('-C', seed, 'commit', '-q', '--allow-empty', '-m', 'first');
        git('-C', seed, 'push', '-q', 'origin', 'main');
        if (more.SETUP_BRANCH) {
            git('-C', seed, 'switch', '-q', '-c', 'agent-pipeline-setup');
            git('-C', seed, 'commit', '-q', '--allow-empty', '-m', 'an earlier run');
            git('-C', seed, 'push', '-q', 'origin', 'agent-pipeline-setup');
        }
    }
    const file = path.join(dir, 'summary.json');
    const r = spawnSync(
        'node',
        [SCRIPT, 'app', '--owner', 'o', '--evals', 'none', '--summary', file, ...args],
        { encoding: 'utf8', env }
    );
    const log = () => fs.readFileSync(env.GH_LOG, 'utf8');
    return {
        ...r,
        git: (...a) => git('-C', bare, ...a),
        log,
        calls: () => log().trim().split('\n').filter(Boolean).map(l => JSON.parse(l)),
        summary: () => JSON.parse(fs.readFileSync(file, 'utf8'))
    };
}

/** The calls that change something on GitHub. */
export const writes = r =>
    r.calls().filter(c => /create|clone|item-add| set |-X |project link/.test(c.call));
