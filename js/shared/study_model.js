/* Study mode data model (profile.study, version 1): the same JSON the Android app writes
 * (StudyModels.kt / StudyMerge.kt in FilterTubeApp). Data and merge rules only; no running timer is
 * stored, every surface works the state out from the plan, the lock and the clock.
 *
 * "study": {
 *   "version": 1,
 *   "activePackIds": ["in_upsc_cse"],
 *   "packEdits": {"in_upsc_cse": {"channelsAdded": [{"channelId", "handle", "name"}], "channelsRemoved": ["@handle-or-UC-id"],
 *                                 "topicsAdded": ["polity"], "topicsRemoved": ["vlog"]}},
 *   "focus": {"roundMinutes": 25, "breakMinutes": 5, "dailyGoalMinutes": 120},
 *   "plan": {"days": ["mon", "tue"], "start": "16:00", "end": "18:00", "setByParentId": null} | null,
 *   "lock": {"sessionId", "sessionKind": "hard_whitelist" | "self_control", "mode": "gentle" | "locked", "setByParentId": null} | null,
 *   "savedListMode": "blocklist" | "whitelist" | "layered" | null,
 *   "breakMode": "rest" | "normal",
 *   "progress": {"<deviceId>": {"2026-11-15": 45}},
 *   "weekView": true | false | null,
 *   "timetable": {lanes, periods, between, ...} (js/shared/study_timetable.js; written only when set)
 * }
 * Every other key is always written; null means unset. Fields a newer app wrote are kept on each object. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.FilterTubeStudyModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // The timetable's own rules (Android StudyTimetable); a context without the module keeps the value as it is.
    const Timetable = (typeof module === 'object' && module.exports)
        ? require('./study_timetable.js') : (typeof globalThis !== 'undefined' ? globalThis.FilterTubeStudyTimetable : null);

    const VERSION = 1;
    const PROFILE_KEY = 'study';
    // Advertised in the Nanah hello by an app that applies the study, focus_lock and schedule scopes.
    const CAPABILITY = 'filtertube.study.v1';
    const MANAGED_SCOPES = Object.freeze(['study', 'focus_lock', 'schedule']);
    // Allow-list rows a pack added carry managedListId "study:<packId>".
    const TAG_PREFIX = 'study:';
    const BREAK_REST = 'rest';
    const BREAK_NORMAL = 'normal';
    const DEFAULT_FOCUS = Object.freeze({ roundMinutes: 25, breakMinutes: 5, dailyGoalMinutes: 120 });
    const FOCUS_LIMITS = Object.freeze({ roundMinutes: [5, 240], breakMinutes: [0, 120], dailyGoalMinutes: [0, 1440] });
    const DAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
    const SESSION_KINDS = Object.freeze(['self_control', 'hard_whitelist']);
    const LOCK_MODES = Object.freeze(['gentle', 'locked']);
    // "layered": allow list on and the block list still applies (see ruleLayers).
    const SAVED_LIST_MODES = Object.freeze(['blocklist', 'whitelist', 'layered']);
    const MAX_PACKS = 64;
    const MAX_EDIT_ROWS = 500;
    const MAX_PROGRESS_DEVICES = 32;
    const MAX_PROGRESS_DAYS = 400;
    const MAX_DAY_MINUTES = 1440;
    const KNOWN = Object.freeze({
        study: ['version', 'activePackIds', 'packEdits', 'focus', 'plan', 'lock', 'savedListMode', 'breakMode', 'progress', 'weekView', 'timetable'],
        edits: ['channelsAdded', 'channelsRemoved', 'topicsAdded', 'topicsRemoved'],
        channel: ['channelId', 'handle', 'name'],
        focus: ['roundMinutes', 'breakMinutes', 'dailyGoalMinutes'],
        plan: ['days', 'start', 'end', 'setByParentId'],
        lock: ['sessionId', 'sessionKind', 'mode', 'setByParentId']
    });
    const PACK_ID = /^[A-Za-z0-9_.-]{1,64}$/;
    const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
    const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
    const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
    const forbidden = new Set(['__proto__', 'prototype', 'constructor']);

    function isObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
    function object(value) { return isObject(value) ? value : {}; }
    function array(value) { return Array.isArray(value) ? value : []; }
    function text(value) { return typeof value === 'string' ? value.trim() : ''; }
    function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }
    function strings(value) { return array(value).map(text).filter(Boolean); }
    function nullableText(value) { return text(value) || null; }

    function extras(value, known) {
        const out = {};
        for (const [key, item] of Object.entries(object(value))) {
            if (!known.includes(key) && !forbidden.has(key) && item !== undefined) out[key] = clone(item);
        }
        return out;
    }

    function distinctBy(list, keyFn) {
        const seen = new Set();
        const out = [];
        for (const item of list) {
            const key = keyFn(item);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            out.push(item);
        }
        return out;
    }

    function isPackId(value) { return typeof value === 'string' && PACK_ID.test(value); }

    /** Same identity as a keyword word: trimmed, whitespace collapsed, lower-cased. */
    function topicKey(value) { return text(value).replace(/\s+/g, ' ').toLowerCase(); }

    /** "UC…" ids keep their case; handles compare without "@" and case. */
    function channelKey(value) {
        if (typeof value === 'string') {
            const item = text(value);
            if (!item) return '';
            return CHANNEL_ID.test(item) ? `id:${item}` : `h:${item.replace(/^@/, '').toLowerCase()}`;
        }
        const ref = object(value);
        const id = text(ref.channelId);
        if (id) return `id:${id}`;
        const handle = text(ref.handle);
        return handle ? `h:${handle.replace(/^@/, '').toLowerCase()}` : '';
    }

    function normalizeChannelRef(value) {
        if (!isObject(value)) return null;
        const channelId = text(value.channelId);
        const handle = text(value.handle);
        if (!channelId && !handle) return null;
        const name = text(value.name);
        return { ...extras(value, KNOWN.channel), ...(channelId ? { channelId } : {}), ...(handle ? { handle } : {}), ...(name ? { name } : {}) };
    }

    function normalizeEdits(value) {
        const edits = object(value);
        return {
            ...extras(edits, KNOWN.edits),
            channelsAdded: distinctBy(array(edits.channelsAdded).map(normalizeChannelRef).filter(Boolean), channelKey).slice(0, MAX_EDIT_ROWS),
            channelsRemoved: distinctBy(strings(edits.channelsRemoved), channelKey).slice(0, MAX_EDIT_ROWS),
            topicsAdded: distinctBy(strings(edits.topicsAdded), topicKey).slice(0, MAX_EDIT_ROWS),
            topicsRemoved: distinctBy(strings(edits.topicsRemoved), topicKey).slice(0, MAX_EDIT_ROWS)
        };
    }

    function normalizePackEdits(value) {
        const out = {};
        for (const [id, edits] of Object.entries(object(value))) {
            if (Object.keys(out).length >= MAX_PACKS) break;
            if (isPackId(id) && isObject(edits)) out[id] = normalizeEdits(edits);
        }
        return out;
    }

    function wholeMinutes(value) {
        return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
    }

    function clamp(value, [min, max]) { return Math.min(max, Math.max(min, value)); }

    function normalizeFocus(value) {
        const focus = object(value);
        const out = extras(focus, KNOWN.focus);
        for (const key of KNOWN.focus) {
            const minutes = wholeMinutes(focus[key]);
            out[key] = clamp(minutes === null ? DEFAULT_FOCUS[key] : minutes, FOCUS_LIMITS[key]);
        }
        return out;
    }

    function normalizePlan(value) {
        if (!isObject(value)) return null;
        const start = text(value.start);
        const end = text(value.end);
        if (!TIME.test(start) || !TIME.test(end)) return null;
        const days = new Set(strings(value.days).map(day => day.toLowerCase()));
        return { ...extras(value, KNOWN.plan), days: DAYS.filter(day => days.has(day)), start, end, setByParentId: nullableText(value.setByParentId) };
    }

    function normalizeLock(value) {
        if (!isObject(value)) return null;
        const sessionId = text(value.sessionId);
        if (!sessionId) return null;
        const sessionKind = SESSION_KINDS.includes(text(value.sessionKind)) ? text(value.sessionKind) : 'hard_whitelist';
        const mode = LOCK_MODES.includes(text(value.mode)) ? text(value.mode) : 'locked';
        return { ...extras(value, KNOWN.lock), sessionId, sessionKind, mode, setByParentId: nullableText(value.setByParentId) };
    }

    /** Keeps the newest days, sorted, minutes within one day. */
    function clampDays(days) {
        const out = {};
        for (const day of Object.keys(days).sort().slice(-MAX_PROGRESS_DAYS)) out[day] = clamp(days[day], [0, MAX_DAY_MINUTES]);
        return out;
    }

    function normalizeProgress(value) {
        const out = {};
        for (const [rawDevice, days] of Object.entries(object(value))) {
            const device = text(rawDevice);
            if (!device || device.length > 128 || forbidden.has(device) || !isObject(days)) continue;
            if (Object.keys(out).length >= MAX_PROGRESS_DEVICES) break;
            const row = {};
            for (const [day, minutes] of Object.entries(days)) {
                const count = wholeMinutes(minutes);
                if (DAY_KEY.test(day) && count !== null) row[day] = count;
            }
            out[device] = clampDays(row);
        }
        return out;
    }

    function choice(value, allowed) {
        const item = text(value).toLowerCase();
        return allowed.includes(item) ? item : null;
    }

    /** The canonical version-1 study object with every key written, or null when the value isn't one. */
    function normalizeStudy(value) {
        if (!isObject(value)) return null;
        const version = Number.isInteger(value.version) && value.version >= VERSION ? value.version : VERSION;
        return {
            ...extras(value, KNOWN.study),
            version,
            activePackIds: distinctBy(strings(value.activePackIds).filter(isPackId), id => id).slice(0, MAX_PACKS),
            packEdits: normalizePackEdits(value.packEdits),
            focus: normalizeFocus(value.focus),
            plan: normalizePlan(value.plan),
            lock: normalizeLock(value.lock),
            savedListMode: choice(value.savedListMode, SAVED_LIST_MODES),
            breakMode: choice(value.breakMode, [BREAK_REST, BREAK_NORMAL]) || BREAK_REST,
            progress: normalizeProgress(value.progress),
            weekView: typeof value.weekView === 'boolean' ? value.weekView : null,
            ...withTimetable(value.timetable)
        };
    }

    /** {timetable} when the value holds one (Android StudyState.timetable, a614cc44e), else {}. */
    function withTimetable(value) {
        if (!isObject(value)) return {};
        const timetable = Timetable?.normalize ? Timetable.normalize(value) : clone(value);
        return timetable ? { timetable } : {};
    }

    function createStudy(overrides = {}) {
        return normalizeStudy({ version: VERSION, ...object(overrides) });
    }

    /** weekView null means the profile-type default: on for accounts, off for child profiles. */
    function weekViewEnabled(study, profileType) {
        const value = object(study).weekView;
        return typeof value === 'boolean' ? value : text(profileType).toLowerCase() !== 'child';
    }

    function unionBy(base, next, keyFn) {
        // Keyword-style union: one row per identity, the incoming row replaces the local one in place.
        const seen = new Map();
        for (const item of [...base, ...next]) {
            const key = keyFn(item);
            if (key) seen.set(key, item);
        }
        return Array.from(seen.values()).slice(0, MAX_EDIT_ROWS);
    }

    function mergePackEdits(local, incoming) {
        const out = normalizePackEdits(local);
        for (const [id, next] of Object.entries(normalizePackEdits(incoming))) {
            const current = out[id];
            out[id] = !current ? next : {
                ...extras(current, KNOWN.edits),
                ...extras(next, KNOWN.edits),
                channelsAdded: unionBy(current.channelsAdded, next.channelsAdded, channelKey),
                channelsRemoved: unionBy(current.channelsRemoved, next.channelsRemoved, channelKey),
                topicsAdded: unionBy(current.topicsAdded, next.topicsAdded, topicKey),
                topicsRemoved: unionBy(current.topicsRemoved, next.topicsRemoved, topicKey)
            };
        }
        return Object.fromEntries(Object.entries(out).slice(0, MAX_PACKS));
    }

    /** Per device, per day: the larger number of minutes, never the sum. */
    function mergeProgress(local, incoming) {
        const mine = normalizeProgress(local);
        const theirs = normalizeProgress(incoming);
        const out = {};
        const devices = Array.from(new Set([...Object.keys(mine), ...Object.keys(theirs)])).slice(0, MAX_PROGRESS_DEVICES);
        for (const device of devices) {
            const days = { ...object(mine[device]) };
            for (const [day, minutes] of Object.entries(object(theirs[device]))) days[day] = Math.max(days[day] ?? 0, minutes);
            out[device] = clampDays(days);
        }
        return out;
    }

    /**
     * Merges an incoming study object into this profile's (Copy once, Merge, Move account, backup import,
     * personal sync). The same rules as Android's StudyMerge.merge:
     * - pack ids and pack edits merge like keywords; "replace" takes the incoming ones;
     * - progress takes the larger value per device and per day, whatever the strategy;
     * - the running lock is never copied: this device keeps its own (or none). Only Move account
     *   (carryLock) brings the other device's lock and saved list mode;
     * - a plan a parent set here, its break mode, its round and break lengths and "Pack channels only"
     *   stay unless carryLock; otherwise an incoming "Pack channels only" wins when it is set.
     */
    function mergeStudy(local, incoming, { strategy = 'merge', carryLock = false, now = Date.now() } = {}) {
        const mine = normalizeStudy(local);
        const theirs = normalizeStudy(incoming);
        if (!theirs) return mine;
        if (!mine) return carryLock ? theirs : { ...theirs, lock: null };
        const merged = mergeStudyValues(mine, theirs, { strategy, carryLock });
        // Move account carries everything; any other sync keeps a parent's rules and this device's running lock.
        if (!carryLock && isObject(mine.appControls)) {
            merged.appControls = text(mine.appControls.setByParentId) || !isObject(merged.appControls)
                ? mine.appControls : mergeAppControlLocks(mine.appControls, merged.appControls, now);
        }
        // A parent's lock or plan holds this profile (audit M4): an ordinary sync or Merge may only
        // tighten study. A loosening change waits; this device keeps its study, plus the peer's progress.
        if (!carryLock && !tightenAllowed(mine, merged, { now })) return { ...mine, progress: mergeProgress(mine.progress, theirs.progress) };
        return merged;
    }

    /**
     * App controls arriving from another device (Android FocusLockMerge). Rules that don't know this device's
     * running Start focus or strict timer were written before it, so this device's rules stay. Of two locks the
     * later end counts. A lock someone ended properly is listed in quickLockEnded / strictEnded by its end
     * time, so it ends everywhere and an older copy can't bring it back.
     */
    function mergeAppControlLocks(local, incoming, now) {
        if (!isObject(local.focusShield)) return incoming;
        const a = local.focusShield;
        const b = object(incoming.focusShield);
        const ended = key => new Set([...array(a[key]), ...array(b[key])].filter(at => Number.isFinite(at) && at > 0));
        const quickEnded = ended('quickLockEnded');
        const strictEnded = ended('strictEnded');
        const quickOf = f => { const at = Number(f.quickLockUntilMs) || 0; return quickEnded.has(at) ? 0 : at; };
        const strictRaw = f => (object(f.accountability).mode === 'STRICT_TIMER' ? Number(f.accountability.strictLockedUntilMs) || 0 : 0);
        const strictOf = f => (strictEnded.has(strictRaw(f)) ? 0 : strictRaw(f));
        const unknownThere = local.enabled !== false
            && ((quickOf(a) > now && quickOf(a) > quickOf(b)) || (strictOf(a) > now && strictOf(a) > strictOf(b)));
        if (!unknownThere && !quickEnded.size && !strictEnded.size) return incoming;

        const focus = { ...(unknownThere ? a : b) };
        const quick = Math.max(unknownThere ? quickOf(a) : 0, quickOf(b));
        if (quick) focus.quickLockUntilMs = quick; else delete focus.quickLockUntilMs;
        const theirsHolds = strictOf(b) > 0 && strictOf(b) >= strictOf(a);
        const from = !theirsHolds && (unknownThere || (strictRaw(b) > 0 && strictOf(b) === 0)) ? a : b;
        if (isObject(from.accountability)) {
            focus.accountability = strictRaw(from) && !strictOf(from)
                ? { ...from.accountability, mode: 'NONE', strictLockedUntilMs: 0 } : from.accountability;
        } else delete focus.accountability;
        for (const [key, set] of [['quickLockEnded', quickEnded], ['strictEnded', strictEnded]]) {
            if (set.size) focus[key] = [...set].sort((x, y) => x - y).slice(-8); else delete focus[key];
        }
        return { ...(unknownThere ? local : incoming), focusShield: focus };
    }

    function mergeStudyValues(mine, theirs, { strategy, carryLock }) {
        const replace = strategy === 'replace';
        const parentPlan = !!(mine.plan && mine.plan.setByParentId) && !carryLock;
        // "Pack channels only" is a parent's setting too (Android StudyMerge, e64d74490): under a parent's
        // plan it stays the parent's; otherwise the incoming value wins when it is set.
        const packChannelsOnly = parentPlan ? mine.packChannelsOnly : (theirs.packChannelsOnly ?? mine.packChannelsOnly);
        const merged = {
            ...extras(mine, KNOWN.study),
            ...extras(theirs, KNOWN.study),
            version: Math.max(mine.version, theirs.version),
            activePackIds: replace ? theirs.activePackIds
                : Array.from(new Set([...mine.activePackIds, ...theirs.activePackIds])).slice(0, MAX_PACKS),
            packEdits: replace ? theirs.packEdits : mergePackEdits(mine.packEdits, theirs.packEdits),
            // Round and break lengths belong with the plan: a sync can't stretch a parent's breaks (ce156df15).
            focus: parentPlan ? mine.focus : theirs.focus,
            plan: parentPlan ? mine.plan : (replace ? theirs.plan : (theirs.plan || mine.plan)),
            lock: carryLock ? theirs.lock : mine.lock,
            savedListMode: carryLock ? (theirs.savedListMode || mine.savedListMode) : (mine.savedListMode || theirs.savedListMode),
            breakMode: parentPlan ? mine.breakMode : theirs.breakMode,
            progress: mergeProgress(mine.progress, theirs.progress),
            weekView: theirs.weekView ?? mine.weekView
        };
        // A parent's timetable is a parent plan: it stays unless carryLock; otherwise the incoming one wins.
        const parentTimetable = !!text(object(mine.timetable).setByParentId) && !carryLock;
        const timetable = parentTimetable || (!replace && !theirs.timetable) ? mine.timetable : theirs.timetable;
        if (timetable) merged.timetable = timetable;
        else delete merged.timetable;
        if (typeof packChannelsOnly === 'boolean') merged.packChannelsOnly = packChannelsOnly;
        else delete merged.packChannelsOnly;
        return merged;
    }

    /** A parent's lock: set by a parent with a window ({startsAt, endsAt}). */
    function isParentLock(lock) {
        const value = object(lock);
        return !!text(value.setByParentId) && Number.isFinite(Number(value.startsAt)) && Number.isFinite(Number(value.endsAt));
    }

    function minuteOf(value) {
        const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text(value));
        return match ? Number(match[1]) * 60 + Number(match[2]) : null;
    }

    /** Music while studying: unset is on for a person's own plan and off for a parent's. */
    function musicAllowed(plan) {
        const value = object(plan);
        return typeof value.music === 'boolean' ? value.music : !text(value.setByParentId);
    }

    /** Skip break: unset is on for a person's own plan and off for a parent's (Android StudyPlan.breakSkipAllowed). */
    function breakSkipAllowed(plan) {
        const value = object(plan);
        return typeof value.skipBreaks === 'boolean' ? value.skipBreaks : !text(value.setByParentId);
    }

    function planTighter(before, after) {
        if (!isObject(after)) return false;
        if (text(after.setByParentId) !== text(before.setByParentId)) return false;
        // Moving the plan to another zone moves its window.
        if (text(before.zone) && text(after.zone) !== text(before.zone)) return false;
        const days = new Set(array(after.days));
        if (!array(before.days).every(day => days.has(day))) return false;
        const bs = minuteOf(before.start); const be = minuteOf(before.end);
        const s = minuteOf(after.start); const e = minuteOf(after.end);
        if ([bs, be, s, e].some(value => value === null)) return false;
        // Overnight plans: compare only the same shape.
        if ((be <= bs) !== (e <= s)) return after.start === before.start && after.end === before.end;
        if (s > bs || e < be) return false;
        const beforeLimit = minuteOf(before.limit);
        const afterLimit = minuteOf(after.limit);
        if (beforeLimit !== null && (afterLimit === null || afterLimit > beforeLimit)) return false;
        if (!musicAllowed(before) && musicAllowed(after)) return false;
        if (!breakSkipAllowed(before) && breakSkipAllowed(after)) return false;
        return true;
    }

    function editsTighter(before, after) {
        const prevAll = object(before);
        const nextAll = object(after);
        const keys = list => new Set(array(list).map(channelKey));
        const words = list => new Set(array(list).map(topicKey));
        for (const [packId, nextValue] of Object.entries(nextAll)) {
            const prev = object(prevAll[packId]);
            const next = object(nextValue);
            const addedBefore = keys(prev.channelsAdded);
            const topicsBefore = words(prev.topicsAdded);
            if (!array(next.channelsAdded).every(row => addedBefore.has(channelKey(row)))) return false;
            if (!array(next.topicsAdded).every(word => topicsBefore.has(topicKey(word)))) return false;
            const removedNow = keys(next.channelsRemoved);
            if (!array(prev.channelsRemoved).every(row => removedNow.has(channelKey(row)))) return false;
            const removedTopicsNow = words(next.topicsRemoved);
            if (!array(prev.topicsRemoved).every(word => removedTopicsNow.has(topicKey(word)))) return false;
        }
        // Dropping a pack's edits would bring back channels it removed.
        return Object.keys(prevAll).every(packId => Object.prototype.hasOwnProperty.call(nextAll, packId)
            || (!array(object(prevAll[packId]).channelsRemoved).length && !array(object(prevAll[packId]).topicsRemoved).length));
    }

    /**
     * Android StudyTighten.allowed: while a parent's plan or lock holds `before`, a write by anyone other
     * than that parent may only tighten study. `lockActive(lock)` defaults to "a parent's lock that
     * hasn't reached its end".
     */
    function tightenAllowed(beforeValue, afterValue, { now = Date.now(), lockActive = null, held = false } = {}) {
        const before = normalizeStudy(beforeValue);
        if (!before) return true;
        const parentPlan = !!text(object(before.plan).setByParentId);
        const parentAppControls = !!text(object(before.appControls).setByParentId);
        const parentLock = typeof lockActive === 'function'
            ? lockActive(before.lock) === true
            : isParentLock(before.lock) && now < Number(before.lock.endsAt);
        // `held`: a round or a hold runs now (Android StudyRuntime.holdsLoosening), whoever set it.
        if (!parentPlan && !parentAppControls && !parentLock && !held) return true;
        const after = normalizeStudy(afterValue);
        if (!after) return false;
        if (parentAppControls && !appControlsTighter(before.appControls, after.appControls, now)) return false;
        // When only parent App controls are set (no parent plan/lock and no active hold), Study packs/focus aren't restricted.
        if (!parentPlan && !parentLock && !held) return true;
        if (parentLock) {
            const a = after.lock;
            const b = before.lock;
            if (!a || a.sessionId !== b.sessionId || a.setByParentId !== b.setByParentId || text(a.scope) !== text(b.scope)) return false;
            if (!(Number(a.startsAt) <= Number(b.startsAt)) || !(Number(a.endsAt) >= Number(b.endsAt))) return false;
        }
        if (parentPlan && !planTighter(before.plan, after.plan)) return false;
        const packs = new Set(before.activePackIds);
        if (!after.activePackIds.every(id => packs.has(id))) return false;
        if (!editsTighter(before.packEdits, after.packEdits)) return false;
        if (before.breakMode === BREAK_REST && after.breakMode !== BREAK_REST) return false;
        if (before.packChannelsOnly !== false && after.packChannelsOnly === false) return false;
        if (after.focus.roundMinutes < before.focus.roundMinutes || after.focus.breakMinutes > before.focus.breakMinutes) return false;
        return true;
    }

    /** The study object as Copy once / Merge send it: never with the running lock. */
    function withoutLock(value) {
        const study = normalizeStudy(value);
        return study ? { ...study, lock: null } : null;
    }

    function packIdOfTag(value) {
        const tag = text(value);
        if (!tag.startsWith(TAG_PREFIX)) return '';
        const id = tag.slice(TAG_PREFIX.length);
        return isPackId(id) ? id : '';
    }

    /** Pack ids in first-seen order across Main then Kids allow-list rows tagged "study:<packId>". */
    function packIdsFromTags(profile) {
        const main = object(object(profile).main);
        const kids = object(object(profile).kids);
        const rows = [...array(main.whitelistChannels), ...array(main.whitelistKeywords),
            ...array(kids.whitelistChannels), ...array(kids.whitelistKeywords)];
        return distinctBy(rows.map(row => packIdOfTag(object(row).managedListId)), id => id).slice(0, MAX_PACKS);
    }

    /**
     * The profile's study state, rebuilt from study:<packId> tags when an older app dropped it. Like
     * Android's effectiveStudy(), the rebuilt value isn't written back until something saves study, so
     * the stored bytes of an untouched profile don't change. Null when there is neither.
     */
    function profileStudy(profile) {
        const stored = normalizeStudy(object(profile)[PROFILE_KEY]);
        if (stored) return stored;
        const activePackIds = packIdsFromTags(profile);
        return activePackIds.length ? createStudy({ activePackIds }) : null;
    }

    /**
     * Layered rules. A surface (profile.main or profile.kids) has a block list that always applies and an
     * optional allow list on top: "Only these" limits what can show and the block list still subtracts.
     * Stored as the existing `mode` plus `layered: true`, written only when on, so every app still reads
     * the mode it knows:
     * - mode "blocklist" -> block only;
     * - mode "whitelist" without `layered` (all data before 3.6.2) -> allow only: allow list on and the
     *   block list ignored, exactly as before (its rows are kept, not deleted);
     * - mode "whitelist" with `layered: true` -> allow and block. An older app reads it as plain whitelist.
     * `layering` is the value study.savedListMode stores.
     */
    function ruleLayers(surfaceValue, { surface = 'main' } = {}) {
        const data = object(surfaceValue);
        const kids = surface === 'kids';
        const allowListOn = text(data.mode).toLowerCase() === 'whitelist';
        const layering = !allowListOn ? 'blocklist' : (data.layered === true ? 'layered' : 'whitelist');
        const blockListApplies = layering !== 'whitelist';
        const pick = (...keys) => { for (const key of keys) if (Array.isArray(data[key])) return data[key]; return []; };
        const block = {
            channels: kids ? pick('blockedChannels') : pick('channels', 'blockedChannels'),
            keywords: kids ? pick('blockedKeywords') : pick('keywords', 'blockedKeywords'),
            videoIds: kids ? pick('videoIds') : pick('videoIds', 'blockedVideoIds')
        };
        const allow = { channels: pick('whitelistChannels'), keywords: pick('whitelistKeywords'), videoIds: pick('allowedVideoIds') };
        const none = { channels: [], keywords: [], videoIds: [] };
        return {
            layering, allowListOn, blockListApplies,
            stored: { block, allow },
            effective: { block: blockListApplies ? block : none, allow: allowListOn ? allow : none }
        };
    }

    /** Sets a surface's layering ("blocklist" | "whitelist" | "layered"); the stored lists are unchanged. */
    function withRuleLayering(surfaceValue, layering) {
        if (!isObject(surfaceValue)) return surfaceValue;
        const value = choice(layering, SAVED_LIST_MODES);
        if (!value) throw new Error('Unknown rule layering');
        const { layered: _layered, ...rest } = surfaceValue;
        return { ...rest, mode: value === 'blocklist' ? 'blocklist' : 'whitelist', ...(value === 'layered' ? { layered: true } : {}) };
    }

    /** Validates a study value received over personal sync; the lock never travels. Throws when invalid. */
    function validateForSync(value) {
        if (value === null) return null;
        if (!isObject(value) || !Array.isArray(value.activePackIds)) throw Error('invalid_personal_sync');
        for (const key of Object.keys(value)) if (forbidden.has(key)) throw Error('invalid_personal_sync');
        return { ...normalizeStudy(value), lock: null };
    }

    // ---- Loosening while study holds a profile (Android StudyRuleLoosening, StudyLoosening.sheet) ----------

    /** A rule row's identity: UC id, else handle, else name (Android StudyRuleLoosening.channelKeys). */
    function ruleChannelKeys(rows) {
        const keys = new Set();
        for (const row of array(rows)) {
            if (isObject(row) && row.managedListPaused === true) continue;
            if (typeof row === 'string') { const key = channelKey(row); if (key) keys.add(key); continue; }
            const ref = object(row);
            const id = text(ref.channelId) || (CHANNEL_ID.test(text(ref.id)) ? text(ref.id) : '');
            const handle = text(ref.handle || ref.canonicalHandle);
            const name = text(ref.name);
            if (id) keys.add(`id:${id}`);
            else if (handle) keys.add(`h:${handle.replace(/^@/, '').toLowerCase()}`);
            else if (name) keys.add(`n:${name.toLowerCase()}`);
        }
        return keys;
    }

    function wordKeys(rows) {
        return new Set(array(rows).map(row => topicKey(typeof row === 'string' ? row : object(row).word)).filter(Boolean));
    }

    function videoKeys(rows) {
        return new Set(array(rows).map(row => text(typeof row === 'string' ? row : object(row).videoId || object(row).id)).filter(Boolean));
    }

    function covers(big, small) {
        for (const key of small) if (!big.has(key)) return false;
        return true;
    }

    /**
     * Does going from `before` to `after` (two profiles) loosen the rules? A port of Android
     * StudyRuleLoosening.loosens: the master switch off, Hide Shorts or Hide comments off, a blocked
     * channel, word or video removed, an allowed channel or video added, on Main or on Kids. The owner
     * adds: an allow list switched back to the block list. Stricter changes are never loosening.
     */
    function ruleLoosens(before, after) {
        const b = object(before);
        const a = object(after);
        const s0 = object(b.settings);
        const s1 = object(a.settings);
        if (s0.enabled !== false && s1.enabled === false) return true;
        if (s0.hideShorts === true && s1.hideShorts !== true) return true;
        if (s0.hideComments === true && s1.hideComments !== true) return true;
        if (s0.hideAllComments === true && s1.hideAllComments !== true) return true;
        const m0 = object(b.main);
        const m1 = object(a.main);
        if (text(m0.mode) === 'whitelist' && text(m1.mode) !== 'whitelist') return true;
        if (!covers(ruleChannelKeys(m1.channels), ruleChannelKeys(m0.channels))) return true;
        if (!covers(wordKeys(m1.keywords), wordKeys(m0.keywords))) return true;
        if (!covers(videoKeys(m1.blockedVideoIds || m1.videoIds), videoKeys(m0.blockedVideoIds || m0.videoIds))) return true;
        if (!covers(ruleChannelKeys(m0.whitelistChannels), ruleChannelKeys(m1.whitelistChannels))) return true;
        if (!covers(videoKeys(m0.allowedVideoIds), videoKeys(m1.allowedVideoIds))) return true;
        const k0 = object(b.kids);
        const k1 = object(a.kids);
        if (text(k0.mode) === 'whitelist' && text(k1.mode) !== 'whitelist') return true;
        if (!covers(ruleChannelKeys(k1.blockedChannels), ruleChannelKeys(k0.blockedChannels))) return true;
        if (!covers(wordKeys(k1.blockedKeywords), wordKeys(k0.blockedKeywords))) return true;
        if (!covers(ruleChannelKeys(k0.whitelistChannels), ruleChannelKeys(k1.whitelistChannels))) return true;
        if (!covers(videoKeys(k0.videoIds), videoKeys(k1.videoIds))) return true;
        return false;
    }

    /**
     * Which sheet a refused loosening gets (Android StudyLoosening.sheet): 'parent' while a parent's plan
     * or lock holds and the editor isn't that parent, 'locked' for a Locked session, 'gentle' while a
     * Gentle session runs; null lets the change through.
     */
    function looseningSheetKind({ parentHolds = false, activeIsSetter = false, lockMode = null, running = false } = {}) {
        if (parentHolds && !activeIsSetter) return 'parent';
        if (parentHolds) return null;
        if (lockMode === 'locked') return 'locked';
        if (lockMode === 'gentle' && running) return 'gentle';
        return null;
    }

    /** The rules a held profile keeps: its held settings, Main and Kids over the rest of `current`. */
    function withHeldRules(current, held) {
        const value = object(current);
        const rules = object(held);
        return { ...value, settings: clone(rules.settings), main: clone(rules.main), kids: clone(rules.kids) };
    }

    /** The rule parts of a profile, as held at a point in time. */
    function ruleSnapshot(profile) {
        const value = object(profile);
        return { settings: clone(object(value.settings)), main: clone(object(value.main)), kids: clone(object(value.kids)) };
    }

    function hasAlwaysScope(appliesIn) {
        return array(appliesIn).some(scope => text(scope).toUpperCase() === 'ALWAYS');
    }

    function normalizeWebsitePattern(raw) {
        return text(raw).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
    }

    /** True when `afterControls` is at least as strict as `beforeControls` (Android StudyTighten.appControlsTighter). */
    function appControlsTighter(beforeControls, afterControls, now = Date.now()) {
        if (!beforeControls || typeof beforeControls !== 'object') return true;
        if (!afterControls || typeof afterControls !== 'object') return false;
        if (text(afterControls.setByParentId) !== text(beforeControls.setByParentId)) return false;
        if (beforeControls.enabled !== false && afterControls.enabled === false) return false;
        const afterApps = array(afterControls.appRules).filter(r => r && typeof r === 'object');
        for (const rule of array(beforeControls.appRules)) {
            if (!rule || typeof rule !== 'object') continue;
            const pkg = text(rule.packageName).toLowerCase();
            const next = afterApps.find(r => text(r.packageName).toLowerCase() === pkg);
            if (!next) return false;
            if (rule.appliesIn === 'always' && next.appliesIn !== 'always') return false;
        }
        const afterSurfaces = array(afterControls.surfaceRules).filter(r => r && typeof r === 'object');
        for (const rule of array(beforeControls.surfaceRules)) {
            if (!rule || typeof rule !== 'object') continue;
            const next = afterSurfaces.find(r => r.surface === rule.surface);
            if (!next) return false;
            if (rule.appliesIn === 'always' && next.appliesIn !== 'always') return false;
        }
        const beforeFocus = beforeControls.focusShield;
        if (beforeFocus && typeof beforeFocus === 'object') {
            const afterFocus = afterControls.focusShield;
            if (!afterFocus || typeof afterFocus !== 'object') return false;
            const afterFocusSurfaces = array(afterFocus.surfaceRules).filter(r => r && typeof r === 'object');
            for (const surf of array(beforeFocus.surfaceRules)) {
                if (!surf || typeof surf !== 'object') continue;
                const cap = Number.isFinite(surf.dailyReelCap) ? surf.dailyReelCap : null;
                const minCap = Number.isFinite(surf.dailyMinuteCap) ? surf.dailyMinuteCap : null;
                if (cap === null && minCap === null) continue;
                const nextSurf = afterFocusSurfaces.find(r => r.platform === surf.platform && r.surface === surf.surface);
                if (!nextSurf) return false;
                if (nextSurf.action !== 'BLOCK_OPEN' && nextSurf.action !== 'blockOpen') {
                    if (cap !== null && (!Number.isFinite(nextSurf.dailyReelCap) || nextSurf.dailyReelCap > cap)) return false;
                    if (minCap !== null && (!Number.isFinite(nextSurf.dailyMinuteCap) || nextSurf.dailyMinuteCap > minCap)) return false;
                }
            }
            const afterFocusApps = array(afterFocus.appRules).filter(r => r && typeof r === 'object');
            for (const appRule of array(beforeFocus.appRules)) {
                if (!appRule || typeof appRule !== 'object') continue;
                const limit = Number.isFinite(appRule.dailyLimitMinutes) ? appRule.dailyLimitMinutes : null;
                if (limit === null || appRule.mode !== 'LIMIT') continue;
                const pkg = text(appRule.packageName).toLowerCase();
                const nextApp = afterFocusApps.find(r => text(r.packageName).toLowerCase() === pkg);
                if (!nextApp) return false;
                if (nextApp.mode !== 'BLOCK' && (!Number.isFinite(nextApp.dailyLimitMinutes) || nextApp.dailyLimitMinutes > limit)) return false;
            }
            // Schedules: enabled schedules must remain enabled with at least as broad days, flags, packages and window.
            const afterSchedules = array(afterFocus.schedules).filter(r => r && typeof r === 'object');
            for (const sched of array(beforeFocus.schedules)) {
                if (!sched || typeof sched !== 'object' || sched.enabled === false) continue;
                const nextSched = afterSchedules.find(s => text(s.id) === text(sched.id));
                if (!nextSched || nextSched.enabled === false) return false;
                const nextDays = new Set(array(nextSched.daysOfWeek));
                if (!array(sched.daysOfWeek).every(d => nextDays.has(d))) return false;
                if (sched.blockShortForm !== false && nextSched.blockShortForm === false) return false;
                if (sched.blockConfiguredApps !== false && nextSched.blockConfiguredApps === false) return false;
                const nextPkgs = new Set(array(nextSched.blockPackages).map(p => text(p).toLowerCase()));
                if (!array(sched.blockPackages).every(p => nextPkgs.has(text(p).toLowerCase()))) return false;
                const bs = Number(sched.startMinute); const be = Number(sched.endMinute);
                const ns = Number(nextSched.startMinute); const ne = Number(nextSched.endMinute);
                if (!Number.isFinite(bs) || !Number.isFinite(be) || !Number.isFinite(ns) || !Number.isFinite(ne)) return false;
                const beforeOvernight = be <= bs;
                const afterOvernight = ne <= ns;
                if (beforeOvernight !== afterOvernight) {
                    if (!(ns === bs && ne === be)) return false;
                } else if (ns > bs || ne < be) {
                    return false;
                }
            }
            // Breathing rules: must remain at least as strict unless upgraded to a BLOCK appRule covering ALWAYS.
            const afterBreathing = array(afterFocus.breathingRules).filter(r => r && typeof r === 'object');
            for (const breath of array(beforeFocus.breathingRules)) {
                if (!breath || typeof breath !== 'object') continue;
                const pkg = text(breath.packageName).toLowerCase();
                const breathAlways = hasAlwaysScope(breath.appliesIn);
                const upgradedToBlock = afterFocusApps.some(r => text(r.packageName).toLowerCase() === pkg
                    && text(r.mode).toUpperCase() === 'BLOCK'
                    && (!breathAlways || hasAlwaysScope(r.appliesIn)));
                if (upgradedToBlock) continue;
                const nextBreath = afterBreathing.find(r => text(r.packageName).toLowerCase() === pkg);
                if (!nextBreath) return false;
                const beforePause = Number.isFinite(breath.pauseSeconds) ? breath.pauseSeconds : 15;
                const nextPause = Number.isFinite(nextBreath.pauseSeconds) ? nextBreath.pauseSeconds : 15;
                const beforeGrant = Number.isFinite(breath.grantMinutes) ? breath.grantMinutes : 10;
                const nextGrant = Number.isFinite(nextBreath.grantMinutes) ? nextBreath.grantMinutes : 10;
                if (nextPause < beforePause) return false;
                if (nextGrant > beforeGrant) return false;
                if (breath.askReasonBeforeOpen === true && nextBreath.askReasonBeforeOpen !== true) return false;
                if (breathAlways && !hasAlwaysScope(nextBreath.appliesIn)) return false;
                if (Number.isFinite(breath.dailyOpenLimit)) {
                    if (!Number.isFinite(nextBreath.dailyOpenLimit) || nextBreath.dailyOpenLimit > breath.dailyOpenLimit) return false;
                }
            }
            // Website rules: every normalized pattern must remain and ALWAYS cannot be dropped.
            const afterWebsites = array(afterFocus.websiteRules).filter(r => r && typeof r === 'object');
            for (const site of array(beforeFocus.websiteRules)) {
                if (!site || typeof site !== 'object') continue;
                const pat = normalizeWebsitePattern(site.pattern);
                if (!pat) continue;
                const nextSite = afterWebsites.find(r => normalizeWebsitePattern(r.pattern) === pat);
                if (!nextSite) return false;
                if (hasAlwaysScope(site.appliesIn) && !hasAlwaysScope(nextSite.appliesIn)) return false;
            }
            // App/Site groups: enabled groups cannot be removed, disabled, narrowed, or loosened (Android StudyFamily.kt:1070-1110).
            const afterGroups = array(afterFocus.appGroups).filter(g => g && typeof g === 'object');
            for (const group of array(beforeFocus.appGroups)) {
                if (!group || typeof group !== 'object' || group.enabled === false) continue;
                const beforePkgs = array(group.packages).map(p => text(p).toLowerCase()).filter(Boolean);
                if (!beforePkgs.length) continue;
                const nextGroup = afterGroups.find(g => text(g.id) === text(group.id));
                if (!nextGroup || nextGroup.enabled === false) return false;
                const nextPkgs = new Set(array(nextGroup.packages).map(p => text(p).toLowerCase()).filter(Boolean));
                if (!beforePkgs.every(p => nextPkgs.has(p))) return false;
                if (hasAlwaysScope(group.appliesIn) && !hasAlwaysScope(nextGroup.appliesIn)) return false;
                const beforeMode = text(group.mode).toLowerCase() || 'block';
                const nextMode = text(nextGroup.mode).toLowerCase() || 'block';
                if (beforeMode === 'block') {
                    if (nextMode !== 'block') return false;
                } else if (beforeMode === 'dailyminutes' || beforeMode === 'daily_minutes') {
                    const limit = Number(group.dailyLimitMinutes);
                    if (!Number.isFinite(limit) || limit <= 0) continue;
                    if (nextMode !== 'block') {
                        if (nextMode !== 'dailyminutes' && nextMode !== 'daily_minutes') return false;
                        const nextLimit = Number(nextGroup.dailyLimitMinutes);
                        if (!Number.isFinite(nextLimit) || nextLimit <= 0 || nextLimit > limit) return false;
                    }
                } else if (beforeMode === 'schedule') {
                    const bs = Number(group.scheduleStartMinute);
                    const be = Number(group.scheduleEndMinute);
                    if (!Number.isFinite(bs) || !Number.isFinite(be)) continue;
                    if (nextMode !== 'block') {
                        if (nextMode !== 'schedule') return false;
                        const ns = Number(nextGroup.scheduleStartMinute);
                        const ne = Number(nextGroup.scheduleEndMinute);
                        if (!Number.isFinite(ns) || !Number.isFinite(ne)) return false;
                        const beforeDays = array(group.scheduleDaysOfWeek).length ? array(group.scheduleDaysOfWeek) : [1, 2, 3, 4, 5, 6, 7];
                        const nextDays = new Set(array(nextGroup.scheduleDaysOfWeek).length ? array(nextGroup.scheduleDaysOfWeek) : [1, 2, 3, 4, 5, 6, 7]);
                        if (!beforeDays.every(d => nextDays.has(d))) return false;
                        const beforeOvernight = be <= bs;
                        const afterOvernight = ne <= ns;
                        if (beforeOvernight !== afterOvernight) {
                            if (!(ns === bs && ne === be)) return false;
                        } else if (ns > bs || ne < be) {
                            return false;
                        }
                    }
                }
            }
            // Quick Lock: an active Quick Lock cannot be shortened or cleared.
            const beforeQuick = Number(beforeFocus.quickLockUntilMs) || 0;
            const afterQuick = Number(afterFocus.quickLockUntilMs) || 0;
            if (beforeQuick > now && afterQuick < beforeQuick) return false;
            // Accountability: preventUninstallInLockedMode cannot be turned off.
            if (object(beforeFocus.accountability).preventUninstallInLockedMode === true
                && object(afterFocus.accountability).preventUninstallInLockedMode !== true) {
                return false;
            }
        }
        return true;
    }

    return Object.freeze({
        VERSION, PROFILE_KEY, CAPABILITY, MANAGED_SCOPES, TAG_PREFIX, DEFAULT_FOCUS, FOCUS_LIMITS, DAYS,
        BREAK_REST, BREAK_NORMAL, SAVED_LIST_MODES,
        normalizeStudy, createStudy, weekViewEnabled, mergeStudy, mergeProgress, mergePackEdits, withoutLock,
        tightenAllowed, appControlsTighter, isParentLock, musicAllowed, breakSkipAllowed,
        channelKey, topicKey, isPackId, packIdOfTag, packIdsFromTags, profileStudy,
        ruleLayers, withRuleLayering, validateForSync,
        ruleLoosens, looseningSheetKind, withHeldRules, ruleSnapshot
    });
}));
