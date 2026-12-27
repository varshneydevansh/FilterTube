import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { createSpots, kindOf, stringPath, arrange } = createRequire(import.meta.url)('../../js/device_kites.js');

test('a device keeps its spot while others come and go, and none share one', () => {
    const place = createSpots();
    const first = place(['tv', 'phone', 'tablet']);
    assert.equal(new Set(first.values()).size, 3);
    const more = place(['laptop', 'tv', 'phone', 'tablet', 'e', 'f', 'g', 'h']);
    for (const id of ['tv', 'phone', 'tablet']) assert.equal(more.get(id), first.get(id));
    assert.equal(more.size, 5);
    assert.equal(new Set(more.values()).size, 5);
    assert.equal(place(['phone']).get('phone'), first.get('phone'));
});

test('the picture follows the saved name', () => {
    assert.equal(kindOf('Living room TV'), 'tv');
    assert.equal(kindOf('Kids iPad'), 'tablet');
    assert.equal(kindOf('Chrome on Mac'), 'browser');
    assert.equal(kindOf('Pixel 6a'), 'phone');
});

test('the kites script loads before the dashboard that uses it', () => {
    const html = readFileSync(new URL('../../html/tab-view.html', import.meta.url), 'utf8');
    assert.ok(html.indexOf('js/device_kites.js') > 0);
    assert.ok(html.indexOf('js/device_kites.js') < html.indexOf('src="../js/tab-view.js'));
});

test('the sixth device goes to the list, and two profiles on one device get their own spots', () => {
    const button = (id, profileId = '') => ({ dataset: { familyDeviceId: id, profileId }, querySelector: () => ({ textContent: id }) });
    const strip = { children: [button('a', 'one'), button('a', 'two'), ...'bcde'.split('').map(id => button(id))] };
    arrange(strip);
    const spots = strip.children.map(child => child.dataset.spot);
    assert.equal(new Set(spots.slice(0, 5)).size, 5);
    assert.equal(spots[5], undefined);
});

test('a string runs from the hand to the name tag', () => {
    const path = stringPath({ x: 100, y: 200 }, { x: 40, y: 90 }, 0, false);
    assert.ok(path.startsWith('M100 200C'));
    assert.ok(path.endsWith(' 40 90'));
});
