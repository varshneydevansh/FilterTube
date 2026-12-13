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
        if ((host === 'instagram.com' || host.endsWith('.instagram.com')) && (path === '/reels' || path.startsWith('/reels/') || path === '/reel' || path.startsWith('/reel/'))) {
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

    function quickLockRemainingMinutes(focusShield, nowMs = Date.now()) {
        const rem = quickLockRemainingMs(focusShield, nowMs);
        return rem <= 0 ? 0 : Math.max(1, Math.ceil(rem / 60000));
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
            const strictActive = focus.strictMode?.enabled === true || focus.strictModeEnabled === true
                || (focus.accountability?.mode === 'STRICT' && Number(focus.accountability?.strictUntilMs || 0) > nowMs);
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

    /**
     * Evaluates a browser URL against websiteRules, Quick Lock, active short-form schedules, and
     * short-video surface rules. Returns null when allowed, or a decision object when blocked.
     */
    function evaluateWebsite(appControls, rawUrl, {
        context = 'FREE',
        todayScrollCount = 0,
        todayActiveSeconds = 0,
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

        // 3. Short-form surface rules (block/hide or exceeded daily reel/minute cap).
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
                return {
                    blocked: true,
                    reason: 'surface_rule',
                    url: rawUrl,
                    matchedPattern: `${inferred.platform.toLowerCase()}.${inferred.surface.toLowerCase()}`,
                    platform: inferred.platform,
                    surface: inferred.surface,
                    surfaceAction: action,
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
        normalizePattern,
        parseHostAndPath,
        matchesPattern,
        inferPlatform,
        inferShortFormSurface,
        activeContextFromStudy,
        scopeMatches,
        isScheduleActiveAt,
        isQuickLockActive,
        quickLockRemainingMinutes,
        evaluateSurface,
        evaluateWebsite,
        shouldHideVideoShorts
    });
}));
