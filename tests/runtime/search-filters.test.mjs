import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const Filters = require('../../js/shared/search_filters.js');
const cases = JSON.parse(fs.readFileSync(new URL('../fixtures/search_filters_cases.json', import.meta.url), 'utf8'));
const names = Object.keys(cases.records);
const records = names.map(name => cases.records[name]);

for (const c of cases.matchCases) {
    test(`search filters keep: ${c.name}`, () => {
        const kept = names.filter(name => Filters.matches(cases.records[name], c.settings, cases.nowMs));
        assert.deepEqual(kept, c.keep);
    });
}

for (const c of cases.sortCases) {
    test(`search filters sort: ${c.name}`, () => {
        assert.deepEqual(Filters.order(records, c.settings, cases.nowMs).map(i => names[i]), c.order);
    });
}

test('search filters active state', () => {
    for (const c of cases.activeCases) assert.equal(Filters.isActive(c.settings), c.active, JSON.stringify(c.settings));
});

test('search filters parsers', () => {
    for (const [text, offset] of cases.parseCases.age) {
        const at = Filters.parseAge(text, cases.nowMs);
        assert.equal(at === null ? null : cases.nowMs - at, offset, text);
    }
    for (const [text, seconds] of cases.parseCases.clock) assert.equal(Filters.parseClock(text), seconds, text);
    for (const [text, count] of cases.parseCases.count) assert.equal(Filters.parseCount(text), count, text);
});

test('search filters keep unknown keys for newer builds', () => {
    assert.equal(Filters.normalize({ channelCountry: 'IN' }).channelCountry, 'IN');
});
