import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LABELS, fill_template, indent, parse_env } from '../bin/new-project.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETTINGS = {
    node: '22',
    checks: '`npm ci`, then `npm test`.\nAnd `npm run build`.',
    never: 'Never run the collector.',
    focus: '- the key never reaches the browser',
    held: '.github/ deploy/',
    board: 7,
    ci: 'CI',
    ref: 'v1',
    npm_projects: "`.` (the app's root)"
};

test('indent pads every non-empty line and trims the block', () => {
    assert.equal(indent('\n a\n\nb \n', 4), '    a\n\n    b');
});

test('parse_env reads KEY=VALUE lines, quotes and comments', () => {
    assert.deepEqual(parse_env('# c\nA=1\nexport B="two words"\nC=\'x\'\n  D = y \nbad line'), {
        A: '1',
        B: 'two words',
        C: 'x',
        D: 'y'
    });
});

test('every template is filled: no placeholder left, settings in place', () => {
    const dir = path.join(ROOT, 'templates', 'callers');
    const names = fs.readdirSync(dir);
    assert.equal(names.length, 9);
    for (const f of names) {
        const out = fill_template(fs.readFileSync(path.join(dir, f), 'utf8'), SETTINGS);
        assert.doesNotMatch(out, /__[A-Z_]+__/, `${f} keeps a placeholder`);
        assert.match(out, /agent-pipeline\/\.github\/workflows\/[a-z-]+\.yml@v1/, f);
    }
    const implement = fill_template(
        fs.readFileSync(path.join(dir, 'implement.yml'), 'utf8'),
        SETTINGS
    );
    assert.match(implement, /node_version: '22'/);
    assert.match(
        implement,
        /checks: \|\n {8}`npm ci`, then `npm test`\.\n {8}And `npm run build`\./
    );
    assert.match(implement, /project_number: 7/);
    const automerge = fill_template(
        fs.readFileSync(path.join(dir, 'automerge.yml'), 'utf8'),
        SETTINGS
    );
    assert.match(automerge, /held_paths: \|\n {8}\.github\/\n {8}deploy\//);
    const deps = fill_template(
        fs.readFileSync(path.join(dir, 'deps-update.yml'), 'utf8'),
        SETTINGS
    );
    assert.match(deps, /projects: '`\.` \(the app''s root\)'/);
});

test('a node version file wins over a version', () => {
    const t = fs.readFileSync(path.join(ROOT, 'templates', 'callers', 'implement.yml'), 'utf8');
    assert.match(
        fill_template(t, { ...SETTINGS, node_file: '.nvmrc' }),
        /node_version_file: \.nvmrc/
    );
});

test('the labels cover what the workflows use', () => {
    const names = LABELS.map(l => l[0]);
    for (const l of [
        'agent',
        'agent-pr',
        'agent-stuck',
        'agent-found',
        'agent-fix',
        'workflows',
        'review-ok',
        'review-changes',
        'needs-owner',
        'hold',
        'you',
        'in-session',
        'dependencies',
        'security',
        'bug'
    ]) {
        assert.ok(names.includes(l), l);
    }
    for (const [, color] of LABELS) assert.match(color, /^[0-9a-f]{6}$/);
});

test('the optional triage caller fills its label and board', () => {
    const t = fs.readFileSync(path.join(ROOT, 'templates', 'optional', 'triage.yml'), 'utf8');
    const out = fill_template(t, { ...SETTINGS, triage_label: 'error-report' });
    assert.doesNotMatch(out, /__[A-Z_]+__/);
    assert.match(out, /triage\.yml@v1/);
    assert.match(out, /label: error-report/);
    assert.match(out, /project_number: 7/);
});

test('the triage workflow and the queue agree on the triaged label', () => {
    const names = LABELS.map(l => l[0]);
    assert.ok(names.includes('triaged'));
    const triage = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'triage.yml'), 'utf8');
    const queue = fs.readFileSync(
        path.join(ROOT, '.github', 'workflows', 'agent-queue.yml'),
        'utf8'
    );
    assert.match(triage, /--add-label triaged/);
    assert.match(queue, /\*,triaged,\*/);
    // agent is added last, after triaged, so the queue never sees agent alone
    assert.ok(
        triage.lastIndexOf('--add-label agent') >
            triage.indexOf('--add-label triaged --add-label "$type"')
    );
});
