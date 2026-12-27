import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { createSpots, kindOf, arrange } = createRequire(import.meta.url)('../../js/device_radar.js');

test('a device keeps its spot while others come and go, and none share one', () => {
    const place = createSpots();
    const first = place(['tv', 'phone', 'tablet']);
    assert.equal(new Set(first.values()).size, 3);
    const more = place(['laptop', 'tv', 'phone', 'tablet', 'e', 'f', 'g', 'h']);
    for (const id of ['tv', 'phone', 'tablet']) assert.equal(more.get(id), first.get(id));
    assert.equal(more.size, 6);
    assert.equal(new Set(more.values()).size, 6);
    assert.equal(place(['phone']).get('phone'), first.get('phone'));
});

test('the picture follows the saved name', () => {
    assert.equal(kindOf('Living room TV'), 'tv');
    assert.equal(kindOf('Kids iPad'), 'tablet');
    assert.equal(kindOf('Chrome on Mac'), 'browser');
    assert.equal(kindOf('Pixel 6a'), 'phone');
});

test('the radar script loads before the dashboard that uses it', () => {
    const html = readFileSync(new URL('../../html/tab-view.html', import.meta.url), 'utf8');
    assert.ok(html.indexOf('js/device_radar.js') > 0);
    assert.ok(html.indexOf('js/device_radar.js') < html.indexOf('src="../js/tab-view.js'));
});

test('the seventh device goes to the list, and two profiles on one device get their own spots', () => {
    const button = (id, profileId = '') => ({ dataset: { familyDeviceId: id, profileId }, querySelector: () => ({ textContent: id }) });
    const strip = { children: [button('a', 'one'), button('a', 'two'), ...'bcdef'.split('').map(id => button(id))] };
    arrange(strip);
    const spots = strip.children.map(child => child.dataset.spot);
    assert.equal(new Set(spots.slice(0, 6)).size, 6);
    assert.equal(spots[6], undefined);
});
