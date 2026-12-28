// Registering the repo with agent-console, and the step about its token (#58).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap, folder } from './bootstrap.mjs';

const run = (t, args = [], env = {}) => {
    // Stands in for agent-console's checkout, with the project already in its list
    const dir = folder(t, { 'scripts/projects.mjs': "console.log('app');\n" });
    const r = bootstrap(t, ['--evals', dir, ...args], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /= project app/);
    return r.summary().manual_steps.filter(s => s.includes('COLLECT_GITHUB_TOKEN'));
};

test('a public repo gets no step about the collect token', t => {
    assert.deepEqual(run(t), []);
});

test('a private repo gets the step about the collect token', t => {
    const steps = run(t, [], { PRIVATE: '1' });
    assert.equal(steps.length, 1);
    assert.match(steps[0], /add o\/app to it/);
});

test('a dry run follows the same rule', t => {
    assert.deepEqual(run(t, ['--dry-run']), []);
    assert.equal(run(t, ['--dry-run'], { PRIVATE: '1' }).length, 1);
});
