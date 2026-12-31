#!/usr/bin/env node
// Stands up a repo for the agent pipeline, or brings an existing one up to date: the repo, its
// settings, the labels, a board, the caller workflows, starter AGENTS.md/CLAUDE.md, a ruleset on
// the default branch, the secrets, and the repo registered in agent-console. Then it lists the
// steps only a person can do, and files them as the repo's first issue. Idempotent: every step checks first, so a second run changes
// nothing. `--dry-run` only reads and says what it would do.
//
// Uses the `gh` CLI (signed in as the owner) and git; no npm packages. Secret values are read
// from a KEY=VALUE file (`--secrets-file`) and passed to `gh secret set` on stdin, never printed.
//
//   node bin/new-project.mjs <name> [options]       (see --help)

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensure_vercel } from './vercel.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const HELP = `Usage: node bin/new-project.mjs <name> [options]

  --owner <login>          GitHub owner (default: the signed-in gh user)
  --description <text>     The repo's description (for a new repo)
  --private                Make a new repo private (default public)
  --board <number>         Use this existing board (default: find or make one named <name>)
  --node <version>         Set up this Node version in the agent workflows (e.g. 22)
  --node-file <path>       ... or read it from this file (e.g. .nvmrc)
  --checks <text>          How the agent installs and checks the repo, with the exact commands
                           (default: npm ci, then lint, test and build)
  --never <text>           Repo-specific things the agents must never do
  --focus <text>           Repo-specific things the review should look for (Markdown bullets)
  --held <paths>           Paths a person must merge, space-separated (default: .github/)
  --ci <name>              The CI workflow's name (default: CI)
  --ci-file <stem>         The CI workflow's file name without .yml, for agent-console (default: ci)
  --required-check <name>  A CI job the default branch's ruleset requires (repeatable)
  --npm-projects <text>    The npm projects the monthly update agent updates (default: the root)
  --from <dir>             Start an empty repo with the app in this folder (bin/starter.mjs makes
                           one), in the same first commit as the pipeline's files. A repo
                           that has commits keeps its files as they are
  --ref <tag>              The agent-pipeline tag the callers pin (default: v1)
  --secrets-file <path>    KEY=VALUE file with CLAUDE_CODE_OAUTH_TOKEN (and PROJECTS_TOKEN)
  --evals <dir>            An agent-console checkout to register the repo in (default:
                           ~/dev/agent-console, or an older ~/dev/agent-evals; "none" to skip)
  --app-installation <name>=<id>
                           Give this GitHub app access to the repo, e.g. claude=123 (repeatable).
                           The id is the number in the address of the app's Configure page,
                           https://github.com/settings/installations. If GitHub refuses, it
                           stays a step for a person
  --vercel                 Make a Vercel project for the repo (Next.js), linked to it, and deploy its
                           default branch to production. The token is read from VERCEL_TOKEN.
                           The Vercel app needs access too: --app-installation vercel=<id>
  --vercel-team <slug>     The Vercel team to make it in (needed with --vercel)
  --summary <file>         Write the repo, board, first issue and production URLs and the manual
                           steps to this file as JSON, also when the run fails or is a dry run
  --triage-label <label>   Add the triage workflow for issues with this label (e.g. error-report)
  --dry-run                Read only: say what would be done
  --help`;

// ---- arguments

function parse_args(argv) {
    const o = { required_checks: [], apps: {} };
    const rest = [];
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const val = () => {
            if (i + 1 >= argv.length) fail(`${a} needs a value`);
            return argv[++i];
        };
        if (a === '--help' || a === '-h') o.help = true;
        else if (a === '--dry-run') o.dry_run = true;
        else if (a === '--private') o.private = true;
        else if (a === '--owner') o.owner = val();
        else if (a === '--description') o.description = val();
        else if (a === '--board') o.board = Number(val());
        else if (a === '--node') o.node = val();
        else if (a === '--node-file') o.node_file = val();
        else if (a === '--checks') o.checks = val();
        else if (a === '--never') o.never = val();
        else if (a === '--focus') o.focus = val();
        else if (a === '--held') o.held = val();
        else if (a === '--ci') o.ci = val();
        else if (a === '--ci-file') o.ci_file = val();
        else if (a === '--required-check') o.required_checks.push(val());
        else if (a === '--npm-projects') o.npm_projects = val();
        else if (a === '--from') o.from = val();
        else if (a === '--ref') o.ref = val();
        else if (a === '--summary') o.summary = val();
        else if (a === '--vercel') o.vercel = true;
        else if (a === '--vercel-team') o.vercel_team = val();
        else if (a === '--app-installation') {
            const m = /^([a-z][a-z0-9-]*)=(\d+)$/.exec(val());
            if (!m) fail('--app-installation needs <name>=<id>, e.g. claude=123');
            o.apps[m[1]] = m[2];
        }
        else if (a === '--secrets-file') o.secrets_file = val();
        else if (a === '--evals') o.evals = val();
        else if (a === '--triage-label') o.triage_label = val();
        else if (a.startsWith('--')) fail(`Unknown option ${a}`);
        else rest.push(a);
    }
    o.name = rest[0];
    return o;
}

function fail(msg) {
    console.error(`new-project: ${msg}`);
    process.exit(1);
}

// ---- helpers

function run(cmd, args, { input, cwd, allow_fail = false, fine } = {}) {
    try {
        return execFileSync(cmd, args, {
            encoding: 'utf8',
            input,
            cwd,
            stdio: ['pipe', 'pipe', 'pipe']
        }).trim();
    } catch (e) {
        if (fine?.test(e.stderr)) return ''; // an error that says it's done already
        if (allow_fail) return null;
        const err = (e.stderr || e.message || '').toString().trim();
        fail(
            `${cmd} ${args.slice(0, 3).join(' ')}… failed: ${err.split('\n').slice(-3).join(' ')}`
        );
    }
}

const gh = (args, opts) => run('gh', args, opts);
const gh_json = (args, opts) => {
    const out = gh(args, opts);
    return out === null || out === '' ? null : JSON.parse(out);
};

/** Indents every line of `text` by `n` spaces (a YAML block scalar's body). */
export function indent(text, n) {
    const pad = ' '.repeat(n);
    return String(text)
        .trim()
        .split('\n')
        .map(l => (l.trim() ? pad + l.trim() : ''))
        .join('\n');
}

/** The pipeline's labels: name, colour, description. */
export const LABELS = [
    ['agent', '5319e7', 'Queued for the cloud agent (added by the owner)'],
    ['agent-pr', '1d76db', 'A PR opened by the cloud agent'],
    ['agent-stuck', 'b60205', "The agent couldn't finish; needs the owner"],
    ['agent-found', 'c5def5', 'Filed by an agent while working something else'],
    ['agent-fix', '5319e7', 'Owner asks the agents to revise or resolve this PR'],
    ['workflows', 'd4c5f9', 'The agent may change .github/workflows/ (added by the owner or the queue)'],
    ['no-resolve','ededed', "Resolve leaves this PR's conflicts alone"],
    ['review-ok', '0e8a16', 'The Claude review found no real problems'],
    ['review-changes', 'd93f0b', 'The Claude review asked for changes'],
    ['needs-owner', 'fbca04', 'Waiting for the owner to merge or decide'],
    ['hold', '000000', "Don't auto-merge: needs the owner"],
    ['you', 'f9d0c4', 'A person has to do this'],
    ['in-session', '1d76db', "A chat session is working on this in a worktree; don't assign an agent"],
    ['dependencies', '0366d6', 'Dependency updates'],
    ['security', 'ee0701', 'Security fix or triage'],
    ['bug', 'd73a4a', "Something isn't working"],
    ['enhancement', 'a2eeef', 'New feature or request'],
    ['chore', 'cccccc', 'Maintenance'],
    ['documentation', '0075ca', 'Improvements or additions to documentation'],
    ['triaged', 'bfdadc', 'The triage workflow has decided this issue']
];

/** Fills a caller template's placeholders. Pure, for tests. */
export function fill_template(text, s) {
    const node = s.node_file
        ? `node_version_file: ${s.node_file}`
        : s.node
          ? `node_version: '${s.node}'`
          : "node_version: ''";
    return text
        .replaceAll('__NODE__', node)
        .replaceAll('__CHECKS__', indent(s.checks, 8))
        .replaceAll('__NEVER__', indent(s.never || '(nothing beyond the standard list)', 8))
        .replaceAll('__FOCUS__', indent(s.focus || '- (nothing beyond the standard list)', 8))
        .replaceAll('__HELD_PATHS__', indent(s.held.split(/\s+/).filter(Boolean).join('\n'), 8))
        .replaceAll('__BOARD__', String(s.board || 0))
        .replaceAll('__CI__', s.ci)
        .replaceAll('__REF__', s.ref)
        .replaceAll('__NPM_PROJECTS__', s.npm_projects.replaceAll("'", "''"))
        .replaceAll('__TRIAGE_LABEL__', s.triage_label || '');
}

/** KEY=VALUE lines (# comments, optional quotes) → an object. Pure, for tests. */
export function parse_env(text) {
    const out = {};
    for (const line of text.split('\n')) {
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
        if (!m || line.trim().startsWith('#')) continue;
        let v = m[2];
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
            v = v.slice(1, -1);
        }
        out[m[1]] = v;
    }
    return out;
}

/**
 * The app in a folder (`--from`), as { path: contents }. Installed packages, build output,
 * git's own folder and what its .gitignore leaves out are skipped. Refuses .env files (the repo may be public) and symlinks (they
 * could bring in files from outside the folder), before anything is made.
 */
export function read_app(dir) {
    const files = {};
    const walk = rel => {
        for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
            const p = rel ? `${rel}/${e.name}` : e.name;
            if (e.isSymbolicLink()) throw new Error(`--from: ${p} is a symlink`);
            if (/^\.env/i.test(e.name)) throw new Error(`--from: ${p} may hold secrets`);
            // Any case: on a Mac's disk .GIT is .git, and its config can run commands
            if (['node_modules', '.next', '.git'].includes(e.name.toLowerCase())) continue;
            if (e.isDirectory()) walk(p);
            else if (e.isFile()) files[p] = fs.readFileSync(path.join(dir, p));
            else throw new Error(`--from: ${p} isn't a regular file`);
        }
    };
    walk('');
    for (const p of ignored(dir, Object.keys(files))) delete files[p];
    if (!Object.keys(files).length) throw new Error(`--from: no files in ${dir}`);
    return files;
}

/** Which of a folder's files its .gitignore leaves out (`git add` would refuse them). */
function ignored(dir, paths) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'new-project-'));
    try {
        run('git', ['init', '-q', tmp]);
        const out = run(
            'git',
            ['--git-dir', path.join(tmp, '.git'), '--work-tree', '.', 'check-ignore', '--stdin', '-z'],
            { cwd: dir, input: paths.join('\0'), allow_fail: true } // it exits 1 when none is
        );
        return (out || '').split('\0').filter(Boolean);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

/** The first commit's files: the pipeline's win over the app's (AGENTS.md, CLAUDE.md, callers). */
export function first_files(app, pipeline) {
    return { ...app, ...pipeline };
}

/** The topic every repo on the pipeline has: agent-console's bridge finds the repos by it. */
export const TOPIC = 'agent-pipeline';

/** The repo's topics with ours added, or null when it's there already. */
export function add_topic(topics) {
    return topics.includes(TOPIC) ? null : [...topics, TOPIC];
}

/** Hidden in the first issue's body, so a later run finds it and never files a second one. */
export const FIRST_ISSUE = '<!-- agent-pipeline: first issue -->';

/** The first issue: the steps only a person can do, as a checklist. */
export function first_issue(name, full, steps) {
    const todo = `Fill in the _TODO_ sections of [\`AGENTS.md\`](https://github.com/${full}/blob/HEAD/AGENTS.md): every agent reads it first.`;
    return {
        title: `Finish setting up ${name}`,
        body: [
            'The steps [agent-pipeline](https://github.com/stevehetzl/agent-pipeline)\'s bootstrap',
            'couldn\'t do or check. Tick a step that\'s already done.',
            '',
            ...[...steps, todo].map(s => `- [ ] ${s}`),
            '',
            FIRST_ISSUE,
            ''
        ].join('\n')
    };
}

// ---- the steps

const manual = [];
let dry = false;
// What --summary writes; filled in as the steps run, so a failed run says how far it got
const summary = { repo: null, board: null, first_issue: null, production: null };

export function summary_json(s, steps, { dry_run, ok }) {
    return `${JSON.stringify({ ok, dry_run, ...s, manual_steps: steps }, null, 2)}\n`;
}

function step(title) {
    console.log(`\n${title}`);
}
function did(msg) {
    console.log(`  ${dry ? 'would' : '+'} ${msg}`);
}
function ok(msg) {
    console.log(`  = ${msg}`);
}

function ensure_repo(o, full) {
    step(`Repo ${full}`);
    const repo = gh_json(['repo', 'view', full, '--json', 'name,defaultBranchRef,visibility'], {
        allow_fail: true
    });
    if (repo) {
        ok(`exists (${repo.visibility.toLowerCase()})`);
        summary.repo = `https://github.com/${full}`;
        return repo.defaultBranchRef?.name || null;
    }
    did(`create it (${o.private ? 'private' : 'public'})`);
    if (!dry) {
        const args = ['repo', 'create', full, o.private ? '--private' : '--public'];
        if (o.description) args.push('--description', o.description);
        gh(args);
        summary.repo = `https://github.com/${full}`;
    }
    return null;
}

const SETTINGS = { allow_auto_merge: true, delete_branch_on_merge: true, allow_merge_commit: true };
const settings_off = r => Object.keys(SETTINGS).filter(k => r?.[k] !== SETTINGS[k]);

/** Turns the settings on. When they still read as off, returns that last read for check_settings. */
function ensure_settings(full) {
    step('Settings');
    const r = gh_json(['api', `repos/${full}`], { allow_fail: true });
    const off = settings_off(r);
    if (!off.length) {
        ok('auto-merge, delete branch on merge, merge commits');
        return null;
    }
    did(`set ${off.join(', ')}`);
    if (dry) return null;
    gh(['api', '-X', 'PATCH', `repos/${full}`, ...off.flatMap(k => ['-F', `${k}=${SETTINGS[k]}`])]);
    // GitHub can take a few seconds to show the change on a new repo (#55)
    for (let reads = 1; ; reads++) {
        const after = gh_json(['api', `repos/${full}`]);
        if (!settings_off(after).length) return null;
        if (reads === 5) return after;
        execFileSync('sleep', ['2']);
    }
}

// A new repo's settings can take longer than ensure_settings waits (#58), so what still looked off
// is read once more after the other steps, before anybody is told to turn it on.
// If that read fails, the earlier one (before) counts
function check_settings(full, before) {
    const after = gh_json(['api', `repos/${full}`], { allow_fail: true }) || before;
    const stuck = settings_off(after).join(', ');
    if (!stuck) return;
    step('Settings, checked again');
    const url = `https://github.com/${full}/settings`;
    const auto = after.allow_auto_merge !== true;
    // GitHub Free has no auto-merge on private repos
    const pro = auto && after.private;
    console.log(`  ! ${stuck} didn't stick${pro ? ' (a private repo needs GitHub Pro)' : ''}: ${url}`);
    manual.push(
        `Turn on ${stuck} in the repo's settings, which didn't stick: ${url}` +
            (pro ? '. Auto-merge needs a public repo or GitHub Pro' : '') +
            (auto ? " (without auto-merge, the agents' PRs wait for you to merge)." : '.')
    );
}

function ensure_topic(full) {
    step('Topic');
    const names = gh_json(['api', `repos/${full}/topics`], { allow_fail: true })?.names;
    // Setting topics replaces them all, so never without having read them
    if (!names && !dry) return console.log("  ! could not read the repo's topics, left as they are");
    const want = add_topic(names || []);
    if (!want) return ok(TOPIC);
    did(`add the topic ${TOPIC}`);
    if (dry) return;
    const set = gh(['api', '-X', 'PUT', `repos/${full}/topics`, '--input', '-'], {
        input: JSON.stringify({ names: want }),
        allow_fail: true
    });
    if (set === null) {
        console.log('  ! GitHub refused');
        manual.push(`Add the topic \`${TOPIC}\` to the repo: https://github.com/${full} → About → ⚙.`);
    }
}

/** Gives the GitHub apps of --app-installation access to the repo; what's refused is left to a person. */
function ensure_apps(o, full) {
    const apps = { claude: null, ...o.apps };
    step('GitHub apps');
    for (const [app, id] of Object.entries(apps)) {
        const title = app[0].toUpperCase() + app.slice(1);
        const by_hand = `Give the ${title} GitHub app access to ${full}: https://github.com/settings/installations${id ? `/${id}` : ` → ${title} → Configure`} → add the repo → Save.`;
        if (!id) {
            console.log(`  - ${app}: no --app-installation, left to a person`);
            manual.push(by_hand);
            continue;
        }
        const repos = gh(
            ['api', '--paginate', `user/installations/${id}/repositories?per_page=100`, '--jq', '.repositories[].full_name'],
            { allow_fail: true }
        );
        if (repos?.toLowerCase().split('\n').includes(full.toLowerCase())) {
            ok(`${app} has access`);
            continue;
        }
        did(`give ${app} access (installation ${id})`);
        if (dry) continue;
        const repo_id = gh(['api', `repos/${full}`, '--jq', '.id']);
        const put = gh(['api', '-X', 'PUT', `user/installations/${id}/repositories/${repo_id}`], {
            allow_fail: true,
            fine: /HTTP 304/ // it had access; some tokens may add a repo but not list them
        });
        if (put === null) {
            console.log('  ! GitHub refused, left to a person');
            manual.push(by_hand);
        }
    }
}

function ensure_labels(full, o) {
    step('Labels');
    const have = new Set(
        (
            gh_json(['label', 'list', '-R', full, '--limit', '200', '--json', 'name'], {
                allow_fail: true
            }) || []
        ).map(l => l.name)
    );
    const wanted = [...LABELS];
    if (o.triage_label && !wanted.some(([n]) => n === o.triage_label))
        wanted.push([
            o.triage_label,
            'e99695',
            'Filed automatically; the triage workflow decides it'
        ]);
    const missing = wanted.filter(([n]) => !have.has(n));
    if (!missing.length) return ok(`all ${wanted.length}`);
    for (const [n, c, d] of missing) {
        did(`label ${n}`);
        if (!dry)
            gh(['label', 'create', n, '-R', full, '--color', c, '--description', d, '--force']);
    }
}

function ensure_board(o, owner, full) {
    step('Board');
    if (o.board) {
        ok(`using board ${o.board}`);
    } else {
        const list = gh_json([
            'project',
            'list',
            '--owner',
            owner,
            '--format',
            'json',
            '--limit',
            '100'
        ]);
        const found = (list?.projects || []).find(p => p.title === o.name);
        if (found) {
            o.board = found.number;
            ok(`board ${found.number} "${o.name}"`);
        } else {
            did(`create board "${o.name}"`);
            if (!dry) {
                o.board = gh_json([
                    'project',
                    'create',
                    '--owner',
                    owner,
                    '--title',
                    o.name,
                    '--format',
                    'json'
                ]).number;
                console.log(`    board ${o.board}`);
            }
        }
    }
    if (o.board) summary.board = `https://github.com/users/${owner}/projects/${o.board}`;
    if (o.board && !dry) {
        // Linking twice is harmless
        gh(['project', 'link', String(o.board), '--owner', owner, '--repo', full], {
            allow_fail: true
        });
    }
    manual.push(
        `Turn on the board's auto-add: https://github.com/users/${owner}/projects/${o.board || '<n>'}/workflows` +
            ` → "Auto-add to project" → Edit → filter \`is:issue is:open\` → Save and turn on.`
    );
}

/** The branch the setup PR comes from, in a repo that has commits. */
const SETUP_BRANCH = 'agent-pipeline-setup';

/**
 * Whether an earlier run's setup PR or branch is still there. Then nothing is pushed: git would
 * refuse a fresh commit on that branch, and forcing it could overwrite someone's work.
 */
function setup_pending(full) {
    const prs = gh_json([
        'pr', 'list', '-R', full, '--head', SETUP_BRANCH, '--state', 'open', '--json', 'url,isCrossRepository'
    ]);
    const pr = prs.find(p => !p.isCrossRepository); // a fork's branch can have the same name
    if (pr) {
        ok(`the setup PR is open: ${pr.url} (nothing pushed; a run after the merge adds what it lacks)`);
        manual.push(`Review and merge the setup PR: ${pr.url}`);
        return true;
    }
    if (gh(['api', `repos/${full}/git/ref/heads/${SETUP_BRANCH}`], { allow_fail: true }) === null) return false;
    console.log(`  ! the branch ${SETUP_BRANCH} exists without an open PR; left alone`);
    manual.push(
        `Add the setup files: the branch \`${SETUP_BRANCH}\` was there without an open PR, so nothing was pushed. Open a PR from it, or delete it and run the bootstrap again: https://github.com/${full}/tree/${SETUP_BRANCH}`
    );
    return true;
}

function ensure_files(o, owner, full, default_branch) {
    step('Files (callers, AGENTS.md, CLAUDE.md, Dependabot)');
    let files = {};
    const tdir = path.join(ROOT, 'templates', 'callers');
    for (const f of fs.readdirSync(tdir)) {
        files[`.github/workflows/${f}`] = fill_template(
            fs.readFileSync(path.join(tdir, f), 'utf8'),
            o
        );
    }
    // Optional callers: triage only with --triage-label
    if (o.triage_label) {
        files['.github/workflows/triage.yml'] = fill_template(
            fs.readFileSync(path.join(ROOT, 'templates', 'optional', 'triage.yml'), 'utf8'),
            o
        );
    }
    files['AGENTS.md'] = fs
        .readFileSync(path.join(ROOT, 'templates', 'AGENTS.md'), 'utf8')
        .replaceAll('__NAME__', o.name)
        .replaceAll('__CHECKS__', o.checks)
        .replaceAll(
            '__BOARD_URL__',
            `https://github.com/users/${owner}/projects/${o.board || '<n>'}`
        );
    files['CLAUDE.md'] = '@AGENTS.md\n';
    files['.github/dependabot.yml'] = fs.readFileSync(
        path.join(ROOT, 'templates', 'dependabot.yml'),
        'utf8'
    );

    if (o.app && default_branch) ok('the repo has commits: no app files changed (--from)');
    if (o.app && !default_branch) files = first_files(o.app, files);

    const branch = default_branch || 'main';
    const missing = Object.keys(files).filter(p => {
        if (!default_branch) return true;
        return (
            gh(['api', `repos/${full}/contents/${p}?ref=${branch}`, '--jq', '.sha'], {
                allow_fail: true
            }) === null
        );
    });
    if (!missing.length) return ok('all present (existing files are never overwritten)');
    if (default_branch && setup_pending(full)) return;
    for (const p of missing) did(p);
    if (dry) return;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'new-project-'));
    run('gh', ['repo', 'clone', full, tmp, '--', '-q']);
    const empty = !default_branch;
    const work = empty ? branch : SETUP_BRANCH;
    run('git', ['switch', '-q', '-c', work], { cwd: tmp, allow_fail: true }) ??
        run('git', ['switch', '-q', work], { cwd: tmp });
    for (const p of missing) {
        fs.mkdirSync(path.dirname(path.join(tmp, p)), { recursive: true });
        fs.writeFileSync(path.join(tmp, p), files[p]);
    }
    run('git', ['add', ...missing], { cwd: tmp });
    run('git', ['commit', '-q', '-m', 'Set up the agent pipeline (stevehetzl/agent-pipeline)'], {
        cwd: tmp
    });
    run('git', ['push', '-q', '-u', 'origin', work], { cwd: tmp });
    if (empty) {
        console.log(`    pushed to ${branch}`);
    } else {
        const url = gh([
            'pr',
            'create',
            '-R',
            full,
            '--base',
            branch,
            '--head',
            work,
            '--title',
            'Set up the agent pipeline',
            '--body',
            `The caller workflows of [agent-pipeline](https://github.com/stevehetzl/agent-pipeline) (\`@${o.ref}\`), and starter files that were missing: ${missing.map(p => `\`${p}\``).join(', ')}. Existing files weren't touched. Made by \`bin/new-project.mjs\`.`
        ]);
        console.log(`    opened ${url}`);
        manual.push(`Review and merge the setup PR: ${url}`);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
}

const HOSTING =
    'If it has a frontend to host: import the repo in Vercel (or your host): https://vercel.com/new; see stevehetzl/agent-console#18 for checking deploys.';

const RULESET = 'main: PR with CI passing';

function ensure_ruleset(o, full) {
    step('Ruleset on the default branch');
    const have = gh_json(['api', `repos/${full}/rulesets`], { allow_fail: true }) || [];
    if (have.some(r => r.name === RULESET)) return ok(`"${RULESET}"`);
    did(
        `create "${RULESET}" (a PR to change it${o.required_checks.length ? `, checks ${o.required_checks.join(', ')}` : ''}; admins bypass)`
    );
    if (dry) return;
    const rules = [
        { type: 'deletion' },
        { type: 'non_fast_forward' },
        {
            type: 'pull_request',
            parameters: {
                required_approving_review_count: 0,
                dismiss_stale_reviews_on_push: false,
                require_code_owner_review: false,
                require_last_push_approval: false,
                required_review_thread_resolution: false
            }
        }
    ];
    if (o.required_checks.length) {
        rules.push({
            type: 'required_status_checks',
            parameters: {
                strict_required_status_checks_policy: false,
                required_status_checks: o.required_checks.map(context => ({ context }))
            }
        });
    }
    const body = {
        name: RULESET,
        target: 'branch',
        enforcement: 'active',
        conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
        rules,
        // The repo's admins (the owner) can still push docs straight to the default branch
        bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }]
    };
    const made = gh(['api', '-X', 'POST', `repos/${full}/rulesets`, '--input', '-'], {
        input: JSON.stringify(body),
        allow_fail: true
    });
    if (made === null) {
        // GitHub Free has no rulesets on private repos
        console.log('  ! could not create it (a private repo needs GitHub Pro for rulesets)');
        manual.push(
            `Protect the default branch: make the repo public, or with GitHub Pro add a ruleset requiring a PR (and CI): https://github.com/${full}/settings/rules`
        );
    }
}

function ensure_secrets(o, full) {
    step('Secrets');
    const have = new Set(
        (gh_json(['secret', 'list', '-R', full, '--json', 'name'], { allow_fail: true }) || []).map(
            s => s.name
        )
    );
    const values = o.secrets_file ? parse_env(fs.readFileSync(o.secrets_file, 'utf8')) : {};
    for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'PROJECTS_TOKEN']) {
        if (have.has(name)) {
            ok(name);
            continue;
        }
        if (values[name]) {
            did(`set ${name} from ${o.secrets_file}`);
            if (!dry) gh(['secret', 'set', name, '-R', full], { input: values[name] });
        } else if (name === 'CLAUDE_CODE_OAUTH_TOKEN') {
            console.log(`  ! ${name} missing`);
            manual.push(
                `Set the Claude token: \`claude setup-token\`, then \`gh secret set CLAUDE_CODE_OAUTH_TOKEN -R ${full}\` (or put it in your secrets file and run this again with --secrets-file).`
            );
        } else {
            console.log(
                `  - ${name} not set (optional: without it the queue works by issue number)`
            );
        }
    }
}

// agent-console was agent-evals until 2026-11-29; a checkout not yet moved still counts
function default_console_dir() {
    const dev = path.join(os.homedir(), 'dev');
    return ['agent-console', 'agent-evals']
        .map(name => path.join(dev, name))
        .find(dir => fs.existsSync(path.join(dir, 'scripts', 'projects.mjs')));
}

function ensure_evals(o, full) {
    step('agent-console');
    const dir = o.evals === 'none' ? null : o.evals || default_console_dir();
    if (!dir || !fs.existsSync(path.join(dir, 'scripts', 'projects.mjs'))) {
        ok('skipped (no agent-console checkout)');
        return;
    }
    // A fine-grained token reads public repos that aren't on its list. Unreadable counts as private
    if (gh_json(['api', `repos/${full}`], { allow_fail: true })?.private !== false) {
        manual.push(
            `If agent-console's \`COLLECT_GITHUB_TOKEN\` is limited to chosen repos, add ${full} to it: https://github.com/settings/personal-access-tokens.`
        );
    }
    const list = run('node', ['scripts/projects.mjs', 'list'], { cwd: dir, allow_fail: true });
    if (list === null) {
        console.log('  ! could not read agent-console projects (is its .env.local set?)');
        return;
    }
    if (list.split('\n').some(l => l.split(/\s+/)[0] === o.name)) return ok(`project ${o.name}`);
    did(`register project ${o.name}`);
    if (dry) return;
    run(
        'node',
        [
            'scripts/projects.mjs',
            'add',
            o.name,
            '--repo',
            full,
            '--workflows',
            'implement,review,revise,repair,resolve,security-fix,deps-update',
            '--agent-pr-label',
            'agent-pr',
            '--ci',
            o.ci_file
        ],
        { cwd: dir }
    );
}

async function ensure_hosting(o, full, branch) {
    if (!o.vercel) return manual.push(HOSTING);
    step('Vercel');
    const repo = gh_json(['api', `repos/${full}`], { allow_fail: true });
    try {
        summary.production = await ensure_vercel({
            token: o.vercel_token, team: o.vercel_team, name: o.name.toLowerCase(), full, repo_id: repo?.id,
            branch, dry, did, ok
        });
    } catch (e) {
        console.log(`  ! ${e.message}`);
        console.log(`    ${e.link || ''}`);
        manual.push(
            `Finish hosting ${full} in Vercel (the bootstrap couldn't): ${e.link || 'https://vercel.com/new'}. Then run the bootstrap again to check it.`
        );
        process.exitCode = 1;
        return;
    }
    if (!summary.production || repo?.homepage) return;
    did(`set the repo's homepage to ${summary.production}`);
    if (dry) return;
    const set = gh(['api', '-X', 'PATCH', `repos/${full}`, '-f', `homepage=${summary.production}`], {
        allow_fail: true
    });
    if (set === null) {
        console.log('  ! GitHub refused, left to a person');
        manual.push(`Set the repo's website to ${summary.production}: https://github.com/${full} → About → ⚙.`);
    }
}

function ensure_first_issue(o, owner, full) {
    step('First issue');
    // Only an issue this account filed: anyone can put the marker in theirs on a public repo
    const me = gh(['api', 'user', '--jq', '.login']);
    const found = gh(
        ['api', '--paginate', `repos/${full}/issues?state=all&per_page=100`, '--jq',
            `.[] | select((.pull_request | not) and .user.login == "${me}") | select((.body // "") | contains("${FIRST_ISSUE}")) | .html_url`],
        { allow_fail: dry }
    )?.split('\n')[0];
    if (found) {
        summary.first_issue = found;
        ok(found);
    } else {
        const { title, body } = first_issue(o.name, full, manual);
        did(`file "${title}" with the steps below`);
        if (dry) return;
        summary.first_issue = gh(
            ['issue', 'create', '-R', full, '--title', title, '--label', 'you', '--body-file', '-'],
            { input: body }
        );
        console.log(`    ${summary.first_issue}`);
    }
    // Adding it twice is harmless
    if (!dry && o.board) {
        gh(['project', 'item-add', String(o.board), '--owner', owner, '--url', summary.first_issue]);
    }
}

// ---- main

async function main() {
    // Taken out of the environment, so no command this runs can see it
    const vercel_token = process.env.VERCEL_TOKEN;
    delete process.env.VERCEL_TOKEN;
    const o = parse_args(process.argv.slice(2));
    if (o.help || !o.name) {
        console.log(HELP);
        process.exit(o.help ? 0 : 1);
    }
    if (!/^[A-Za-z0-9._-]+$/.test(o.name)) fail(`Not a repo name: ${o.name}`);
    dry = Boolean(o.dry_run);
    o.checks ||=
        '`npm ci --no-audit --no-fund`, then `npm run lint`, `npm test` and `npm run build`.';
    o.never ||= '';
    o.focus ||= '';
    o.held ||= '.github/';
    o.ci ||= 'CI';
    o.ci_file ||= 'ci';
    o.ref ||= 'v1';
    o.npm_projects ||= '`.` (the repo root)';
    if (o.from) {
        if (!fs.existsSync(o.from) || !fs.statSync(o.from).isDirectory()) fail(`No such folder: ${o.from}`);
        try {
            o.app = read_app(o.from);
        } catch (e) {
            fail(e.message);
        }
    }
    if (o.vercel) {
        if (!vercel_token) fail('--vercel needs a token in VERCEL_TOKEN');
        if (!o.vercel_team) fail('--vercel needs --vercel-team <slug>');
        // Vercel's rule for project names (it also wants lower case, which is ours to change)
        if (o.name.includes('---')) fail("Vercel doesn't take a name with ---");
        o.vercel_token = vercel_token;
    }
    if (o.secrets_file && !fs.existsSync(o.secrets_file)) fail(`No such file: ${o.secrets_file}`);

    const owner = o.owner || gh(['api', 'user', '--jq', '.login']);
    const full = `${owner}/${o.name}`;
    if (o.summary) {
        // On exit, so a run that stops half way still says what it made
        process.on('exit', code =>
            fs.writeFileSync(o.summary, summary_json(summary, manual, { dry_run: dry, ok: code === 0 }))
        );
    }
    console.log(`${dry ? 'Dry run: ' : ''}setting up ${full} for the agent pipeline (@${o.ref})`);

    const default_branch = ensure_repo(o, full);
    if (
        dry &&
        !default_branch &&
        !gh_json(['repo', 'view', full, '--json', 'name'], { allow_fail: true })
    ) {
        ensure_topic(full);
        ensure_apps(o, full);
        ensure_files(o, owner, full, null);
        await ensure_hosting(o, full, 'main');
        ensure_first_issue(o, owner, full);
        console.log('\n(The rest needs the repo; a real run makes it first.)');
    } else {
        const unsure = ensure_settings(full);
        ensure_topic(full);
        ensure_apps(o, full);
        ensure_labels(full, o);
        ensure_board(o, owner, full);
        ensure_files(o, owner, full, default_branch);
        ensure_ruleset(o, full);
        ensure_secrets(o, full);
        ensure_evals(o, full);
        await ensure_hosting(o, full, default_branch || 'main');
        if (unsure) check_settings(full, unsure);
        ensure_first_issue(o, owner, full);
    }

    console.log('\nSteps only a person can do:');
    manual.forEach((m, i) => console.log(`  ${i + 1}. ${m}`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) await main();
