import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Ask = require('../../js/shared/ask_parent.js');
const { createAskParentService, verifyEd25519 } = require('../../js/ask_parent_background.js');
const read = file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

function web() {
    const context = vm.createContext({ console, URL });
    context.globalThis = context;
    context.window = context;
    context.self = context;
    vm.runInContext(read('js/shared/app_controls_web.js'), context);
    return context.FilterTubeAppControlsWeb;
}

test('Firefox loads the timetable before the study model that reads it, in Chrome\'s order', () => {
    const firefox = JSON.parse(read('manifest.firefox.json')).background.scripts;
    const chrome = /importScripts\('shared\/saved_video_notes\.js'[^)]*\)/.exec(read('js/background.js'))[0]
        .match(/'([^']+)'/g).map(name => `js/${name.slice(1, -1)}`);
    assert.ok(firefox.indexOf('js/shared/study_timetable.js') >= 0);
    assert.ok(firefox.indexOf('js/shared/study_timetable.js') < firefox.indexOf('js/shared/study_model.js'));
    assert.deepEqual(firefox.filter(file => chrome.includes(file)), chrome, 'same files, same order');
});

test('a linked child\'s minutes today use the parent\'s own day, not the UTC day', async () => {
    const before = process.env.TZ;
    try {
        // 02:00 on 17 November in Auckland is still 16 November in UTC; 20:00 on 16 November in Los Angeles is already 17 there.
        for (const [zone, at, today] of [
            ['Pacific/Auckland', Date.UTC(2026, 10, 16, 13), '2026-11-17'],
            ['America/Los_Angeles', Date.UTC(2026, 10, 17, 4), '2026-11-16']
        ]) {
            process.env.TZ = zone;
            const link = { linkId: 'l', remoteDeviceId: 'child', deviceLabel: 'Tablet', localRole: 'source', remoteRole: 'replica', linkType: 'managed_link',
                sourceProfileId: 'mum', policy: { linkType: 'managed_link', targetProfileId: 'aarav', targetProfileName: 'Aarav', sourceProfileId: 'mum' } };
            const profiles = { schemaVersion: 4, activeProfileId: 'mum', profiles: { mum: { name: 'Mum', type: 'account' } } };
            const storage = { ftNanahTrustedLinks: [link], ftProfilesV4: profiles };
            const service = createAskParentService({
                Ask, now: () => at, verify: verifyEd25519, parentUnlockFresh: async () => true,
                browserAPI: { storage: { local: {
                    get(keys, cb) { const out = {}; for (const key of [].concat(keys)) if (key in storage) out[key] = structuredClone(storage[key]); cb(out); },
                    set(items, cb) { Object.assign(storage, structuredClone(items)); cb?.(); }
                } } }
            });
            const report = { ...Ask.reportJson({ childProfileId: 'aarav', generatedAt: at,
                dayMinutes: { '2026-11-16': 16, '2026-11-17': 17 } }) };
            await service.receive('child', { reports: [report] });
            const child = (await service.inbox()).remoteChildren[0];
            assert.equal(child.todayMinutes, Number(today.slice(-2)), zone);
        }
    } finally {
        if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
    }
});

test('ending a quick lock early leaves a note other devices can trust', () => {
    const { quickLockPatch } = web();
    const plain = value => JSON.parse(JSON.stringify(value));
    const now = 1_000_000;
    assert.deepEqual(plain(quickLockPatch({}, now + 60_000, now)), { quickLockUntilMs: now + 60_000 }, 'starting adds nothing');
    assert.deepEqual(plain(quickLockPatch({ quickLockUntilMs: now + 60_000 }, 0, now)),
        { quickLockUntilMs: 0, quickLockEnded: [now + 60_000] });
    assert.deepEqual(plain(quickLockPatch({ quickLockUntilMs: now + 60_000 }, now + 90_000, now)), { quickLockUntilMs: now + 90_000 }, 'longer is not an end');
    assert.deepEqual(plain(quickLockPatch({ quickLockUntilMs: now - 1 }, 0, now)), { quickLockUntilMs: 0 }, 'already over');
    const many = plain(quickLockPatch({ quickLockUntilMs: now + 9, quickLockEnded: [1, 2, 3, 4, 5, 6, 7, 8] }, 0, now)).quickLockEnded;
    assert.deepEqual(many, [2, 3, 4, 5, 6, 7, 8, now + 9]);
    assert.match(read('js/study_ui.js'), /quickLockPatch\(focusShield, until\)/);
});
