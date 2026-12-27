import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { installNanahStorageLock } from './helpers/nanah-storage-lock-fixture.mjs';

// Lecture notes: the format shared with the Android and iPhone apps, saving from the player, files and backups.
const require = createRequire(import.meta.url);
const Notes = require('../../js/shared/lecture_notes.js');
const Files = require('../../js/shared/lecture_files.js');
const Background = require('../../js/lecture_notes_background.js');
const read = name => fs.readFileSync(new URL(`../../js/${name}.js`, import.meta.url), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const VIDEO = 'dQw4w9WgXcQ';
const pic = { sha256: 'a'.repeat(64), w: 1280, h: 720, bytes: 90000, type: 'image/jpeg' };
let serial = 0;
const id = () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;
const slide = (more = {}) => Notes.create({ id: id(), videoId: VIDEO, title: 'Graph traversal', channel: 'Prof Rao', subject: 'DSA', atMs: 60000, pic, now: 1000, ...more });

test('the newer edit wins either way round, and the same moment settles the same everywhere', () => {
    const base = slide();
    const line = Notes.edit(base, { line: 'BFS uses a queue' }, 5000), hard = Notes.edit(base, { hard: true }, 6000);
    assert.deepEqual(Notes.merge(line, hard), hard); assert.deepEqual(Notes.merge(hard, line), hard);
    const one = Notes.edit(base, { line: 'one' }, 5000), two = Notes.edit(base, { line: 'two' }, 5000);
    assert.equal(Notes.merge(one, two).line, 'two'); assert.equal(Notes.merge(two, one).line, 'two');
    assert.equal(Notes.edit(base, { line: 'x' }, 10).editedMs, 1001);
});

test('canonical text matches the apps', () => {
    assert.equal(Notes.canonical({ b: [1, true, null], a: 'x/"y\n' }), '{"a":"x/\\"y\\u000a","b":[1,true,null]}');
});

test('newer fields and versions survive; damaged records are refused', () => {
    const raw = { ...slide(), ink: { strokes: 3 } };
    assert.equal(Notes.edit(Notes.of(raw), { line: 'hi' }, 9000).ink.strokes, 3);
    const newer = Notes.of({ ...raw, v: 2 });
    assert.ok(newer); assert.equal(Notes.lectures([newer]).length, 0);
    for (const bad of [{ id: 'ABC' }, { videoId: '../../etc' }, { line: 'x'.repeat(2001) }, { atMs: -1 }, { hard: 'yes' }, { pic: { ...pic, sha256: '../x' } }]) assert.equal(Notes.of({ ...raw, ...bad }), null);
    const kept = Notes.decode({ format: Notes.FORMAT, version: 1, profiles: { default: [raw, { junk: 1 }] } });
    assert.equal(kept.default.length, 1);
});

test('search reaches the title, the own line, the typed note and the teacher\'s words', () => {
    const a = Notes.edit(Notes.edit(slide({ atMs: 90000 }), { line: 'Queue, first in first out' }, 2000), { said: 'we visit every neighbour first' }, 3000);
    const list = Notes.lectures([a, slide({ atMs: 30000 }), slide({ videoId: 'aaaaaaaaaaa', title: 'Deadlocks', subject: 'OS' })], { aaaaaaaaaaa: 'banker algorithm' });
    assert.deepEqual(Notes.find(list, 'NEIGHBOUR rao')[0].slides.map(item => item.id), [a.id]);
    assert.equal(Notes.find(list, 'graph')[0].slides.length, 2);
    assert.equal(Notes.find(list, 'banker')[0].videoId, 'aaaaaaaaaaa');
    assert.equal(Notes.find(list, 'photosynthesis').length, 0);
});

test('rolling captions are joined once', () => {
    const seen = [{ atMs: 1000, text: 'long ago' }, { atMs: 21000, text: 'a queue is' }, { atMs: 22000, text: 'a queue is first in' }, { atMs: 24000, text: 'first in first out' }, { atMs: 40000, text: 'later' }];
    assert.equal(Notes.said(seen, 25000), 'a queue is first in first out');
});

test('a zip of pictures comes back whole, and the Word file is one', async () => {
    const bytes = new Uint8Array(5000).map((_, i) => i * 7);
    const buffer = await new Blob(Files.zip([{ name: `${pic.sha256}.jpg`, bytes }])).arrayBuffer();
    const out = []; await Files.unzip(buffer, async (name, data) => out.push([name, Buffer.from(data).equals(Buffer.from(bytes))]), 1e6);
    assert.deepEqual(out, [[`${pic.sha256}.jpg`, true]]);
    const doc = await new Blob(Files.word({ title: 'A & B', channel: 'Rao', note: '', rows: [{ play: 'Play from 1:00', link: Notes.link(slide()), line: '<x>', said: '', hard: true, picture: bytes, width: 1280, height: 720 }], labels: { said: 'Said', hard: 'To revise' } })).arrayBuffer();
    const names = []; let body = '';
    await Files.unzip(doc, async (name, data) => { names.push(name); if (name === 'word/document.xml') body = new TextDecoder().decode(data); }, 1e6);
    assert.equal(names[0], '[Content_Types].xml'); assert.ok(names.includes('word/media/p0.jpg')); assert.ok(body.includes('&lt;x&gt;') && body.includes('A &amp; B'));
});

function worker({ type = 'account', full = false, state = 'STUDY', slides = true, settings = {}, authorized = true, tabUrl = `https://www.youtube.com/watch?v=${VIDEO}` } = {}) {
    const storage = { ftProfilesV4: { activeProfileId: 'default', profiles: { default: { type } } } }, kept = new Map();
    const api = { runtime: { lastError: null, getURL: path => `ext://${path}` }, tabs: { get: (_, done) => done({ url: tabUrl }), create() {} },
        storage: { local: { get: (keys, done) => setTimeout(() => done(Object.fromEntries(keys.map(key => [key, storage[key]]))), 1), set: (value, done) => setTimeout(() => { Object.assign(storage, value); done(); }, 1) } } };
    const pictures = { hash: async bytes => Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex'), put: async (name, bytes) => { if (full) throw new Error('quota'); kept.set(name, bytes); }, remove: async name => { kept.delete(name); } };
    const service = Background.create({ api, notes: Notes, pictures, profileAuthorized: async () => authorized, getSettings: async () => settings, now: () => 5000 + serial, randomId: id,
        getStudyState: async () => ({ state, study: { focus: slides ? {} : { slides: false } }, packIds: ['cs'], packs: [{ id: 'cs', shortName: 'GATE CSE', chips: ['Algorithms'] }] }) });
    const page = { extensionPage: false, youtubeContent: true }, own = { extensionPage: true, youtubeContent: false }, tab = { frameId: 0, tab: { id: 7 } };
    return { storage, kept, page: request => service.handleMessage(request, tab, page), own: request => service.handleMessage(request, {}, own), service };
}
const press = (more = {}) => ({ action: 'FilterTube_LectureSave', videoId: VIDEO, atMs: 61000, title: 'Graph Algorithms', channel: 'Prof Rao', width: 1280, height: 720,
    picture: `data:image/jpeg;base64,${Buffer.from(`picture ${++serial}`).toString('base64')}`, ...more });

test('a press during study saves the slide with its topic; two at once are both kept', async () => {
    const w = worker();
    const [a, b] = await Promise.all([w.page(press()), w.page(press({ atMs: 70000 }))]);
    assert.ok(a.ok && b.ok); assert.equal(w.kept.size, 2);
    const list = await w.own({ action: 'FilterTube_LectureList' });
    assert.equal(list.lectures[0].slides.length, 2); assert.equal(list.lectures[0].subject, 'Algorithms');
    assert.equal((await w.page(press({ id: a.id, atMs: 58000 }))).atMs, 58000);
    assert.equal(w.kept.size, 2, 'the replaced picture is gone');
    await w.own({ action: 'FilterTube_LectureEdit', id: a.id, change: { deleted: true } });
    assert.equal(w.kept.size, 1);
    assert.equal((await w.own({ action: 'FilterTube_LectureCount' })).count, 1);
});

test('any video saves outside study except in a child profile; in a round the Study switch decides', async () => {
    for (const state of ['OFF', 'BREAK']) {
        const w = worker({ state, slides: false });
        assert.ok((await w.page(press({ live: true }))).ok);
        const saved = (await w.own({ action: 'FilterTube_LectureList' })).lectures[0].slides[0];
        assert.deepEqual([saved.from, saved.live, saved.subject], ['watch', true, '']);
        assert.equal((await worker({ state, type: 'child' }).page(press())).error, 'not_here');
    }
    const round = worker({ type: 'child' }); await round.page(press());
    const saved = (await round.own({ action: 'FilterTube_LectureList' })).lectures[0].slides[0];
    assert.equal(saved.from, 'study'); assert.equal('live' in saved, false);
    assert.equal((await worker({ slides: false }).page(press())).error, 'not_here');
    assert.equal((await worker({ tabUrl: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' }).page(press())).error, 'not_this_video');
    assert.equal((await worker({ tabUrl: `https://www.youtube.com/shorts/${VIDEO}` }).page(press())).error, 'not_this_video');
});

test('a moment is saved without a picture when there is none or no room for it', async () => {
    const none = await worker({ state: 'OFF' }).page(press({ picture: undefined }));
    assert.deepEqual([none.ok, none.noRoom], [true, false]);
    const w = worker({ state: 'OFF', full: true }), full = await w.page(press());
    assert.deepEqual([full.ok, full.noRoom], [true, true]);
    assert.equal((await w.own({ action: 'FilterTube_LectureList' })).lectures[0].slides[0].pic, null);
    assert.equal((await worker({ state: 'OFF' }).page(press({ picture: 'data:text/html;base64,AAAA' }))).error, 'no_picture');
});

test('notes still without words can be found alone; older records count as made in study', () => {
    const { from, ...old } = slide(), written = Notes.edit(slide({ study: false }), { line: 'mine' }, 2000);
    assert.equal(Notes.inStudy(old), true); assert.equal(Notes.inStudy(written), false);
    const list = Notes.lectures([old, written]);
    assert.equal(list[0].wordless, 1);
    assert.deepEqual(Notes.find(list, '', { wordless: true })[0].slides.map(item => item.id), [old.id]);
});

test('a page can never read notes or delete them, and a locked profile stays shut', async () => {
    const w = worker(), saved = await w.page(press());
    assert.equal((await w.page({ action: 'FilterTube_LectureList' })).error, 'not_allowed');
    await w.page({ action: 'FilterTube_LectureEdit', id: saved.id, change: { deleted: true, line: 'kept' } });
    assert.equal((await w.own({ action: 'FilterTube_LectureList' })).lectures[0].slides[0].line, 'kept');
    assert.equal((await worker({ authorized: false }).own({ action: 'FilterTube_LectureList' })).error, 'profile_locked');
});

test('notes from a blocked channel or word are hidden and only counted', async () => {
    for (const settings of [{ filterKeywords: [{ pattern: 'graph', flags: 'gi' }] }, { filterChannels: [{ name: 'prof rao' }] }]) {
        const w = worker({ settings }); await w.page(press());
        const list = await w.own({ action: 'FilterTube_LectureList' });
        assert.deepEqual([list.lectures.length, list.hidden], [0, 1]);
    }
});

const tree = () => ({ schemaVersion: 4, activeProfileId: 'default', profiles: { default: { type: 'account', parentProfileId: null, name: 'Parent', settings: {},
    main: { mode: 'blocklist', channels: [], keywords: [], whitelistChannels: [], whitelistKeywords: [] }, kids: { mode: 'blocklist', strictMode: true, blockedChannels: [], blockedKeywords: [], whitelistChannels: [], whitelistKeywords: [] } } } });
async function device(extra = {}) {
    const storage = { ftProfilesV4: tree(), ftProfilesV3: { main: {}, kids: {} }, ftNanahTrustedLinks: [], ...clone(extra) };
    const box = { console, setTimeout, clearTimeout, crypto: webcrypto, TextEncoder, TextDecoder, atob, btoa,
        chrome: { runtime: { lastError: null, getManifest: () => ({ permissions: ['storage', 'unlimitedStorage'] }) }, storage: { local: {
            get(keys, done) { done(keys === null ? clone(storage) : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in storage).map(key => [key, clone(storage[key])]))); },
            set(payload, done) { Object.assign(storage, clone(payload)); done?.(); }, remove(keys, done) { [].concat(keys).forEach(key => delete storage[key]); done?.(); }, getBytesInUse(_, done) { done(1); } } } } };
    box.window = box; vm.createContext(box); installNanahStorageLock(box);
    for (const name of ['security_manager', 'shared/backup_integrity', 'settings_shared', 'shared/study_model', 'shared/lecture_notes', 'io_manager']) vm.runInContext(read(name), box);
    await box.FilterTubeSettings.loadSettings();
    return { io: box.FilterTubeIO, storage };
}

test('a backup carries lecture notes there and back, merges with newer edits here, and an app\'s backup restores too', async () => {
    const mine = { ...Notes.edit(slide(), { line: 'my line' }, 4000), ink: 1 };
    const from = await device({ ftLectureNotesV1: JSON.stringify(Notes.encode({ default: [mine], gone: [slide()] })) });
    const backup = clone(await from.io.exportV3({ scope: 'full' }));
    assert.deepEqual(backup.lectureNotes, { format: Notes.FORMAT, version: 1, profiles: { default: [mine] } });
    const newer = Notes.edit(mine, { hard: true }, 9000), extra = slide();
    const to = await device({ ftLectureNotesV1: JSON.stringify(Notes.encode({ default: [newer, extra] })) });
    await to.io.importV3(clone(backup), { strategy: 'merge', scope: 'full' });
    const got = Notes.decode(JSON.parse(to.storage.ftLectureNotesV1)).default;
    assert.equal(got.length, 2); assert.deepEqual(got.find(item => item.id === mine.id), newer);

    const phone = await device();
    await phone.io.importV3({ ...tree(), lectureNotes: backup.lectureNotes }, { strategy: 'replace', scope: 'full' });
    assert.deepEqual(Notes.decode(JSON.parse(phone.storage.ftLectureNotesV1)).default, [mine]);
    assert.equal('lectureNotes' in phone.storage.ftProfilesV4, false);
    await assert.rejects(phone.io.importV3({ ...clone(backup), integrity: undefined, lectureNotes: { format: 'other' } }, { strategy: 'merge', scope: 'full' }), /lecture notes/);
});

test('an automatic backup carries lecture notes, saved notes and playlists too, and restores them', async () => {
    const mine = slide();
    const from = await device({ ftLectureNotesV1: JSON.stringify(Notes.encode({ default: [mine], gone: [slide()] })) });
    const source = read('background');
    const start = source.indexOf('async function createAutoBackupInBackground'), end = source.indexOf('\nfunction ', start);
    let saved = null, broken = false, name = '';
    const run = async () => vm.runInNewContext(`${source.slice(start, end)}\ncreateAutoBackupInBackground('manual_test')`, {
        console: { warn() {} }, Date, JSON, Object, globalThis: { FilterTubeIO: { attachBackupPrivateData: (payload, ids) => {
            if (broken) throw new Error('unreadable'); return from.io.attachBackupPrivateData(payload, clone(ids)); } } },
        browserAPI: { downloads: { download() {} } }, DEFAULT_PROFILE_ID: 'default', sessionPinCache: new Map(),
        safeObject: value => value && typeof value === 'object' && !Array.isArray(value) ? value : {},
        normalizeString: value => typeof value === 'string' ? value.trim() : '', extractPinVerifierFromProfilesV4: () => null,
        isSessionPinCacheEntryFresh: () => false, storageGet: async () => ({}),
        readAutoBackupState: async () => ({ settings: { autoBackupEnabled: true, ftProfilesV4: tree() }, profilesV3: {}, theme: 'light' }),
        buildAutoBackupPayload: () => ({ meta: { version: 3, application: 'FilterTube', exportType: 'full' }, profilesV4: tree() }),
        downloadWithBrowserApi: async options => { name = options.filename; return { ok: true, downloadId: 1 }; }, revokeBackgroundBlobUrlLater() {}, rotateAutoBackups() {},
        URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }, setTimeout: () => 0, encodeURIComponent,
        Blob: class { constructor(parts) { saved = JSON.parse(parts.join('')); } }
    });
    await run();
    assert.deepEqual(saved.lectureNotes.profiles, { default: [mine] });
    assert.match(name, /Latest\.json$/);
    const to = await device();
    await to.io.importV3(clone(saved), { strategy: 'merge', scope: 'full' });
    assert.deepEqual(Notes.decode(JSON.parse(to.storage.ftLectureNotesV1)).default, [mine]);
    broken = true; saved = null;
    await run();
    assert.ok(saved.profilesV4, 'unreadable notes never stop the settings backup');
    assert.match(name, /Latest\.Settings-Only\.json$/, 'the last complete backup stays');
});
