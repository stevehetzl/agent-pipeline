// The queue keeps moving (#39): the steps of agent-queue.yml and revise.yml, run against stub commands.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const read = file => fs.readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8');

/** A step's `run: |` script, by the step's name. */
function step(yaml, name) {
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
if (what === 'run list') answer([]);
else if (what === 'pr list') answer(s.prs);
else if (what === 'issue list') answer(s.listed || Object.keys(s.issues).map(n => ({ number: +n })));
else if (what === 'issue view') answer({ state: 'OPEN', author: { login: 'o' }, labels: [{ name: 'agent' }], body: s.issues[a[2]], ...s.meta });
else if (a[0] === 'api' && a[1].endsWith('/comments')) answer(s.comments);
else if (a[0] === 'api' && a[1].includes('/issues/events')) answer([]);
else if (a[0] === 'api') answer([{ event: 'labeled', label: { name: 'agent' }, actor: { login: s.labelled_by || 'o' } }]);
else fs.appendFileSync(process.env.GH_LOG, a.join(' ') + '\\n');
`;

function run(script, state, env = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-'));
    const put = (f, text) => fs.writeFileSync(path.join(dir, f), text, { mode: 0o755 });
    put('gh', GH);
    put('sleep', '#!/bin/sh\n');
    put('date', '#!/bin/sh\necho 2026-01-01T00:00:00Z\n'); // `date -d` is GNU only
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

const queue = (issues, more = {}) =>
    run(step(read('agent-queue.yml'), 'Start the next issue if nothing is in flight'), { issues, ...more }, {
        PROJECTS_TOKEN: '', PROJECT_NUMBER: '0', IMPLEMENT: 'implement.yml', CI_WORKFLOW: 'CI',
        DEFAULT_BRANCH: 'main', EVENT: 'schedule', PR_ACTION: '', PR_MERGED: '', PR_BRANCH: ''
    });

test('an issue that needs a local session goes to the owner, and the next one starts', () => {
    const { log } = queue({ 5: 'Needs a local session: it only changes .github/workflows/.\n\nMore', 6: 'Do it' });
    assert.match(log, /^issue edit 5 -R o\/r --add-label you$/m);
    assert.match(log, /^issue comment 5 .*`\.github\/workflows\/`/m);
    assert.match(log, /^workflow run implement\.yml .*issue=6$/m);
    assert.doesNotMatch(log, /issue=5/);
});

test('an issue that only mentions a local session part way through a line still starts', () => {
    const { log } = queue({ 5: 'This never Needs a local session' });
    assert.match(log, /^workflow run implement\.yml .*issue=5$/m);
    assert.doesNotMatch(log, /--add-label you/);
});

const decide = comments =>
    run(step(read('revise.yml'), 'Decide whether to revise'), {
        comments,
        prs: [{ number: 9, headRefName: '4-x', headRefOid: 'abc', labels: [{ name: 'agent-pr' }, { name: 'review-changes' }], isCrossRepository: false }]
    }, {
        BRANCH: '4-x', REVIEWED_SHA: 'abc', TRIGGER: 'Review', TRIGGER_RUN: '1', CI_WORKFLOW: 'CI', INPUT_PR: '',
        MAX_ROUNDS: '2', MARKER: '<!-- revise-round -->', RUN_URL: 'https://run'
    });

test('Revise says when it marks a PR stuck, and only then', () => {
    const round = { body: 'round <!-- revise-round -->' };
    const last = decide([round, round]);
    assert.match(last.log, /^pr edit 9 -R o\/r --add-label agent-stuck$/m);
    assert.match(last.output, /^stuck=true$/m);
    const first = decide([round]);
    assert.doesNotMatch(first.output, /stuck/);
    assert.match(first.output, /^round=2$/m);
});

test('every step of Revise that marks a PR stuck leads to the queue', () => {
    const yaml = read('revise.yml');
    assert.equal(
        yaml.match(/--add-label agent-stuck\n/g).length,
        yaml.match(/--add-label agent-stuck\n +echo "stuck=true" >> "\$GITHUB_OUTPUT"\n/g).length
    );
    assert.match(yaml, /if: always\(\) && \(steps\.decide\.outputs\.stuck == 'true' \|\| steps\.follow_up\.outputs\.stuck == 'true'\)/);
    const { log } = run(step(yaml, 'Start the queue past a stuck PR'), {}, { QUEUE: 'agent-queue.yml' });
    assert.equal(log, 'workflow run agent-queue.yml -R o/r\n');
});

const found = (...labels) => ({
    labelled_by: 'github-actions[bot]',
    meta: { author: { login: 'app/claude' }, labels: ['agent', ...labels].map(name => ({ name })) }
});

test('a label the workflow added starts an agent-found bug or documentation issue, nothing else', () => {
    for (const type of ['bug', 'documentation']) {
        assert.match(queue({ 5: 'x' }, found('agent-found', type)).log, /issue=5$/m, type);
        assert.equal(queue({ 5: 'x' }, found('agent-found', type, 'security')).log, '', `${type}, security`);
    }
    assert.equal(queue({ 5: 'x' }, found('agent-found', 'enhancement')).log, '');
    assert.equal(queue({ 5: 'x' }, found('documentation')).log, '');
});

test('implement and revise queue agent-found bugs and documentation, not security or features', () => {
    const TIDY = 'Tidy the issues the agent opened';
    for (const file of ['implement.yml', 'revise.yml']) {
        const queued = (...labels) =>
            run(step(read(file), TIDY), {
                issues: { 5: 'x' },
                listed: [{ number: 5, author: { login: 'app/claude' }, createdAt: '2026-01-02', labels: labels.map(name => ({ name })) }]
            }, { SINCE: '2026-01-01', PROJECTS_TOKEN: '', PROJECT_NUMBER: '0', RUN_URL: 'https://run' }).log.includes('--add-label agent');
        assert.equal(queued('agent-found', 'bug'), true, file);
        assert.equal(queued('agent-found', 'documentation'), true, file);
        assert.equal(queued('agent-found', 'documentation', 'security'), false, file);
        assert.equal(queued('agent-found', 'enhancement'), false, file);
    }
});
