// One example profile tree shared with the Android app (src/test/resources/lossless) and meant for iOS:
// App controls, Study, the apps' first page choice and keys no version here knows come back from a
// backup, a restore, a merge and an ordinary save exactly as they were.
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { installNanahStorageLock } from './helpers/nanah-storage-lock-fixture.mjs';

const read = name => fs.readFileSync(new URL(`../../js/${name}.js`, import.meta.url), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const tree = () => JSON.parse(fs.readFileSync(new URL('../fixtures/cross_app_profile_tree.json', import.meta.url), 'utf8'));

function extension(profilesV4) {
    const storage = { ftProfilesV4: profilesV4, ftProfilesV3: { main: {}, kids: {} } };
    const box = { console, URL, setTimeout: () => 1, clearTimeout() {}, chrome: {
        runtime: { lastError: null, getManifest: () => ({ permissions: ['storage', 'unlimitedStorage'] }),
            sendMessage(message, done) { done?.({ ok: true, success: true }); } },
        storage: { onChanged: { addListener() {} }, local: {
            get(keys, done) { done(keys === null ? clone(storage) : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in storage).map(key => [key, clone(storage[key])]))); },
            set(payload, done) { Object.assign(storage, clone(payload)); done?.(); },
            getBytesInUse(_, done) { done(JSON.stringify(storage).length); }
        } }
    } };
    box.window = box;
    vm.createContext(box);
    installNanahStorageLock(box);
    for (const name of ['shared/study_timetable', 'shared/study_model', 'settings_shared', 'io_manager']) vm.runInContext(read(name), box);
    return { io: box.FilterTubeIO, stored: () => clone(storage.ftProfilesV4) };
}
const empty = () => ({ schemaVersion: 4, activeProfileId: 'default', profiles: { default: {
    type: 'account', name: 'Default', settings: {}, main: { channels: [], keywords: [] }, kids: { blockedChannels: [], blockedKeywords: [] } } } });

/** Every key and value of `expected` is in `actual`; `actual` may have more (defaults written out). */
function contains(path, expected, actual) {
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
        assert.ok(actual && typeof actual === 'object' && !Array.isArray(actual), `${path} is missing`);
        for (const key of Object.keys(expected)) contains(`${path}.${key}`, expected[key], actual[key]);
    } else assert.deepEqual(actual, expected, path);
}

test('a backup and a restore on another browser keep every key', async () => {
    const backup = clone(await extension(tree()).io.exportV3({ scope: 'full' }));
    contains('backup', tree(), backup.profilesV4);
    for (const strategy of ['replace', 'merge']) {
        const other = extension(empty());
        await other.io.importV3(backup, { scope: 'full', strategy });
        const profiles = other.stored().profiles;
        for (const [id, profile] of Object.entries(tree().profiles)) contains(`${strategy}.${id}`, profile, profiles[id]);
    }
});

test('a browser\'s root keys from another app survive a merge', async () => {
    const backup = clone(await extension(tree()).io.exportV3({ scope: 'full' }));
    const other = extension(empty());
    await other.io.importV3(backup, { scope: 'full', strategy: 'merge' });
    contains('root', { laterRoot: tree().laterRoot, appPreferences: tree().appPreferences }, other.stored());
});

test('loading and saving here changes nothing the apps wrote', async () => {
    const browser = extension(tree());
    await browser.io.saveProfilesV4(await browser.io.loadProfilesV4());
    contains('saved', tree(), browser.stored());
});
