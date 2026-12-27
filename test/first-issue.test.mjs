import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { FIRST_ISSUE, add_topic, first_issue } from '../bin/new-project.mjs';
import { bootstrap, folder, writes } from './bootstrap.mjs';

const filed = (login, more) => ({
    html_url: `https://example.test/issues/${login}`, user: { login }, body: `x ${FIRST_ISSUE}`, ...more
});
const call = (r, text) => r.calls().find(c => c.call.includes(text));

test('the topic is added to the ones there, once', () => {
    assert.deepEqual(add_topic(['nextjs']), ['nextjs', 'agent-pipeline']);
    assert.equal(add_topic(['agent-pipeline', 'x']), null);
});

test('the first issue is a checklist with the hidden marker', () => {
    const { title, body } = first_issue('app', 'o/app', ['One: https://a.test', 'Two']);
    assert.equal(title, 'Finish setting up app');
    assert.match(body, /^- \[ \] One: https:\/\/a\.test\n- \[ \] Two\n- \[ \] Fill in the _TODO_/m);
    assert.ok(body.includes(FIRST_ISSUE));
});

test('a first run gives app access, sets the topic and files the issue on the board', t => {
    const r = bootstrap(t, ['--app-installation', 'claude=12'], { TOPICS: '["nextjs"]' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(call(r, '-X PUT user/installations/12/repositories/42'));
    assert.deepEqual(JSON.parse(call(r, 'PUT repos/o/app/topics').stdin), {
        names: ['nextjs', 'agent-pipeline']
    });
    const issue = call(r, 'issue create');
    assert.match(issue.call, /--label you/);
    assert.match(issue.stdin, /auto-add/);
    assert.match(issue.stdin, /CLAUDE_CODE_OAUTH_TOKEN/);
    assert.doesNotMatch(issue.stdin, /Claude GitHub app/);
    assert.ok(call(r, 'project item-add 7 --owner o --url https://example.test/issues/1'));
});

test('an app GitHub refuses, or one without an id, stays a step for a person', t => {
    for (const [args, more] of [
        [['--app-installation', 'claude=12'], { REFUSE: 'PUT user/installations' }],
        [[], {}]
    ]) {
        const r = bootstrap(t, args, more);
        assert.equal(r.status, 0, r.stderr);
        assert.match(call(r, 'issue create').stdin, /- \[ \] Give the Claude GitHub app access to o\/app/);
    }
});

test('an app that turns out to have access already is not left to a person', t => {
    const r = bootstrap(t, ['--app-installation', 'claude=12'], {
        REFUSE: 'user/installations', REFUSED: '304'
    });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(call(r, 'issue create').stdin, /Claude GitHub app/);
});

test('topics that could not be read are never replaced', t => {
    const r = bootstrap(t, [], { REFUSE: 'repos/o/app/topics' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(call(r, 'PUT repos/o/app/topics'), undefined);
});

test('a second run finds the access, the topic and the issue, and files nothing', t => {
    const r = bootstrap(t, ['--app-installation', 'claude=12'], {
        HAS_COMMITS: '1', TOPICS: '["agent-pipeline"]', APP_REPOS: 'o/other\no/app',
        ISSUE: JSON.stringify([filed('stranger'), filed('o', { pull_request: {} }), filed('o')])
    });
    assert.equal(r.status, 0, r.stderr);
    for (const w of ['issue create', 'PUT user/installations', 'PUT repos/o/app/topics']) {
        assert.equal(call(r, w), undefined, w);
    }
    assert.equal(r.summary().first_issue, 'https://example.test/issues/o');
});

test("a stranger's issue or a PR with the marker doesn't count as the first issue", t => {
    const r = bootstrap(t, [], {
        ISSUE: JSON.stringify([filed('stranger'), filed('o', { pull_request: {} }), { ...filed('o'), body: null }])
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(call(r, 'issue create'));
});

test('the summary has the links and the steps, and no secret', t => {
    const secrets = path.join(folder(t, { env: 'CLAUDE_CODE_OAUTH_TOKEN=secret-value\n' }), 'env');
    const r = bootstrap(t, ['--secrets-file', secrets]);
    assert.equal(r.status, 0, r.stderr);
    const s = r.summary();
    assert.ok(s.manual_steps.length >= 3);
    delete s.manual_steps;
    assert.deepEqual(s, {
        ok: true, dry_run: false, repo: 'https://github.com/o/app',
        board: 'https://github.com/users/o/projects/7', first_issue: 'https://example.test/issues/1', production: null
    });
    assert.doesNotMatch(r.stdout + JSON.stringify(r.summary()), /secret-value/);
    assert.doesNotMatch(call(r, 'issue create').stdin, /secret-value/);
});

test('a run that fails half way still writes its summary', t => {
    const r = bootstrap(t, [], { REFUSE: 'issue create' });
    assert.equal(r.status, 1);
    const s = r.summary();
    assert.equal(s.ok, false);
    assert.equal(s.repo, 'https://github.com/o/app');
    assert.equal(s.first_issue, null);
});

test('a dry run says each step and changes nothing', t => {
    for (const more of [{}, { NO_REPO: '1' }]) {
        const r = bootstrap(t, ['--dry-run', '--app-installation', 'claude=12'], more);
        assert.equal(r.status, 0, r.stderr);
        for (const s of ['give claude access', 'add the topic', 'file "Finish setting up app"']) {
            assert.ok(r.stdout.includes(`would ${s}`), s);
        }
        assert.deepEqual(writes(r), []);
        assert.equal(r.summary().dry_run, true);
    }
});
