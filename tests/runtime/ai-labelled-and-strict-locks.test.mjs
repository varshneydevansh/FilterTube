import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Memory = require('../../js/shared/ai_labelled_videos.js');
const Study = require('../../js/shared/study_model.js');
const Web = require('../../js/shared/app_controls_web.js');
const read = file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function detector() {
    const source = read('js/filter_logic.js');
    const code = source.slice(source.indexOf('    const AI_LABELS'), source.indexOf('    // UTILITY FUNCTIONS'));
    const sent = [];
    const context = vm.createContext({ window: { postMessage: message => sent.push(message.payload.videoId) } });
    vm.runInContext(`${code}\nglobalThis.harvest = harvestAiDisclosure;`, context);
    return { harvest: context.harvest, sent };
}

const made = text => [{ engagementPanelSectionListRenderer: { content: { items: [
    { howThisWasMadeSectionViewModel: { sectionTitle: { content: 'How this was made' }, bodyHeader: { content: text } } }
] } } }];
const watch = (videoId, engagementPanels) => ({ currentVideoEndpoint: { watchEndpoint: { videoId } }, engagementPanels });

test('the platform\'s own AI label is found on watch and short-video responses', () => {
    const { harvest, sent } = detector();
    harvest(watch('aaaaaaaaaaa', made('Altered or synthetic content')));
    harvest([{ response: watch('bbbbbbbbbbb', made('Sound or visuals were significantly edited or digitally generated. Learn more')) }]);
    harvest({ overlay: { reelPlayerOverlayRenderer: { badge: { content: 'Altered or synthetic content' }, like: { target: { videoId: 'ccccccccccc' } } } } });
    harvest(watch('aaaaaaaaaaa', made('Altered or synthetic content')));
    assert.deepEqual(sent, ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc'], 'each once');
});

// Shapes and link seen on the live site; the link is the same in every language.
const help = article => ({ content: 'Mehr dazu', commandRuns: [{ onTap: { innertubeCommand: { urlEndpoint: { url: `https://support.google.com/youtube/answer/${article}?hl=de` } } } }] });
const sheet = article => [{ content: { listItemViewModel: { title: { content: 'So wurde das erstellt' }, onTap: { inlineContent: { sheetViewModel: { paragraphs: [help(article)] } } } } } }];
const section = article => [{ items: [{ howThisWasMadeSectionViewModel: { bodyHeader: { content: 'Mit KI erstellt' }, bodyText: help(article) } }] }];

test('today\'s label is found in any language, and other notes are not', () => {
    const { harvest, sent } = detector();
    harvest(watch('aaaaaaaaaaa', sheet('15447836')));
    harvest(watch('bbbbbbbbbbb', made('Sounds or visuals were altered or fully generated. Learn more')));
    const signIn = id => ({ button: { signInEndpoint: { nextEndpoint: { watchEndpoint: { videoId: id } } } } });
    harvest({ overlay: { reelPlayerOverlayRenderer: { a: signIn('ccccccccccc'), related: { watchEndpoint: { videoId: 'xxxxxxxxxxx' } } } }, engagementPanels: section('15447836') });
    harvest(watch('ddddddddddd', sheet('15569972')));
    harvest(watch('eeeeeeeeeee', sheet('15446725')));
    harvest(watch('fffffffffff', [{ expandableVideoDescriptionBodyRenderer: help('15447836') }]));
    assert.deepEqual(sent, ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
});

test('words about AI, or another "How this was made" note, are not the label', () => {
    const { harvest, sent } = detector();
    harvest(watch('aaaaaaaaaaa', made('Captured with a camera')));
    harvest(watch('bbbbbbbbbbb', [{ description: { content: 'Altered or synthetic content explained #ai' } }]));
    harvest({ overlay: { reelPlayerOverlayRenderer: { title: 'Synthetic content is made with AI', like: { target: { videoId: 'ccccccccccc' } } } } });
    harvest({ contents: made('Altered or synthetic content') });
    harvest(null);
    assert.deepEqual(sent, []);
});

test('remembered videos are kept per profile, bounded and saved', async () => {
    let saved = { [Memory.KEY]: { child: ['aaaaaaaaaaa', 'bad id'] } };
    const io = { read: async key => saved[key], write: async (key, value) => { saved = { [key]: value }; } };
    const memory = Memory.create(io);
    assert.equal(await memory.remember('mum', 'bbbbbbbbbbb'), true);
    assert.equal(await memory.remember('mum', 'bbbbbbbbbbb'), false);
    assert.equal(await memory.remember('mum', 'nope'), false);
    assert.deepEqual(memory.list('child'), ['aaaaaaaaaaa']);
    for (let i = 0; i < Memory.MAX; i++) await memory.remember('mum', String(i).padStart(11, '0'));
    assert.equal(memory.list('mum').length, Memory.MAX);
    assert.ok(!memory.list('mum').includes('bbbbbbbbbbb'), 'the oldest goes first');
    const again = Memory.create(io);
    await again.load();
    assert.equal(again.list('mum').length, Memory.MAX);
});

test('Firefox loads the memory, and phones never receive a switch they would refuse', () => {
    assert.ok(JSON.parse(read('manifest.firefox.json')).background.scripts.includes('js/shared/ai_labelled_videos.js'));
    assert.match(read('js/content_controls_catalog.js'), /key: 'hideAiLabelled'/);
    // Released phones refuse a settings sync that carries a switch they don't list.
    assert.doesNotMatch(read('js/personal_sync.js'), /hideAiLabelled/);
});

test('a strict timer set on a phone counts here', () => {
    const now = 1_000_000;
    const strict = until => ({ accountability: { mode: 'STRICT_TIMER', strictLockedUntilMs: until } });
    assert.equal(Web.isStrictActive(strict(now + 1), now), true);
    assert.equal(Web.isStrictActive(strict(now - 1), now), false);
    assert.equal(Web.isStrictActive({ accountability: { mode: 'PARTNER_LOCK', strictLockedUntilMs: now + 1 } }, now), false);
    assert.equal(Web.isStrictActive({ strictModeEnabled: true }, now), true);
    assert.equal(Web.isStrictActive(null, now), false);
});

const NOW = 1_000_000;
const study = (focusShield, more = {}) => ({ version: 1, activePackIds: [], appControls: { version: 1, enabled: true, focusShield, ...more } });
const merged = (mine, theirs, options = {}) => plain(Study.mergeStudy(mine, theirs, { now: NOW, ...options })).appControls;
const timer = until => ({ accountability: { mode: 'STRICT_TIMER', strictLockedUntilMs: until } });

test('older rules from another device neither drop nor shorten a running lock', () => {
    const mine = study({ quickLockUntilMs: NOW + 60_000, websiteRules: [{ pattern: 'a.com' }] });
    for (const until of [0, NOW + 10_000]) {
        const out = merged(mine, study({ quickLockUntilMs: until }));
        assert.equal(out.focusShield.quickLockUntilMs, NOW + 60_000);
        assert.equal(out.focusShield.websiteRules.length, 1, 'the rules under the lock stay');
    }
    assert.equal(merged(study(timer(NOW + 60_000)), study({})).focusShield.accountability.strictLockedUntilMs, NOW + 60_000);
});

test('a longer lock, a finished one and a properly ended one follow the other device', () => {
    const mine = study({ quickLockUntilMs: NOW + 60_000 });
    assert.equal(merged(mine, study({ quickLockUntilMs: NOW + 90_000 })).focusShield.quickLockUntilMs, NOW + 90_000);
    assert.equal(merged(study({ quickLockUntilMs: NOW - 1 }), study({})).focusShield.quickLockUntilMs, undefined);
    const ended = merged(mine, study({ quickLockUntilMs: 0, quickLockEnded: [NOW + 60_000] }));
    assert.equal(ended.focusShield.quickLockUntilMs, undefined);
    assert.deepEqual(ended.focusShield.quickLockEnded, [NOW + 60_000]);
    const back = merged(study({ quickLockEnded: [NOW + 60_000] }), study({ quickLockUntilMs: NOW + 60_000 }));
    assert.equal(back.focusShield.quickLockUntilMs, undefined, 'an old copy can\'t bring it back');
    const strict = merged(study({ strictEnded: [NOW + 60_000] }), study(timer(NOW + 60_000)));
    assert.equal(strict.focusShield.accountability, undefined, 'the ended timer is gone');
});

test('Move account carries the other device\'s rules, and a parent\'s rules stay', () => {
    const mine = study({ quickLockUntilMs: NOW + 60_000 });
    assert.equal(merged(mine, study({ quickLockUntilMs: 0 }), { carryLock: true }).focusShield.quickLockUntilMs, 0);
    const parents = study({ websiteRules: [{ pattern: 'a.com' }] }, { setByParentId: 'mum' });
    assert.equal(merged(parents, study({ websiteRules: [] })).setByParentId, 'mum');
    assert.equal(merged(study({}, {}), { version: 1, activePackIds: [] }).enabled, true, 'a copy without App controls changes nothing');
});

/** Runs the real background script over `store`; every browser API it doesn't need does nothing. */
function background(store) {
    const noop = new Proxy(function () {}, { get: (_, key) => key === Symbol.toPrimitive ? () => '' : key === 'then' ? undefined : noop, apply: () => undefined });
    const get = (keys, done) => {
        const wanted = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || store);
        const found = plain(Object.fromEntries(wanted.filter(key => key in store).map(key => [key, store[key]])));
        return done ? void queueMicrotask(() => done(found)) : Promise.resolve(found);
    };
    const set = (values, done) => { Object.assign(store, plain(values)); return done ? void queueMicrotask(done) : Promise.resolve(); };
    const area = { get, set, remove: (_, done) => done ? void done() : Promise.resolve() };
    const named = values => new Proxy(values, { get: (target, key) => key in target ? target[key] : noop });
    const runtime = named({ id: 'test', getURL: file => file, getManifest: () => ({ version: '0', manifest_version: 3 }), lastError: undefined });
    const chrome = named({ runtime, storage: named({ local: area, session: area }) });
    const quiet = { log() {}, info() {}, debug() {}, warn() {}, error() {} };
    const context = vm.createContext({ chrome, console: quiet, crypto: globalThis.crypto, URL, TextEncoder, TextDecoder, AbortController, queueMicrotask,
        setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, fetch: () => Promise.reject(new Error('offline')), addEventListener() {} });
    context.self = context;
    context.importScripts = (...files) => files.forEach(file => vm.runInContext(read(`js/${file}`), context, { filename: file }));
    vm.runInContext(read('js/background.js'), context, { filename: 'background.js' });
    return context;
}

test('the settings are really built, with labelled videos blocked only for a profile that asks', async () => {
    const profile = hideAiLabelled => ({ type: 'account', name: 'x', settings: { hideAiLabelled }, main: { mode: 'blocklist', channels: [], keywords: [], videoIds: ['zzzzzzzzzzz'] }, kids: {} });
    const build = async on => {
        const context = background({
            ftProfilesV4: { schemaVersion: 4, activeProfileId: 'default', profiles: { default: profile(on) } },
            [Memory.KEY]: { default: ['aaaaaaaaaaa'], other: ['bbbbbbbbbbb'] }
        });
        return Promise.race([
            vm.runInContext("getCompiledSettings({}, 'main', true)", context),
            new Promise((_, reject) => setTimeout(() => reject(new Error('never finished')), 3000))
        ]);
    };
    const on = await build(true);
    assert.equal(on.hideAiLabelled, true);
    assert.deepEqual(plain(on.blockedVideoIds).sort(), ['aaaaaaaaaaa', 'zzzzzzzzzzz']);
    assert.deepEqual(plain((await build(false)).blockedVideoIds), ['zzzzzzzzzzz']);
});

test('the switch alone is enough for page data to be read', () => {
    for (const file of ['js/seed.js', 'js/injector.js', 'js/content_bridge.js']) {
        assert.match(read(file), /\|\| settings\.hideAllShorts === true\s*\|\| settings\.hideAiLabelled === true/, file);
    }
});
