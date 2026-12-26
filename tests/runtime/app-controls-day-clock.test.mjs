import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Web = require('../../js/shared/app_controls_web.js');
globalThis.FilterTubeAppControlsWeb = Web;
const Counter = require('../../js/shared/web_short_counter.js');
const Clock = require('../../js/shared/web_day_clock.js');
const { createWebControls } = require('../../js/app_controls_web_background.js');

const HOUR = 3600000;
const MIN = 60000;
const at = (h, m = 0, day = 23) => new Date(2026, 11, day, h, m).getTime();
const reel = n => `https://www.instagram.com/reels/VIDEO${String(n).padStart(3, '0')}/`;
const cap = n => ({ version: 1, enabled: true, appRules: [], surfaceRules: [],
    focusShield: { surfaceRules: [{ platform: 'INSTAGRAM', surface: 'REELS', action: 'ALLOW', appliesIn: ['ALWAYS'], dailyReelCap: n }] } });

/** `real` is true time, `shift` how far the computer's clock was moved, `net` whether the network answers. */
function harness(appControls, start = at(10)) {
    const env = { real: start, shift: 0, net: true, asked: 0, boot: 1, bootAt: start, updates: [], tabs: {}, local: {}, session: {} };
    const area = bag => ({ get: async key => ({ [key]: structuredClone(bag[key]) }), set: async items => { Object.assign(bag, structuredClone(items)); } });
    const event = { addListener() {} };
    const api = {
        runtime: { getURL: p => `chrome-extension://x/${p}` },
        storage: { local: area(env.local), session: area(env.session) },
        tabs: { get: async id => env.tabs[id], update: async (id, change) => { env.updates.push(change.url); return {}; },
            query: async () => Object.values(env.tabs), sendMessage: async () => {}, onUpdated: event, onActivated: event, onRemoved: event },
        windows: { get: async () => ({ focused: true }) },
        alarms: { get: async () => null, create: async () => {}, clear: async () => {}, onAlarm: event }
    };
    const make = () => createWebControls({
        api, Web, Counter, Clock, now: () => env.real + env.shift,
        monotonic: () => ({ mono: env.real - env.bootAt, boot: `b${env.boot}` }),
        networkTime: async () => { env.asked += 1; return env.net ? env.real : null; },
        getSettings: async () => ({ profileId: 'default', appControls, context: 'FREE' })
    });
    env.controls = make();
    /** The browser put the worker to sleep and woke it again. */
    env.sleep = () => { env.boot += 1; env.bootAt = env.real; env.controls = make(); };
    env.blocked = async n => {
        const tab = { id: 1, url: reel(n), active: true, windowId: 1 };
        env.tabs[1] = tab;
        return Boolean(await env.controls.onUpdated(1, { url: tab.url }, tab));
    };
    env.useUp = async () => { assert.equal(await env.blocked(1), false); assert.equal(await env.blocked(2), true); };
    return env;
}

for (const asleep of [false, true]) {
    test(`moving the date forward gives no new allowance (${asleep ? 'worker asleep' : 'worker awake'})`, async () => {
        const env = harness(cap(1));
        await env.useUp();
        env.shift = 24 * HOUR;
        env.real += MIN;
        if (asleep) env.sleep();
        assert.equal(await env.blocked(3), true);
        env.net = false;
        env.real += 2 * MIN;
        if (asleep) env.sleep();
        assert.equal(await env.blocked(4), true, 'also when the network can\'t be asked');
        env.shift = 0;
        env.net = true;
        env.real += 2 * MIN;
        if (asleep) env.sleep();
        assert.equal(await env.blocked(5), true, 'and after it is put back');
    });
}

test('a real new day starts a new allowance, checked with the network once', async () => {
    const env = harness(cap(1));
    await env.useUp();
    env.real += 24 * HOUR;
    env.sleep();
    assert.equal(await env.blocked(3), false);
    assert.equal(env.asked, 1);
    assert.equal(await env.blocked(4), true);
    assert.equal(env.asked, 1);
});

test('midnight starts a new allowance for a browser that stayed awake', async () => {
    const env = harness(cap(1), at(23, 50));
    await env.useUp();
    env.real += 20 * MIN;
    assert.equal(await env.blocked(3), false);
    assert.equal(env.asked, 0);
});

test('a network that never answers can\'t keep yesterday\'s limit forever', async () => {
    const env = harness(cap(1));
    await env.useUp();
    env.net = false;
    env.real += 24 * HOUR;
    env.sleep();
    let tries = 0;
    while (await env.blocked(10 + tries)) { env.real += MIN; tries += 1; assert.ok(tries < 15); }
    assert.equal(tries, Clock.MAX_MISSES - 1);
});

test('a computer that really slept is believed once the network agrees', async () => {
    const env = harness(cap(1));
    await env.useUp();
    // performance.now can stop while the computer sleeps: wall time runs on, the worker does not restart.
    env.bootAt += 23 * HOUR;
    env.real += 24 * HOUR;
    assert.equal(await env.blocked(3), false);
});

test('Quick lock doesn\'t end early when the clock is moved', async () => {
    const ac = { ...cap(1), focusShield: { enabled: true, quickLockUntilMs: at(12), websiteRules: [{ pattern: 'instagram.com', appliesIn: ['ALWAYS'], enabled: true }] } };
    const env = harness(ac);
    assert.equal(await env.blocked(1), true);
    env.shift = 3 * HOUR;
    env.real += 10 * MIN;
    env.sleep();
    assert.ok(await env.controls.lockTime() < at(12));
    assert.equal(await env.blocked(2), true);
    env.shift = 0;
    env.real = at(12, 30);
    assert.ok(await env.controls.lockTime() >= at(12));
});

test('another time zone does not start a new allowance', () => {
    let state = Clock.look(null, { wall: at(10), mono: 0, boot: 'a' }).state;
    // A jump of the local date alone: the key is ahead, but 23 hours have not passed.
    state = { ...state, key: '2026-12-22', startedAt: at(0) };
    const seen = Clock.look(state, { wall: at(11), mono: HOUR, boot: 'a' });
    assert.equal(seen.state.key, '2026-12-22');
    assert.equal(Clock.dayKey(seen.dayMs), '2026-12-22');
});

test('normal use saves nothing new and never asks', () => {
    let state = Clock.look(null, { wall: at(10), mono: 0, boot: 'a' }).state;
    for (let i = 1; i < 30; i += 1) {
        const seen = Clock.look(state, { wall: at(10, i), mono: i * MIN, boot: 'a' });
        assert.equal(seen.ask, false);
        assert.equal(seen.changed, false);
        state = seen.state;
    }
});
