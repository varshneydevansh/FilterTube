import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../../js/shared/friend_protocol.js');
const { createFriends, due } = require('../../js/friends_ui.js');

const NOW = new Date(2026, 11, 22, 12).getTime();
const TODAY = '2026-12-22';
const day = (d, s, f = 0, k = 0) => ({ d, ...(s === null ? {} : { s }), f, k });

/** Fixed values from docs/app/app-controls/SIMPLE_LAYOUT_AND_FRIENDS.md §5.2, the same ones Android and iOS check. */
test('keys, check digits and a sealed name match Android and iOS exactly', async () => {
    const privA = 'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQGhRANCAARv8DuUkkHOHa3UNRnmlg4KhbQaaaBcMoEDqivOFZTKFjxPdTpVvwHcU/bAsMfu54tAxv99JaluIoK5ic73HBRK';
    const pubA = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEb/A7lJJBzh2t1DUZ5pYOCoW0GmmgXDKBA6orzhWUyhY8T3U6Vb8B3FP2wLDH7ueLQMb/fSWpbiKCuYnO9xwUSg==';
    const pubB = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEVQ9HEAPz35fD31Bqx5f2ch+xoft7j2+D0iRJimXIjiQTYJPXAS5QmnNxXL0LAKPMD/S1wBs/+hlqsfsycDa45g==';
    const inviter = { friendId: '11'.repeat(16), pub: pubA, nonce: 'aa'.repeat(16) };
    const joiner = { friendId: '22'.repeat(16), pub: pubB, nonce: 'bb'.repeat(16) };
    const key = await P.deriveKey(privA, pubB, inviter.friendId, joiner.friendId);
    assert.equal(key, 'iFoNJSHx/F7uzsboj6rUnY0P3aqgM5ilRjrm9cEINrM=');
    assert.equal(await P.commitment(joiner), '074389bd0a9c925ead93e04d0bbac1c79fbb113a756ae55cd0b1cf3478ad60df');
    assert.equal(await P.checkCode(inviter, joiner), '226998');
    const box = { iv: 'AAECAwQFBgcICQoL', ct: 'pL2i46+ujgb1VdmyQfxO476GPq0/9difPdscF6PH/Wz1bdlu4JOB5rj9eU07eLWjQLCWp7j4EzsLyOugcKs36jfJnSOZYTf2mvG52H2YUd5Y/FeaEsWrPqctGouKdbg82TvvqSUKkMYjGxqQA+Vmpg==' };
    assert.equal(await P.openName(key, inviter, joiner, false, box), 'Asha');
    assert.equal(await P.openName(key, inviter, joiner, true, box), null);
});

test('anything that is not exactly a friend message is refused', async () => {
    const hello = P.helloMessage(P.newHello(await P.newIdentity()));
    assert.ok(P.parse(hello));
    for (const bad of [null, [], {}, { type: 'ft_ring', v: 1 }, { type: 'policy_update', v: 1, scopes: ['filters'] }, { type: P.TYPE.STATS, v: 2 },
        { type: P.TYPE.STATS, v: 1, from: 'not-hex', box: {} }, { ...hello, name: 'Asha' }, { type: P.TYPE.PAIRED, v: 1 },
        { type: P.TYPE.PAIRED, v: 1, box: {}, pad: 'x'.repeat(8000) }]) assert.equal(P.parse(bad), null, JSON.stringify(bad)?.slice(0, 80));
});

test('days are checked whole, kept to the window, and a partial count is never a real one', () => {
    assert.deepEqual(P.sanitizeDays([day(TODAY, 3), day('2026-12-01', 1), day('2026-12-23', null)], TODAY), [day(TODAY, 3), day('2026-12-23', null)]);
    for (const bad of [{ d: '2026-02-30', f: 1, k: 0 }, { d: TODAY, s: -1, f: 1, k: 0 }, { d: TODAY, s: 1.5, f: 1, k: 0 }, { d: TODAY, f: 1441, k: 0 }, { d: TODAY, f: 1 }]) assert.equal(P.sanitizeDays([bad], TODAY), null);
    assert.deepEqual(P.sanitizeDays([{ d: TODAY, f: 0, k: 0, c: ['filtertube'], p: 7 }], TODAY), [{ d: TODAY, f: 0, k: 0, c: ['filtertube'], p: 7 }]);
    assert.deepEqual(P.sanitizeDays([{ d: TODAY, f: 0, k: 0, c: ['elsewhere'], p: 7 }], TODAY), [{ d: TODAY, f: 0, k: 0 }]);
});

test('the list ranks only complete, current numbers', () => {
    const f = (name, ...days) => ({ id: name, name, days, last: 1 });
    const own = [{ d: TODAY, f: 30, k: 0, c: ['filtertube'], p: 4 }];
    const list = P.ranking('You', own, [f('Bo', day(TODAY, 4), day('2026-12-21', 7)), f('Al', day(TODAY, 2)), f('Old', day('2026-12-20', 0)), f('Off', day(TODAY, null, 50))], TODAY, 'fewest');
    assert.deepEqual(list.ranked.map(e => [e.rank, e.name, e.perDayTenths, e.countedDays]), [[1, 'Al', 20, 1], [2, 'Bo', 55, 2]]);
    assert.deepEqual(list.stale.map(e => e.name), ['Old']);
    assert.deepEqual(list.notCounted.map(e => [e.name, e.partialTenths]), [['You', 40], ['Off', null]]);
    assert.deepEqual(P.ranking('You', own, [f('Off', day(TODAY, null, 50))], TODAY, 'focus').ranked.map(e => e.name), ['Off', 'You']);
});

/** A relay in memory with the real one's shape: one waiting side per code, and it reads everything it carries. */
function relay() {
    const hosts = new Map();
    const wire = [];
    return {
        wire, hosts,
        listen({ ownDeviceId, onSignal }) {
            const host = { onSignal };
            hosts.set(ownDeviceId, host);
            return { stop() { if (hosts.get(ownDeviceId) === host) hosts.delete(ownDeviceId); } };
        },
        async call({ remoteDeviceId, converse }) {
            const host = hosts.get(remoteDeviceId);
            if (!host) return { ok: false, reason: 'offline' };
            const inbox = [];
            const waiters = [];
            const push = payload => { wire.push(JSON.stringify(payload)); if (waiters.length) waiters.shift()(payload); else inbox.push(payload); };
            const send = payload => { const copy = structuredClone(payload); wire.push(JSON.stringify(copy)); void host.onSignal(copy, push); };
            const next = () => (inbox.length ? Promise.resolve(inbox.shift()) : new Promise(resolve => { waiters.push(resolve); setTimeout(() => resolve(null), 200); }));
            return converse({ send, next });
        }
    };
}

function person(net, name, days, { adult = true } = {}) {
    const env = { store: {}, profileId: 'default', adult, days, now: NOW };
    env.f = createFriends({
        Protocol: P, Doorbell: net, now: () => env.now, wait: async () => {},
        read: async () => structuredClone(env.store), write: async all => { env.store = structuredClone(all); },
        ownDays: async () => ({ ok: true, profileId: env.profileId, adult: env.adult, days: env.adult ? env.days : [], profileIds: ['default'] })
    });
    env.book = () => env.store[env.profileId];
    env.ready = async () => { await env.f.setName(name); return env; };
    return env;
}
async function pair(a, b) {
    let proposed;
    const seen = new Promise(resolve => { proposed = resolve; });
    const invite = await a.f.invite({ onProposal: proposed, onError: e => assert.fail(e) });
    const joined = await b.f.accept(`${invite.code.slice(0, 4).toLowerCase()}-${invite.code.slice(4)}`);
    return [await seen, joined.proposal];
}

test('two people pair, see the same digits, and swap encrypted totals both ways', async () => {
    const net = relay();
    const a = await person(net, 'Asha', [day(TODAY, 4, 30, 2)]).ready();
    const b = await person(net, 'रवि', [{ d: TODAY, f: 45, k: 0, c: ['filtertube'], p: 6 }]).ready();
    const [toA, toB] = await pair(a, b);
    assert.equal(toA.code, toB.code);
    assert.deepEqual([toA.name, toB.name], ['रवि', 'Asha']);
    assert.equal(a.book().friends.length, 0, 'nobody is added before the digits are compared');
    assert.equal(await a.f.confirm(toA), true);
    await a.f.connect();
    assert.equal(await b.f.confirm(toB), true);
    await b.f.connect();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(a.book().friends[0].days, b.days);
    assert.deepEqual(b.book().friends[0].days, a.days);
    assert.ok(net.wire.length > 5);
    for (const line of net.wire) assert.ok(!line.includes('Asha') && !line.includes('रवि') && !line.includes(TODAY), 'the relay reads no name or number');

    // Paused: friends keep what they had and get nothing new.
    await b.f.setPaused(true);
    b.days = [day(TODAY, 99, 99, 0)];
    a.now += 11 * 60000;
    await a.f.connect();
    assert.equal(a.book().friends[0].days[0].f, 45);
    // A replayed update changes nothing.
    const before = JSON.stringify(b.book());
    b.now = a.now;
    const old = net.wire.find(line => line.includes('"ft_friend_stats"'));
    await [...net.hosts.entries()].find(([id]) => id === `friend:${b.book().id}`)[1].onSignal(JSON.parse(old), () => {});
    assert.equal(JSON.stringify(b.book()), before);

    await a.f.remove(b.book().id);
    assert.equal(a.book().friends.length, 0);
    assert.ok(!JSON.stringify(a.store).includes('रवि'));
});

test('a child profile can\'t invite, join, or be read after a switch', async () => {
    const net = relay();
    const kid = person(net, 'Kid', [], { adult: false });
    assert.deepEqual(await kid.f.invite({}), { error: 'child' });
    assert.deepEqual(await kid.f.accept('ABCD2345'), { error: 'child' });
    assert.deepEqual(kid.store, {});
    const a = await person(net, 'Asha', [day(TODAY, 1)]).ready();
    const b = await person(net, 'Bo', [day(TODAY, 2)]).ready();
    const [toA, toB] = await pair(a, b);
    await a.f.confirm(toA); await b.f.confirm(toB);
    await a.f.connect(); await b.f.connect();
    a.adult = false; a.profileId = 'child-1';
    let replied = false;
    const host = [...net.hosts.entries()].find(([id]) => id === `friend:${a.store.default.id}`)?.[1];
    await host?.onSignal(await P.statsMessage(P.TYPE.STATS, b.book().id, a.store.default.id, toA.key, 'Bo', [], NOW + 5), () => { replied = true; });
    assert.equal(replied, false);
});

test('wrong codes, a closed invite and a full list say so', async () => {
    const net = relay();
    const a = await person(net, 'Asha', []).ready();
    assert.deepEqual(await a.f.accept('ABC'), { error: 'code' });
    assert.deepEqual(await a.f.accept('ABCD2345'), { error: 'offline' });
    const friends = Array.from({ length: 10 }, (_, i) => ({ id: String(i).repeat(32), name: `F${i}`, key: 'k', pairedAt: 1, last: 0, sent: 0, days: [] }));
    a.store.default.friends = friends;
    assert.deepEqual(await a.f.invite({}), { error: 'full' });
    assert.equal(await a.f.confirm({ friendId: 'a'.repeat(32), name: 'X', key: 'k' }), false);
});

test('an invite gives up after a few attempts to guess the digits', async () => {
    const net = relay();
    const a = await person(net, 'Asha', []).ready();
    let failed = '';
    const invite = await a.f.invite({ onProposal: () => assert.fail('no'), onError: e => { failed = e; } });
    const host = net.hosts.get(`friend-invite:${invite.code}`);
    for (let i = 0; i < 4; i += 1) await host.onSignal(await P.commitMessage(P.newHello(await P.newIdentity())), () => {});
    assert.equal(failed, 'failed');
    assert.equal(net.hosts.size, 0);
});

test('friends are rung with growing pauses', () => {
    assert.equal(due(NOW), true);
    assert.equal(due(NOW, { misses: 1, lastTry: NOW - 60000 }), false);
    assert.equal(due(NOW, { misses: 20, lastTry: NOW - 3600000 }), true);
    assert.equal(due(NOW, { lastSuccess: NOW - 60000 }), false);
});
