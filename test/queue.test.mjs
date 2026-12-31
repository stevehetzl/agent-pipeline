// The queue keeps moving (#39): the steps of agent-queue.yml and revise.yml, run against stub commands.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { queue, read, run, step } from './stubs.mjs';

test('an issue that needs a local session goes to the owner, and the next one starts', () => {
    const { log } = queue({ 5: 'Needs a local session: it runs on the Mac mini.\n\nMore', 6: 'Do it' });
    assert.match(log, /^issue edit 5 -R o\/r --add-label you$/m);
    assert.match(log, /^issue comment 5 .*needs a local session/m);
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

const ago = minutes => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');

/** The queue with issue 5 to start and agent PR #9, whose CI ended `minutes` ago. */
const failedPr = (runs, { minutes = 10, conclusion = 'failure', ended = '' } = {}) =>
    queue({ 5: 'x' }, {
        prs: [{ number: 9, headRefName: '4-x', headRefOid: 'abc', updatedAt: ago(minutes), labels: [{ name: 'agent-pr' }] }],
        runs: { CI: [{ conclusion, databaseId: 77, updatedAt: ago(minutes) }], ...runs }
    }, { ENDED_RUN: ended });
const STUCK = /^pr edit 9 -R o\/r --add-label agent-stuck$/m;

test('a PR whose CI failed holds the queue while Repair or Revise is on it', () => {
    for (const [file, displayTitle] of [
        ['repair.yml', 'Repair branch 4-x'], ['repair.yml', 'Repair run 77'],
        ['revise.yml', 'Revise branch 4-x'], ['revise.yml', 'Revise PR #9']
    ]) {
        for (const status of ['queued', 'pending', 'in_progress']) {
            const { log, stdout } = failedPr({ [file]: [{ status, displayTitle }] });
            assert.equal(log, '', `${displayTitle}, ${status}`);
            assert.match(stdout, /Waiting on agent PR\(s\): #9/);
        }
    }
});

test('it is stuck once those runs have ended, or when they are for another PR', () => {
    for (const run of [
        { status: 'completed', displayTitle: 'Repair branch 4-x' },
        { status: 'in_progress', displayTitle: 'Repair branch 4-x-more' },
        { status: 'in_progress', displayTitle: 'Repair run 778' }
    ]) {
        const { log } = failedPr({ 'repair.yml': [run] });
        assert.match(log, STUCK, JSON.stringify(run));
        assert.match(log, /issue=5$/m);
    }
});

test('a CI failure of a moment ago waits for its repair to appear', () => {
    assert.equal(failedPr({ 'repair.yml': [] }, { minutes: 1 }).log, '');
    assert.match(failedPr({ 'repair.yml': [] }, { minutes: 5 }).log, STUCK);
});

test('a repair that ended soon after CI failed leaves the PR stuck, not waiting for another (#62)', () => {
    const repair = (more, o) => failedPr({
        'repair.yml': [{ databaseId: 88, status: 'completed', conclusion: 'success', displayTitle: 'Repair branch 4-x', createdAt: ago(1), ...more }]
    }, { minutes: 2, ...o });
    const { log } = repair({});
    assert.match(log, STUCK);
    assert.match(log, /issue=5$/m);
    assert.match(repair({ conclusion: 'failure' }).log, STUCK);
    // Not this failure's repair: one of an earlier failure, one skipped after a run that passed, another PR's
    assert.equal(repair({ createdAt: ago(10) }).log, '');
    assert.equal(repair({ createdAt: ago(10) }, { ended: '88' }).log, '');
    assert.equal(repair({ conclusion: 'skipped' }).log, '');
    assert.equal(repair({ displayTitle: 'Repair branch 6-y' }).log, '');
});

test('the repair whose end started the queue counts as ended, even if the run list is behind', () => {
    const runs = { 'repair.yml': [{ databaseId: 88, status: 'in_progress', conclusion: '', displayTitle: 'Repair branch 4-x', createdAt: ago(1) }] };
    assert.equal(failedPr(runs, { minutes: 1 }).log, '');
    assert.match(failedPr(runs, { minutes: 1, ended: '88' }).log, STUCK);
});

test('a repair that pushed a fix still holds the queue, while CI runs on the new commit', () => {
    const runs = { 'repair.yml': [{ databaseId: 88, status: 'completed', conclusion: 'success', displayTitle: 'Repair branch 4-x', createdAt: ago(0) }] };
    for (const more of [{}, { CI: [] }]) {
        const { log, stdout } = failedPr({ ...runs, ...more }, { minutes: 0, conclusion: '', ended: '88' });
        assert.equal(log, '');
        assert.match(stdout, /Waiting on agent PR\(s\): #9/);
    }
});

test("the end of Repair or Revise wakes the queue, and a skipped one stays out of the queue's group", () => {
    const caller = file => fs.readFileSync(new URL(`../templates/callers/${file}`, import.meta.url), 'utf8');
    assert.match(caller('agent-queue.yml'), /workflow_run:.*\n +workflows: \[Repair, Revise\]\n +types: \[completed\]/);
    assert.match(caller('repair.yml'), /^name: Repair$/m);
    assert.match(caller('revise.yml'), /^name: Revise$/m);
    assert.match(caller('agent-queue.yml'), /group: \$\{\{ github\.event\.workflow_run\.conclusion == 'skipped' && .* \|\| 'agent-queue' \}\}/);
    assert.match(read('agent-queue.yml'), /github\.event_name == 'workflow_run' && github\.event\.workflow_run\.conclusion != 'skipped'/);
});

test('a repo without Repair and Revise calls the PR stuck at once', () => {
    assert.match(failedPr({ 'repair.yml': null, 'revise.yml': null }, { minutes: 0 }).log, STUCK);
});

test('an error reading the repairs is not taken for a repo without them', () => {
    const { log, stdout } = failedPr({ 'repair.yml': 'HTTP 502: Bad Gateway' });
    assert.equal(log, '');
    assert.match(stdout, /::warning::Couldn't read the runs of repair\.yml/);
});

test('a PR whose CI has not failed holds the queue until it has been idle for 2 hours', () => {
    assert.equal(failedPr({}, { conclusion: 'success' }).log, '');
    assert.match(failedPr({}, { conclusion: 'success', minutes: 130 }).log, STUCK);
});

test("the callers' run names are the ones the queue looks for", () => {
    const caller = file => fs.readFileSync(new URL(`../templates/callers/${file}`, import.meta.url), 'utf8');
    for (const name of ["'Repair branch {0}'", "'Repair run {0}'"]) assert.ok(caller('repair.yml').includes(name), name);
    for (const name of ["'Revise PR #{0}'", "'Revise branch {0}'"]) assert.ok(caller('revise.yml').includes(name), name);
});

test('an issue a chat session is working on is skipped, and removing the label wakes the queue (#64)', () => {
    const labelled = (...labels) => ({ meta: { labels: labels.map(name => ({ name })) } });
    assert.equal(queue({ 5: 'x' }, labelled('agent', 'in-session')).log, '');
    assert.match(queue({ 5: 'x' }, labelled('agent')).log, /issue=5$/m);
    assert.match(read('agent-queue.yml'), /contains\(fromJSON\('\["agent-stuck", "you", "in-session"\]'\), github\.event\.label\.name\)/);
    // One started by hand is refused too
    assert.match(read('implement.yml'), /index\("agent-stuck"\) or index\("you"\) or index\("in-session"\)/);
});
