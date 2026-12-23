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
    const WATCHED_MODES = ['all', 'unwatched', 'hide_watched'];
    const VERIFIED_MODES = ['either', 'only', 'hide'];
    const DATE_PRESETS = ['any', 'hour', 'today', 'week', 'month', 'year', '5years', '10years', 'custom'];
    const SORT_KEYS = ['relevance', 'date', 'views', 'viewsPerDay', 'likes', 'subscribers', 'duration'];
    const HOUR = 3600000;
    const DAY = 86400000;
    const PRESET_MS = {
        hour: HOUR,
        today: DAY,
        week: 7 * DAY,
        month: 30 * DAY,
        year: 365 * DAY,
        '5years': 5 * 365 * DAY,
        '10years': 10 * 365 * DAY
    };
    const NUMBER_KEYS = [
        'publishedAfterMs', 'publishedBeforeMs',
        'durationMinSeconds', 'durationMaxSeconds',
        'viewsMin', 'viewsMax', 'viewsPerDayMin', 'viewsPerDayMax',
        'likesMin', 'likesMax'
    ];
    const LIST_KEYS = ['titleInclude', 'titleExclude', 'descriptionInclude', 'descriptionExclude', 'excludeChannelKeywords'];
    // "Search in": keep only results already in one of the profile's lists.
    // Same JSON key and values as Android's NativeMainSearchLibrarySource.
    const LIBRARY_SOURCES = ['history', 'likes', 'later'];
    const LIBRARY_SOURCES_NEEDING_ACCOUNT = ['likes'];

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

    /** "history" | "likes" | "later", or null for anything else. */
    function librarySourceOf(value) {
        const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
        return LIBRARY_SOURCES.includes(key) ? key : null;
    }

    function librarySourceNeedsAccount(value) {
        return LIBRARY_SOURCES_NEEDING_ACCOUNT.includes(librarySourceOf(value));
    }

    /**
     * Drops a scope this profile can't use: Likes needs a signed-in account and
     * is never available on a child profile (same rule as Following).
     */
    function librarySourceForProfile(value, opts) {
        const source = librarySourceOf(value);
        if (!source) return null;
        const o = opts && typeof opts === 'object' ? opts : {};
        if (librarySourceNeedsAccount(source) && (o.signedIn === false || o.childProfile === true)) return null;
        return source;
    }

    /** Normalizes stored settings. Keys this build does not know are kept. */
    function normalize(raw, opts) {
        const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        const out = Object.assign({}, src);
        out.enabled = src.enabled !== false;
        out.datePreset = pick(src.datePreset, DATE_PRESETS, 'any');
        for (const key of NUMBER_KEYS) out[key] = num(src[key]);
        for (const key of LIST_KEYS) out[key] = terms(src[key]);
        out.shortsMode = pick(src.shortsMode, SHORTS_MODES, 'all');
        out.watchedMode = pick(src.watchedMode, WATCHED_MODES, 'all');
        out.subscriptionsOnly = src.subscriptionsOnly === true;
        out.channelInclude = typeof src.channelInclude === 'string' ? src.channelInclude.trim().slice(0, 120) : '';
        out.verifiedMode = pick(src.verifiedMode, VERIFIED_MODES, 'either');
        out.sortBy = pick(src.sortBy, SORT_KEYS, 'relevance');
        out.sortAscending = src.sortAscending === true;
        const library = librarySourceOf(src.librarySource);
        if (library) {
            out.librarySource = library;
        } else {
            delete out.librarySource;
        }
        if (hasAdvancedKeys(src)) {
            const adv = fromCanonicalJson(src, opts);
            out.resultType = adv.resultType;
            out.uploaded = adv.uploaded;
            out.length = adv.length;
            out.order = adv.order;
            out.features = adv.features;
            if (adv.sp) {
                out.sp = adv.sp;
            } else {
                delete out.sp;
            }
        }
        return out;
    }

    /** True when any rule or a sort would change the results. */
    function isActive(raw, opts) {
        const s = normalize(raw, opts);
        if (!s.enabled) return false;
        if (hasAdvancedKeys(s) && isAdvancedActive(s, opts)) return true;
        if (s.datePreset !== 'any' && (s.datePreset !== 'custom' || s.publishedAfterMs !== null || s.publishedBeforeMs !== null)) return true;
        if (NUMBER_KEYS.slice(2).some(key => s[key] !== null)) return true;
        if (LIST_KEYS.some(key => s[key].length > 0)) return true;
        return s.shortsMode !== 'all' || s.watchedMode !== 'all' || s.subscriptionsOnly === true || Boolean(s.channelInclude) || s.verifiedMode !== 'either' || s.sortBy !== 'relevance' || Boolean(s.librarySource);
    }

    /** On, and this tab is showing search results. */
    function isActiveOnResultsPage(raw, path) {
        const current = path === undefined && typeof document !== 'undefined' ? document.location?.pathname : path;
        return current === '/results' && Boolean(raw) && isActive(raw);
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
        if (s.watchedMode !== 'all') {
            const pct = num(record.percentDurationWatched);
            if (s.watchedMode === 'unwatched' && (pct !== null ? pct > 0 : record.watched === true)) return 'watched';
            if (s.watchedMode === 'hide_watched' && (pct !== null ? pct >= 80 : record.watched === true)) return 'watched';
        }
        if (s.subscriptionsOnly && record.isSubscribed === false) return 'subscriptions';
        // inLibrary is null while the list loads or can't be read: never hide on that.
        if (s.librarySource && record.inLibrary === false) return 'library';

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
        if (s.channelInclude && !matchesChannelInclude(record, s.channelInclude)) return 'channelInclude';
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

    /* ---- Advanced search filters (exact Android sp protobuf + canonical JSON). ---- */

    const RESULT_TYPES = ['all', 'videos', 'shorts', 'live', 'channels', 'playlists', 'movies'];
    const UPLOADED_OPTIONS = ['any', 'hour', 'day', 'week', 'month', 'year'];
    const LENGTH_OPTIONS = ['any', 'short', 'medium', 'long'];
    const FEATURE_OPTIONS = ['hd', 'captions', 'creative_commons', '3d', 'purchased', '4k', '360', 'location', 'hdr', 'vr180'];
    const ORDER_OPTIONS = ['relevance', 'rating', 'upload_date', 'views'];

    const UPLOADED_CODES = { any: 0, hour: 1, day: 2, week: 3, month: 4, year: 5 };
    const UPLOADED_FROM_CODE = { 1: 'hour', 2: 'day', 3: 'week', 4: 'month', 5: 'year' };
    const RESULT_TYPE_CODES = { videos: 1, shorts: 9, live: 1, channels: 2, playlists: 3, movies: 4 };
    const RESULT_TYPE_FROM_CODE = { 1: 'videos', 2: 'channels', 3: 'playlists', 4: 'movies', 9: 'shorts' };
    const LENGTH_CODES = { any: 0, short: 4, medium: 5, long: 2 };
    const LENGTH_FROM_CODE = { 4: 'short', 5: 'medium', 2: 'long' };
    const ORDER_CODES = { relevance: 0, rating: 1, upload_date: 2, views: 3 };
    const ORDER_FROM_CODE = { 1: 'rating', 2: 'upload_date', 3: 'views' };
    const FEATURE_FIELD_NUMBERS = {
        hd: 4,
        captions: 5,
        creative_commons: 6,
        '3d': 7,
        purchased: 9,
        '4k': 14,
        '360': 15,
        location: 23,
        hdr: 25,
        vr180: 26
    };
    const FEATURE_FROM_FIELD = Object.fromEntries(
        Object.entries(FEATURE_FIELD_NUMBERS).map(([k, v]) => [v, k])
    );
    const ADVANCED_KEYS = ['resultType', 'uploaded', 'length', 'order', 'features', 'sp'];

    function hasAdvancedKeys(src) {
        return Boolean(src && typeof src === 'object' && ADVANCED_KEYS.some(k => k in src));
    }

    function encodeVarint(value, out) {
        let v = value >>> 0;
        while (v >= 0x80) {
            out.push((v & 0x7f) | 0x80);
            v >>>= 7;
        }
        out.push(v & 0x7f);
    }

    function decodeVarint(bytes, offset) {
        let value = 0;
        let shift = 0;
        let pos = offset;
        while (pos < bytes.length && shift < 35) {
            const b = bytes[pos++];
            value |= (b & 0x7f) << shift;
            if ((b & 0x80) === 0) return { value: value >>> 0, next: pos };
            shift += 7;
        }
        return null;
    }

    function bytesToBase64(bytes) {
        if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
            return Buffer.from(bytes).toString('base64');
        }
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        return btoa(binary);
    }

    function base64ToBytes(b64) {
        if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
            return Array.from(Buffer.from(b64, 'base64'));
        }
        const binary = atob(b64);
        const bytes = new Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }

    function normalizeAdvanced(raw, opts) {
        let src = raw;
        if (typeof src === 'string') {
            try { src = JSON.parse(src); } catch (_) { src = {}; }
        }
        if (!src || typeof src !== 'object' || Array.isArray(src)) src = {};
        const hideShorts = Boolean(opts && opts.hideShorts);

        let resultType = pick(src.resultType, RESULT_TYPES, 'all');
        if (hideShorts && resultType === 'shorts') resultType = 'all';

        const videoOnlyAllowed = resultType !== 'channels' && resultType !== 'playlists';
        const rawUploaded = src.uploaded === 'today' ? 'day' : src.uploaded;
        const uploaded = videoOnlyAllowed ? pick(rawUploaded, UPLOADED_OPTIONS, 'any') : 'any';
        const length = videoOnlyAllowed ? pick(src.length, LENGTH_OPTIONS, 'any') : 'any';
        const orderVal = pick(src.order, ORDER_OPTIONS, 'relevance');

        const seenFeatures = new Set();
        const features = [];
        if (videoOnlyAllowed && Array.isArray(src.features)) {
            for (const entry of src.features) {
                if (typeof entry !== 'string') continue;
                const key = entry.trim().toLowerCase();
                if (Object.prototype.hasOwnProperty.call(FEATURE_FIELD_NUMBERS, key) && !seenFeatures.has(key)) {
                    seenFeatures.add(key);
                    features.push(key);
                }
            }
            features.sort((a, b) => FEATURE_FIELD_NUMBERS[a] - FEATURE_FIELD_NUMBERS[b]);
        }

        return { resultType, uploaded, length, order: orderVal, features };
    }

    function encodeSearchParams(raw, opts) {
        const norm = normalizeAdvanced(raw, opts);
        const nestedFields = [];
        if (norm.uploaded !== 'any') {
            nestedFields.push([1, UPLOADED_CODES[norm.uploaded]]);
        }
        if (norm.resultType !== 'all') {
            nestedFields.push([2, RESULT_TYPE_CODES[norm.resultType]]);
        }
        if (norm.length !== 'any') {
            nestedFields.push([3, LENGTH_CODES[norm.length]]);
        }
        if (norm.resultType === 'live') {
            nestedFields.push([8, 1]);
        }
        for (const feat of norm.features) {
            nestedFields.push([FEATURE_FIELD_NUMBERS[feat], 1]);
        }
        nestedFields.sort((a, b) => a[0] - b[0]);

        const nestedBytes = [];
        for (const [fieldNum, val] of nestedFields) {
            encodeVarint((fieldNum << 3) | 0, nestedBytes);
            encodeVarint(val, nestedBytes);
        }

        const outerBytes = [];
        const orderCode = ORDER_CODES[norm.order] || 0;
        if (orderCode !== 0) {
            encodeVarint((1 << 3) | 0, outerBytes);
            encodeVarint(orderCode, outerBytes);
        }
        if (nestedBytes.length > 0) {
            encodeVarint((2 << 3) | 2, outerBytes);
            encodeVarint(nestedBytes.length, outerBytes);
            for (let i = 0; i < nestedBytes.length; i++) outerBytes.push(nestedBytes[i]);
        }

        if (outerBytes.length === 0) return null;
        return encodeURIComponent(bytesToBase64(outerBytes));
    }

    function decodeSearchParams(sp, opts) {
        if (typeof sp !== 'string' || !sp.trim()) {
            return { options: normalizeAdvanced({}, opts), opaque: false };
        }
        let bytes;
        try {
            const decoded = decodeURIComponent(sp.trim());
            bytes = base64ToBytes(decoded);
        } catch (_) {
            return { options: normalizeAdvanced({}, opts), opaque: true, rawSp: sp };
        }

        const parsed = { resultType: 'all', uploaded: 'any', length: 'any', order: 'relevance', features: [] };
        let liveFlag = false;
        let opaque = false;
        let pos = 0;

        while (pos < bytes.length) {
            const tagRes = decodeVarint(bytes, pos);
            if (!tagRes) { opaque = true; break; }
            pos = tagRes.next;
            const fieldNum = tagRes.value >>> 3;
            const wireType = tagRes.value & 0x7;

            if (fieldNum === 1 && wireType === 0) {
                const valRes = decodeVarint(bytes, pos);
                if (!valRes) { opaque = true; break; }
                pos = valRes.next;
                if (ORDER_FROM_CODE[valRes.value]) {
                    parsed.order = ORDER_FROM_CODE[valRes.value];
                } else if (valRes.value !== 0) {
                    opaque = true;
                }
            } else if (fieldNum === 2 && wireType === 2) {
                const lenRes = decodeVarint(bytes, pos);
                if (!lenRes || pos + lenRes.value > bytes.length) { opaque = true; break; }
                pos = lenRes.next;
                const end = pos + lenRes.value;
                while (pos < end) {
                    const nTag = decodeVarint(bytes, pos);
                    if (!nTag) { opaque = true; break; }
                    pos = nTag.next;
                    const nField = nTag.value >>> 3;
                    const nWire = nTag.value & 0x7;
                    if (nWire !== 0) { opaque = true; pos = end; break; }
                    const nVal = decodeVarint(bytes, pos);
                    if (!nVal) { opaque = true; break; }
                    pos = nVal.next;
                    if (nField === 1 && UPLOADED_FROM_CODE[nVal.value]) {
                        parsed.uploaded = UPLOADED_FROM_CODE[nVal.value];
                    } else if (nField === 2 && RESULT_TYPE_FROM_CODE[nVal.value]) {
                        parsed.resultType = RESULT_TYPE_FROM_CODE[nVal.value];
                    } else if (nField === 3 && LENGTH_FROM_CODE[nVal.value]) {
                        parsed.length = LENGTH_FROM_CODE[nVal.value];
                    } else if (nField === 8 && nVal.value === 1) {
                        liveFlag = true;
                    } else if (FEATURE_FROM_FIELD[nField] && nVal.value === 1) {
                        parsed.features.push(FEATURE_FROM_FIELD[nField]);
                    } else {
                        opaque = true;
                    }
                }
            } else {
                opaque = true;
                break;
            }
        }

        if (liveFlag && (parsed.resultType === 'videos' || parsed.resultType === 'all')) {
            parsed.resultType = 'live';
        }
        return {
            options: normalizeAdvanced(parsed, opts),
            opaque,
            ...(opaque ? { rawSp: sp } : {})
        };
    }

    function toCanonicalJson(raw, opts) {
        const norm = normalizeAdvanced(raw, opts);
        const sp = encodeSearchParams(norm, opts);
        const out = {
            resultType: norm.resultType,
            uploaded: norm.uploaded,
            length: norm.length,
            order: norm.order,
            features: norm.features
        };
        if (sp) out.sp = sp;
        return out;
    }

    function fromCanonicalJson(input, opts) {
        let obj = input;
        if (typeof obj === 'string') {
            try { obj = JSON.parse(obj); } catch (_) { obj = {}; }
        }
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            return toCanonicalJson({}, opts);
        }
        const hasStructured = ['resultType', 'uploaded', 'length', 'order', 'features'].some(k => k in obj);
        if (!hasStructured && typeof obj.sp === 'string' && obj.sp.trim()) {
            const decoded = decodeSearchParams(obj.sp, opts);
            return toCanonicalJson(decoded.options, opts);
        }
        return toCanonicalJson(obj, opts);
    }

    function isAdvancedActive(raw, opts) {
        const norm = normalizeAdvanced(raw, opts);
        return norm.resultType !== 'all'
            || norm.uploaded !== 'any'
            || norm.length !== 'any'
            || norm.order !== 'relevance'
            || norm.features.length > 0;
    }

    /**
     * Smallest provider upload-date window covering a custom date range.
     * Used only when building the outbound search request sp= so recent uploads
     * are returned before client-side exact trimming; never written into saved state.
     * Ranges older than 1 year (including 5years / 10years) return 'any'.
     */
    function coveringUploadWindow(raw, nowMs) {
        const s = normalize(raw);
        if (!s.enabled) return 'any';
        if (s.datePreset === 'hour') return 'hour';
        if (s.datePreset === 'today') return 'day';
        if (s.datePreset === 'week') return 'week';
        if (s.datePreset === 'month') return 'month';
        if (s.datePreset === 'year') return 'year';
        if (s.datePreset !== 'custom' || s.publishedAfterMs === null) return 'any';
        const now = num(nowMs) ?? Date.now();
        const ageMs = now - s.publishedAfterMs;
        if (ageMs <= HOUR) return 'hour';
        if (ageMs <= DAY) return 'day';
        if (ageMs <= 7 * DAY) return 'week';
        if (ageMs <= 30 * DAY) return 'month';
        if (ageMs <= 365 * DAY) return 'year';
        return 'any';
    }

    /**
     * Builds the effective outbound sp= parameter for a search request.
     * Adds the covering upload-date window for custom date ranges without
     * mutating canonical saved options or surfacing a synthetic preset chip.
     */
    function effectiveRequestSp(raw, opts, nowMs) {
        const adv = normalizeAdvanced(raw, opts);
        const videoOnlyAllowed = adv.resultType !== 'channels' && adv.resultType !== 'playlists';
        if (videoOnlyAllowed && adv.uploaded === 'any') {
            const cover = coveringUploadWindow(raw, nowMs);
            if (cover !== 'any') {
                return encodeSearchParams(Object.assign({}, adv, { uploaded: cover }), opts);
            }
        }
        return encodeSearchParams(adv, opts);
    }

    /** Parses user-entered shorthand numbers like "1.2K", "3M", "500", "1,200". */
    function parseNumberInput(value) {
        if (value === null || value === undefined) return null;
        const raw = String(value).trim();
        if (!raw) return null;
        const match = raw.toLowerCase().replace(/,/g, '').match(/^(\d+(?:\.\d+)?)\s*([kmb])?$/);
        if (!match) return NaN;
        const base = Number(match[1]);
        if (!Number.isFinite(base) || base < 0) return NaN;
        const scale = { k: 1e3, m: 1e6, b: 1e9 }[match[2]] || 1;
        return Math.round(base * scale);
    }

    /** Parses user-entered durations like "1:30:00", "12:34", "90m", "1h 20m", "45s", or plain minutes. */
    function parseDurationInput(value) {
        if (value === null || value === undefined) return null;
        const raw = String(value).trim().toLowerCase();
        if (!raw) return null;
        if (/^\d+(?::\d{1,2}){1,2}$/.test(raw)) {
            return parseClock(raw);
        }
        if (/^\d+(?:\.\d+)?$/.test(raw)) {
            const mins = Number(raw);
            return Number.isFinite(mins) && mins >= 0 ? Math.round(mins * 60) : NaN;
        }
        const tokenRe = /(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)\b/g;
        let total = 0;
        let matched = false;
        let consumed = '';
        let m;
        while ((m = tokenRe.exec(raw)) !== null) {
            matched = true;
            consumed += m[0];
            const n = Number(m[1]);
            const unit = m[2][0];
            if (unit === 'h') total += n * 3600;
            else if (unit === 'm') total += n * 60;
            else total += n;
        }
        if (!matched || raw.replace(/\s+/g, '') !== consumed.replace(/\s+/g, '')) return NaN;
        return Math.round(total);
    }

    function formatDurationInput(seconds) {
        const s = num(seconds);
        if (s === null) return '';
        const whole = Math.round(s);
        const h = Math.floor(whole / 3600);
        const m = Math.floor((whole % 3600) / 60);
        const sec = whole % 60;
        if (h > 0 && sec === 0 && m === 0) return `${h}h`;
        if (h === 0 && sec === 0) return `${m}m`;
        if (h === 0 && m === 0) return `${sec}s`;
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
        return `${m}:${String(sec).padStart(2, '0')}`;
    }

    function formatCompactNumber(value) {
        const n = num(value);
        if (n === null) return '';
        if (n >= 1e9 && n % 1e8 === 0) return `${(n / 1e9).toFixed(n % 1e9 === 0 ? 0 : 1)}B`;
        if (n >= 1e6 && n % 1e5 === 0) return `${(n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 1)}M`;
        if (n >= 1e3 && n % 1e2 === 0) return `${(n / 1e3).toFixed(n % 1e3 === 0 ? 0 : 1)}K`;
        return String(n);
    }

    function countActiveFilters(raw) {
        const s = normalize(raw);
        if (!s.enabled) return { total: 0, videos: 0, channels: 0 };
        let videos = 0;
        let channels = 0;
        if (s.datePreset === '5years' || s.datePreset === '10years' || (s.datePreset === 'custom' && (s.publishedAfterMs !== null || s.publishedBeforeMs !== null))) videos += 1;
        if (s.durationMinSeconds !== null || s.durationMaxSeconds !== null) videos += 1;
        if (s.viewsMin !== null || s.viewsMax !== null) videos += 1;
        if (s.viewsPerDayMin !== null || s.viewsPerDayMax !== null) videos += 1;
        if (s.likesMin !== null || s.likesMax !== null) videos += 1;
        if (s.titleInclude.length > 0) videos += 1;
        if (s.titleExclude.length > 0) videos += 1;
        if (s.descriptionInclude.length > 0) videos += 1;
        if (s.descriptionExclude.length > 0) videos += 1;
        if (s.shortsMode !== 'all') videos += 1;
        if (s.watchedMode !== 'all') videos += 1;
        if (s.sortBy !== 'relevance') videos += 1;
        if (s.librarySource) videos += 1;
        if (s.subscriptionsOnly) channels += 1;
        if (s.channelInclude) channels += 1;
        if (s.excludeChannelKeywords.length > 0) channels += 1;
        if (s.verifiedMode !== 'either') channels += 1;
        return { total: videos + channels, videos, channels };
    }

    function hasMoreFilters(raw) {
        const s = normalize(raw);
        if (!s.enabled) return false;
        if (s.datePreset === '5years' || s.datePreset === '10years') return true;
        if (s.datePreset === 'custom' && (s.publishedAfterMs !== null || s.publishedBeforeMs !== null)) return true;
        if (NUMBER_KEYS.slice(2).some(key => s[key] !== null)) return true;
        if (LIST_KEYS.some(key => s[key].length > 0)) return true;
        return s.shortsMode !== 'all' || s.watchedMode !== 'all' || s.subscriptionsOnly === true || Boolean(s.channelInclude) || s.verifiedMode !== 'either' || s.sortBy !== 'relevance' || Boolean(s.librarySource);
    }

    function clearMoreFilters(raw, opts) {
        const adv = toCanonicalJson(raw, opts);
        if (!isAdvancedActive(adv, opts)) return null;
        return normalize(Object.assign({ enabled: true }, adv), opts);
    }

    function exportSavedSearch(raw, opts) {
        return toCanonicalJson(raw, opts);
    }

    function importSavedSearch(input, opts) {
        let obj = input;
        if (typeof obj === 'string') {
            const trimmed = obj.trim();
            if (!trimmed) return { ok: false, error: 'invalid_json' };
            try {
                obj = JSON.parse(trimmed);
            } catch (_) {
                return { ok: false, error: 'invalid_json' };
            }
        }
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            return { ok: false, error: 'invalid_json' };
        }
        const canonical = fromCanonicalJson(obj, opts);
        const merged = normalize(Object.assign({ enabled: true }, obj, canonical), opts);
        return {
            ok: true,
            canonical,
            searchFilters: merged
        };
    }

    // Matches a video record against an explicit channelInclude filter (@handle, channel name, or UC id).
    function matchesChannelInclude(record, rawTarget) {
        const target = typeof rawTarget === 'string' ? rawTarget.trim().toLowerCase() : '';
        if (!target) return true;
        const name = text(record?.channelName);
        const handle = text(record?.channelHandle);
        const channelId = text(record?.channelId);
        // If no channel identity is available yet on this record, do not hide it prematurely.
        if (!name && !handle && !channelId) return true;
        const bareTarget = target.startsWith('@') ? target.slice(1) : target;
        const bareHandle = handle.startsWith('@') ? handle.slice(1) : handle;
        if (channelId && (channelId === target || channelId === bareTarget)) return true;
        if (bareHandle && (bareHandle === bareTarget || bareHandle.includes(bareTarget))) return true;
        if (name) {
            if (name === bareTarget || name.includes(bareTarget)) return true;
            const compactName = name.replace(/[^a-z0-9]/g, '');
            const compactTarget = bareTarget.replace(/[^a-z0-9]/g, '');
            if (compactTarget.length >= 2 && compactName && (compactName === compactTarget || compactName.includes(compactTarget))) {
                return true;
            }
        }
        return false;
    }

    var SHORTCUT_DURATION_RE = /^(<=|<|>=|>)(\d+(?::\d{1,2}){1,2}|(?:\d+(?:\.\d+)?(?:h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds))+)$/i;
    var SHORTCUT_VIEWS_RE = /^(<=|<|>=|>)(\d+(?:\.\d+)?[kmb])$/i;
    var SHORTCUT_DATE_RE = /^date:(hour|today|day|week|month|year|5y|5years|10y|10years)$/i;
    var SHORTCUT_CHANNEL_RE = /^@([A-Za-z0-9._-]{2,64})$/;
    var SHORTCUT_FOLLOWING_RE = /^in:(subs|following)$/i;
    var SHORTCUT_UNWATCHED_RE = /^unwatched$/i;
    var SHORTCUT_LIBRARY_RE = /^in:(history|watched|likes|liked|later|watchlater|wl)$/i;
    var SHORTCUT_LIBRARY_ALIASES = {
        history: 'history', watched: 'history',
        likes: 'likes', liked: 'likes',
        later: 'later', watchlater: 'later', wl: 'later'
    };

    function tokenizeSearchQuery(input) {
        const tokens = [];
        let current = '';
        let inQuotes = false;
        const src = typeof input === 'string' ? input : '';
        for (let i = 0; i < src.length; i += 1) {
            const ch = src[i];
            if (ch === '"') {
                inQuotes = !inQuotes;
                current += ch;
            } else if (/\s/.test(ch) && !inQuotes) {
                if (current) {
                    tokens.push(current);
                    current = '';
                }
            } else {
                current += ch;
            }
        }
        if (current) tokens.push(current);
        return tokens;
    }

    function normalizeShortcutDatePreset(rawToken) {
        const key = String(rawToken || '').trim().toLowerCase();
        if (key === 'hour') return 'hour';
        if (key === 'today' || key === 'day') return 'today';
        if (key === 'week') return 'week';
        if (key === 'month') return 'month';
        if (key === 'year') return 'year';
        if (key === '5y' || key === '5years') return '5years';
        if (key === '10y' || key === '10years') return '10years';
        return null;
    }

    /**
     * Parses typed search-box shortcuts (<20m, >10m, >100k, date:week|month|year,
     * @channel, in:subs, unwatched, in:history|likes|later) while keeping quoted phrases verbatim.
     */
    function parseSearchShortcuts(rawQuery) {
        const trimmed = typeof rawQuery === 'string' ? rawQuery.trim() : '';
        if (!trimmed) {
            return {
                rawQuery: typeof rawQuery === 'string' ? rawQuery : '',
                cleanQuery: '',
                effectiveProviderQuery: '',
                shortcuts: [],
                filters: normalize({ enabled: true }),
                hasShortcuts: false
            };
        }
        const keptTokens = [];
        const shortcuts = [];
        const patch = { enabled: true };
        for (const token of tokenizeSearchQuery(trimmed)) {
            if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) {
                keptTokens.push(token);
                continue;
            }
            const durMatch = SHORTCUT_DURATION_RE.exec(token);
            if (durMatch) {
                const op = durMatch[1];
                const seconds = parseDurationInput(durMatch[2]);
                if (seconds !== null && !Number.isNaN(seconds)) {
                    if (op.startsWith('<')) {
                        patch.durationMaxSeconds = seconds;
                        shortcuts.push({ kind: 'MAX_DURATION', rawToken: token });
                    } else {
                        patch.durationMinSeconds = seconds;
                        shortcuts.push({ kind: 'MIN_DURATION', rawToken: token });
                    }
                    continue;
                }
            }
            const viewsMatch = SHORTCUT_VIEWS_RE.exec(token);
            if (viewsMatch) {
                const op = viewsMatch[1];
                const count = parseNumberInput(viewsMatch[2]);
                if (count !== null && !Number.isNaN(count)) {
                    if (op.startsWith('<')) {
                        patch.viewsMax = count;
                        shortcuts.push({ kind: 'MAX_VIEWS', rawToken: token });
                    } else {
                        patch.viewsMin = count;
                        shortcuts.push({ kind: 'MIN_VIEWS', rawToken: token });
                    }
                    continue;
                }
            }
            const dateMatch = SHORTCUT_DATE_RE.exec(token);
            if (dateMatch) {
                const preset = normalizeShortcutDatePreset(dateMatch[1]);
                if (preset) {
                    patch.datePreset = preset;
                    shortcuts.push({ kind: 'DATE_PRESET', rawToken: token });
                    continue;
                }
            }
            const chMatch = SHORTCUT_CHANNEL_RE.exec(token);
            if (chMatch) {
                patch.channelInclude = `@${chMatch[1]}`;
                shortcuts.push({ kind: 'CHANNEL', rawToken: token });
                continue;
            }
            if (SHORTCUT_FOLLOWING_RE.test(token)) {
                patch.subscriptionsOnly = true;
                shortcuts.push({ kind: 'ONLY_FOLLOWING', rawToken: token });
                continue;
            }
            if (SHORTCUT_UNWATCHED_RE.test(token)) {
                patch.watchedMode = 'unwatched';
                shortcuts.push({ kind: 'UNWATCHED', rawToken: token });
                continue;
            }
            const libMatch = SHORTCUT_LIBRARY_RE.exec(token);
            if (libMatch) {
                patch.librarySource = SHORTCUT_LIBRARY_ALIASES[libMatch[1].toLowerCase()];
                shortcuts.push({ kind: 'LIBRARY_SOURCE', rawToken: token });
                continue;
            }
            keptTokens.push(token);
        }
        const cleanQuery = keptTokens.join(' ').trim();
        const filters = normalize(patch);
        return {
            rawQuery: typeof rawQuery === 'string' ? rawQuery : '',
            cleanQuery,
            effectiveProviderQuery: cleanQuery || filters.channelInclude || '',
            shortcuts,
            filters,
            hasShortcuts: shortcuts.length > 0
        };
    }

    /** Removes a parsed shortcut token (by kind or exact rawToken) from a search query string. */
    function stripSearchShortcut(rawQuery, kindOrToken) {
        const parsed = parseSearchShortcuts(rawQuery);
        if (!parsed.hasShortcuts || !kindOrToken) return typeof rawQuery === 'string' ? rawQuery.trim() : '';
        const target = String(kindOrToken);
        const tokensToRemove = new Set(
            parsed.shortcuts
                .filter(item => item.kind === target || item.rawToken.toLowerCase() === target.toLowerCase())
                .map(item => item.rawToken.toLowerCase())
        );
        if (tokensToRemove.size === 0) return parsed.rawQuery.trim();
        const kept = [];
        for (const token of tokenizeSearchQuery(parsed.rawQuery.trim())) {
            if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) {
                kept.push(token);
                continue;
            }
            if (tokensToRemove.has(token.toLowerCase())) continue;
            kept.push(token);
        }
        return kept.join(' ').trim();
    }

    /**
     * Merges parsed typed shortcuts onto existing search filters using spec precedence:
     * - Typed shortcuts override clashing panel/sheet choices.
     * - Profile rules (hideShorts) always win.
     * - Explicit subscriptionsOnly is preserved even when signed out so the UI can show
     *   the Following empty state instead of silent zero results.
     */
    function mergeSearchShortcuts(existingFilters, parsedInput, opts) {
        const options = opts && typeof opts === 'object' ? opts : {};
        const hideShorts = Boolean(options.hideShorts);
        const signedIn = options.signedIn !== false;
        const profileOpts = { signedIn, childProfile: options.childProfile === true };
        const parsed = parsedInput && typeof parsedInput === 'object' && Array.isArray(parsedInput.shortcuts)
            ? parsedInput
            : parseSearchShortcuts(typeof parsedInput === 'string' ? parsedInput : '');
        const base = normalize(existingFilters, { hideShorts });
        if (base.librarySource && !librarySourceForProfile(base.librarySource, profileOpts)) delete base.librarySource;
        if (!parsed.hasShortcuts) {
            return {
                query: parsed.rawQuery.trim(),
                searchFilters: base,
                requestSp: effectiveRequestSp(base, { hideShorts })
            };
        }
        const kinds = new Set(parsed.shortcuts.map(item => item.kind));
        const next = Object.assign({}, base, { enabled: true });
        if (kinds.has('DATE_PRESET')) {
            next.datePreset = parsed.filters.datePreset;
            next.publishedAfterMs = null;
            next.publishedBeforeMs = null;
            next.uploaded = 'any';
            delete next.sp;
        }
        if (kinds.has('MIN_DURATION')) {
            next.durationMinSeconds = parsed.filters.durationMinSeconds;
            next.length = 'any';
            delete next.sp;
        }
        if (kinds.has('MAX_DURATION')) {
            next.durationMaxSeconds = parsed.filters.durationMaxSeconds;
            next.length = 'any';
            delete next.sp;
        }
        if (kinds.has('MIN_VIEWS')) {
            next.viewsMin = parsed.filters.viewsMin;
        }
        if (kinds.has('MAX_VIEWS')) {
            next.viewsMax = parsed.filters.viewsMax;
        }
        if (kinds.has('CHANNEL')) {
            next.channelInclude = parsed.filters.channelInclude;
        }
        if (kinds.has('ONLY_FOLLOWING')) {
            next.subscriptionsOnly = true;
        }
        if (kinds.has('UNWATCHED') && signedIn) {
            next.watchedMode = 'unwatched';
        }
        if (kinds.has('LIBRARY_SOURCE')) {
            // A typed scope replaces a remembered one; Likes is ignored where it can't work.
            const typed = librarySourceForProfile(parsed.filters.librarySource, profileOpts);
            if (typed) next.librarySource = typed;
        }
        if (hideShorts && next.shortsMode === 'only') {
            next.shortsMode = 'all';
        }
        const merged = normalize(next, { hideShorts });
        return {
            query: parsed.effectiveProviderQuery,
            searchFilters: merged,
            requestSp: effectiveRequestSp(merged, { hideShorts })
        };
    }

    const api = {
        SHORTS_MODES, WATCHED_MODES, VERIFIED_MODES, DATE_PRESETS, SORT_KEYS, LIBRARY_SOURCES,
        librarySourceOf, librarySourceNeedsAccount, librarySourceForProfile,
        RESULT_TYPES, UPLOADED_OPTIONS, LENGTH_OPTIONS, FEATURE_OPTIONS, ORDER_OPTIONS, FEATURE_FIELD_NUMBERS,
        normalize, isActive, isActiveOnResultsPage, matches, rejectReason, order, viewsPerDay,
        needsExactDate, needsLikes, isPending,
        parseAge, parseClock, parseCount, parseDate,
        parseNumberInput, parseDurationInput, formatDurationInput, formatCompactNumber,
        normalizeAdvanced, encodeSearchParams, decodeSearchParams,
        toCanonicalJson, fromCanonicalJson, isAdvancedActive,
        coveringUploadWindow, effectiveRequestSp, countActiveFilters,
        hasMoreFilters, clearMoreFilters, exportSavedSearch, importSavedSearch,
        matchesChannelInclude, parseSearchShortcuts, stripSearchShortcut, mergeSearchShortcuts
    };
    root.FilterTubeSearchFilters = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
