import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { add_overlay, bare_env, hand_over, left_out, parse_args } from '../bin/starter.mjs';
import { first_files, read_app } from '../bin/new-project.mjs';
import { bootstrap as run_bootstrap, folder } from './bootstrap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bootstrap = (t, app, args = [], more = {}) => run_bootstrap(t, ['--from', app, ...args], more);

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
