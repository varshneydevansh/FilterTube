/* App controls website & short-video evaluator (ported from Android FocusWebsiteBlocker.kt &
 * FocusShieldPolicy.kt). Pure, storage-free, UMD (CommonJS + browser global).
 *
 * Evaluates profile.study.appControls (including appControls.focusShield) against a URL and
 * active Study context without ever storing or transmitting browsing history. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.FilterTubeAppControlsWeb = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const SHORT_FORM_WEB_PATTERNS = Object.freeze([
        'youtube.com/shorts',
        'instagram.com/reels',
        'instagram.com/reel',
        'tiktok.com',
        'facebook.com/reel',
        'facebook.com/reels',
        'snapchat.com/spotlight'
    ]);

    const ACTION_RANK = Object.freeze({
        ALLOW: 0,
        BLOCK_SCROLL: 1,
        HIDE: 2,
        BLOCK_OPEN: 3
    });

    const WIRE_SURFACE_MAP = Object.freeze({
        'youtube.shorts': { platform: 'YOUTUBE', surface: 'SHORTS' },
        'instagram.reels': { platform: 'INSTAGRAM', surface: 'REELS' },
        'instagram.explore': { platform: 'INSTAGRAM', surface: 'EXPLORE' },
        'instagram.stories': { platform: 'INSTAGRAM', surface: 'STORIES' },
        'facebook.reels': { platform: 'FACEBOOK', surface: 'REELS' },
        'tiktok.reels': { platform: 'TIKTOK', surface: 'REELS' },
        'tiktok.feed': { platform: 'TIKTOK', surface: 'FEED' },
        'snapchat.spotlight': { platform: 'SNAPCHAT', surface: 'SPOTLIGHT' }
    });

    function text(value) { return typeof value === 'string' ? value.trim() : ''; }
    function array(value) { return Array.isArray(value) ? value : []; }
    function object(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }

    /** FocusWebsiteBlocker.normalizePattern */
    function normalizePattern(raw) {
        let s = text(raw).toLowerCase();
        if (!s) return '';
        if (s.startsWith('https://')) s = s.slice(8);
        else if (s.startsWith('http://')) s = s.slice(7);
        s = s.split('?')[0].split('#')[0].replace(/\/+$/, '');
        if (s.startsWith('www.')) s = s.slice(4);
        if (s.startsWith('m.')) s = s.slice(2);
        if (!s.includes('.') || /\s/.test(s) || s.length > 200) return '';
        return s;
    }

    /** FocusWebsiteBlocker.parseHostAndPath */
    function parseHostAndPath(rawUrl) {
        let s = text(rawUrl).toLowerCase();
        if (!s || /\s/.test(s)) return null;
        if (s.startsWith('chrome://') || s.startsWith('brave://') || s.startsWith('about:') || s.startsWith('moz-extension://') || s.startsWith('chrome-extension://')) {
            return null;
        }
        if (s.startsWith('https://')) s = s.slice(8);
        else if (s.startsWith('http://')) s = s.slice(7);
        s = s.split('?')[0].split('#')[0];
        const slashIdx = s.indexOf('/');
        const rawHost = (slashIdx >= 0 ? s.slice(0, slashIdx) : s)
            .split(':')[0]
            .replace(/^www\./, '')
            .replace(/^m\./, '');
        if (!rawHost || !rawHost.includes('.')) return null;
        const path = slashIdx >= 0 ? (s.slice(slashIdx).replace(/\/+$/, '') || '/') : '/';
        return { host: rawHost, path };
    }

    /** FocusWebsiteBlocker.matchesPattern */
    function matchesPattern(rawUrl, normalizedPattern) {
        const pat = normalizePattern(normalizedPattern);
        if (!pat) return false;
        const parsed = parseHostAndPath(rawUrl);
        if (!parsed) return false;
        const { host, path } = parsed;
        const patSlash = pat.indexOf('/');
        const patHost = patSlash >= 0 ? pat.slice(0, patSlash) : pat;
        const patPath = patSlash >= 0 ? pat.slice(patSlash).replace(/\/+$/, '') : '';
        const hostMatches = host === patHost || host.endsWith(`.${patHost}`);
        if (!hostMatches) return false;
        if (!patPath) return true;
        return path === patPath || path.startsWith(`${patPath}/`);
    }

    /** FocusWebsiteBlocker.inferPlatform */
    function inferPlatform(rawUrl) {
        const parsed = parseHostAndPath(rawUrl);
        if (!parsed) return null;
        const { host } = parsed;
        if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') return 'YOUTUBE';
        if (host === 'instagram.com' || host.endsWith('.instagram.com')) return 'INSTAGRAM';
        if (host === 'snapchat.com' || host.endsWith('.snapchat.com')) return 'SNAPCHAT';
        if (host === 'facebook.com' || host.endsWith('.facebook.com') || host === 'fb.watch') return 'FACEBOOK';
        if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) return 'TIKTOK';
        return null;
    }

    /** Infer { platform, surface } when rawUrl points directly at a short-video web surface. */
    function inferShortFormSurface(rawUrl) {
        const parsed = parseHostAndPath(rawUrl);
        if (!parsed) return null;
        const { host, path } = parsed;
        if ((host === 'youtube.com' || host.endsWith('.youtube.com')) && (path === '/shorts' || path.startsWith('/shorts/'))) {
            return { platform: 'YOUTUBE', surface: 'SHORTS' };
        }
        if ((host === 'instagram.com' || host.endsWith('.instagram.com')) && (path === '/reels' || path.startsWith('/reels/') || path === '/reel' || path.startsWith('/reel/') || /^\/[^/]+\/reel\/[^/]/.test(path))) {
            return { platform: 'INSTAGRAM', surface: 'REELS' };
        }
        if ((host === 'facebook.com' || host.endsWith('.facebook.com')) && (path === '/reels' || path.startsWith('/reels/') || path === '/reel' || path.startsWith('/reel/'))) {
            return { platform: 'FACEBOOK', surface: 'REELS' };
        }
        if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
            return { platform: 'TIKTOK', surface: 'REELS' };
        }
        if ((host === 'snapchat.com' || host.endsWith('.snapchat.com')) && (path === '/spotlight' || path.startsWith('/spotlight/'))) {
            return { platform: 'SNAPCHAT', surface: 'SPOTLIGHT' };
        }
        return null;
    }

    /** FocusActiveContext.fromStudyClock */
    function activeContextFromStudy(studyState, inBedtime = false) {
        if (inBedtime) return 'BEDTIME';
        const state = text(typeof studyState === 'string' ? studyState : studyState?.state).toUpperCase();
        if (state === 'STUDY' || state === 'LIMIT') return 'STUDY';
        if (state === 'BREAK') return 'BREAK';
        return 'FREE';
    }

    function normalizeScope(scope) {
        const s = text(scope).toUpperCase();
        if (s === 'STUDYPERIOD' || s === 'STUDY_PERIOD') return 'STUDY';
        return s;
    }

    function scopeMatches(appliesIn, context) {
        const ctx = text(context).toUpperCase() || 'FREE';
        const list = Array.isArray(appliesIn) ? appliesIn : (typeof appliesIn === 'string' ? [appliesIn] : ['ALWAYS']);
        if (!list.length) return true;
        return list.some(raw => {
            const scope = normalizeScope(raw);
            return scope === 'ALWAYS' || scope === ctx;
        });
    }

    function normalizeAction(raw) {
        const s = text(raw).toUpperCase();
        if (s === 'BLOCK_OPEN' || s === 'BLOCKOPEN') return 'BLOCK_OPEN';
        if (s === 'HIDE') return 'HIDE';
        if (s === 'BLOCK_SCROLL' || s === 'BLOCKSCROLL') return 'BLOCK_SCROLL';
        return 'ALLOW';
    }

    /** FocusScheduleRule.isActiveAt (ISO-8601 days: 1 = Mon .. 7 = Sun). */
    function isScheduleActiveAt(schedule, nowMs = Date.now()) {
        const s = object(schedule);
        if (s.enabled === false) return false;
        const days = array(s.daysOfWeek).map(Number).filter(d => d >= 1 && d <= 7);
        const daySet = new Set(days.length ? days : [1, 2, 3, 4, 5, 6, 7]);
        const start = Number(s.startMinute);
        const end = Number(s.endMinute);
        if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
        const dt = new Date(nowMs);
        const minuteOfDay = dt.getHours() * 60 + dt.getMinutes();
        const jsDay = dt.getDay(); // 0 = Sun .. 6 = Sat
        const todayIso = jsDay === 0 ? 7 : jsDay;
        if (start < end) return daySet.has(todayIso) && minuteOfDay >= start && minuteOfDay < end;
        if (start > end) {
            const yesterdayIso = todayIso === 1 ? 7 : todayIso - 1;
            return (daySet.has(todayIso) && minuteOfDay >= start) || (daySet.has(yesterdayIso) && minuteOfDay < end);
        }
        return daySet.has(todayIso);
    }

    function quickLockRemainingMs(focusShield, nowMs = Date.now()) {
        const f = object(focusShield);
        if (f.enabled === false) return 0;
        const until = Number(f.quickLockUntilMs) || 0;
        return until > nowMs ? until - nowMs : 0;
    }

    function isQuickLockActive(focusShield, nowMs = Date.now()) {
        return quickLockRemainingMs(focusShield, nowMs) > 0;
    }

    /** A running strict timer (Android PartnerAccountabilityConfig.isStrictActive), or the web's older shape. */
    function isStrictActive(focusShield, nowMs = Date.now()) {
        const f = object(focusShield);
        const a = object(f.accountability);
        return object(f.strictMode).enabled === true || f.strictModeEnabled === true
            || (a.mode === 'STRICT_TIMER' && Number(a.strictLockedUntilMs || 0) > nowMs)
            || (a.mode === 'STRICT' && Number(a.strictUntilMs || 0) > nowMs);
    }

    function quickLockRemainingMinutes(focusShield, nowMs = Date.now()) {
        const rem = quickLockRemainingMs(focusShield, nowMs);
        return rem <= 0 ? 0 : Math.max(1, Math.ceil(rem / 60000));
    }

    /**
     * The focusShield fields that set the quick lock to `until` (0 ends it). A lock ended before its time
     * is listed in quickLockEnded, so it ends on the user's other devices too; without the note a phone
     * keeps the lock, since it can't tell a proper end from an old copy (Android FocusLockMerge).
     */
    function quickLockPatch(focusShield, until, nowMs = Date.now()) {
        const f = object(focusShield);
        const before = Number(f.quickLockUntilMs) || 0;
        const patch = { quickLockUntilMs: until };
        if (before > nowMs && until < before) {
            const ended = (Array.isArray(f.quickLockEnded) ? f.quickLockEnded : []).filter(at => Number.isFinite(at) && at !== before);
            patch.quickLockEnded = [...ended, before].sort((a, b) => a - b).slice(-8);
        }
        return patch;
    }

    function isEnabled(appControls) {
        const ac = object(appControls);
        if (!Object.keys(ac).length) return false;
        if (ac.enabled === false) return false;
        return true;
    }

    /** FocusShieldPolicy.evaluateSurface + top-level appControls.surfaceRules. */
    function evaluateSurface(appControls, {
        platform,
        surface,
        context = 'FREE',
        todayScrollCount = 0,
        todayActiveSeconds = 0,
        nowMs = Date.now(),
        extraLimitMinutes = 0
    } = {}) {
        if (!isEnabled(appControls)) return 'ALLOW';
        const ac = object(appControls);
        const focus = object(ac.focusShield);
        const focusOn = focus.enabled !== false && Object.keys(focus).length > 0;
        const plat = text(platform).toUpperCase();
        const surf = text(surface).toUpperCase();
        if (!plat || !surf) return 'ALLOW';

        let strictest = 'ALLOW';
        const bump = (candidate) => {
            if ((ACTION_RANK[candidate] || 0) > (ACTION_RANK[strictest] || 0)) strictest = candidate;
        };

        const quickActive = focusOn && isQuickLockActive(focus, nowMs);
        const schedBlocks = focusOn && array(focus.schedules).some(s => s && s.blockShortForm !== false && isScheduleActiveAt(s, nowMs));
        if (quickActive || schedBlocks) bump('BLOCK_OPEN');

        // 1. Web/wire surfaceRules on appControls (e.g. { surface: 'youtube.shorts', action: 'hide', appliesIn: 'always' }).
        for (const rule of array(ac.surfaceRules)) {
            if (!rule || typeof rule !== 'object') continue;
            const mapped = WIRE_SURFACE_MAP[text(rule.surface).toLowerCase()];
            if (!mapped || mapped.platform !== plat || mapped.surface !== surf) continue;
            if (!scopeMatches(rule.appliesIn, context)) continue;
            bump(normalizeAction(rule.action || 'HIDE'));
        }

        // 2. Android focusShield.surfaceRules (including dailyReelCap / dailyMinuteCap).
        if (focusOn) {
            const strictActive = isStrictActive(focus, nowMs);
            const effectiveExtra = (quickActive || strictActive) ? 0 : Math.max(0, Number(extraLimitMinutes) || 0);
            for (const rule of array(focus.surfaceRules)) {
                if (!rule || typeof rule !== 'object') continue;
                if (text(rule.platform).toUpperCase() !== plat || text(rule.surface).toUpperCase() !== surf) continue;
                if (!scopeMatches(rule.appliesIn, context)) continue;
                const reelCap = Number.isFinite(rule.dailyReelCap) ? rule.dailyReelCap : null;
                const minCap = Number.isFinite(rule.dailyMinuteCap) ? rule.dailyMinuteCap : null;
                // Limit of N allows N videos (todayScrollCount 1..N) and blocks video N+1 (cap 0 blocks video 1).
                const countExceeded = reelCap !== null && effectiveExtra <= 0 && (reelCap <= 0 || todayScrollCount > reelCap);
                const minExceeded = minCap !== null && todayActiveSeconds >= (minCap + effectiveExtra) * 60;
                const action = normalizeAction(rule.action || 'BLOCK_OPEN');
                const effective = (countExceeded || minExceeded)
                    ? (action === 'HIDE' ? 'HIDE' : 'BLOCK_OPEN')
                    : action;
                bump(effective);
            }
        }

        return strictest;
    }

    const PACKAGE_TO_WEB_PATTERNS = Object.freeze({
        'com.google.android.youtube': ['youtube.com', 'youtu.be'],
        'com.instagram.android': ['instagram.com'],
        'com.zhiliaoapp.musically': ['tiktok.com'],
        'com.ss.android.ugc.trill': ['tiktok.com'],
        'com.facebook.katana': ['facebook.com', 'fb.watch'],
        'com.snapchat.android': ['snapchat.com'],
        'com.reddit.frontpage': ['reddit.com'],
        'com.twitter.android': ['x.com', 'twitter.com']
    });

    const APP_GROUP_KNOWN_KEYS = new Set([
        'id', 'name', 'packages', 'mode', 'dailyLimitMinutes',
        'scheduleStartMinute', 'scheduleEndMinute', 'scheduleDaysOfWeek',
        'appliesIn', 'enabled'
    ]);

    function normalizeAppGroupMode(raw) {
        const s = text(raw).toLowerCase();
        if (s === 'dailyminutes' || s === 'daily_minutes') return 'dailyMinutes';
        if (s === 'schedule') return 'schedule';
        return 'block';
    }

    /** Normalizes a FocusAppGroup object while preserving unknown keys for cross-device round-tripping. */
    function normalizeAppGroup(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const id = text(raw.id).slice(0, 64);
        if (!id) return null;
        const name = text(raw.name).replace(/\s+/g, ' ').slice(0, 60) || id;
        const packages = Array.from(new Set(
            array(raw.packages).slice(0, 64).map(p => text(p).toLowerCase()).filter(Boolean)
        ));
        const rawMode = normalizeAppGroupMode(raw.mode);
        const limit = Number.isFinite(Number(raw.dailyLimitMinutes)) && Number(raw.dailyLimitMinutes) > 0
            ? Math.trunc(Number(raw.dailyLimitMinutes)) : null;
        const startMin = Number.isFinite(Number(raw.scheduleStartMinute)) && Number(raw.scheduleStartMinute) >= 0 && Number(raw.scheduleStartMinute) <= 1439
            ? Math.trunc(Number(raw.scheduleStartMinute)) : null;
        const endMin = Number.isFinite(Number(raw.scheduleEndMinute)) && Number(raw.scheduleEndMinute) >= 0 && Number(raw.scheduleEndMinute) <= 1439
            ? Math.trunc(Number(raw.scheduleEndMinute)) : null;
        const rawDays = array(raw.scheduleDaysOfWeek).map(Number).filter(d => Number.isInteger(d) && d >= 1 && d <= 7);
        const scheduleDaysOfWeek = rawDays.length ? Array.from(new Set(rawDays)).sort((a, b) => a - b) : [1, 2, 3, 4, 5, 6, 7];
        const rawScopes = array(raw.appliesIn).map(s => text(s).toUpperCase()).filter(Boolean);
        const appliesIn = rawScopes.length ? Array.from(new Set(rawScopes)) : ['ALWAYS'];
        const mode = (rawMode === 'dailyMinutes' && limit === null) || (rawMode === 'schedule' && (startMin === null || endMin === null))
            ? 'block' : rawMode;
        const out = {};
        for (const [k, v] of Object.entries(raw)) {
            if (!APP_GROUP_KNOWN_KEYS.has(k)) out[k] = v;
        }
        out.id = id;
        out.name = name;
        out.packages = packages;
        out.mode = mode;
        if (limit !== null) out.dailyLimitMinutes = limit;
        if (startMin !== null) out.scheduleStartMinute = startMin;
        if (endMin !== null) out.scheduleEndMinute = endMin;
        if (mode === 'schedule' || scheduleDaysOfWeek.length < 7) out.scheduleDaysOfWeek = scheduleDaysOfWeek;
        out.appliesIn = appliesIn;
        out.enabled = raw.enabled !== false;
        return out;
    }

    function matchesGroupMember(rawUrl, member) {
        const m = text(member).toLowerCase();
        if (!m) return false;
        const mapped = PACKAGE_TO_WEB_PATTERNS[m];
        if (mapped) return mapped.some(pat => matchesPattern(rawUrl, pat));
        return matchesPattern(rawUrl, m);
    }

    function isAppGroupScheduleActiveAt(group, nowMs = Date.now()) {
        const g = normalizeAppGroup(group);
        if (!g || !g.enabled || g.mode !== 'schedule') return false;
        return isScheduleActiveAt({
            enabled: true,
            startMinute: g.scheduleStartMinute,
            endMinute: g.scheduleEndMinute,
            daysOfWeek: g.scheduleDaysOfWeek || [1, 2, 3, 4, 5, 6, 7]
        }, nowMs);
    }

    /** Evaluates focusShield.appGroups (Block, Schedule, or shared Daily minutes) against rawUrl. */
    function evaluateAppGroups(appControls, rawUrl, {
        context = 'FREE',
        groupUsedMinutesById = null,
        nowMs = Date.now()
    } = {}) {
        if (!isEnabled(appControls) || !parseHostAndPath(rawUrl)) return null;
        const ac = object(appControls);
        const focus = object(ac.focusShield);
        const focusOn = focus.enabled !== false && Object.keys(focus).length > 0;
        const rawGroups = [
            ...(focusOn ? array(focus.appGroups) : []),
            ...array(ac.appGroups)
        ];
        const matching = [];
        for (const raw of rawGroups) {
            const group = normalizeAppGroup(raw);
            if (!group || !group.enabled || !group.packages.length) continue;
            if (!scopeMatches(group.appliesIn, context)) continue;
            if (group.packages.some(member => matchesGroupMember(rawUrl, member))) {
                matching.push(group);
            }
        }
        if (!matching.length) return null;

        const blockGroup = matching.find(g => g.mode === 'block');
        if (blockGroup) {
            return {
                blocked: true,
                reason: 'app_group',
                url: rawUrl,
                matchedPattern: blockGroup.name,
                groupId: blockGroup.id,
                groupName: blockGroup.name,
                groupMode: 'block',
                scheduleName: null,
                quickLockRemainingMinutes: null
            };
        }

        const schedGroup = matching.find(g => g.mode === 'schedule' && isAppGroupScheduleActiveAt(g, nowMs));
        if (schedGroup) {
            return {
                blocked: true,
                reason: 'app_group',
                url: rawUrl,
                matchedPattern: schedGroup.name,
                groupId: schedGroup.id,
                groupName: schedGroup.name,
                groupMode: 'schedule',
                scheduleName: schedGroup.name,
                quickLockRemainingMinutes: null
            };
        }

        const usageMap = object(groupUsedMinutesById);
        for (const group of matching) {
            if (group.mode !== 'dailyMinutes' || !group.dailyLimitMinutes) continue;
            const used = Math.max(0, Math.trunc(Number(usageMap[group.id]) || 0));
            if (used >= group.dailyLimitMinutes) {
                return {
                    blocked: true,
                    reason: 'app_group',
                    url: rawUrl,
                    matchedPattern: group.name,
                    groupId: group.id,
                    groupName: group.name,
                    groupMode: 'dailyMinutes',
                    dailyLimitMinutes: group.dailyLimitMinutes,
                    usedMinutesToday: used,
                    scheduleName: null,
                    quickLockRemainingMinutes: null
                };
            }
        }
        return null;
    }

    /**
     * Counts consecutive days kept under every active daily limit (Android FocusDailyHistoryStore.streakSummary).
     * A missed (unrecorded) day pauses the streak without resetting it; exceeding a limit breaks the streak.
     */
    function computeStreakSummary(usageDays, appControls, todayKey = null) {
        const list = array(usageDays).filter(d => d && typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date));
        if (!list.length) return { currentDays: 0, paused: false };
        const ac = object(appControls);
        const focus = object(ac.focusShield);
        const surfaceCaps = array(focus.surfaceRules).filter(r => r && (Number.isFinite(r.dailyReelCap) || Number.isFinite(r.dailyMinuteCap)));
        const groupCaps = array(focus.appGroups).map(normalizeAppGroup).filter(g => g && g.enabled && g.mode === 'dailyMinutes' && g.dailyLimitMinutes > 0);
        const hasActiveDailyLimit = surfaceCaps.length > 0 || groupCaps.length > 0;
        const byDate = new Map(list.map(d => [d.date, d]));
        const sortedDates = Array.from(byDate.keys()).sort();
        const earliest = sortedDates[0];
        const now = new Date();
        const today = todayKey || new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString().slice(0, 10);
        const parseDate = s => {
            const [y, m, d] = s.split('-').map(Number);
            return new Date(Date.UTC(y, m - 1, d));
        };
        const fmtDate = dt => dt.toISOString().slice(0, 10);
        let cursor = parseDate(today);
        const earliestDt = parseDate(earliest);
        let streak = 0;
        let paused = false;
        let sawMissedBeforeToday = false;
        for (let guard = 0; guard < 365 && cursor >= earliestDt; guard++) {
            const key = fmtDate(cursor);
            const entry = byDate.get(key);
            if (!entry) {
                if (key < today) sawMissedBeforeToday = true;
                cursor.setUTCDate(cursor.getUTCDate() - 1);
                continue;
            }
            const hadLimit = entry.hadDailyLimit === true || hasActiveDailyLimit;
            if (hadLimit) {
                let kept = entry.keptUnderAllLimits !== false;
                if (kept && hasActiveDailyLimit) {
                    const plats = object(entry.platforms);
                    for (const rule of surfaceCaps) {
                        const surfKey = `${text(rule.platform).toLowerCase()}.${text(rule.surface).toLowerCase()}`;
                        const stat = object(plats[surfKey]);
                        if (Number.isFinite(rule.dailyReelCap) && Number(stat.videos || 0) > rule.dailyReelCap) kept = false;
                        if (Number.isFinite(rule.dailyMinuteCap) && Number(stat.minutes || 0) > rule.dailyMinuteCap) kept = false;
                    }
                    for (const group of groupCaps) {
                        const used = group.packages.reduce((sum, pkg) => sum + (Number(object(plats[pkg]).minutes) || 0), 0);
                        if (used > group.dailyLimitMinutes) kept = false;
                    }
                }
                if (kept) {
                    streak++;
                    if (sawMissedBeforeToday) paused = true;
                } else {
                    break;
                }
            }
            cursor.setUTCDate(cursor.getUTCDate() - 1);
        }
        return { currentDays: streak, paused };
    }

    /**
     * Evaluates a browser URL against websiteRules, appGroups, Quick Lock, active short-form schedules, and
     * short-video surface rules. Returns null when allowed, or a decision object when blocked.
     */
    function evaluateWebsite(appControls, rawUrl, {
        context = 'FREE',
        todayScrollCount = 0,
        todayActiveSeconds = 0,
        groupUsedMinutesById = null,
        nowMs = Date.now(),
        extraLimitMinutes = 0
    } = {}) {
        if (!isEnabled(appControls) || !parseHostAndPath(rawUrl)) return null;
        const ac = object(appControls);
        const focus = object(ac.focusShield);
        const focusOn = focus.enabled !== false && Object.keys(focus).length > 0;
        const quickActive = focusOn && isQuickLockActive(focus, nowMs);
        const activeShortSched = focusOn
            ? array(focus.schedules).find(s => s && s.blockShortForm !== false && isScheduleActiveAt(s, nowMs)) || null
            : null;

        // 1. Quick Lock or active short-form schedule blocks all short-form web patterns.
        if (quickActive || activeShortSched) {
            const matchedShort = SHORT_FORM_WEB_PATTERNS.find(pat => matchesPattern(rawUrl, pat));
            if (matchedShort) {
                return {
                    blocked: true,
                    reason: quickActive ? 'quick_lock' : 'schedule',
                    url: rawUrl,
                    matchedPattern: matchedShort,
                    scheduleName: quickActive ? null : text(activeShortSched?.name || activeShortSched?.id) || null,
                    quickLockRemainingMinutes: quickActive ? quickLockRemainingMinutes(focus, nowMs) : null
                };
            }
        }

        // 2. Explicit websiteRules (both focusShield.websiteRules and top-level appControls.websiteRules).
        const websiteRules = [
            ...(focusOn ? array(focus.websiteRules) : []),
            ...array(ac.websiteRules)
        ];
        for (const rule of websiteRules) {
            if (!rule || typeof rule !== 'object') continue;
            const pat = normalizePattern(rule.pattern);
            if (!pat) continue;
            const applies = quickActive || !!activeShortSched || scopeMatches(rule.appliesIn, context);
            if (applies && matchesPattern(rawUrl, pat)) {
                return {
                    blocked: true,
                    reason: quickActive ? 'quick_lock' : (activeShortSched ? 'schedule' : 'website_rule'),
                    url: rawUrl,
                    matchedPattern: pat,
                    scheduleName: quickActive ? null : text(activeShortSched?.name || activeShortSched?.id) || null,
                    quickLockRemainingMinutes: quickActive ? quickLockRemainingMinutes(focus, nowMs) : null
                };
            }
        }

        // 3. Site/App groups (focusShield.appGroups: Block, Schedule, or shared Daily minutes).
        const groupDecision = evaluateAppGroups(appControls, rawUrl, { context, groupUsedMinutesById, nowMs });
        if (groupDecision) return groupDecision;

        // 4. Short-form surface rules (block/hide or exceeded daily reel/minute cap).
        const inferred = inferShortFormSurface(rawUrl);
        if (inferred) {
            const action = evaluateSurface(appControls, {
                platform: inferred.platform,
                surface: inferred.surface,
                context,
                todayScrollCount,
                todayActiveSeconds,
                nowMs,
                extraLimitMinutes
            });
            if (action === 'BLOCK_OPEN' || action === 'HIDE') {
                const matchingCapRule = focusOn
                    ? array(focus.surfaceRules).find(r => r && text(r.platform).toUpperCase() === inferred.platform
                        && text(r.surface).toUpperCase() === inferred.surface && scopeMatches(r.appliesIn, context)
                        && (Number.isFinite(r.dailyReelCap) || Number.isFinite(r.dailyMinuteCap)))
                    : null;
                const dailyReelCap = Number.isFinite(matchingCapRule?.dailyReelCap) ? matchingCapRule.dailyReelCap : null;
                const dailyMinuteCap = Number.isFinite(matchingCapRule?.dailyMinuteCap) ? matchingCapRule.dailyMinuteCap : null;
                const reelCapReached = dailyReelCap !== null && (dailyReelCap <= 0 || todayScrollCount > dailyReelCap);
                return {
                    blocked: true,
                    reason: reelCapReached ? 'daily_cap' : 'surface_rule',
                    url: rawUrl,
                    matchedPattern: `${inferred.platform.toLowerCase()}.${inferred.surface.toLowerCase()}`,
                    platform: inferred.platform,
                    surface: inferred.surface,
                    surfaceAction: action,
                    dailyReelCap,
                    todayScrollCount: reelCapReached ? Math.min(todayScrollCount, dailyReelCap) : todayScrollCount,
                    dailyMinuteCap,
                    todayActiveSeconds,
                    limitReached: reelCapReached,
                    scheduleName: null,
                    quickLockRemainingMinutes: null
                };
            }
        }

        return null;
    }

    /** True when App controls should force-hide video-app short-video feeds right now. */
    function shouldHideVideoShorts(appControls, options = {}) {
        const action = evaluateSurface(appControls, {
            ...options,
            platform: 'YOUTUBE',
            surface: 'SHORTS'
        });
        return action === 'HIDE' || action === 'BLOCK_OPEN';
    }

    return Object.freeze({
        SHORT_FORM_WEB_PATTERNS,
        ACTION_RANK,
        WIRE_SURFACE_MAP,
        PACKAGE_TO_WEB_PATTERNS,
        normalizePattern,
        parseHostAndPath,
        matchesPattern,
        inferPlatform,
        inferShortFormSurface,
        activeContextFromStudy,
        isEnabled,
        scopeMatches,
        isScheduleActiveAt,
        isQuickLockActive,
        quickLockRemainingMinutes,
        quickLockPatch,
        isStrictActive,
        normalizeAppGroup,
        matchesGroupMember,
        isAppGroupScheduleActiveAt,
        evaluateAppGroups,
        computeStreakSummary,
        evaluateSurface,
        evaluateWebsite,
        shouldHideVideoShorts
    });
}));
