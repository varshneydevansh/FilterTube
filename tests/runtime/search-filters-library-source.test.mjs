import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { installNanahStorageLock } from './helpers/nanah-storage-lock-fixture.mjs';

// "Search in: History, Likes, Watch later" mirrors Android's NativeMainSearchLibrarySource:
// JSON key librarySource, values history | likes | later, Likes needs an account.
const require = createRequire(import.meta.url);
const Filters = require('../../js/shared/search_filters.js');
const clone = value => JSON.parse(JSON.stringify(value));

test('librarySource keeps the three Android values and drops anything else', () => {
  assert.deepEqual([...Filters.LIBRARY_SOURCES], ['history', 'likes', 'later']);
  assert.equal(Filters.normalize({ librarySource: 'history' }).librarySource, 'history');
  assert.equal(Filters.normalize({ librarySource: ' LATER ' }).librarySource, 'later');
  for (const bad of ['watchlater', 'subs', '', null, 3, ['likes']]) {
    assert.equal('librarySource' in Filters.normalize({ librarySource: bad }), false, String(bad));
  }
  assert.equal('librarySource' in Filters.normalize({}), false);
});

test('librarySource turns the filters on, counts as one video filter and keeps unknown keys', () => {
  assert.equal(Filters.isActive({ librarySource: 'likes' }), true);
  assert.equal(Filters.isActive({ librarySource: 'nope' }), false);
  assert.equal(Filters.hasMoreFilters({ librarySource: 'later' }), true);
  assert.deepEqual(Filters.countActiveFilters({ librarySource: 'history' }), { total: 1, videos: 1, channels: 0 });
  const out = Filters.normalize({ librarySource: 'later', futureKey: { a: 1 } });
  assert.deepEqual(out.futureKey, { a: 1 });
});

test('a result outside the chosen list is hidden; an unknown membership never is', () => {
  const s = { librarySource: 'history' };
  assert.equal(Filters.rejectReason({ inLibrary: false }, s, 0), 'library');
  assert.equal(Filters.matches({ inLibrary: true }, s, 0), true);
  assert.equal(Filters.matches({ inLibrary: null }, s, 0), true);
  assert.equal(Filters.matches({}, s, 0), true);
  assert.equal(Filters.matches({ inLibrary: false }, {}, 0), true);
});

test('typed in: shortcuts map every Android alias and leave the query clean', () => {
  const cases = {
    'in:history': 'history', 'in:watched': 'history',
    'in:likes': 'likes', 'in:liked': 'likes',
    'in:later': 'later', 'in:watchlater': 'later', 'in:WL': 'later'
  };
  for (const [token, source] of Object.entries(cases)) {
    const parsed = Filters.parseSearchShortcuts(`piano ${token}`);
    assert.equal(parsed.filters.librarySource, source, token);
    assert.equal(parsed.cleanQuery, 'piano');
    assert.deepEqual(parsed.shortcuts.map(item => item.kind), ['LIBRARY_SOURCE']);
  }
  assert.equal(Filters.parseSearchShortcuts('in:playlists').hasShortcuts, false);
  assert.equal(Filters.parseSearchShortcuts('"in:later"').hasShortcuts, false);
  assert.equal(Filters.stripSearchShortcut('piano in:wl', 'LIBRARY_SOURCE'), 'piano');
});

test('a typed scope replaces a remembered one', () => {
  const merged = Filters.mergeSearchShortcuts({ librarySource: 'history' }, Filters.parseSearchShortcuts('lofi in:later'), { signedIn: true });
  assert.equal(merged.searchFilters.librarySource, 'later');
  assert.equal(merged.query, 'lofi');
});

test('Likes is ignored when signed out or on a child profile; History and Later stay', () => {
  assert.equal(Filters.librarySourceNeedsAccount('likes'), true);
  assert.equal(Filters.librarySourceNeedsAccount('history'), false);
  assert.equal(Filters.librarySourceForProfile('likes', { childProfile: true }), null);
  assert.equal(Filters.librarySourceForProfile('likes', { signedIn: false }), null);
  assert.equal(Filters.librarySourceForProfile('likes', { signedIn: true }), 'likes');
  assert.equal(Filters.librarySourceForProfile('later', { childProfile: true }), 'later');

  const child = { signedIn: false, childProfile: true };
  const typed = Filters.mergeSearchShortcuts({}, Filters.parseSearchShortcuts('cats in:likes'), child);
  assert.equal('librarySource' in typed.searchFilters, false);
  assert.equal(typed.query, 'cats');
  const remembered = Filters.mergeSearchShortcuts({ librarySource: 'likes' }, Filters.parseSearchShortcuts('cats'), child);
  assert.equal('librarySource' in remembered.searchFilters, false);
  const later = Filters.mergeSearchShortcuts({}, Filters.parseSearchShortcuts('cats in:later'), child);
  assert.equal(later.searchFilters.librarySource, 'later');
  const signedOut = Filters.mergeSearchShortcuts({ librarySource: 'history' }, Filters.parseSearchShortcuts('cats in:liked'), { signedIn: false });
  assert.equal(signedOut.searchFilters.librarySource, 'history');
});

test('isolated-world copy carries librarySource too', () => {
  const main = fs.readFileSync(new URL('../../js/shared/search_filters.js', import.meta.url), 'utf8');
  const isolated = fs.readFileSync(new URL('../../js/shared/search_filters_isolated.js', import.meta.url), 'utf8');
  assert.equal(isolated, main);
});

// Backup round trip: the search filters ride in profile settings. The Android app keeps
// localFilters (with librarySource) on its search route rather than in ProfileSettingsJson,
// so a backup carrying it must come back exactly as it went in, unknown keys included.
const read = name => fs.readFileSync(new URL(`../../js/${name}.js`, import.meta.url), 'utf8');

const searchFilters = {
  enabled: true,
  librarySource: 'later',
  watchedMode: 'unwatched',
  localFilters: { librarySource: 'likes', onlySubscriptions: true, unwatched: false },
  futureSearchKey: { kept: true }
};

function profileRoot(settings) {
  return { schemaVersion: 4, activeProfileId: 'default', profiles: { default: {
    type: 'account', name: 'Viewer', parentProfileId: null, settings,
    main: { mode: 'blocklist', channels: [], keywords: [], whitelistChannels: [], whitelistKeywords: [] },
    kids: { mode: 'blocklist', blockedKeywords: [] }
  } } };
}

async function device(root) {
  const storage = { ftProfilesV4: clone(root), ftProfilesV3: { main: {}, kids: {} }, ftNanahTrustedLinks: [], ftNanahDeviceId: 'device' };
  const box = { console, setTimeout, clearTimeout,
    chrome: { runtime: { lastError: null, getManifest: () => ({ permissions: ['storage', 'unlimitedStorage'] }) }, storage: { local: {
      get(keys, done) { done(keys === null ? clone(storage) : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, clone(storage[key] ?? null)]))); },
      set(payload, done) { Object.assign(storage, clone(payload)); done?.(); },
      remove(keys, done) { (Array.isArray(keys) ? keys : [keys]).forEach(key => delete storage[key]); done?.(); },
      getBytesInUse(_, done) { done(JSON.stringify(storage).length); }
    } } }
  };
  box.window = box; vm.createContext(box); installNanahStorageLock(box);
  vm.runInContext(read('settings_shared'), box);
  vm.runInContext(read('shared/study_model'), box);
  vm.runInContext(read('io_manager'), box);
  await box.FilterTubeSettings.loadSettings();
  return { io: box.FilterTubeIO, storage };
}

test('a backup carrying librarySource imports and exports unchanged', async () => {
  const laptop = await device(profileRoot({ searchFilters: clone(searchFilters) }));
  const backup = await laptop.io.exportV3({ scope: 'full' });
  assert.deepEqual(clone(backup.profilesV4.profiles.default.settings.searchFilters), searchFilters);

  const phone = await device(profileRoot({}));
  const result = await phone.io.importV3(clone(backup), { scope: 'full', strategy: 'replace' });
  assert.equal(result.ok, true);
  assert.deepEqual(clone(phone.storage.ftProfilesV4.profiles.default.settings.searchFilters), searchFilters);

  const again = await phone.io.exportV3({ scope: 'full' });
  assert.deepEqual(clone(again.profilesV4.profiles.default.settings.searchFilters), searchFilters);
  assert.deepEqual(Filters.normalize(again.profilesV4.profiles.default.settings.searchFilters).localFilters, searchFilters.localFilters);
});

const domSource = fs.readFileSync(new URL('../../js/content/dom_fallback.js', import.meta.url), 'utf8');
const sliceFunction = name => {
  const start = domSource.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  return domSource.slice(start, domSource.indexOf('\n}\n', start) + 3);
};

test('search filters run on the results page even when the profile has no other rule', () => {
  const run = (settings, { path = '/results', live } = {}) => vm.runInNewContext(
    `${sliceFunction('hasActiveDOMFallbackWork')}\nhasActiveDOMFallbackWork(settings)`, {
      settings,
      window: {
        FilterTubeSearchFilters: { isActiveOnResultsPage: raw => Filters.isActiveOnResultsPage(raw, path) },
        currentSettings: live
      }
    });
  const settings = { listMode: 'blocklist', searchFilters: { enabled: true, librarySource: 'history' } };
  assert.equal(run(settings), true);
  assert.equal(run({ listMode: 'blocklist' }), false);
  assert.equal(run({ ...settings, enabled: false }), false);
  assert.equal(run(settings, { path: '/' }), false);
  // The page's live copy wins: a filter just turned off stops the work.
  assert.equal(run(settings, { live: { searchFilters: { enabled: false } } }), false);
});

test('the main rule pass leaves a card alone while a search filter hides it', () => {
  const calls = [];
  const context = { toggleVisibility: (card, hide) => calls.push(hide) };
  vm.createContext(context);
  vm.runInContext(`${sliceFunction('hasExplicitHideReasonMarker')}\n${sliceFunction('reconcileFilterTubeCardVisibility')}`, context);
  const card = attrs => ({ getAttribute: name => attrs[name] ?? null });
  context.reconcileFilterTubeCardVisibility(card({ 'data-filtertube-search-filter-hidden': 'true' }), false);
  context.reconcileFilterTubeCardVisibility(card({}), false);
  assert.deepEqual(calls, [true, false]);
});
