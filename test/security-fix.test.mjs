// security-fix.yml's own shell steps, run against a stub `gh` (#35): every alert a run picks ends
// with an outcome, so a later run doesn't look at it again.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const FILE = new URL('../.github/workflows/security-fix.yml', import.meta.url);
const YAML = fs.readFileSync(FILE, 'utf8');

/** A step's `run: |` script, by the step's name. */
function step(name) {
    const lines = YAML.split('\n');
    const at = lines.indexOf(`      - name: ${name}`);
    assert.ok(at >= 0, `no step ${name}`);
    const run = lines.indexOf('        run: |', at);
    const next = lines.findIndex((l, i) => i > at && l.startsWith('      - '));
    assert.ok(run > at && (next < 0 || run < next), `${name} has no script`);
    const out = [];
    for (const l of lines.slice(run + 1)) {
        if (l.trim() && !l.startsWith('          ')) break;
        out.push(l.slice(10));
    }
    return out.join('\n');
}

// Answers from GH_STATE (alerts, prs, issues) and logs every call; --jq runs through the real jq
const STUB = `#!/usr/bin/env node
const fs = require('fs'), { spawnSync } = require('child_process');
const a = process.argv.slice(2), file = process.env.GH_STATE;
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const opt = k => { const i = a.indexOf(k); return i < 0 ? null : a[i + 1]; };
const save = () => fs.writeFileSync(file, JSON.stringify(s));
const answer = v => {
  save();
  const q = opt('--jq');
  if (!q) { console.log(JSON.stringify(v)); return; }
  const r = spawnSync('jq', ['-r', q], { input: JSON.stringify(v), encoding: 'utf8' });
  process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exitCode = r.status;
};
const alert = String(a[1] || '').match(/code-scanning\\/alerts\\/(\\d+)$/) ||
  String(a[3] || '').match(/code-scanning\\/alerts\\/(\\d+)$/);
if (a[0] === 'issue' && a[1] === 'list') answer(s.issues);
else if (a[0] === 'issue' && a[1] === 'create') {
  const labels = a.filter((_, i) => a[i - 1] === '--label');
  s.issues.push({ title: opt('--title'), body: opt('--body'), labels });
  save();
  console.log('https://github.com/o/r/issues/' + (100 + s.issues.length));
} else if (a[0] === 'pr' && a[1] === 'list') answer(s.prs.filter(p => p.headRefName === opt('--head')));
else if (a[0] === 'api' && a[1] === '-X' && alert) {
  s.alerts[alert[1]].state = 'dismissed'; s.dismissed.push(a.slice(4)); save();
} else if (a[0] === 'api' && alert) {
  if (!s.alerts[alert[1]]) process.exit(1);
  answer({ number: +alert[1], rule: { id: 'js/x' }, html_url: 'https://alert/' + alert[1],
    most_recent_instance: { location: { path: 'a b.ts', start_line: 7 } }, ...s.alerts[alert[1]] });
} else if (a[0] === 'api' && a[1] === 'graphql') {
  if (a.join(' ').includes('addProjectV2ItemById')) s.board.push(opt('-f') && a[a.length - 1]);
  answer({ data: { user: { projectV2: { id: 'P' } } } });
} else if (a[0] === 'api') answer({ node_id: 'NODE' });
else { console.error('stub gh: ' + a.join(' ')); process.exit(2); }
`;

/** Runs steps in order in one temporary checkout; answers the state, output and summary. */
function run(steps, state, { picked = ' 17', files = {}, env = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'security-fix-'));
    try {
        const put = (f, text, mode) => {
            fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
            fs.writeFileSync(path.join(dir, f), text, { mode });
        };
        put('bin/gh', STUB, 0o755);
        put('state.json', JSON.stringify({ alerts: {}, prs: [], issues: [], dismissed: [], board: [], ...state }));
        put('summary.md', '');
        for (const [f, text] of Object.entries(files)) put(f, text);
        let out = '';
        for (const name of steps) {
            const r = spawnSync('bash', ['-e', '-c', step(name)], {
                cwd: dir,
                encoding: 'utf8',
                env: {
                    ...process.env,
                    PATH: `${dir}/bin:${process.env.PATH}`,
                    GH_STATE: `${dir}/state.json`,
                    GITHUB_REPOSITORY: 'o/r',
                    GITHUB_STEP_SUMMARY: `${dir}/summary.md`,
                    RUN_URL: 'https://run',
                    OWNER: 'o',
                    PICKED: picked,
                    SINCE: '2026-12-25T10:00:00Z',
                    PROJECTS_TOKEN: '',
                    PROJECT_NUMBER: '0',
                    ...env
                }
            });
            out += r.stdout + r.stderr;
            assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
        }
        const summary = fs.readFileSync(path.join(dir, 'summary.md'), 'utf8');
        return { ...JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), out, summary };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const DISMISS = 'Dismiss false positives';
const HAND = 'Hand alerts with no outcome to the owner';
const open = { state: 'open' };

test('the agent is never asked to write inside .git', () => {
    assert.doesNotMatch(YAML, /\.git\/dismiss/);
    assert.match(YAML, /Append one line to `\.agent-out\/dismiss\.tsv`/);
    assert.match(YAML, /run: mkdir -p \.agent-out && echo '\.agent-out\/' >> \.git\/info\/exclude/);
});

test('a false positive is dismissed and goes to nobody', () => {
    const r = run([DISMISS, HAND], { alerts: { 17: open } }, {
        files: { '.agent-out/dismiss.tsv': '17\tfalse positive\tfield is checked to be a string\n' }
    });
    assert.equal(r.alerts[17].state, 'dismissed');
    assert.ok(r.dismissed[0].includes('dismissed_reason=false positive'));
    assert.equal(r.issues.length, 0);
});

test('an alert with no outcome gets one issue for the owner, and the next run leaves it alone', () => {
    const first = run([DISMISS, HAND], { alerts: { 17: open } });
    assert.equal(first.issues.length, 1);
    const [issue] = first.issues;
    assert.deepEqual(issue.labels, ['you', 'security']);
    // the pick step's own pattern for an alert that's being handled
    assert.match(step('Pick the alerts'), /code scanning alert #\[0-9\]\+/);
    assert.match(issue.title, /code scanning alert #17\b/);
    assert.match(issue.body, /`a b\.ts:7`/);
    assert.match(first.summary, /#17 had no outcome/);
    const again = run([HAND], { alerts: first.alerts, issues: first.issues });
    assert.equal(again.issues.length, 1);
});

test("a PR from this run, or one still open, is an outcome; an old merged one isn't", () => {
    const pr = (state, createdAt) => ({ number: 5, headRefName: 'security/codeql-17', state, createdAt });
    const issues = p => run([HAND], { alerts: { 17: open }, prs: [p] }).issues.length;
    assert.equal(issues(pr('OPEN', '2026-12-01T00:00:00Z')), 0);
    assert.equal(issues(pr('MERGED', '2026-12-25T10:05:00Z')), 0);
    assert.equal(issues(pr('MERGED', '2026-12-01T00:00:00Z')), 1);
});

test("an open issue naming alert #170 isn't one for #17, and one for #17 is", () => {
    const issues = n =>
        run([HAND], { alerts: { 17: open }, issues: [{ title: `Triage code scanning alert #${n}: x`, body: '' }] })
            .issues.length;
    assert.equal(issues(170), 2);
    assert.equal(issues(17), 1);
});

test('each picked alert is handled on its own, and an unreadable one is only a warning', () => {
    const r = run([HAND], { alerts: { 17: open, 20: { state: 'fixed' }, 21: open } }, { picked: ' 17 18 20 21' });
    assert.deepEqual(r.issues.map(i => i.title.match(/#(\d+)/)[1]), ['17', '21']);
    assert.match(r.out, /::warning::Couldn't read code scanning alert #18/);
});

test('the issue goes on the board when there is a token for it', () => {
    const r = run([HAND], { alerts: { 17: open } }, { env: { PROJECTS_TOKEN: 't', PROJECT_NUMBER: '1' } });
    assert.equal(r.board.length, 1);
    assert.equal(run([HAND], { alerts: { 17: open } }).board.length, 0);
});
