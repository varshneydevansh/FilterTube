/*
 * Search result filters: one engine for the extension and the apps.
 * Android/TV run a Kotlin port (SearchFilterEngine.kt) that must pass the same
 * cases in tests/fixtures/search_filters_cases.json. Change both together.
 *
 * A result is a plain record:
 *   { title, description, channelName, durationSeconds, viewCount,
 *     publishedAtMs, publishedExact, likeCount, isShort, verified, subscriberCount }
 * publishedExact is true when the date came from the player response
 * (publishDate/uploadDate) and false when it was read from "3 days ago".
 * When a date-based rule is on and the date isn't exact yet, the record is
 * pending: date and views-per-day rules wait instead of hiding it early.
 * Unknown numbers are null. A rule never hides a result because a value is
 * missing; "only short videos" is the one rule that needs a positive signal.
 */
(function (root) {
    'use strict';

    const SHORTS_MODES = ['all', 'hide', 'only'];
    const VERIFIED_MODES = ['either', 'only', 'hide'];
    const DATE_PRESETS = ['any', 'hour', 'today', 'week', 'month', 'year', 'custom'];
    const SORT_KEYS = ['relevance', 'date', 'views', 'viewsPerDay', 'likes', 'subscribers', 'duration'];
    const HOUR = 3600000;
    const DAY = 86400000;
    const PRESET_MS = { hour: HOUR, today: DAY, week: 7 * DAY, month: 30 * DAY, year: 365 * DAY };
    const NUMBER_KEYS = [
        'publishedAfterMs', 'publishedBeforeMs',
        'durationMinSeconds', 'durationMaxSeconds',
        'viewsMin', 'viewsMax', 'viewsPerDayMin', 'viewsPerDayMax',
        'likesMin', 'likesMax'
    ];
    const LIST_KEYS = ['titleInclude', 'titleExclude', 'descriptionInclude', 'descriptionExclude', 'excludeChannelKeywords'];

    function num(value) {
        const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
        return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
    }

    function terms(value) {
        const source = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(',') : []);
        const out = [];
        for (const entry of source) {
            if (typeof entry !== 'string') continue;
            const term = entry.trim().toLowerCase();
            if (term && !out.includes(term)) out.push(term);
        }
        return out;
    }

    function pick(value, allowed, fallback) {
        return allowed.includes(value) ? value : fallback;
    }

    /** Normalizes stored settings. Keys this build does not know are kept. */
    function normalize(raw) {
        const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        const out = Object.assign({}, src);
        out.enabled = src.enabled !== false;
        out.datePreset = pick(src.datePreset, DATE_PRESETS, 'any');
        for (const key of NUMBER_KEYS) out[key] = num(src[key]);
        for (const key of LIST_KEYS) out[key] = terms(src[key]);
        out.shortsMode = pick(src.shortsMode, SHORTS_MODES, 'all');
        out.verifiedMode = pick(src.verifiedMode, VERIFIED_MODES, 'either');
        out.sortBy = pick(src.sortBy, SORT_KEYS, 'relevance');
        out.sortAscending = src.sortAscending === true;
        return out;
    }

    /** True when any rule or a sort would change the results. */
    function isActive(raw) {
        const s = normalize(raw);
        if (!s.enabled) return false;
        if (s.datePreset !== 'any' && (s.datePreset !== 'custom' || s.publishedAfterMs !== null || s.publishedBeforeMs !== null)) return true;
        if (NUMBER_KEYS.slice(2).some(key => s[key] !== null)) return true;
        if (LIST_KEYS.some(key => s[key].length > 0)) return true;
        return s.shortsMode !== 'all' || s.verifiedMode !== 'either' || s.sortBy !== 'relevance';
    }

    /** Date, views-per-day or a date/views-per-day sort is on. */
    function needsExactDate(raw) {
        const s = normalize(raw);
        if (!s.enabled) return false;
        return (s.datePreset !== 'any' && (s.datePreset !== 'custom' || s.publishedAfterMs !== null || s.publishedBeforeMs !== null))
            || s.viewsPerDayMin !== null || s.viewsPerDayMax !== null
            || s.sortBy === 'date' || s.sortBy === 'viewsPerDay';
    }

    function needsLikes(raw) {
        const s = normalize(raw);
        return s.enabled && (s.likesMin !== null || s.likesMax !== null || s.sortBy === 'likes');
    }

    /** The record still waits for fetched data before date or like rules can judge it. */
    function isPending(record, raw) {
        if (!record) return false;
        return (needsExactDate(raw) && record.publishedExact !== true)
            || (needsLikes(raw) && num(record.likeCount) === null);
    }

    function viewsPerDay(record, nowMs) {
        const views = num(record?.viewCount);
        const published = num(record?.publishedAtMs);
        if (views === null || published === null) return null;
        const days = Math.max(1, (nowMs - published) / DAY);
        return views / days;
    }

    function outside(value, min, max) {
        if (value === null) return false;
        return (min !== null && value < min) || (max !== null && value > max);
    }

    function text(value) {
        return typeof value === 'string' ? value.toLowerCase() : '';
    }

    /** Returns the first failing rule name, or null when the result stays. */
    function rejectReason(record, raw, nowMs) {
        const s = normalize(raw);
        if (!s.enabled || !record) return null;
        const now = num(nowMs) ?? Date.now();
        const isShort = record.isShort === true;
        if (s.shortsMode === 'hide' && isShort) return 'shorts';
        if (s.shortsMode === 'only' && !isShort) return 'shorts';

        // An approximate date ("3 days ago") never hides a result on its own.
        const published = record.publishedExact === false ? null : num(record.publishedAtMs);
        if (published !== null) {
            if (s.datePreset === 'custom') {
                if (s.publishedAfterMs !== null && published < s.publishedAfterMs) return 'date';
                if (s.publishedBeforeMs !== null && published > s.publishedBeforeMs) return 'date';
            } else if (PRESET_MS[s.datePreset] && now - published > PRESET_MS[s.datePreset]) {
                return 'date';
            }
        }
        if (outside(num(record.durationSeconds), s.durationMinSeconds, s.durationMaxSeconds)) return 'duration';
        if (outside(num(record.viewCount), s.viewsMin, s.viewsMax)) return 'views';
        if (published !== null && outside(viewsPerDay(record, now), s.viewsPerDayMin, s.viewsPerDayMax)) return 'viewsPerDay';
        if (outside(num(record.likeCount), s.likesMin, s.likesMax)) return 'likes';

        const title = text(record.title);
        if (s.titleInclude.length && !s.titleInclude.every(term => title.includes(term))) return 'title';
        if (s.titleExclude.some(term => title.includes(term))) return 'title';
        const description = text(record.description);
        // A missing description can't prove a must-include term is absent.
        if (description && s.descriptionInclude.length && !s.descriptionInclude.every(term => description.includes(term))) return 'description';
        if (s.descriptionExclude.some(term => description.includes(term))) return 'description';
        const channel = text(record.channelName);
        if (s.excludeChannelKeywords.some(term => channel.includes(term))) return 'channel';
        if (s.verifiedMode === 'only' && record.verified === false) return 'verified';
        if (s.verifiedMode === 'hide' && record.verified === true) return 'verified';
        return null;
    }

    function matches(record, raw, nowMs) {
        return rejectReason(record, raw, nowMs) === null;
    }

    function sortValue(record, key, nowMs) {
        switch (key) {
            case 'date': return num(record?.publishedAtMs);
            case 'views': return num(record?.viewCount);
            case 'viewsPerDay': return viewsPerDay(record, nowMs);
            case 'likes': return num(record?.likeCount);
            case 'subscribers': return num(record?.subscriberCount);
            case 'duration': return num(record?.durationSeconds);
            default: return null;
        }
    }

    /**
     * Returns the indexes of records in display order. Stable; records without
     * the sort value keep their relative order after the ones that have it.
     */
    function order(records, raw, nowMs) {
        const s = normalize(raw);
        const list = Array.isArray(records) ? records : [];
        const indexes = list.map((_, i) => i);
        if (!s.enabled || s.sortBy === 'relevance') return indexes;
        const now = num(nowMs) ?? Date.now();
        const values = list.map(record => sortValue(record, s.sortBy, now));
        return indexes.sort((a, b) => {
            const va = values[a], vb = values[b];
            if (va === null && vb === null) return a - b;
            if (va === null) return 1;
            if (vb === null) return -1;
            if (va !== vb) return s.sortAscending ? va - vb : vb - va;
            return a - b;
        });
    }

    /* ---- Parsers for display text (English, as the apps request it). ---- */

    const AGE_UNITS = [
        [/^(?:second|sec)s?$/, 1000], [/^(?:minute|min)s?$/, 60000], [/^(?:hour|hr)s?$/, HOUR],
        [/^days?$/, DAY], [/^weeks?$/, 7 * DAY], [/^months?$/, 30 * DAY], [/^years?$/, 365 * DAY]
    ];

    /** "Streamed 3 days ago" -> epoch ms. Null when the text isn't an age. */
    function parseAge(value, nowMs) {
        if (typeof value !== 'string') return null;
        const match = value.toLowerCase().match(/(\d+)\s*([a-z]+)\s+ago\b/);
        if (!match) return null;
        const unit = AGE_UNITS.find(([pattern]) => pattern.test(match[2]));
        if (!unit) return null;
        const now = num(nowMs) ?? Date.now();
        return now - Number(match[1]) * unit[1];
    }

    /** Player microformat date ("2024-01-03" or ISO with offset) -> epoch ms. */
    function parseDate(value) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value.trim())) return null;
        const ms = Date.parse(value.trim().length === 10 ? value.trim() + 'T00:00:00Z' : value.trim());
        return Number.isFinite(ms) ? ms : null;
    }

    /** "1:02:03" or "12:34" -> seconds. */
    function parseClock(value) {
        if (typeof value !== 'string' || !/^\s*\d+(?::\d{1,2}){1,2}\s*$/.test(value)) return null;
        return value.trim().split(':').reduce((total, part) => total * 60 + Number(part), 0);
    }

    /** "1.2M views", "12,345 views", "No views" -> count. Rounded is fine for filtering. */
    function parseCount(value) {
        if (typeof value === 'number') return num(value);
        if (typeof value !== 'string') return null;
        const raw = value.toLowerCase().replace(/[\u00a0\u202f]/g, ' ').trim();
        if (/^no (?:views|likes|subscribers)$/.test(raw)) return 0;
        if (/watching|waiting/.test(raw)) return null;
        const match = raw.match(/^(\d[\d,]*(?:\.\d+)?)\s*([kmb])?\b/);
        if (!match) return null;
        const base = Number(match[1].replace(/,/g, ''));
        const scale = { k: 1e3, m: 1e6, b: 1e9 }[match[2]] || 1;
        return Number.isFinite(base) ? Math.round(base * scale) : null;
    }

    const api = {
        SHORTS_MODES, VERIFIED_MODES, DATE_PRESETS, SORT_KEYS,
        normalize, isActive, matches, rejectReason, order, viewsPerDay,
        needsExactDate, needsLikes, isPending,
        parseAge, parseClock, parseCount, parseDate
    };
    root.FilterTubeSearchFilters = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
