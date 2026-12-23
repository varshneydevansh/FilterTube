/* Short videos and minutes counted in this browser, per profile and local day (Android FocusDailyHistory).
 * Pure, storage-free, UMD. Holds numbers only: no address, title or video ID is ever kept here. */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.FilterTubeWebShortCounter = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    const KEEP_DAYS = 14;
    /** A day with more than this uncounted is "Not counted", never a low number. */
    const MAX_OFF_SECONDS = 3600;
    const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

    const object = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
    const whole = value => Math.max(0, Math.trunc(Number(value) || 0));

    function dayKey(ms) {
        const d = new Date(ms);
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    function dayBounds(key) {
        const [y, m, d] = key.split('-').map(Number);
        return [new Date(y, m - 1, d).getTime(), new Date(y, m - 1, d + 1).getTime()];
    }

    function overlapSeconds(key, fromMs, toMs) {
        const [start, end] = dayBounds(key);
        return whole((Math.min(toMs, end) - Math.max(fromMs, start)) / 1000);
    }

    function numbers(value) {
        const out = {};
        for (const [key, count] of Object.entries(object(value)).slice(0, 64)) if (whole(count) > 0) out[key] = whole(count);
        return out;
    }

    function normalizeState(value) {
        const raw = object(value);
        const days = {};
        for (const key of Object.keys(object(raw.days)).filter(k => DAY_KEY.test(k)).sort().slice(-KEEP_DAYS)) {
            const day = object(raw.days[key]);
            days[key] = {
                counts: numbers(day.counts),
                seconds: numbers(day.seconds),
                groups: numbers(day.groups),
                off: Math.min(86400, whole(day.off))
            };
        }
        const offSince = Number(raw.offSince);
        return { days, offSince: Number.isFinite(offSince) && offSince > 0 ? offSince : null };
    }

    const emptyDay = () => ({ counts: {}, seconds: {}, groups: {}, off: 0 });

    /** Notes whether counting runs at [nowMs]. Returns true when [state] changed and should be saved. */
    function markCounting(state, running, nowMs) {
        if (!running) {
            if (state.offSince !== null || !Object.keys(state.days).length) return false;
            state.offSince = nowMs;
            return true;
        }
        const today = dayKey(nowMs);
        const since = state.offSince;
        const first = !Object.keys(state.days).length;
        const isNew = !state.days[today];
        if (!isNew && since === null) return false;
        state.offSince = null;
        // Turned on late on the very first day: the part before that was not counted.
        if (isNew) state.days[today] = { ...emptyDay(), off: first ? overlapSeconds(today, 0, nowMs) : 0 };
        if (since !== null) {
            for (const [key, day] of Object.entries(state.days)) day.off = Math.min(86400, day.off + overlapSeconds(key, since, nowMs));
        }
        for (const key of Object.keys(state.days).sort().slice(0, -KEEP_DAYS)) delete state.days[key];
        return true;
    }

    /** Short videos on [key], or null when that day was not counted. */
    function countOn(state, key, nowMs) {
        const day = state.days[key];
        if (!day) return null;
        const open = state.offSince === null ? 0 : overlapSeconds(key, state.offSince, nowMs);
        if (day.off + open > MAX_OFF_SECONDS) return null;
        return Object.values(day.counts).reduce((sum, n) => sum + n, 0);
    }

    /** The last seven local days, oldest first: { date, count } with count null for "Not counted". */
    function week(state, nowMs) {
        const now = new Date(nowMs);
        return Array.from({ length: 7 }, (_, i) => {
            const date = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + i, 12).getTime());
            return { date, count: countOn(state, date, nowMs) };
        });
    }

    function usageToday(state, nowMs) {
        return state.days[dayKey(nowMs)] || emptyDay();
    }

    function add(state, nowMs, bucket, key, amount) {
        const day = state.days[dayKey(nowMs)];
        if (!day || !key || !(amount > 0)) return;
        day[bucket][key] = whole(day[bucket][key]) + whole(amount);
    }

    /**
     * { surface: 'instagram.reels', id } when the address shows one particular short video, else null.
     * A feed that never changes its address (TikTok's For You page) can't be told apart, so it is not counted.
     */
    function videoOf(rawUrl) {
        const inferred = root.FilterTubeAppControlsWeb?.inferShortFormSurface?.(rawUrl);
        if (!inferred) return null;
        let path = '';
        try { path = new URL(rawUrl).pathname; } catch (e) { return null; }
        const patterns = {
            YOUTUBE: /^\/shorts\/([\w-]{6,})/,
            INSTAGRAM: /\/reels?\/(?!audio\/)([\w-]{5,})/,
            FACEBOOK: /^\/reels?\/([\w-]{5,})/,
            TIKTOK: /^\/@[^/]+\/video\/(\d{5,})/,
            SNAPCHAT: /^\/spotlight\/([\w-]{5,})/
        };
        const id = patterns[inferred.platform]?.exec(path)?.[1];
        return id ? { surface: `${inferred.platform}.${inferred.surface}`.toLowerCase(), id } : null;
    }

    return Object.freeze({ KEEP_DAYS, MAX_OFF_SECONDS, dayKey, normalizeState, markCounting, countOn, week, usageToday, add, videoOf });
}));
