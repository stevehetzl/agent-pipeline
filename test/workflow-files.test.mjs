// Who may push .github/workflows/: only a run on an issue or PR whose `workflows` label the owner
// or a workflow added. Runs the workflows' own steps against stub commands.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { queue, read, run, step } from './stubs.mjs';

const BOT = 'github-actions[bot]';
const names = (...labels) => labels.map(name => ({ name }));
const LINE = 'Changes .github/workflows/.\n\nMore';
const OLD_LINE = 'Needs a local session: it only changes .github/workflows/.\n\nMore';

test('the queue labels a workflow change and starts it', () => {
    const agent_found = { labelled_by: BOT, meta: { author: { login: 'app/claude' }, labels: names('agent', 'agent-found', 'documentation') } };
    for (const body of [LINE, OLD_LINE]) {
        for (const state of [{}, agent_found]) {
            const { log } = queue({ 5: body }, state);
            assert.match(log, /^issue edit 5 -R o\/r --add-label workflows\nworkflow run implement\.yml .*issue=5$/m);
            assert.doesNotMatch(log, /--add-label you/);
        }
    }
});

test('the queue labels nothing else', () => {
    for (const body of ['Do it', 'It Changes .github/workflows/.', 'Changes the .github/workflows/ docs']) {
        const { log } = queue({ 5: body });
        assert.doesNotMatch(log, /--add-label workflows/, body);
        assert.match(log, /issue=5$/m, body);
    }
});

test('a workflow change only triage queued waits for the owner, until they label it themselves', () => {
    const triaged = labelled_by => queue({ 5: LINE }, { labelled_by, meta: { labels: names('agent', 'triaged', 'bug') } }).log;
    assert.match(triaged(BOT), /^issue edit 5 -R o\/r --add-label you$/m);
    assert.doesNotMatch(triaged(BOT), /--add-label workflows|issue=5/);
    assert.match(triaged('o'), /--add-label workflows\nworkflow run .*issue=5$/m);
});

test('implement counts the label only from the owner or a workflow', () => {
    const check = (workflows_by, ...labels) =>
        run(step(read('implement.yml'), 'Check the issue'), {
            issues: { 5: 'x' }, workflows_by, meta: { labels: names('agent', ...labels) }
        }, { ISSUE: '5' }).output;
    assert.equal(check('o', 'workflows'), 'workflows=true\n');
    assert.equal(check(BOT, 'workflows'), 'workflows=true\n');
    assert.equal(check('claude[bot]', 'workflows'), 'workflows=false\n');
    assert.equal(check('someone', 'workflows'), 'workflows=false\n');
    assert.equal(check('o'), 'workflows=false\n'); // taken off again
});

test('implement passes the label on to its PR, and only then', () => {
    const label = WORKFLOWS =>
        run(step(read('implement.yml'), 'Label the PR, or report'), { prs: [{ number: 9, headRefName: '5-x' }] },
            { ISSUE: '5', WORKFLOWS, QUEUE: 'agent-queue.yml', DEFAULT_BRANCH: 'main', RUN_URL: 'https://run' }).log;
    assert.match(label('true'), /^pr edit 9 -R o\/r --add-label workflows$/m);
    assert.doesNotMatch(label('false'), /workflows$/m);
});

test('revise counts the label only from the owner or a workflow, never on a Dependabot PR', () => {
    const decide = (workflows_by, branch, ...labels) =>
        run(step(read('revise.yml'), 'Decide whether to revise'), {
            workflows_by,
            prs: [{ number: 9, headRefName: branch, headRefOid: 'abc', labels: names('agent-pr', 'review-changes', ...labels), isCrossRepository: false }]
        }, {
            BRANCH: branch, REVIEWED_SHA: 'abc', TRIGGER: 'Review', TRIGGER_RUN: '1', CI_WORKFLOW: 'CI', INPUT_PR: '',
            MAX_ROUNDS: '2', MARKER: '<!-- revise-round -->', RUN_URL: 'https://run'
        }).output;
    assert.match(decide(BOT, '5-x', 'workflows'), /^workflows=true$/m);
    assert.match(decide('claude[bot]', '5-x', 'workflows'), /^workflows=false$/m);
    assert.match(decide(BOT, '5-x'), /^workflows=false$/m);
    assert.match(decide(BOT, 'dependabot/x', 'workflows'), /^workflows=false$/m);
});

test('only implement and revise can ask for the permission, and only behind the check', () => {
    const asks = f => read(f).match(/additional_permissions:.*workflows.*/g) || [];
    for (const [f, id] of [['implement.yml', 'check'], ['revise.yml', 'decide']]) {
        assert.deepEqual(asks(f), [`additional_permissions: "\${{ steps.${id}.outputs.workflows == 'true' && 'workflows: write' || '' }}"`]);
    }
    for (const f of ['repair.yml', 'resolve.yml', 'review.yml', 'triage.yml', 'deps-update.yml', 'security-fix.yml']) {
        assert.doesNotMatch(read(f), /workflows: write/, f);
    }
});

test('an agent can\'t label its follow-ups for workflow changes', () => {
    for (const file of ['implement.yml', 'revise.yml']) {
        const { log } = run(step(read(file), 'Tidy the issues the agent opened'), {
            issues: { 5: LINE },
            listed: [{ number: 5, author: { login: 'app/claude' }, createdAt: '2026-01-02', labels: names('agent-found', 'bug', 'workflows') }]
        }, { SINCE: '2026-01-01', PROJECTS_TOKEN: '', PROJECT_NUMBER: '0', RUN_URL: 'https://run' });
        assert.match(log, /--remove-label workflows$/m, file);
        assert.match(log, /--add-label agent$/m, file);
    }
});

test('a PR that changes the review caller goes to the owner; another without a verdict is revised', () => {
    const verdict = files =>
        run(step(read('review.yml'), 'Label the verdict'), { files },
            { PR: '9', STARTED: 'x', CALLER: 'o/r/.github/workflows/review.yml@refs/pull/9/merge' }).log;
    const own = verdict(['a.js', '.github/workflows/review.yml']);
    assert.match(own, /--add-label needs-owner$/m);
    assert.doesNotMatch(own, /review-changes/);
    assert.match(verdict(['.github/workflows/replay.yml']), /--add-label review-changes$/m);
});

test('auto-merge moves the queue past a PR parked without a review', () => {
    const merge = (...labels) =>
        run(step(read('automerge.yml'), 'Merge if every condition holds'), {
            prs: [{ number: 9, baseRefName: 'main', headRefOid: 'abc', author: { login: 'app/claude' }, labels: names('agent-pr', ...labels), isDraft: false }]
        }, { BRANCH: '5-x', DEFAULT_BRANCH: 'main', QUEUE: 'agent-queue.yml', HELD_PATHS: '.github/', CI_WORKFLOW: 'CI', REVIEW_WORKFLOW: 'Review', CI_FILE: '' }).log;
    assert.match(merge('needs-owner'), /^workflow run agent-queue\.yml/m);
    assert.equal(merge(), '');
});

test('no plain value holds a `: `, which YAML refuses (an expression with one needs quotes)', () => {
    const DIR = new URL('../.github/workflows/', import.meta.url);
    for (const f of fs.readdirSync(DIR)) {
        assert.doesNotMatch(read(f), /^\s*[\w-]+: \$\{\{.*: .*$/m, f);
    }
});
