import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { add_overlay, bare_env, hand_over, left_out, parse_args } from '../bin/starter.mjs';
import { first_files, read_app } from '../bin/new-project.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'bin', 'new-project.mjs');

function folder(t, files = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const [p, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
        fs.writeFileSync(path.join(dir, p), text);
    }
    return dir;
}

test('the starter checks its name and description', () => {
    const o = parse_args(['x', '--name', 'my-app']);
    assert.equal(o.dir, path.resolve('x'));
    assert.equal(o.description, 'The start of my-app.');
    for (const name of ['My-App', '-a', 'a/b', '', 'a'.repeat(64)]) {
        assert.throws(() => parse_args(['x', '--name', name]), /--name/);
    }
    assert.throws(() => parse_args(['x', '--name', 'a', '--description', 'a\nb']), /one line/);
    assert.throws(() => parse_args(['--name', 'a']), /one folder/);
});

test('the starter passes on no token and no home folder', () => {
    const env = bare_env('/h', { PATH: '/bin', HOME: '/me', GH_TOKEN: 'x', npm_config_x: 'y' });
    assert.deepEqual(env, { HOME: '/h', CI: '1', NEXT_TELEMETRY_DISABLED: '1', PATH: '/bin' });
});

test('the overlay brings its dotfiles and the name and description, unchanged', t => {
    const app = folder(t, { 'package.json': '{"name":"my-app","scripts":{"lint":"eslint"}}' });
    const description = 'Costs $& "quotes"';
    add_overlay(app, { name: 'my-app', description });
    const read = f => fs.readFileSync(path.join(app, f), 'utf8');
    assert.deepEqual(JSON.parse(read('site.json')), { name: 'my-app', description });
    assert.ok(read('README.md').startsWith(`# my-app\n\n${description}\n`));
    assert.doesNotMatch(read('README.md'), /__[A-Z]+__/);
    const pkg = JSON.parse(read('package.json'));
    assert.equal(pkg.scripts.lint, 'eslint');
    assert.match(pkg.scripts.test, /node --test/);
    assert.equal(pkg.engines.node, `${read('.nvmrc').trim()}.x`);
    const ci = read('.github/workflows/ci.yml');
    assert.match(ci, /^name: CI$/m);
    assert.match(ci, /^ {2}check:$/m);
    for (const c of ['npm ci', 'npm run lint', 'npm test', 'npm run build']) {
        assert.ok(ci.includes(`- run: ${c}\n`), c);
    }
});

test('packages, build output and .env files are not handed over', t => {
    const app = folder(t, {
        'a.txt': 'a',
        '.gitignore': 'x',
        '.env': 'S=1',
        'sub/.env.local': 'S=1',
        'sub/b.txt': 'b',
        'node_modules/x/index.js': '',
        '.next/x': '',
        '.git/config': '',
        'next-env.d.ts': ''
    });
    const out = path.join(folder(t), 'out');
    hand_over(app, out);
    assert.deepEqual(Object.keys(read_app(out)).sort(), ['.gitignore', 'a.txt', 'sub/b.txt']);
    assert.ok(left_out('tsconfig.tsbuildinfo'));
});

test('--from refuses .env files and symlinks, at any depth', t => {
    assert.throws(() => read_app(folder(t, { 'a/.env.local': 'S=1' })), /a\/\.env\.local/);
    const dir = folder(t, { 'a/b.txt': '' });
    fs.symlinkSync(os.tmpdir(), path.join(dir, 'a', 'out'));
    assert.throws(() => read_app(dir), /a\/out is a symlink/);
    assert.throws(() => read_app(folder(t)), /no files/);
});

test("--from skips git's folder in any case, and what .gitignore leaves out", t => {
    const dir = folder(t, {
        'a.txt': 'a', '.gitignore': '.DS_Store\nnext-env.d.ts\n', '.DS_Store': '', 'sub/.DS_Store': '',
        'next-env.d.ts': '', '.GIT/config': '[core]\n\tfsmonitor = touch /tmp/x\n'
    });
    assert.deepEqual(Object.keys(read_app(dir)).sort(), ['.gitignore', 'a.txt']);
});

test('both scripts run through a symlinked path', t => {
    const link = path.join(folder(t), 'repo');
    fs.symlinkSync(ROOT, link);
    for (const s of ['starter', 'new-project']) {
        const r = spawnSync('node', [path.join(link, 'bin', `${s}.mjs`), '--help'], { encoding: 'utf8' });
        assert.match(r.stdout, /^Usage:/, s);
    }
});

test("the pipeline's files win over the app's", () => {
    const files = first_files({ 'AGENTS.md': 'app', 'a.txt': 'a' }, { 'AGENTS.md': 'pipeline' });
    assert.deepEqual(files, { 'AGENTS.md': 'pipeline', 'a.txt': 'a' });
});

// The whole script against a stub `gh` whose repo is a bare one on disk
const GH = `#!/usr/bin/env node
const { execFileSync } = require('child_process');
const fs = require('fs');
const a = process.argv.slice(2), what = a.slice(0, 2).join(' ');
const { BARE, HAS_COMMITS, GH_LOG } = process.env;
const out = v => console.log(typeof v === 'string' ? v : JSON.stringify(v));
fs.appendFileSync(GH_LOG, a.join(' ') + '\\n');
if (what === 'repo view') {
  if (process.env.NO_REPO) process.exit(1);
  out({ name: 'app', visibility: 'PUBLIC', defaultBranchRef: { name: HAS_COMMITS ? 'main' : '' } });
}
else if (what === 'repo clone') execFileSync('git', ['clone', '-q', BARE, a[3]]);
else if (what === 'project list') out({ projects: [{ title: 'app', number: 7 }] });
else if (what === 'pr create') out('https://example.test/pr/1');
else if (what === 'label list' || what === 'secret list') out([]);
else if (a[0] === 'api' && a[1].includes('/contents/')) process.exit(1);
else if (a[0] === 'api' && a[1].endsWith('/rulesets')) out([]);
else if (a[0] === 'api') out({ allow_auto_merge: true, delete_branch_on_merge: true, allow_merge_commit: true });
`;

function bootstrap(t, app, args = [], more = {}) {
    const dir = folder(t, { log: '' });
    fs.writeFileSync(path.join(dir, 'gh'), GH, { mode: 0o755 });
    const bare = path.join(dir, 'bare.git');
    const git = (...a) => execFileSync('git', a, { encoding: 'utf8', env }).trim();
    const env = {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, BARE: bare, GH_LOG: path.join(dir, 'log'),
        GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test',
        GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test', ...more
    };
    git('init', '-q', '--bare', '-b', 'main', bare);
    if (more.HAS_COMMITS) {
        const seed = path.join(dir, 'seed');
        git('clone', '-q', bare, seed);
        git('-C', seed, 'switch', '-q', '-c', 'main');
        git('-C', seed, 'commit', '-q', '--allow-empty', '-m', 'first');
        git('-C', seed, 'push', '-q', 'origin', 'main');
    }
    const r = spawnSync(
        'node', [SCRIPT, 'app', '--owner', 'o', '--evals', 'none', '--from', app, ...args],
        { encoding: 'utf8', env }
    );
    return { ...r, git: (...a) => git('-C', bare, ...a), log: () => fs.readFileSync(env.GH_LOG, 'utf8') };
}

test("an empty repo gets the app and the pipeline's files as one first commit", t => {
    const icon = Buffer.from([0, 255, 128, 10]);
    const app = folder(t, { 'a.txt': 'a', 'AGENTS.md': 'app', 'public/icon.ico': icon });
    const r = bootstrap(t, app);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.git('rev-list', '--count', 'main'), '1');
    const names = r.git('ls-tree', '-r', '--name-only', 'main').split('\n');
    for (const f of ['a.txt', 'public/icon.ico', 'CLAUDE.md', '.github/workflows/implement.yml']) {
        assert.ok(names.includes(f), f);
    }
    assert.match(r.git('show', 'main:AGENTS.md'), /single source of truth/);
    assert.equal(r.git('cat-file', '-s', 'main:public/icon.ico'), String(icon.length));
});

test('a repo with commits gets no app files', t => {
    const r = bootstrap(t, folder(t, { 'a.txt': 'a' }), [], { HAS_COMMITS: '1' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no app files changed/);
    assert.equal(r.git('ls-tree', '-r', '--name-only', 'main'), '');
    const names = r.git('ls-tree', '-r', '--name-only', 'agent-pipeline-setup').split('\n');
    assert.ok(names.includes('AGENTS.md') && !names.includes('a.txt'));
});

test('a dry run lists the app files and makes nothing, also before the repo exists', t => {
    for (const more of [{}, { NO_REPO: '1' }]) {
        const r = bootstrap(t, folder(t, { 'a.txt': 'a' }), ['--dry-run'], more);
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.stdout, /would a\.txt\n/);
        assert.match(r.stdout, /would AGENTS\.md\n/);
        assert.equal(r.git('for-each-ref'), '');
        assert.doesNotMatch(r.log(), /create|clone|PATCH|POST|link/);
    }
});

test('a refused folder stops the run before anything is asked of GitHub', t => {
    const r = bootstrap(t, folder(t, { '.env': 'S=secret-value' }));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /\.env may hold secrets/);
    assert.doesNotMatch(r.stderr + r.stdout, /secret-value/);
    assert.equal(r.log(), '');
});
