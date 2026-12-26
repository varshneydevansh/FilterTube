/* The day that daily website limits run on (Android FocusDayClock, adapted to a browser worker).
 *
 * The computer's date can be moved by hand, so this keeps its own time: it follows the running clock and
 * accepts a different time only from the network. A background worker sleeps between events, so a new day,
 * or a gap while a timed lock runs, is also checked with the network before it is believed.
 * An allowance lasts at least 23 hours, so hopping between time zones can't start a new one.
 * When the network can't be asked, the old day holds; after MAX_MISSES failed checks a minute apart the
 * computer's clock is believed, so a blocked check can never keep a limit forever.
 * Pure: the clocks come in as numbers. Device-local, never synced. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.FilterTubeWebDayClock = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const TOLERANCE_MS = 5 * 60 * 1000;
    const MIN_DAY_MS = 23 * 60 * 60 * 1000;
    const ASK_EVERY_MS = 60 * 1000;
    const MAX_MISSES = 10;

    const finite = value => typeof value === 'number' && Number.isFinite(value);
    const pad = n => String(n).padStart(2, '0');
    function dayKey(ms) {
        const d = new Date(ms);
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    const startOfDay = ms => new Date(ms).setHours(0, 0, 0, 0);
    const noonOf = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d, 12).getTime(); };

    function normalize(value) {
        const v = value && typeof value === 'object' ? value : {};
        if (![v.at, v.mono, v.skew, v.startedAt].every(finite) || typeof v.boot !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.key)) return null;
        return {
            at: v.at, mono: v.mono, boot: v.boot, skew: v.skew, key: v.key, startedAt: v.startedAt, sure: v.sure !== false,
            misses: Math.max(0, Math.trunc(Number(v.misses) || 0)), askedAt: finite(v.askedAt) ? v.askedAt : null
        };
    }

    /**
     * One look at the clocks. `network` is undefined (not asked), a time, or null (asked, no answer).
     * `timed` is true while a lock with an end time runs. Returns { state, nowMs, dayMs, ask, changed }:
     * nowMs is the trusted time, dayMs a time inside the running allowance's day, ask true when the
     * caller should read a network time and look again.
     */
    function look(value, { wall, mono, boot, timed = false, network }) {
        const old = normalize(value);
        if (!old) {
            const first = { at: wall, mono, boot, skew: 0, key: dayKey(wall), startedAt: startOfDay(wall), sure: true, misses: 0, askedAt: null };
            return { state: first, nowMs: wall, dayMs: wall, ask: false, changed: true };
        }
        const sameRun = old.boot === boot && mono >= old.mono;
        // After a restart the clock is still ahead by what it was moved, and time never went back.
        const expected = sameRun ? old.at + (mono - old.mono) : Math.max(wall - Math.max(old.skew, 0), old.at);
        const state = { ...old, mono, boot, askedAt: sameRun ? old.askedAt : null };
        // Time the worker slept through could be a moved clock.
        if (!sameRun && wall - old.skew - old.at > TOLERANCE_MS) state.sure = false;
        let now = expected;
        let ahead = wall - expected;
        if (Math.abs(ahead) <= TOLERANCE_MS) { now = wall; ahead = 0; }
        const newDay = ms => dayKey(ms) > state.key && ms >= state.startedAt + MIN_DAY_MS;
        const doubt = () => ahead !== 0 || (!state.sure && (timed || newDay(now)));

        if (finite(network)) {
            ahead = Math.abs(wall - network) <= TOLERANCE_MS ? 0 : wall - network;
            now = ahead === 0 ? wall : network;
            state.sure = true;
            state.misses = 0;
            state.askedAt = mono;
        } else if (network === null && doubt()) {
            state.misses += 1;
            state.askedAt = mono;
            if (state.misses >= MAX_MISSES) {
                now = wall; ahead = 0;
                state.sure = true;
                state.misses = 0;
            } else if (ahead === 0) {
                // Hold where time was last known, and count on from there.
                now = old.at;
                ahead = wall - old.at;
            }
        }
        const ask = network === undefined && doubt() && (state.askedAt === null || mono - state.askedAt >= ASK_EVERY_MS);
        if (!ask && (ahead === 0 || finite(network))) {
            if (state.sure && newDay(now)) { state.key = dayKey(now); state.startedAt = startOfDay(now); }
            // The network says it is earlier than the day this began on: that day had not come yet.
            else if (finite(network) && now < state.startedAt) { state.key = dayKey(now); state.startedAt = startOfDay(now); }
        }
        // A clock moved back or forward keeps running from the trusted time, so its day can still turn.
        else if (!ask && sameRun && state.sure && newDay(now)) { state.key = dayKey(now); state.startedAt = startOfDay(now); }
        state.at = now;
        state.skew = ahead;
        const changed = !sameRun || state.key !== old.key || state.sure !== old.sure || state.misses !== old.misses
            || Math.abs(state.skew - old.skew) > 1000;
        return { state, nowMs: now, dayMs: dayKey(now) === state.key ? now : noonOf(state.key), ask, changed };
    }

    return Object.freeze({ TOLERANCE_MS, MIN_DAY_MS, ASK_EVERY_MS, MAX_MISSES, dayKey, normalize, look });
}));
