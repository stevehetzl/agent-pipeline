import { test } from 'node:test';
import assert from 'node:assert/strict';
import pkg from '../package.json' with { type: 'json' };
import site from '../site.json' with { type: 'json' };

test('the site has the name of the project and a description', () => {
    assert.equal(site.name, pkg.name);
    assert.ok(site.description.trim());
});
