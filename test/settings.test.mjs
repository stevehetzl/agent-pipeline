// The repo's settings (#55): GitHub can be slow to show a change it has made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap } from './bootstrap.mjs';

const reads = r => r.calls().filter(c => c.call === 'api repos/o/app').length;
const waits = r => r.calls().filter(c => c.call === 'sleep 2').length;
const about_settings = r => r.summary().manual_steps.filter(s => /didn't stick/.test(s));
const first_issue_body = r => r.calls().find(c => c.call.startsWith('issue create')).stdin;

test('a setting that shows up on a later read gives no warning and no manual step', t => {
    const r = bootstrap(t, [], { SETTINGS_OFF: '3' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.log(), /-X PATCH repos\/o\/app -F allow_auto_merge=true/);
    assert.equal(reads(r), 4);
    assert.equal(waits(r), 2);
    assert.doesNotMatch(r.stdout, /didn't stick/);
    assert.deepEqual(about_settings(r), []);
});

test('a setting that shows up only after the first reads gives no warning and no manual step', t => {
    const r = bootstrap(t, [], { SETTINGS_OFF: '6' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(reads(r), 7);
    assert.doesNotMatch(r.stdout, /didn't stick/);
    assert.deepEqual(about_settings(r), []);
    assert.doesNotMatch(first_issue_body(r), /didn't stick/);
});

test('a setting that never shows up on a public repo warns, without the GitHub Pro reason', t => {
    const r = bootstrap(t, [], { SETTINGS_OFF: '99' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(reads(r), 7);
    assert.equal(waits(r), 4);
    assert.match(r.stdout, /! allow_auto_merge, delete_branch_on_merge didn't stick: https:\/\/github\.com\/o\/app\/settings/);
    const steps = about_settings(r);
    assert.equal(steps.length, 1);
    assert.ok(first_issue_body(r).includes(steps[0]));
    assert.match(steps[0], /https:\/\/github\.com\/o\/app\/settings/);
    assert.doesNotMatch(steps[0], /GitHub Pro/);
});

test('a setting that never shows up on a private repo gives the GitHub Pro reason', t => {
    const r = bootstrap(t, [], { SETTINGS_OFF: '99', PRIVATE: '1' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /didn't stick \(a private repo needs GitHub Pro\)/);
    const steps = about_settings(r);
    assert.equal(steps.length, 1);
    assert.match(steps[0], /GitHub Pro/);
});

test('another setting that never shows up on a private repo says nothing of auto-merge', t => {
    const r = bootstrap(t, [], { SETTINGS_OFF: '99', SETTING: 'delete_branch_on_merge', PRIVATE: '1' });
    assert.equal(r.status, 0, r.stderr);
    const steps = about_settings(r);
    assert.equal(steps.length, 1);
    assert.match(steps[0], /delete_branch_on_merge/);
    assert.doesNotMatch(steps[0], /auto-merge|GitHub Pro/i);
});

test('when the last read fails, the earlier one counts and the first issue is still filed', t => {
    const r = bootstrap(t, [], { SETTINGS_OFF: '99', SETTING: 'allow_auto_merge', PRIVATE: '1', FAIL_READ: '7' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(reads(r), 7);
    const steps = about_settings(r);
    assert.equal(steps.length, 1);
    assert.match(steps[0], /Turn on allow_auto_merge in .*GitHub Pro/);
    assert.ok(first_issue_body(r).includes(steps[0]));
});
