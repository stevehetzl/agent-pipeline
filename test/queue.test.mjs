// The queue keeps moving (#39): the steps of agent-queue.yml and revise.yml, run against stub commands.
import assert from 'node:assert/strict';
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
