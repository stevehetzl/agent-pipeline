// No workflow asks its agent to write inside .git, which Claude Code protects (#36). A prompt may
// name a .git file only as something to read, so an earlier shell step must have written it; what
// the agent writes goes to .agent-out/, made and excluded from git before the agent runs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const DIR = new URL('../.github/workflows/', import.meta.url);
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8');
const FOLDER = "run: mkdir -p .agent-out && echo '.agent-out/' >> .git/info/exclude";

/** Each `prompt: |` block of a workflow, with the text before it. */
function prompts(yaml) {
    const lines = yaml.split('\n');
    const out = [];
    lines.forEach((line, at) => {
        const key = line.match(/^(\s*)prompt: [|>]-?\s*$/);
        if (!key) return;
        const end = lines.findIndex((l, i) => i > at && l.trim() && l.search(/\S/) <= key[1].length);
        out.push({
            text: lines.slice(at + 1, end < 0 ? undefined : end).join(' ').replace(/\s+/g, ' '),
            before: lines.slice(0, at).join('\n')
        });
    });
    return out;
}

/** What's wrong with a workflow's prompts, one line each. */
function problems(yaml) {
    const out = [];
    for (const { text, before } of prompts(yaml)) {
        // `<number>` in a prompt is `$n` in the shell step that writes the file (`> file`, or
        // `out=file` and then `> "$out"`)
        const written = new Set(
            [...before.matchAll(/(?:>\s*|\bout=)"?(\.git\/[\w./$-]+)/g)].map(m => m[1].replace(/\$\w+/g, '<>'))
        );
        for (const [, raw] of text.matchAll(/(\.git\/[\w./<>-]*)/g)) {
            const file = raw.replace(/<\w+>/g, '<>').replace(/\.$/, '');
            if (!written.has(file)) out.push(`${file} isn't written by an earlier step`);
        }
        if (/\b(to|into) `?\.git\//.test(text)) out.push('asks the agent to write to .git/');
        if (text.includes('.agent-out/') && !before.includes(FOLDER)) out.push('.agent-out/ is never made');
    }
    return out;
}

const agents = fs.readdirSync(DIR).filter(f => read(f).includes('uses: anthropics/claude-code-action@'));

test('every agent workflow has a prompt this test can read', () => {
    assert.ok(agents.length >= 7, agents.join(', '));
    for (const f of agents) {
        const uses = read(f).match(/^\s*(- )?uses: anthropics\/claude-code-action@/gm).length;
        assert.equal(prompts(read(f)).length, uses, f);
    }
});

for (const f of agents) {
    test(`${f}: the agent is never asked to write inside .git`, () => {
        assert.deepEqual(problems(read(f)), []);
    });
}

test('the check catches the old triage and implement prompts', () => {
    const triage = read('triage.yml').replace('JSON to .agent-out/<number>', 'JSON to .git/triage/out/<number>');
    assert.equal(problems(triage).length, 2);
    const implement = read('implement.yml').replace('.agent-out/blocked-by, explain', '.git/blocked-by, explain');
    assert.equal(problems(implement).length, 2);
    assert.equal(problems(read('implement.yml').replace(FOLDER, 'run: true')).length, 1);
});

/** A step's `run: |` script, by the step's name. */
function step(yaml, name) {
    const lines = yaml.split('\n');
    const at = lines.indexOf(`      - name: ${name}`);
    const run = lines.indexOf('        run: |', at);
    assert.ok(at >= 0 && run > at, `no step ${name}`);
    const end = lines.findIndex((l, i) => i > run && l.trim() && !l.startsWith('          '));
    return lines.slice(run + 1, end < 0 ? undefined : end).map(l => l.slice(10)).join('\n');
}

/** Runs a script in a temporary checkout with a stub `gh`; answers the gh calls it made. */
function run(script, files, env = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-output-'));
    try {
        const put = (f, text, mode) => {
            fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
            fs.writeFileSync(path.join(dir, f), text, { mode });
        };
        // `gh issue view` answers what its --jq would print; no PR is open
        put('bin/gh', `#!/bin/sh
echo "$*" >> "$GH_CALLS"
case "$*" in
  *"--json state"*) echo OPEN ;;
  *"--json body"*) echo "The issue" ;;
esac
`, 0o755);
        put('calls', '');
        put('.git/info/exclude', '');
        for (const [f, text] of Object.entries(files)) put(f, text);
        const r = spawnSync('bash', ['-e', '-c', script], {
            cwd: dir,
            encoding: 'utf8',
            env: {
                ...process.env,
                PATH: `${dir}/bin:${process.env.PATH}`,
                GH_CALLS: `${dir}/calls`,
                GITHUB_REPOSITORY: 'o/r',
                R: 'o/r',
                RUN_URL: 'https://run',
                OWNER: 'o',
                ISSUE: '5',
                QUEUE: 'agent-queue.yml',
                DEFAULT_BRANCH: 'main',
                ...env
            }
        });
        assert.equal(r.status, 0, r.stdout + r.stderr);
        return fs.readFileSync(path.join(dir, 'calls'), 'utf8');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('implement: an issue the agent says is blocked waits instead of being stuck', () => {
    const script = step(read('implement.yml'), 'Label the PR, or report');
    const blocked = run(script, { '.agent-out/blocked-by': '#7\n' });
    assert.match(blocked, /Blocked by #7/);
    assert.doesNotMatch(blocked, /--add-label agent-stuck/);
    assert.match(run(script, {}), /--add-label agent-stuck/);
});

test('triage: a decision in .agent-out/ is applied', () => {
    const script = step(read('triage.yml'), 'Apply the decisions')
        .replace('${{ steps.collect.outputs.issues }}', '5');
    const calls = run(script, { '.agent-out/5.json': '{"decision":"close","reason":"Already fixed."}' });
    assert.match(calls, /issue close 5 .*not planned/);
    assert.match(run(script, {}), /Triage gave no valid decision/);
});
