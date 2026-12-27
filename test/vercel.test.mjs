import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { ensure_vercel, linked_to, production_url } from '../bin/vercel.mjs';
import { bootstrap, folder } from './bootstrap.mjs';

const TOKEN = 'vercel-secret-value';
const LINK = { type: 'github', org: 'o', repo: 'app', repoId: 42, productionBranch: 'main' };
const DOMAINS = { domains: [{ name: 'app.vercel.app', verified: true }] };

/** Runs it against a fake Vercel: `answers` maps "METHOD /path" to [status, body] or a function. */
async function run(answers, { site_status = 200, ...more } = {}) {
    const calls = [];
    const said = [];
    let time = 0;
    const fetch = async (url, init = {}) => {
        const u = new URL(url);
        if (u.host !== 'api.vercel.com') {
            assert.equal(init.headers, undefined, 'the token goes to Vercel only');
            return { status: site_status };
        }
        const key = `${init.method} ${u.pathname}`;
        assert.equal(init.headers.authorization, `Bearer ${TOKEN}`);
        assert.equal(u.searchParams.get('slug'), 'team');
        calls.push({ key, body: init.body && JSON.parse(init.body) });
        const a = answers[key];
        assert.ok(a, `unexpected call ${key}`);
        const [status, body] = typeof a === 'function' ? a() : a;
        return { ok: status < 300, status, json: async () => body };
    };
    const args = {
        token: TOKEN, team: 'team', name: 'app', full: 'o/app', repo_id: 42, branch: 'main', fetch,
        did: m => said.push(m), ok: m => said.push(m), now: () => time,
        sleep: async ms => { time += ms; }, ...more
    };
    let url, error;
    try {
        url = await ensure_vercel(args);
    } catch (e) {
        error = e;
    }
    assert.ok(!JSON.stringify([said, error?.message, error?.link, error?.stack]).includes(TOKEN));
    return { url, error, calls, said, wrote: calls.filter(c => !c.key.startsWith('GET')) };
}

const project = { id: 'prj_1', link: LINK };
const there = {
    'GET /v9/projects/app': [200, project],
    'GET /v9/projects/prj_1/domains': [200, DOMAINS],
    'GET /v7/deployments': [200, { deployments: [] }],
    'POST /v13/deployments': [200, { id: 'dpl_1' }]
};

test('the production address: a custom domain first, else the shortest', () => {
    const d = (name, more) => ({ name, verified: true, ...more });
    assert.equal(production_url([d('app-xyz.vercel.app'), d('app.vercel.app')]), 'https://app.vercel.app');
    assert.equal(
        production_url([d('a.vercel.app'), d('www.example.test', { redirect: 'example.test' }), d('example.test')]),
        'https://example.test'
    );
    assert.equal(production_url([{ name: 'a.test', verified: false }]), null);
});

test('a project is matched by repo id, else by name', () => {
    assert.ok(linked_to({ link: { ...LINK, repo: 'old-name' } }, { full: 'o/app', repo_id: 42 }));
    assert.ok(!linked_to({ link: LINK }, { full: 'o/app', repo_id: 43 }));
    assert.ok(linked_to({ link: LINK }, { full: 'O/App' }));
    assert.ok(!linked_to({}, { full: 'o/app', repo_id: 42 }));
});

test('a new project is made, linked, deployed and waited for', async () => {
    const states = ['QUEUED', 'BUILDING', 'READY'];
    const r = await run({
        ...there,
        'GET /v9/projects/app': [404, { error: { message: 'Project not found' } }],
        'POST /v11/projects': [200, project],
        'GET /v13/deployments/dpl_1': () => [200, { readyState: states.shift(), aliasAssigned: !states.length }]
    });
    assert.equal(r.error, undefined);
    assert.equal(r.url, 'https://app.vercel.app');
    assert.deepEqual(r.wrote.map(c => c.body), [
        { name: 'app', framework: 'nextjs', gitRepository: { type: 'github', repo: 'o/app' } },
        { name: 'app', project: 'prj_1', target: 'production', gitSource: { type: 'github', repoId: 42, ref: 'main' } }
    ]);
});

test('a live project is left as it is', async () => {
    const r = await run({
        ...there,
        'GET /v7/deployments': [200, { deployments: [{ uid: 'b', state: 'ERROR' }, { uid: 'a', state: 'READY' }] }]
    });
    assert.equal(r.url, 'https://app.vercel.app');
    assert.deepEqual(r.wrote, []);
});

test("a finished deployment whose site doesn't answer isn't called live, nor deployed again", async () => {
    const r = await run(
        { ...there, 'GET /v7/deployments': [200, { deployments: [{ uid: 'a', state: 'READY' }] }] },
        { site_status: 500 }
    );
    assert.match(r.error.message, /https:\/\/app\.vercel\.app doesn't answer 200/);
    assert.deepEqual(r.wrote, []);
    assert.deepEqual(r.said, []);
});

test('a build that gets no address fails with the reason, without waiting', async () => {
    let n = 0;
    const aliasError = { code: 'x', message: 'Domain taken' };
    const r = await run({
        ...there,
        'GET /v13/deployments/dpl_1': () => (n++, [200, { readyState: 'READY', aliasAssigned: false, aliasError }])
    });
    assert.match(r.error.message, /Domain taken/);
    assert.equal(n, 1);
});

test('a deployment under way is waited for, not started again', async () => {
    const r = await run({
        ...there,
        'GET /v7/deployments': [200, { deployments: [{ uid: 'dpl_0', readyState: 'BUILDING' }] }],
        'GET /v13/deployments/dpl_0': [200, { readyState: 'READY', aliasAssigned: true }]
    });
    assert.equal(r.url, 'https://app.vercel.app');
    assert.deepEqual(r.wrote, []);
});

test('a project linked elsewhere, or to nothing, is left alone', async () => {
    for (const link of [{ ...LINK, repo: 'other', repoId: 7 }, undefined]) {
        const r = await run({ 'GET /v9/projects/app': [200, { id: 'prj_1', link }] });
        assert.match(r.error.message, /is linked to (o\/other|no repo), not o\/app; left alone/);
        assert.deepEqual(r.wrote, []);
    }
});

test('a failed deployment gives the link to its logs', async () => {
    const r = await run({
        ...there,
        'GET /v13/deployments/dpl_1': [200, { readyState: 'ERROR', inspectorUrl: 'https://vercel.com/logs' }]
    });
    assert.match(r.error.message, /ended as ERROR/);
    assert.equal(r.error.link, 'https://vercel.com/logs');
});

test('waiting rides out a hiccup but has a limit', async () => {
    let n = 0;
    const r = await run({
        ...there,
        'GET /v13/deployments/dpl_1': () => (n++ ? [200, { readyState: 'BUILDING' }] : [502, null])
    });
    assert.match(r.error.message, /not live after 10 minutes/);
    assert.equal(n, 121);
});

test("a refusal says why, without the token even if Vercel's message has it", async () => {
    const r = await run({ 'GET /v9/projects/app': [403, { error: { message: `Bad token ${TOKEN}` } }] });
    assert.match(r.error.message, /403 Bad token \*\*\*/);
});

test('a dry run only reads', async () => {
    for (const first of [[404, {}], [200, project]]) {
        const r = await run({ ...there, 'GET /v9/projects/app': first }, { dry: true });
        assert.equal(r.error, undefined);
        assert.deepEqual(r.wrote, []);
        assert.match(r.said.join('\n'), /deploy main to production/);
    }
});

// The whole script, with its fetch replaced (no test talks to Vercel)
function whole(t, body, more) {
    const dir = folder(t, { 'fetch.mjs': `globalThis.fetch = async (url, init) => { ${body} };` });
    return bootstrap(t, ['--vercel', '--vercel-team', 'team'], {
        VERCEL_TOKEN: TOKEN, NODE_OPTIONS: `--import=${path.join(dir, 'fetch.mjs')}`, ...more
    });
}

test('when Vercel refuses, the rest is done, the step is left to a person and the run fails', t => {
    const r = whole(t, 'return { ok: false, status: 403, json: async () => ({ error: { message: "No" } }) };');
    assert.equal(r.status, 1, r.stderr);
    const issue = r.calls().find(c => c.call.startsWith('issue create'));
    assert.match(issue.stdin, /Finish hosting o\/app in Vercel/);
    assert.equal(r.summary().ok, false);
    assert.equal(r.summary().production, null);
    assert.ok(!(r.stdout + r.stderr + r.log()).includes(TOKEN));
});

const live = () => {
    const answers = {
        '/v9/projects/app': project,
        '/v9/projects/prj_1/domains': DOMAINS,
        '/v7/deployments': { deployments: [{ uid: 'a', readyState: 'READY' }] }
    };
    return `const v = ${JSON.stringify(answers)}[new URL(url).pathname]; return { ok: true, status: 200, json: async () => v };`;
};

test('a live site is in the summary and becomes the homepage', t => {
    const r = whole(t, live());
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.summary().production, 'https://app.vercel.app');
    assert.ok(r.log().includes('-f homepage=https://app.vercel.app'));
    assert.doesNotMatch(r.log(), /import the repo in Vercel/);
});

test('a homepage GitHub refuses is left to a person, and the rest is done', t => {
    const r = whole(t, live(), { REFUSE: 'homepage=' });
    assert.equal(r.status, 0, r.stderr);
    const issue = r.calls().find(c => c.call.startsWith('issue create'));
    assert.match(issue.stdin, /Set the repo's website to https:\/\/app\.vercel\.app/);
});

test('--vercel needs its token and team before anything is made', t => {
    for (const [args, env] of [[['--vercel', '--vercel-team', 'x'], { VERCEL_TOKEN: '' }], [['--vercel'], { VERCEL_TOKEN: TOKEN }]]) {
        const r = bootstrap(t, args, env);
        assert.equal(r.status, 1);
        assert.match(r.stderr, /--vercel needs/);
        assert.equal(r.log(), '');
    }
});
