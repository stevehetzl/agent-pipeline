// A second run while the first one's setup PR, or only its branch, is still there (#51).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap, writes } from './bootstrap.mjs';

const URL = 'https://example.test/pr/9';
const OPEN = JSON.stringify([{ url: URL, isCrossRepository: false }]);
const FORK = JSON.stringify([{ url: URL, isCrossRepository: true }]);
const again = (t, more, args) => bootstrap(t, args, { HAS_COMMITS: '1', ...more });

function left_alone(r) {
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.git('log', '-1', '--format=%s', 'agent-pipeline-setup'), 'an earlier run');
    assert.ok(!writes(r).some(c => /^(pr create|repo clone)/.test(c.call)));
}

function finished(r) {
    const calls = writes(r).map(c => c.call);
    assert.ok(calls.some(c => c.includes('/rulesets')), 'the ruleset');
    assert.ok(calls.some(c => c.startsWith('issue create')), 'the first issue');
    assert.match(r.stdout, /^Secrets$/m);
}

test('with the setup PR open, a second run pushes nothing and does the rest', t => {
    const r = again(t, { SETUP_BRANCH: '1', SETUP_PRS: OPEN });
    left_alone(r);
    finished(r);
    assert.ok(r.summary().manual_steps.includes(`Review and merge the setup PR: ${URL}`));
});

test('a leftover setup branch without a PR is left alone, as a manual step', t => {
    for (const SETUP_PRS of ['[]', FORK]) {
        const r = again(t, { SETUP_BRANCH: '1', SETUP_PRS });
        left_alone(r);
        finished(r);
        const steps = r.summary().manual_steps;
        assert.ok(steps.some(s => s.includes('o/app/tree/agent-pipeline-setup')));
        assert.ok(!steps.some(s => s.includes(URL)));
    }
});

test("a dry run says the setup PR is open instead of listing files it wouldn't push", t => {
    const r = again(t, { SETUP_BRANCH: '1', SETUP_PRS: OPEN }, ['--dry-run']);
    left_alone(r);
    assert.match(r.stdout, /the setup PR is open: https:\/\/example\.test\/pr\/9/);
    assert.doesNotMatch(r.stdout, /would AGENTS\.md/);
    assert.deepEqual(writes(r), []);
});

test('without either, the first run still opens the setup PR', t => {
    const r = again(t, {});
    assert.equal(r.status, 0, r.stderr);
    assert.ok(writes(r).some(c => c.call.startsWith('pr create')));
    assert.ok(r.git('ls-tree', '-r', '--name-only', 'agent-pipeline-setup').includes('AGENTS.md'));
});
