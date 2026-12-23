import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Web = require('../../js/shared/app_controls_web.js');
globalThis.FilterTubeAppControlsWeb = Web;
const Counter = require('../../js/shared/web_short_counter.js');
const { createWebControls } = require('../../js/app_controls_web_background.js');
const Ask = require('../../js/shared/ask_parent.js');

const at = (h, m = 0, day = 23) => new Date(2026, 11, day, h, m).getTime();
const reel = n => `https://www.instagram.com/reels/VIDEO${String(n).padStart(3, '0')}/`;

function harness(appControls, { grant = false, start = at(10) } = {}) {
    const env = { now: start, appControls, context: 'FREE', profileId: 'default', grant, updates: [], usage: [], messages: [], alarms: {}, tabs: {}, local: {}, session: {}, focused: true };
    const area = bag => ({ get: async key => ({ [key]: structuredClone(bag[key]) }), set: async items => { Object.assign(bag, structuredClone(items)); } });
    const event = { addListener() {} };
    const api = {
        runtime: { getURL: p => `chrome-extension://x/${p}` },
        storage: { local: area(env.local), session: area(env.session) },
        tabs: {
            get: async id => env.tabs[id], update: async (id, change) => { env.updates.push([id, change.url]); return {}; },
            query: async () => Object.values(env.tabs).filter(t => t.active), sendMessage: async (id, m) => { env.messages.push(m); },
            onUpdated: event, onActivated: event, onRemoved: event
        },
        windows: { get: async () => ({ focused: env.focused }) },
        alarms: { get: async n => env.alarms[n], create: async (n, o) => { env.alarms[n] = o; }, clear: async n => { delete env.alarms[n]; }, onAlarm: event }
    };
    const make = () => createWebControls({
        api, Web, Counter, now: () => env.now,
        getSettings: async () => ({ profileId: env.profileId, appControls: env.appControls, context: env.context }),
        askState: async () => ({ activeGrant: env.grant ? { target: 'x' } : null }),
        recordUsage: async u => { env.usage.push(u); }
    });
    env.controls = make();
    env.restart = () => { env.controls = make(); };
    env.open = (url, { id = 1, active = true } = {}) => {
        env.tabs[id] = { id, url, active, windowId: 1 };
        return env.controls.onUpdated(id, { url }, env.tabs[id]);
    };
    env.minute = () => { env.now += 60000; return env.controls.onAlarm({ name: 'filtertube-web-controls-minute' }); };
    return env;
}
const on = (focusShield = {}, extra = {}) => ({ version: 1, enabled: true, appRules: [], surfaceRules: [], ...extra, ...(Object.keys(focusShield).length ? { focusShield } : {}) });
const cap = n => ({ surfaceRules: [{ platform: 'INSTAGRAM', surface: 'REELS', action: 'ALLOW', appliesIn: ['ALWAYS'], dailyReelCap: n }] });

test('one video is recognised by its address on every supported site, and feeds without one are not', () => {
    const cases = {
        'https://www.youtube.com/shorts/abcDEF12345?feature=share': 'youtube.shorts',
        'https://www.instagram.com/reels/C1abcdef/': 'instagram.reels',
        'https://www.instagram.com/someone/reel/C1abcdef/': 'instagram.reels',
        'https://www.facebook.com/reel/123456789': 'facebook.reels',
        'https://www.tiktok.com/@name/video/7300000000000000000': 'tiktok.reels',
        'https://www.snapchat.com/spotlight/W7_abcdef': 'snapchat.spotlight'
    };
    for (const [url, surface] of Object.entries(cases)) assert.equal(Counter.videoOf(url)?.surface, surface, url);
    for (const url of ['https://www.tiktok.com/foryou', 'https://www.instagram.com/reels/', 'https://www.instagram.com/reels/audio/123456/', 'https://www.youtube.com/watch?v=abcDEF12345', 'https://example.com/shorts/abcDEF12345']) assert.equal(Counter.videoOf(url), null, url);
});

test('a day that was not counted is null and never 0', () => {
    const state = Counter.normalizeState(null);
    Counter.markCounting(state, true, at(0, 0, 22));
    assert.equal(Counter.countOn(state, '2026-12-22', at(9, 0, 22)), 0);
    Counter.markCounting(state, false, at(12, 0, 22));
    assert.equal(Counter.countOn(state, '2026-12-22', at(12, 59, 22)), 0, 'up to an hour off is still a counted day');
    assert.equal(Counter.countOn(state, '2026-12-22', at(13, 1, 22)), null);
    Counter.markCounting(state, true, at(0, 30, 23));
    assert.equal(Counter.countOn(state, '2026-12-22', at(9)), null);
    assert.equal(Counter.countOn(state, '2026-12-23', at(9)), 0, 'half an hour off this morning');
    assert.deepEqual(Counter.week(state, at(9)).map(d => d.count), [null, null, null, null, null, null, 0]);
});

test('turning App controls on late in the first day does not claim the whole day', () => {
    const state = Counter.normalizeState(null);
    Counter.markCounting(state, true, at(15));
    assert.equal(Counter.countOn(state, '2026-12-23', at(16)), null);
});

test('short videos are counted with no rule at all, once each, and survive a browser restart', async () => {
    const env = harness(on(), { start: at(0, 10) });
    await env.open(reel(1));
    await env.open(reel(2));
    await env.open(reel(1));
    await env.open('https://www.instagram.com/direct/');
    env.restart();
    await env.open('https://www.tiktok.com/@a/video/7300000000000000000');
    assert.equal((await env.controls.today()).today, 3);
    assert.deepEqual(env.updates, [], 'counting never blocks or covers anything');
    assert.equal(JSON.stringify(env.local).includes('VIDEO001'), false, 'no video ID reaches the disk');
});

test('a video opened in a background tab counts only when it is looked at', async () => {
    const env = harness(on(), { start: at(0, 10) });
    await env.open(reel(1), { id: 2, active: false });
    assert.equal((await env.controls.today()).today, 0);
    env.tabs[2].active = true;
    await env.controls.onActivated({ tabId: 2 });
    assert.equal((await env.controls.today()).today, 1);
});

test('nothing is counted or blocked while App controls is off, and today says so', async () => {
    const env = harness({ ...on({ websiteRules: [{ pattern: 'reddit.com', appliesIn: ['ALWAYS'] }] }), enabled: false });
    await env.open('https://www.reddit.com/r/all');
    await env.open(reel(1));
    assert.deepEqual(env.updates, []);
    const today = await env.controls.today();
    assert.equal(today.counting, false);
    assert.equal(today.today, null);
});

test('a daily limit allows N videos, blocks the next one and holds after a restart', async () => {
    const env = harness(on(cap(2)), { start: at(0, 10) });
    await env.open(reel(1));
    await env.open(reel(2));
    assert.deepEqual(env.updates, []);
    env.restart();
    await env.open(reel(3));
    assert.deepEqual(env.updates, [[1, 'chrome-extension://x/html/blocked.html']]);
    const state = await env.controls.blockedState(1);
    assert.equal(state.decision.reason, 'daily_cap');
    assert.equal(state.decision.dailyReelCap, 2);
    assert.equal((await env.controls.today()).today, 2, 'the blocked video was not watched');
    env.now = at(0, 5, 24);
    assert.equal((await env.controls.blockedState(1)).openUrl, reel(3), 'a new day opens it again');
});

test('website rules work on other sites and "Go back" returns to the last allowed page', async () => {
    const env = harness(on({ websiteRules: [{ pattern: 'reddit.com', appliesIn: ['ALWAYS'] }] }));
    await env.open('https://example.com/page');
    await env.open('https://old.reddit.com/r/all');
    assert.equal(env.updates.length, 1);
    assert.deepEqual(env.usage, [{ target: 'reddit.com', blocks: 1 }], 'a site no rule names is never recorded');
    assert.equal(JSON.stringify(env.local).includes('example.com'), false);
    await env.controls.leave(1);
    assert.deepEqual(env.updates[1], [1, 'https://example.com/page']);
});

test('a study-only website rule follows the study period', async () => {
    const env = harness(on({ websiteRules: [{ pattern: 'reddit.com', appliesIn: ['STUDY_PERIOD'] }] }));
    await env.open('https://reddit.com/');
    assert.equal(env.updates.length, 0);
    env.context = 'STUDY';
    await env.controls.recheck();
    assert.equal(env.updates.length, 1);
});

test('group minutes tick only while the site is in front, then block, and app names cover their website', async () => {
    const env = harness(on({ appGroups: [{ id: 'g', name: 'Social', packages: ['com.instagram.android', 'reddit.com'], mode: 'dailyMinutes', dailyLimitMinutes: 2, appliesIn: ['ALWAYS'] }] }));
    await env.open('https://www.instagram.com/');
    assert.ok(env.alarms['filtertube-web-controls-minute']);
    await env.minute();
    env.focused = false;
    await env.minute();
    env.focused = true;
    await env.controls.onActivated({ tabId: 1 });
    assert.equal(env.updates.length, 0);
    await env.open('https://www.reddit.com/', { id: 1 });
    await env.minute();
    assert.equal(env.updates.length, 1);
    assert.equal((await env.controls.blockedState(1)).decision.groupMode, 'dailyMinutes');
    await env.open('https://example.com/');
    assert.equal(env.alarms['filtertube-web-controls-minute'], undefined, 'no wake-ups on a site without a rule');
});

test('Start focus pauses short videos and blocked sites until it ends', async () => {
    const env = harness(on({ enabled: true, quickLockUntilMs: at(10, 15), websiteRules: [{ pattern: 'reddit.com', appliesIn: ['STUDY_PERIOD'] }] }));
    await env.open('https://reddit.com/');
    assert.equal((await env.controls.blockedState(1)).decision.quickLockRemainingMinutes, 15);
    env.now = at(10, 16);
    assert.equal((await env.controls.blockedState(1)).openUrl, 'https://reddit.com/');
});

test('a parent\'s extra time opens the site', async () => {
    const env = harness(on({ websiteRules: [{ pattern: 'reddit.com', appliesIn: ['ALWAYS'] }] }), { grant: true });
    await env.open('https://reddit.com/');
    assert.equal(env.updates.length, 0);
});

test('the video site is told the decision and never replaced', async () => {
    const env = harness(on({ surfaceRules: [{ platform: 'YOUTUBE', surface: 'SHORTS', action: 'ALLOW', dailyReelCap: 0 }] }));
    await env.open('https://www.youtube.com/shorts/abcDEF12345');
    assert.equal(env.updates.length, 0);
    assert.equal(env.messages.at(-1).decision.reason, 'daily_cap');
});

test('only the extension\'s own pages and the video site\'s top frame get an answer', async () => {
    const env = harness(on());
    const ask = (action, sender, trust) => env.controls.handleMessage({ action }, sender, trust);
    for (const action of ['FilterTube_WebControlsToday', 'FilterTube_WebControlsBlocked', 'FilterTube_WebControlsLeave']) {
        assert.equal((await ask(action, { tab: { id: 1 } }, { youtubeContent: true })).error, 'untrusted_sender');
    }
    assert.equal((await ask('FilterTube_WebControlsCheck', { tab: { id: 1 } }, {})).error, 'untrusted_sender');
    assert.equal((await ask('FilterTube_WebControlsCheck', { frameId: 4, tab: { id: 1 } }, { youtubeContent: true })).error, 'untrusted_sender');
    assert.equal(ask('FilterTube_Other', {}, { extensionPage: true }), null);
});

test('a child\'s report leaves out a count that was not made, both ways', () => {
    const report = count => Ask.reportFrom(Ask.reportJson({ childProfileId: 'c', generatedAt: at(10), scrollBattle: { date: '2026-12-23', todayShortVideos: count, streakDays: 2 } }));
    assert.equal(report(4).scrollBattle.todayShortVideos, 4);
    assert.equal(report(0).scrollBattle.todayShortVideos, 0);
    assert.equal('todayShortVideos' in report(null).scrollBattle, false);
    assert.equal(Ask.reportFrom(Ask.reportJson({ childProfileId: 'c', generatedAt: at(10) })).scrollBattle, undefined);
});

test('every browser loads the evaluator, the counter and the controller', () => {
    const worker = fs.readFileSync('js/background.js', 'utf8');
    const firefox = JSON.parse(fs.readFileSync('manifest.firefox.json', 'utf8')).background.scripts;
    for (const file of ['shared/app_controls_web.js', 'shared/web_short_counter.js', 'app_controls_web_background.js']) {
        assert.ok(worker.includes(`'${file}'`), file);
        assert.ok(firefox.includes(`js/${file}`) && firefox.indexOf(`js/${file}`) < firefox.indexOf('js/background.js'), file);
    }
    for (const name of ['manifest.json', 'manifest.chrome.json', 'manifest.opera.json', 'manifest.firefox.json']) {
        const scripts = JSON.parse(fs.readFileSync(name, 'utf8')).content_scripts.flatMap(s => s.js || []);
        assert.ok(scripts.indexOf('js/shared/app_controls_web.js') > -1, name);
        assert.ok(scripts.indexOf('js/shared/app_controls_web.js') < scripts.indexOf('js/content/study_overlay.js'), name);
    }
});
