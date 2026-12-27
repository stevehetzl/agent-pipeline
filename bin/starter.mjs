#!/usr/bin/env node
// Makes the first version of an app for a new repo: a Next.js app from the current
// create-next-app, with this repo's overlay (templates/starters/nextjs/: CI, .nvmrc, a test, a
// plain home page, a README) on top. It installs, lints, tests and builds the app first, and
// writes it to <dir> only if all of that passes. `new-project.mjs --from <dir>` pushes it.
//
// It runs npm packages, so it needs no tokens and passes none on: every command gets a bare
// environment and an empty home folder. In Actions, give its job no secrets. No npm packages of its own.
//
//   node bin/starter.mjs <dir> --name <name> [--description <text>]

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OVERLAY = path.resolve(HERE, '..', 'templates', 'starters', 'nextjs');

const HELP = `Usage: node bin/starter.mjs <dir> --name <name> [--description <text>]

  <dir>                    Where to put the app: a new or empty folder
  --name <name>            The project's name: lower-case letters, digits and hyphens
  --description <text>     One line, for the home page and the README
  --help`;

// ---- pure, for tests

export function parse_args(argv) {
    const o = {};
    const rest = [];
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const val = () => {
            if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
            return argv[++i];
        };
        if (a === '--help' || a === '-h') o.help = true;
        else if (a === '--name') o.name = val();
        else if (a === '--description') o.description = val().trim();
        else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
        else rest.push(a);
    }
    if (o.help) return o;
    if (rest.length !== 1) throw new Error('Give one folder to put the app in');
    o.dir = path.resolve(rest[0]);
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(o.name || '')) {
        throw new Error('--name must be lower-case letters, digits and hyphens (63 at most)');
    }
    o.description ||= `The start of ${o.name}.`;
    if (/[\r\n]/.test(o.description)) throw new Error('--description must be one line');
    return o;
}

/**
 * The only environment the app's commands get, so none is handed a token. It's not a sandbox: a
 * hostile package could still look around the machine, so run this where there are no secrets.
 */
export function bare_env(home, env = process.env) {
    const out = { HOME: home, CI: '1', NEXT_TELEMETRY_DISABLED: '1' };
    for (const k of ['PATH', 'LANG', 'TMPDIR']) if (env[k]) out[k] = env[k];
    return out;
}

/** What isn't handed over: installed packages, build output, git's folder and any .env file. */
export function left_out(name) {
    return (
        ['node_modules', '.next', '.git', 'next-env.d.ts'].includes(name) ||
        name.startsWith('.env') ||
        name.endsWith('.tsbuildinfo')
    );
}

/** The generated package.json with the project's test script and Node version. */
export function finish_package(pkg, node_major) {
    return {
        ...pkg,
        engines: { ...pkg.engines, node: `${node_major}.x` },
        scripts: { ...pkg.scripts, test: 'node --test "test/*.test.mjs"' },
        devDependencies: { ...pkg.devDependencies, '@types/node': `^${node_major}` }
    };
}

/** Puts the overlay on a generated app and fills in the project's name and description. */
export function add_overlay(app, { name, description }) {
    fs.cpSync(OVERLAY, app, { recursive: true });
    const file = f => path.join(app, f);
    const json = (f, v) => fs.writeFileSync(file(f), `${JSON.stringify(v, null, 2)}\n`);
    const readme = fs
        .readFileSync(file('README.md'), 'utf8')
        .replaceAll('__NAME__', () => name)
        .replaceAll('__DESCRIPTION__', () => description);
    fs.writeFileSync(file('README.md'), readme);
    json('site.json', { name, description });
    const node = fs.readFileSync(file('.nvmrc'), 'utf8').trim();
    json('package.json', finish_package(JSON.parse(fs.readFileSync(file('package.json'), 'utf8')), node));
}

/** Copies the app without what's left out, at any depth. */
export function hand_over(app, dir) {
    fs.cpSync(app, dir, {
        recursive: true,
        filter: src => src === app || !left_out(path.basename(src))
    });
}

// ---- main

function main() {
    const o = parse_args(process.argv.slice(2));
    if (o.help) return console.log(HELP);
    if (fs.existsSync(o.dir) && fs.readdirSync(o.dir).length) {
        throw new Error(`${o.dir} isn't empty`);
    }
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'starter-')));
    try {
        const home = path.join(tmp, 'home');
        const work = path.join(tmp, 'work');
        const app = path.join(work, o.name);
        fs.mkdirSync(home);
        fs.mkdirSync(work);
        const env = bare_env(home);
        const run = (cwd, cmd, ...args) => {
            console.log(`\n$ ${cmd} ${args.join(' ')}`);
            execFileSync(cmd, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'] });
        };
        // Every choice is a flag, so nothing is asked and no saved preference counts
        run(
            work, 'npx', '--yes', 'create-next-app@latest', o.name,
            '--typescript', '--eslint', '--app', '--empty', '--use-npm', '--import-alias', '@/*',
            '--no-tailwind', '--no-src-dir', '--no-react-compiler', '--no-cache-components',
            '--no-agents-md', '--skip-install', '--disable-git', '--yes'
        );
        add_overlay(app, o);
        run(app, 'npm', 'install', '--package-lock-only', '--no-audit', '--no-fund');
        // The same steps as the app's CI
        run(app, 'npm', 'ci', '--no-audit', '--no-fund');
        for (const script of ['lint', 'test', 'build']) run(app, 'npm', 'run', script);
        hand_over(app, o.dir);
        console.log(`\n${o.name} is ready in ${o.dir}: lint, test and build pass.`);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
    try {
        main();
    } catch (e) {
        console.error(`starter: ${e.message}`);
        process.exit(1);
    }
}
