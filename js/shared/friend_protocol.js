/* Friends link (Android friends/FriendProtocol.kt, iOS FriendProtocol.swift): the messages, keys, days and
 * weekly list. A link kind of its own: it carries no rules and is never a trusted sync link. The only messages
 * it accepts are a pairing hello and an encrypted daily-totals update; anything else is rejected whole.
 * No storage and no sockets here (js/friends_ui.js has those). */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.FilterTubeFriendProtocol = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    const LIMITS = Object.freeze({ friends: 10, days: 14, name: 24, shorts: 2000, focus: 1440, streak: 3650, message: 8000 });
    const TYPE = Object.freeze({
        COMMIT: 'ft_friend_commit', HELLO: 'ft_friend_hello', PAIRED: 'ft_friend_paired',
        STATS: 'ft_friend_stats', REPLY: 'ft_friend_stats_reply', PAUSED: 'ft_friend_paused'
    });
    const INFO = 'filtertube-friend-v1';
    const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    /** Every name is sealed at this size, so the relay can't tell a short one from a long one. */
    const NAME_BYTES = 96;
    const PLACES = new Set(['filtertube']);
    const WEEK = 7;
    const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
    const HEX32 = /^[0-9a-f]{32}$/;

    const encoder = new TextEncoder();
    const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    const text = value => (typeof value === 'string' ? value : '');
    const utf8 = value => encoder.encode(value);
    const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    const crypto = () => root.crypto;
    const digest = async bytes => new Uint8Array(await crypto().subtle.digest('SHA-256', bytes));
    const randomHex = () => hex(crypto().getRandomValues(new Uint8Array(16)));

    function b64(bytes) {
        let out = '';
        for (const byte of new Uint8Array(bytes)) out += String.fromCharCode(byte);
        return btoa(out);
    }
    function unb64(value) { return Uint8Array.from(atob(value), c => c.charCodeAt(0)); }

    function cleanName(raw) {
        return text(raw).replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.name)
            .replace(/[\uD800-\uDBFF]$/, '').trim();
    }

    // ---- Days ----

    const utcOf = key => Date.parse(`${key}T00:00:00Z`);
    const validDay = key => DAY_KEY.test(text(key)) && Number.isFinite(utcOf(key)) && new Date(utcOf(key)).toISOString().slice(0, 10) === key;
    const shiftDay = (key, days) => new Date(utcOf(key) + days * 86400000).toISOString().slice(0, 10);
    const whole = (value, max) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : null);

    /** "p" short videos counted only in the places named by "c"; null when absent or a place we can't label. */
    function partialOf(day) {
        if ('s' in day || !Array.isArray(day.c) || day.c.length < 1 || day.c.length > 8) return null;
        const places = [...new Set(day.c)];
        const count = whole(day.p, LIMITS.shorts);
        return places.every(p => PLACES.has(p)) && count !== null ? { c: places, p: count } : null;
    }

    /** One day as sent and stored: { d, s?, f, k, c?, p? }. A missing "s" means "not counted", never 0. */
    function dayOf(raw) {
        if (!isObject(raw) || !validDay(raw.d)) return null;
        const f = whole(raw.f, LIMITS.focus);
        const k = whole(raw.k, LIMITS.streak);
        const s = 's' in raw ? whole(raw.s, LIMITS.shorts) : undefined;
        if (f === null || k === null || s === null) return null;
        return { d: raw.d, ...(s === undefined ? {} : { s }), f, k, ...(partialOf(raw) || {}) };
    }

    /** Checks days against the reader's own today; null when any is damaged, days outside the window are dropped. */
    function sanitizeDays(raw, today) {
        if (!Array.isArray(raw) || raw.length > LIMITS.days + 2 || !validDay(today)) return null;
        const oldest = shiftDay(today, 1 - LIMITS.days);
        const latest = shiftDay(today, 1); // time zones differ by up to a day
        const out = new Map();
        for (const item of raw) {
            const day = dayOf(item);
            if (!day) return null;
            if (day.d >= oldest && day.d <= latest) out.set(day.d, day);
        }
        return [...out.values()].sort((a, b) => (a.d < b.d ? -1 : 1));
    }

    function mergeDays(old, incoming, today) {
        const out = new Map();
        for (const day of [...old, ...incoming]) out.set(day.d, day);
        const oldest = shiftDay(today, 1 - LIMITS.days);
        return [...out.values()].filter(day => day.d >= oldest).sort((a, b) => (a.d < b.d ? -1 : 1)).slice(-(LIMITS.days + 1));
    }

    // ---- Keys ----

    const CURVE = { name: 'ECDH', namedCurve: 'P-256' };

    async function newIdentity() {
        const pair = await crypto().subtle.generateKey(CURVE, true, ['deriveBits']);
        return {
            id: randomHex(),
            priv: b64(await crypto().subtle.exportKey('pkcs8', pair.privateKey)),
            pub: b64(await crypto().subtle.exportKey('spki', pair.publicKey))
        };
    }

    /** The AES-256 key both sides derive from ECDH plus both friend ids; null when a key is damaged. */
    async function deriveKey(ownPriv, remotePub, ownId, remoteId) {
        try {
            const own = await crypto().subtle.importKey('pkcs8', unb64(ownPriv), CURVE, false, ['deriveBits']);
            const remote = await crypto().subtle.importKey('spki', unb64(remotePub), CURVE, false, []);
            const secret = new Uint8Array(await crypto().subtle.deriveBits({ name: 'ECDH', public: remote }, own, 256));
            const tail = utf8(INFO + [ownId, remoteId].sort().join(''));
            const all = new Uint8Array(secret.length + tail.length);
            all.set(secret);
            all.set(tail, secret.length);
            return b64(await digest(all));
        } catch (e) { return null; }
    }

    async function seal(key, aad, plain) {
        const iv = crypto().getRandomValues(new Uint8Array(12));
        const aes = await crypto().subtle.importKey('raw', unb64(key), 'AES-GCM', false, ['encrypt']);
        const ct = await crypto().subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(aad) }, aes, utf8(plain));
        return { iv: b64(iv), ct: b64(ct) };
    }

    async function open(key, aad, box) {
        try {
            const iv = unb64(box.iv);
            if (iv.length !== 12) return null;
            const aes = await crypto().subtle.importKey('raw', unb64(key), 'AES-GCM', false, ['decrypt']);
            const plain = await crypto().subtle.decrypt({ name: 'AES-GCM', iv, additionalData: utf8(aad) }, aes, unb64(box.ct));
            return new TextDecoder('utf-8', { fatal: true }).decode(plain);
        } catch (e) { return null; }
    }

    const hash = async value => hex((await digest(utf8(value))).slice(0, 12));

    /** Fingerprint of a whole hello; the joiner sends it before seeing the inviter's hello. */
    const commitment = async h => hex(await digest(utf8([`${INFO}-hello`, h.friendId, h.pub, h.nonce].join('|'))));

    /** The six digits both people compare. */
    async function checkCode(inviter, joiner) {
        const bytes = await digest(utf8(`${INFO}-check|${await commitment(inviter)}|${await commitment(joiner)}`));
        let n = 0n;
        for (const byte of bytes.slice(0, 8)) n = (n << 8n) | BigInt(byte);
        return String((n & 0x7fffffffffffffffn) % 1000000n).padStart(6, '0');
    }

    function newInvite() {
        // 248 is the largest multiple of 31 in a byte, so every letter is equally likely.
        let out = '';
        while (out.length < 8) {
            const byte = crypto().getRandomValues(new Uint8Array(1))[0];
            if (byte < 248) out += INVITE_ALPHABET[byte % INVITE_ALPHABET.length];
        }
        return out;
    }
    function normalizeInvite(raw) {
        const out = [...text(raw).toUpperCase()].filter(c => INVITE_ALPHABET.includes(c)).join('');
        return out.length === 8 ? out : null;
    }

    // ---- Messages ----

    const newHello = book => ({ friendId: book.id, pub: book.pub, nonce: randomHex() });
    const helloMessage = (h, box) => ({ type: TYPE.HELLO, v: 1, friendId: h.friendId, pub: h.pub, nonce: h.nonce, ...(box ? { box } : {}) });
    const commitMessage = async h => ({ type: TYPE.COMMIT, v: 1, hash: await commitment(h) });
    const pairedMessage = box => ({ type: TYPE.PAIRED, v: 1, box });
    const pausedMessage = async ownId => ({ type: TYPE.PAUSED, v: 1, from: await hash(ownId) });
    const aadOf = (type, from, to) => `${type}|${from}|${to}`;

    /** Binds a sealed name to its message, its direction and this one pairing (both fresh nonces). */
    async function nameAad(inviter, joiner, fromInviter) {
        const [from, to] = fromInviter ? [inviter, joiner] : [joiner, inviter];
        return `${aadOf(fromInviter ? TYPE.PAIRED : TYPE.HELLO, from.friendId, to.friendId)}|${await commitment(inviter)}|${await commitment(joiner)}`;
    }
    async function sealName(key, inviter, joiner, fromInviter, name) {
        const clean = cleanName(name);
        return seal(key, await nameAad(inviter, joiner, fromInviter), clean + ' '.repeat(Math.max(0, NAME_BYTES - utf8(clean).length)));
    }
    async function openName(key, inviter, joiner, fromInviter, box) {
        const plain = await open(key, await nameAad(inviter, joiner, fromInviter), box);
        return plain !== null && utf8(plain).length === NAME_BYTES ? cleanName(plain) || null : null;
    }

    async function statsMessage(type, fromId, toId, key, name, days, sentAt) {
        const body = JSON.stringify({ t: sentAt, name: cleanName(name), days: days.slice(-LIMITS.days) });
        return { type, v: 1, from: await hash(fromId), box: await seal(key, aadOf(type, fromId, toId), body) };
    }

    const HELLO_KEYS = new Set(['type', 'v', 'friendId', 'pub', 'nonce', 'box']);

    /** { type, hello?, box?, hash?, from? } for exactly one of the friend messages, else null. */
    function parse(raw) {
        if (!isObject(raw) || JSON.stringify(raw).length > LIMITS.message || raw.v !== 1) return null;
        const box = isObject(raw.box) ? raw.box : null;
        switch (raw.type) {
            case TYPE.HELLO:
                // A hello that carries a readable name is refused, not just ignored.
                if (Object.keys(raw).some(k => !HELLO_KEYS.has(k)) || ('box' in raw && !box) || !HEX32.test(text(raw.nonce))
                    || !HEX32.test(text(raw.friendId)) || text(raw.pub).length < 40 || raw.pub.length > 400) return null;
                return { type: raw.type, hello: { friendId: raw.friendId, pub: raw.pub, nonce: raw.nonce }, box };
            case TYPE.COMMIT: return /^[0-9a-f]{64}$/.test(text(raw.hash)) ? { type: raw.type, hash: raw.hash } : null;
            case TYPE.PAIRED: return box ? { type: raw.type, box } : null;
            case TYPE.PAUSED: return /^[0-9a-f]{24}$/.test(text(raw.from)) ? { type: raw.type, from: raw.from } : null;
            case TYPE.STATS:
            case TYPE.REPLY: return /^[0-9a-f]{24}$/.test(text(raw.from)) && box ? { type: raw.type, from: raw.from, box } : null;
            default: return null;
        }
    }

    /** { name, days, sentAt }, or null (and the message is dropped whole) on any problem. */
    async function openStats(message, key, fromId, toId, today) {
        const plain = await open(key, aadOf(message.type, fromId, toId), message.box);
        if (plain === null || plain.length > LIMITS.message) return null;
        let body;
        try { body = JSON.parse(plain); } catch (e) { return null; }
        if (!isObject(body) || Object.keys(body).some(k => !['name', 'days', 't'].includes(k))) return null;
        const name = cleanName(body.name);
        const days = sanitizeDays(body.days, today);
        return name && days && Number.isFinite(body.t) && body.t > 0 ? { name, days, sentAt: Math.trunc(body.t) } : null;
    }

    // ---- The stored list: { v, id, priv, pub, name, paused, friends: [{ id, name, key, pairedAt, last, sent, days }] } ----

    function normalizeBook(raw) {
        if (!isObject(raw) || !HEX32.test(text(raw.id)) || !text(raw.priv) || !text(raw.pub)) return null;
        const number = value => (Number.isFinite(value) ? value : 0);
        const friends = (Array.isArray(raw.friends) ? raw.friends : [])
            .filter(f => isObject(f) && HEX32.test(text(f.id)) && text(f.key))
            .slice(0, LIMITS.friends)
            .map(f => ({ id: f.id, name: cleanName(f.name), key: f.key, pairedAt: number(f.pairedAt), last: number(f.last), sent: number(f.sent),
                days: (Array.isArray(f.days) ? f.days : []).map(dayOf).filter(Boolean).slice(-(LIMITS.days + 1)) }));
        return { v: 1, id: raw.id, priv: raw.priv, pub: raw.pub, name: cleanName(raw.name), paused: raw.paused === true, friends };
    }

    /** The list with this friend added or paired again; null when it is full or the friend is this very list. */
    function addFriend(book, friend) {
        const others = book.friends.filter(f => f.id !== friend.id);
        if (friend.id === book.id || others.length >= LIMITS.friends) return null;
        return { ...book, friends: [...others, friend] };
    }

    /** A repeated or older update changes nothing, unless the stored time is itself in the future. */
    function receive(book, friendId, body, nowMs, today) {
        return { ...book, friends: book.friends.map(f => (f.id !== friendId || (body.sentAt <= f.sent && f.sent <= nowMs + 86400000) ? f
            : { ...f, name: body.name, last: nowMs, sent: body.sentAt, days: mergeDays(f.days, body.days, today) })) };
    }

    // ---- The weekly list (Android FriendRanking) ----

    const tenths = counts => (counts.length ? Math.round(counts.reduce((a, b) => a + b, 0) * 10 / counts.length) : null);

    function entry(id, name, isYou, days, today, last) {
        const from = shiftDay(today, 1 - WEEK);
        const week = days.filter(day => day.d >= from && day.d <= today);
        const counted = week.filter(day => day.s !== undefined).map(day => day.s);
        return { id, name, isYou, last, countedDays: counted.length, perDayTenths: tenths(counted), focusMinutes: week.reduce((a, day) => a + day.f, 0),
            // The same average from FilterTube-only days, when no day was fully counted. Never ranked.
            partialTenths: counted.length ? null : tenths(week.filter(day => day.p !== undefined).map(day => day.p)) };
    }

    /** Only people updated today are ranked; no counted day this week means listed apart. mode: 'fewest' | 'focus'. */
    function ranking(you, ownDays, friends, today, mode) {
        const current = f => f.days.some(day => day.d >= today);
        const of = f => entry(f.id, f.name, false, f.days, today, f.last);
        const all = [entry('you', you, true, ownDays, today, 0), ...friends.filter(current).map(of)];
        const focus = mode === 'focus';
        const eligible = focus ? all : all.filter(e => e.perDayTenths !== null);
        const shown = e => (focus ? -e.focusMinutes : e.perDayTenths);
        const sorted = eligible.sort((a, b) => shown(a) - shown(b) || b.countedDays - a.countedDays || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
        return {
            // Equal numbers on screen share a rank.
            ranked: sorted.map(e => ({ rank: sorted.findIndex(x => shown(x) === shown(e)) + 1, ...e })),
            stale: friends.filter(f => !current(f)).map(of).sort((a, b) => b.last - a.last),
            notCounted: focus ? [] : all.filter(e => e.perDayTenths === null)
        };
    }

    return Object.freeze({
        LIMITS, TYPE, WEEK, cleanName, shiftDay, sanitizeDays, mergeDays, newIdentity, deriveKey, hash, commitment, checkCode,
        newInvite, normalizeInvite, newHello, helloMessage, commitMessage, pairedMessage, pausedMessage, sealName, openName,
        statsMessage, parse, openStats, seal, aadOf, normalizeBook, addFriend, receive, ranking
    });
}));
