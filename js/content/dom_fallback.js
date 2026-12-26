// js/content/dom_fallback.js - Isolated World
//
// DOM fallback filtering pipeline used by `js/content_bridge.js`.
// Loaded as an Isolated World content script before `content_bridge.js`.
installFilterTubeRoutineConsoleGate();
function ftDomPauseDebugEnabled() {
    try { return window.localStorage?.getItem('ftDebugPause') === '1'; } catch (e) { return false; }
}
(function installFtIsolatedPauseProtoHook() {
    if (!ftDomPauseDebugEnabled()) return;
    try {
        if (window.__ftDebugPauseProtoHookedIsolated) return;
        const proto = typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype;
        if (!proto || typeof proto.pause !== 'function') return;
        const origPause = proto.pause;
        window.__ftDebugPauseProtoHookedIsolated = true;
        proto.pause = function () {
            if (ftDomPauseDebugEnabled()) {
                try {
                    console.warn('[FT_PAUSE]', 'isolated:HTMLMediaElement.prototype.pause', {
                        tag: this?.tagName || '',
                        id: this?.id || '',
                        className: String(this?.className || '').slice(0, 100),
                        currentTime: Number.isFinite(this?.currentTime) ? this.currentTime : null,
                        duration: Number.isFinite(this?.duration) ? this.duration : null,
                        readyState: this?.readyState ?? null,
                        paused: this?.paused === true,
                        path: window.location?.pathname || ''
                    }, new Error('[FT_PAUSE]').stack);
                } catch (e) {}
            }
            return origPause.apply(this, arguments);
        };
    } catch (e) {}
})();
const CHANNEL_ONLY_TAGS = new Set([]);

const compiledKeywordRegexCache = new WeakMap();
const categoryMetadataWaitByCard = new WeakMap();
const compiledChannelFilterIndexCacheByList = new WeakMap();
const currentPageChannelMetaCache = {
    path: '',
    meta: null
};
const FILTERTUBE_DOM_BLOCKTUBE_CHANNEL_NAME_SOURCE = 'blocktube-channel-name';
const FILTERTUBE_DOM_BLOCKTUBE_CHANNEL_NAME_BOUNDARY = "[ \n\r\t!@#$%^&*()_\\-=+\\[\\]\\\\\\|;:'\",\\.\\/<>\\?`~:]+";
const filterTubeDomBlockTubeChannelNameRegexCache = new WeakMap();

window.FilterTubePerfDebug = window.FilterTubePerfDebug || {
    enabled() {
        try {
            return document.documentElement?.getAttribute('data-filtertube-perf-debug') === 'true' ||
                localStorage.getItem('filtertubePerfDebug') === '1';
        } catch (e) {
            return false;
        }
    },
    now() {
        return typeof performance !== 'undefined' && typeof performance.now === 'function'
            ? performance.now()
            : Date.now();
    },
    log(stage, details = {}) {
        if (!this.enabled()) return;
        try {
            // Routine log/info calls are intentionally gated in the isolated
            // world. Warn remains visible while this explicit perf flag is on.
            console.warn('[FilterTube Perf]', stage, JSON.stringify(details));
        } catch (e) {
        }
    }
};

function getFilteringTracker() {
    const tracker = window.filteringTracker;
    if (tracker && typeof tracker.reset === 'function' && typeof tracker.logSummary === 'function') {
        return tracker;
    }
    return {
        reset() {},
        logSummary() {},
        recordHide() {},
        recordRestore() {}
    };
}

function normalizeUcIdForComparison(value) {
    if (!value || typeof value !== 'string') return '';
    const match = value.match(/(UC[\w-]{22})/i);
    return match ? match[1].toLowerCase() : '';
}

function normalizeChannelNameForComparison(value) {
    if (!value || typeof value !== 'string') return '';
    return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function isFilterTubeDomBlockTubeChannelNameRule(entry) {
    return Boolean(
        entry &&
        typeof entry === 'object' &&
        entry.source === FILTERTUBE_DOM_BLOCKTUBE_CHANNEL_NAME_SOURCE
    );
}

function getFilterTubeDomBlockTubeChannelNameRegex(entry) {
    if (!isFilterTubeDomBlockTubeChannelNameRule(entry)) return null;
    const cached = filterTubeDomBlockTubeChannelNameRegexCache.get(entry);
    if (cached !== undefined) return cached;

    const raw = (typeof entry.originalInput === 'string' ? entry.originalInput : entry.name || '').trim();
    if (!raw) {
        filterTubeDomBlockTubeChannelNameRegexCache.set(entry, null);
        return null;
    }

    let pattern = '';
    let flags = 'i';
    const regexLiteral = raw.match(/^\/((?:\\.|[^/])+)\/([gimsuy]*)$/);
    if (regexLiteral) {
        pattern = regexLiteral[1];
        // BlockTube keeps an omitted regex flag omitted; this matters for
        // case-sensitive channel-name rules.
        flags = regexLiteral[2] || '';
    } else {
        const escaped = raw.replace(/[\\^$*+?.()|[\]{}]/g, '\\$&');
        pattern = `(^|${FILTERTUBE_DOM_BLOCKTUBE_CHANNEL_NAME_BOUNDARY})(${escaped})(${FILTERTUBE_DOM_BLOCKTUBE_CHANNEL_NAME_BOUNDARY}|$)`;
    }

    let compiled = null;
    try {
        compiled = new RegExp(pattern, flags);
    } catch (e) {
        compiled = null;
    }
    filterTubeDomBlockTubeChannelNameRegexCache.set(entry, compiled);
    return compiled;
}

function matchesFilterTubeDomBlockTubeChannelNameRule(entry, channelInfo) {
    const regex = getFilterTubeDomBlockTubeChannelNameRegex(entry);
    const channelName = typeof channelInfo?.name === 'string' ? channelInfo.name.trim() : '';
    if (!regex || !channelName) return false;
    try {
        regex.lastIndex = 0;
        return regex.test(channelName);
    } catch (e) {
        return false;
    } finally {
        try {
            regex.lastIndex = 0;
        } catch (e) {
        }
    }
}

function getFilterTubeDomBlockTubeChannelNameDescriptor(entry) {
    if (!isFilterTubeDomBlockTubeChannelNameRule(entry)) return null;
    const raw = (typeof entry.originalInput === 'string' ? entry.originalInput : entry.name || '').trim();
    if (!raw) return null;

    const regexLiteral = raw.match(/^\/((?:\\.|[^/])+)\/([gimsuy]*)$/);
    return regexLiteral
        ? { entry, regex: getFilterTubeDomBlockTubeChannelNameRegex(entry), literal: '' }
        : {
            entry,
            // Literal rules are matched directly by the indexed hot path;
            // compile their regex lazily only for single-rule callers.
            regex: null,
            literal: raw,
            literalLower: raw.toLowerCase()
        };
}

function buildFilterTubeDomBlockTubeChannelNameMatcher(rules) {
    const literalPrefixBuckets = new Map();
    const literalFallback = [];
    const regexRules = [];

    for (const rule of Array.isArray(rules) ? rules : []) {
        const descriptor = getFilterTubeDomBlockTubeChannelNameDescriptor(rule);
        if (!descriptor || (!descriptor.literal && !descriptor.regex)) continue;
        if (!descriptor.literal) {
            regexRules.push(descriptor);
            continue;
        }
        if (descriptor.literalLower.length !== descriptor.literal.length) {
            literalFallback.push(descriptor);
            continue;
        }

        const prefix = descriptor.literalLower.slice(0, 3);
        const prefixBucket = literalPrefixBuckets.get(prefix) || [];
        prefixBucket.push(descriptor);
        literalPrefixBuckets.set(prefix, prefixBucket);
    }

    return { literalPrefixBuckets, literalFallback, regexRules };
}

function testFilterTubeDomBlockTubeChannelNameDescriptor(descriptor, channelName) {
    const regex = descriptor?.regex || (
        descriptor?.literal
            ? getFilterTubeDomBlockTubeChannelNameRegex(descriptor.entry)
            : null
    );
    if (!regex || !channelName) return false;
    try {
        regex.lastIndex = 0;
        return regex.test(channelName);
    } catch (e) {
        return false;
    } finally {
        try {
            regex.lastIndex = 0;
        } catch (e) {
        }
    }
}

function matchesFilterTubeDomBlockTubeChannelNameRules(channelName, matcher) {
    const normalizedName = typeof channelName === 'string' ? channelName.trim() : '';
    if (!normalizedName || !matcher) return false;

    const lowerName = normalizedName.toLowerCase();
    for (let index = 0; index < normalizedName.length; index += 1) {
        if (index > 0 && !FILTERTUBE_DOM_BLOCKTUBE_CHANNEL_NAME_BOUNDARY.includes(normalizedName[index - 1])) continue;
        const candidateKeys = [
            lowerName.slice(index, index + 3),
            lowerName.slice(index, index + 2),
            lowerName.slice(index, index + 1)
        ];
        for (const key of candidateKeys) {
            const bucket = matcher.literalPrefixBuckets.get(key);
            if (!bucket) continue;

            for (const descriptor of bucket) {
                const end = index + descriptor.literal.length;
                if (end > normalizedName.length) continue;
                if (lowerName.length !== normalizedName.length) {
                    if (testFilterTubeDomBlockTubeChannelNameDescriptor(descriptor, normalizedName)) return true;
                    continue;
                }
                if (!lowerName.startsWith(descriptor.literalLower, index)) continue;
                if (end < normalizedName.length && !FILTERTUBE_DOM_BLOCKTUBE_CHANNEL_NAME_BOUNDARY.includes(normalizedName[end])) continue;
                return true;
            }
        }
    }

    for (const descriptor of matcher.literalFallback) {
        if (testFilterTubeDomBlockTubeChannelNameDescriptor(descriptor, normalizedName)) return true;
    }
    for (const descriptor of matcher.regexRules) {
        if (testFilterTubeDomBlockTubeChannelNameDescriptor(descriptor, normalizedName)) return true;
    }
    return false;
}

function normalizeCustomUrlForComparison(value) {
    if (!value || typeof value !== 'string') return '';
    let cleaned = value.trim();
    if (!cleaned) return '';
    try {
        cleaned = decodeURIComponent(cleaned);
    } catch (e) {
    }
    cleaned = cleaned.split(/[?#]/)[0];
    cleaned = cleaned.replace(/^https?:\/\/[^/]+/i, '');
    cleaned = cleaned.replace(/^\//, '');
    cleaned = cleaned.replace(/\/$/, '');
    cleaned = cleaned.toLowerCase();
    if (cleaned.startsWith('c/')) return cleaned;
    if (cleaned.startsWith('user/')) return cleaned;
    if (cleaned.includes('/c/')) {
        const parts = cleaned.split('/c/');
        if (parts[1]) return `c/${parts[1].split('/')[0]}`;
    }
    if (cleaned.includes('/user/')) {
        const parts = cleaned.split('/user/');
        if (parts[1]) return `user/${parts[1].split('/')[0]}`;
    }
    return '';
}

function isFilterTubeMixOrRadioElement(element) {
    if (!element || !(element instanceof Element)) return false;
    try {
        const tag = (element.tagName || '').toLowerCase();
        if (
            tag === 'ytd-radio-renderer' ||
            tag === 'ytd-compact-radio-renderer' ||
            tag === 'ytm-radio-renderer' ||
            tag === 'ytm-compact-radio-renderer'
        ) {
            return true;
        }

        const badgeText = Array.from(element.querySelectorAll(
            'yt-thumbnail-overlay-badge-view-model badge-shape .yt-badge-shape__text, ' +
            'yt-thumbnail-overlay-bottom-panel-view-model, ' +
            'ytd-thumbnail-overlay-bottom-panel-renderer, ' +
            'ytm-thumbnail-overlay-bottom-panel-renderer, ' +
            'ytd-thumbnail-overlay-radio-renderer, ' +
            '[overlay-style="MIX"], ' +
            '[aria-label="Mix" i], ' +
            '[title="Mix" i], ' +
            '.ytm-badge-and-byline-item, ' +
            '.badge-style-type-simple'
        ))
            .map(node => (node.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase())
            .find(Boolean) || '';
        if (badgeText === 'mix') return true;

        const titleText = (
            element.querySelector(
                '#video-title, a#video-title, yt-formatted-string#video-title, h3, h3 a, ' +
                '.compact-media-item-headline, .media-item-headline, ' +
                '.yt-lockup-metadata-view-model__title, .yt-lockup-view-model__title, ' +
                '.yt-lockup-metadata-view-model-wiz__title, .yt-core-attributed-string[role="text"]'
            )?.textContent ||
            element.querySelector('a[aria-label*="Mix" i], [aria-label*="Mix -" i], [aria-label*="My Mix" i]')?.getAttribute('aria-label') ||
            element.getAttribute('aria-label') ||
            ''
        ).replace(/\s+/g, ' ').trim();
        if (/^(mix\s*[-–—:]|my mix\b)/i.test(titleText)) return true;

        const textPrefix = (element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 180);
        return /^(?:\d+\+?\s*)?(mix\s*[-–—:]|my mix\b)/i.test(textPrefix);
    } catch (e) {
        return false;
    }
}

function isCategoryPolicyEligibleVideoElement(element, videoId) {
    if (!element || !(element instanceof Element) || !/^[a-zA-Z0-9_-]{11}$/.test(videoId || '')) {
        return false;
    }

    try {
        if (isFilterTubeCommentSurfaceElement(element)) return false;
        const path = document.location?.pathname || '';
        // Active playback surfaces continuously recycle and refill their rows.
        // They are never category-owned by the generic card pass.
        if (
            path.startsWith('/watch') ||
            path.startsWith('/shorts/') ||
            path === '/playlist'
        ) {
            return false;
        }
        const isPlaylistQueue = Boolean(element.closest(
            'ytd-playlist-panel-renderer, ytd-playlist-panel-video-renderer, ' +
            'ytd-playlist-panel-video-wrapper-renderer, ' +
            'ytm-playlist-panel-video-renderer, ytm-playlist-panel-video-wrapper-renderer'
        ));
        const isWatchRail = Boolean(element.closest(
            'ytd-watch-next-secondary-results-renderer, #secondary'
        ));
        if (isPlaylistQueue || isWatchRail) {
            return false;
        }
        const tag = (element.tagName || '').toLowerCase();
        const nonVideoContainerTags = new Set([
            'ytd-playlist-panel-video-renderer',
            'ytd-playlist-panel-video-wrapper-renderer',
            'ytm-playlist-panel-video-renderer',
            'ytm-playlist-panel-video-wrapper-renderer',
            'ytm-playlist-video-renderer',
            'ytd-playlist-renderer',
            'ytd-grid-playlist-renderer',
            'ytd-compact-playlist-renderer',
            'ytd-radio-renderer',
            'ytd-compact-radio-renderer',
            'ytm-radio-renderer',
            'ytm-compact-radio-renderer',
            'ytm-compact-playlist-renderer',
            'ytk-compact-playlist-renderer',
            'ytd-channel-renderer',
            'ytd-grid-channel-renderer',
            'ytm-channel-renderer',
            'ytm-compact-channel-renderer',
            'ytd-post-renderer',
            'ytd-backstage-post-renderer',
            'ytd-backstage-post-thread-renderer',
            'ytm-post-renderer',
            'ytm-backstage-post-renderer',
            'ytm-backstage-post-thread-renderer'
        ]);
        if (nonVideoContainerTags.has(tag)) return false;

        // Lockup metadata and host nodes are also matched by VIDEO_CARD_SELECTORS.
        // Let their outer card own category resolution so one visual card is never
        // queued or marked multiple times.
        if (tag === 'yt-lockup-metadata-view-model') return false;
        const parentDesktopLockup = element.closest('yt-lockup-view-model');
        if (parentDesktopLockup && parentDesktopLockup !== element) return false;
        const parentRichItem = element.closest('ytd-rich-item-renderer, ytm-rich-item-renderer');
        if (parentRichItem && parentRichItem !== element) return false;

        const isMixSeedCard = isFilterTubeMixOrRadioElement(element);
        if (!isMixSeedCard && element.querySelector(
            'yt-collection-thumbnail-view-model, yt-collections-stack, ' +
            'a[href*="start_radio=1"]'
        )) {
            return false;
        }

        return true;
    } catch (e) {
        return false;
    }
}

function getFilterTubeVisualCardOwner(element) {
    if (!element || !(element instanceof Element)) return element || null;
    try {
        // Modern desktop Home/Search cards expose the same video through the
        // outer rich item, a lockup host, a wrapper div, and lockup metadata.
        // Only the outer visual card may own visibility; otherwise a later
        // nested pass can restore a card hidden by an earlier outer pass.
        const richItemOwner = element.closest('ytd-rich-item-renderer, ytm-rich-item-renderer');
        if (richItemOwner) return richItemOwner;

        if ((element.tagName || '').toLowerCase() === 'ytd-rich-grid-media') {
            return element.closest('ytd-rich-item-renderer, ytd-item-section-renderer') || element;
        }
    } catch (e) {
    }
    return element;
}

function collectFilterTubeVisualCardOwners(selector) {
    const owners = [];
    const seen = new Set();
    let candidates = [];
    try {
        candidates = Array.from(document.querySelectorAll(selector));
    } catch (e) {
        return owners;
    }

    for (const candidate of candidates) {
        const owner = getFilterTubeVisualCardOwner(candidate);
        if (!owner || seen.has(owner)) continue;
        seen.add(owner);
        owners.push(owner);
    }
    return owners;
}

function collectFilterTubeVisualCardOwnersFromCandidates(candidates, selector) {
    const owners = [];
    const seen = new Set();
    const addCandidate = (candidate) => {
        if (!(candidate instanceof Element)) return;
        const owner = getFilterTubeVisualCardOwner(candidate);
        if (!owner || seen.has(owner) || owner.isConnected === false) return;
        try {
            if (!owner.matches?.(selector) && !owner.querySelector?.(selector)) return;
        } catch (e) {
            return;
        }
        seen.add(owner);
        owners.push(owner);
    };

    for (const candidate of Array.isArray(candidates) ? candidates : []) {
        if (!(candidate instanceof Element)) continue;
        try {
            const closest = candidate.closest?.(selector);
            if (closest) addCandidate(closest);
            if (candidate.matches?.(selector)) addCandidate(candidate);
            for (const nested of candidate.querySelectorAll?.(selector) || []) {
                addCandidate(nested);
            }
        } catch (e) {
        }
    }
    return owners;
}

function getCategoryPolicySignature(settings) {
    const categoryFilters = settings && typeof settings === 'object'
        ? settings.categoryFilters
        : null;
    const enabled = categoryFilters?.enabled === true;
    const mode = categoryFilters?.mode === 'allow' ? 'allow' : 'block';
    const selected = Array.isArray(categoryFilters?.selected)
        ? categoryFilters.selected
            .map(value => String(value || '').trim().toLowerCase())
            .filter(Boolean)
            .sort()
        : [];
    return `${enabled ? '1' : '0'}:${mode}:${selected.join(',')}`;
}

// A queued lookup is not a reason to veil a card indefinitely. Remember the
// first wait for this video/policy even after its visual placeholder expires.
// Only allow-only ("Allow only selected") policies wait: showing an unverified
// card there would admit content the user never allowed. Block-selected
// policies hide on a confirmed match only, so an unresolved card stays visible
// and interactive instead of turning into a blank tap-eating block (#79).
// `scheduled` is accepted for call-site compatibility; it no longer veils.
function getCategoryMetadataWaitState(card, videoId, policySignature, unresolved, allowOnly, scheduled, now = Date.now(), canStartWait = true) {
    if (!unresolved || !videoId || !allowOnly) {
        categoryMetadataWaitByCard.delete(card);
        return { pending: false, unavailable: false, remainingMs: 0 };
    }
    const key = `${videoId}:${policySignature}`;
    let state = categoryMetadataWaitByCard.get(card);
    if (!state || state.key !== key) {
        // Offscreen cards have not requested metadata yet. Their deadline starts
        // when they first become visible; an existing wait keeps its deadline.
        if (!canStartWait) {
            categoryMetadataWaitByCard.delete(card);
            return { pending: false, unavailable: false, remainingMs: 0 };
        }
        state = { key, startedAt: now };
        categoryMetadataWaitByCard.set(card, state);
    }
    const remainingMs = Math.max(0, 8000 - (now - state.startedAt));
    return {
        pending: remainingMs > 0,
        unavailable: remainingMs === 0,
        remainingMs
    };
}

function getLanguagePolicySignature(settings) {
    const filters = settings && typeof settings === 'object' ? settings.languageFilters : null;
    const enabled = filters?.enabled === true;
    const mode = filters?.mode === 'allow' ? 'allow' : 'block';
    const selected = Array.isArray(filters?.selected)
        ? filters.selected.map(normalizeLanguageForPolicy).filter(Boolean).sort()
        : [];
    return `${enabled ? '1' : '0'}:${mode}:${selected.join(',')}`;
}

function getActiveCategoryPolicy(settings) {
    if (settings?.enabled === false) return null;
    const filters = settings && typeof settings === 'object'
        ? settings.categoryFilters
        : null;
    if (filters?.enabled !== true || !Array.isArray(filters.selected)) return null;

    const selected = filters.selected
        .map(value => String(value || '').trim().toLowerCase())
        .filter(Boolean);
    if (selected.length === 0) return null;

    return {
        mode: filters.mode === 'allow' ? 'allow' : 'block',
        selected: new Set(selected),
        labels: filters.selected.map(value => String(value || '').trim()).filter(Boolean)
    };
}

function syncCategoryPolicyShellState(settings) {
    try {
        const root = document.documentElement;
        if (!root) return;
        const policy = getActiveCategoryPolicy(settings);
        const isWatchAllowOnly = Boolean(
            policy?.mode === 'allow' &&
            String(document.location?.pathname || '').startsWith('/watch')
        );
        if (isWatchAllowOnly) {
            root.setAttribute('data-filtertube-watch-category-allow-only', 'true');
            if (typeof ensureStyles === 'function') ensureStyles();
        } else {
            root.removeAttribute('data-filtertube-watch-category-allow-only');
        }
    } catch (e) {
    }
}

function getCategoryPolicyDecision(settings, category) {
    const policy = getActiveCategoryPolicy(settings);
    if (!policy) return 'inactive';

    const normalizedCategory = String(category || '').trim().toLowerCase();
    if (!normalizedCategory) return 'unknown';

    const isSelected = policy.selected.has(normalizedCategory);
    const isBlocked = policy.mode === 'allow' ? !isSelected : isSelected;
    return isBlocked ? 'blocked' : 'allowed';
}

function normalizeLanguageForPolicy(value) {
    const normalized = String(value || '').trim().toLowerCase().replace(/_/g, '-');
    if (!normalized || normalized === 'und') return '';
    return normalized.split('-')[0] || '';
}

function getActiveLanguagePolicy(settings) {
    if (settings?.enabled === false) return null;
    const filters = settings && typeof settings === 'object' ? settings.languageFilters : null;
    if (filters?.enabled !== true || !Array.isArray(filters.selected)) return null;
    const selected = filters.selected.map(normalizeLanguageForPolicy).filter(Boolean);
    if (selected.length === 0) return null;
    return {
        mode: filters.mode === 'allow' ? 'allow' : 'block',
        selected: new Set(selected),
        labels: filters.selected.map(value => String(value || '').trim()).filter(Boolean)
    };
}

function getLanguagePolicyDecision(settings, languageCode) {
    const policy = getActiveLanguagePolicy(settings);
    if (!policy) return 'inactive';
    const normalized = normalizeLanguageForPolicy(languageCode);
    if (!normalized) return 'unknown';
    const selected = policy.selected.has(normalized);
    return (policy.mode === 'allow' ? !selected : selected) ? 'blocked' : 'allowed';
}

function reconcileFilterTubeCardVisibility(element, shouldHide, reason = '', pendingMetaOnly = false) {
    if (!element) return;
    if (shouldHide) {
        toggleVisibility(element, true, reason, pendingMetaOnly);
        return;
    }

    // A rule pass may remove only the marker it owns. Never restore a card
    // while another active FilterTube rule still owns a hide decision.
    if (hasExplicitHideReasonMarker(element)) {
        toggleVisibility(element, true, reason || 'FilterTube policy', true);
        return;
    }
    toggleVisibility(element, false, reason, pendingMetaOnly);
}

function isPlaylistPanelRowElement(elementOrTag) {
    const tag = (typeof elementOrTag === 'string'
        ? elementOrTag
        : (elementOrTag?.tagName || '')
    ).toLowerCase();
    return tag === 'ytd-playlist-panel-video-renderer' ||
        tag === 'ytd-playlist-panel-video-wrapper-renderer' ||
        tag === 'ytm-playlist-panel-video-renderer' ||
        tag === 'ytm-playlist-panel-video-wrapper-renderer' ||
        tag === 'ytm-playlist-video-renderer' ||
        Boolean(typeof elementOrTag !== 'string' && elementOrTag?.classList?.contains('ytmPlaylistPanelVideoRendererV2Host'));
}

function getPlaylistPanelRow(element) {
    if (!element || !(element instanceof Element)) return null;
    if (isPlaylistPanelRowElement(element)) return element;
    try {
        return element.querySelector(
            'ytd-playlist-panel-video-renderer, ' +
            'ytd-playlist-panel-video-wrapper-renderer, ' +
            'ytm-playlist-panel-video-renderer, ' +
            'ytm-playlist-panel-video-wrapper-renderer, ' +
            'ytm-playlist-video-renderer, ' +
            '.ytmPlaylistPanelVideoRendererV2Host'
        );
    } catch (e) {
        return null;
    }
}

function getPlaylistPanelRows(root = document) {
    try {
        return Array.from(root.querySelectorAll(
            'ytd-playlist-panel-video-renderer, ' +
            'ytm-playlist-panel-video-renderer, ' +
            'ytm-playlist-video-renderer, ' +
            '.ytmPlaylistPanelVideoRendererV2Host'
        ));
    } catch (e) {
        return [];
    }
}

function getPlaylistPanelContainer() {
    try {
        return document.querySelector(
            'ytd-playlist-panel-renderer, ' +
            'ytm-playlist-panel-renderer, ' +
            'ytm-playlist-panel-renderer-v2'
        );
    } catch (e) {
        return null;
    }
}

function isSelectedPlaylistPanelRow(element) {
    const row = getPlaylistPanelRow(element);
    if (!row) return false;
    try {
        return Boolean(
            row.hasAttribute('selected') ||
            row.getAttribute('aria-selected') === 'true' ||
            row.getAttribute('aria-current') === 'true' ||
            row.getAttribute('data-selected') === 'true' ||
            row.classList?.contains('selected') ||
            row.classList?.contains('is-selected') ||
            row.classList?.contains('ytm-playlist-panel-video-renderer-selected')
        );
    } catch (e) {
        return false;
    }
}

function extractPlaylistPanelBylineChannelName(value) {
    if (!value || typeof value !== 'string') return '';
    let text = value
        .replace(/\u00a0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!text) return '';

    text = text.split('•')[0].trim();
    text = text.replace(/^by\s+/i, '').trim();
    text = text.replace(/\s+(?:no\s+views?|[\d,.]+\s*[kmb]?\s+views?|[\d,.]+\s*[kmb]?\s+watching|streamed|premiered|live|shorts)\b.*$/i, '').trim();
    text = text.replace(/\s+(?:\d+\s+(?:second|minute|hour|day|week|month|year)s?\s+ago)\b.*$/i, '').trim();

    if (!text || text.includes('http://') || text.includes('https://')) return '';
    return text;
}

function normalizeHandleForComparison(value) {
    try {
        const fn = window.FilterTubeIdentity?.normalizeHandleForComparison;
        if (typeof fn === 'function') {
            return fn(value) || '';
        }
    } catch (e) {
    }
    if (!value || typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed) return '';
    const raw = trimmed.startsWith('@') ? trimmed : (trimmed.includes('@') ? trimmed.substring(trimmed.indexOf('@')) : '');
    if (!raw) return '';
    const handle = raw.split(/[\s/?#]/)[0].replace(/^@+/, '');
    return handle ? `@${handle.toLowerCase()}` : '';
}

function getCompiledKeywordRegexes(rawList) {
    if (!Array.isArray(rawList) || rawList.length === 0) return [];

    const cached = compiledKeywordRegexCache.get(rawList);
    if (Array.isArray(cached)) {
        return cached;
    }

    const compiled = [];
    for (const keywordData of rawList) {
        try {
            if (keywordData instanceof RegExp) {
                compiled.push(keywordData);
                continue;
            }
            if (keywordData && keywordData.pattern) {
                const regex = new RegExp(keywordData.pattern, keywordData.flags || 'i');
                const dateFilter = sanitizeKeywordDateFilter(keywordData.dateFilter);
                if (dateFilter.enabled) {
                    regex.__filtertubeDateFilter = dateFilter;
                }
                // Study pack topics and blocked words match the video title only (as on Android).
                if (keywordData.titleOnly === true) {
                    regex.__filtertubeTitleOnly = true;
                }
                // How the user wrote the rule, for the blocked card's reason (never the compiled pattern).
                if (keywordData.matchMode === 'regex' || typeof keywordData.exact === 'boolean') {
                    regex.__filtertubeKeyword = { matchMode: keywordData.matchMode === 'regex' ? 'regex' : 'literal', exact: keywordData.exact === true };
                }
                compiled.push(regex);
                continue;
            }
            if (typeof keywordData === 'string' && keywordData.trim()) {
                const escaped = keywordData.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                compiled.push(new RegExp(escaped, 'i'));
            }
        } catch (e) {
            // ignore invalid
        }
    }

    // Compiled settings and content-side rule edits replace list arrays. Cache
    // by that immutable snapshot identity instead of hashing every rule during
    // every DOM pass; a replacement array naturally compiles a replacement set.
    compiledKeywordRegexCache.set(rawList, compiled);
    return compiled;
}

function getChannelMapLookup(channelMap) {
    return (key) => {
        try {
            if (!channelMap || typeof channelMap !== 'object') return '';
            if (!key || typeof key !== 'string') return '';
            const normalized = key.toLowerCase();
            return channelMap[normalized] || channelMap[normalized.replace(/^@/, '')] || '';
        } catch (e) {
            return '';
        }
    };
}

function getCompiledChannelFilterIndex(settings, listOverride = null) {
    if (!settings || typeof settings !== 'object') return null;
    const list = Array.isArray(listOverride) ? listOverride : settings.filterChannels;
    if (!Array.isArray(list) || list.length === 0) return null;

    const channelMap = settings.channelMap || {};
    const channelMapRevision = Number(settings.__filtertubeChannelMapRevision) || 0;

    const existing = compiledChannelFilterIndexCacheByList.get(list);
    if (
        existing &&
        existing.sourceList === list &&
        existing.sourceChannelMap === channelMap &&
        existing.sourceChannelMapRevision === channelMapRevision
    ) {
        return existing;
    }

    const perf = window.FilterTubePerfDebug;
    const perfEnabled = perf?.enabled?.() === true;
    const perfStartedAt = perfEnabled ? perf.now() : 0;

    const lookupChannelMap = getChannelMapLookup(channelMap);

    const ids = new Set();
    const handles = new Set();
    const customUrls = new Set();
    const names = new Set();
    const stableNames = new Set();
    const nameOnlyNames = new Set();
    const blockTubeNameRules = [];
    // Android strongAliasKeys: the stable aliases of rules that carry a UC id.
    const strongAliases = new Set();
    const unresolvedHandleKeys = [];
    const unresolvedHandleKeysSeen = new Set();

    const addId = (candidate) => {
        const id = normalizeUcIdForComparison(typeof candidate === 'string' ? candidate : '');
        if (id) ids.add(id);
    };
    const addHandle = (candidate) => {
        const h = normalizeHandleForComparison(typeof candidate === 'string' ? candidate : '');
        if (!h) return;
        handles.add(h);
        const withoutAt = h.replace(/^@/, '');
        const normalizedWithoutAt = normalizeChannelNameForComparison(withoutAt);
        if (normalizedWithoutAt) {
            names.add(normalizedWithoutAt);
        }
        const mappedId = normalizeUcIdForComparison(lookupChannelMap(h));
        if (mappedId) ids.add(mappedId);

        const key = h.replace(/^@/, '');
        if (key && !lookupChannelMap(h) && !unresolvedHandleKeysSeen.has(key)) {
            unresolvedHandleKeysSeen.add(key);
            unresolvedHandleKeys.push(key);
        }
    };
    const addCustomUrl = (candidate) => {
        const custom = normalizeCustomUrlForComparison(typeof candidate === 'string' ? candidate : '');
        if (!custom) return;
        customUrls.add(custom);
        const mappedId = normalizeUcIdForComparison(lookupChannelMap(custom));
        if (mappedId) ids.add(mappedId);
    };
    const addName = (candidate, hasStableIdentity = false) => {
        const name = normalizeChannelNameForComparison(typeof candidate === 'string' ? candidate : '');
        if (!name) return;
        names.add(name);
        if (hasStableIdentity) {
            stableNames.add(name);
        } else {
            nameOnlyNames.add(name);
        }
    };

    for (const entry of list) {
        if (!entry) continue;

        if (isFilterTubeDomBlockTubeChannelNameRule(entry)) {
            blockTubeNameRules.push(entry);
            continue;
        }

        if (typeof entry === 'string') {
            const s = entry.trim();
            if (!s) continue;
            const hasStableIdentity = Boolean(
                normalizeUcIdForComparison(s) ||
                normalizeHandleForComparison(s) ||
                normalizeCustomUrlForComparison(s)
            );
            addId(s);
            addHandle(s);
            addCustomUrl(s);
            addName(s, hasStableIdentity);
            continue;
        }

        if (typeof entry === 'object') {
            const hasStableIdentity = Boolean(
                normalizeUcIdForComparison(entry.id || '') ||
                normalizeUcIdForComparison(entry.originalInput || '') ||
                normalizeHandleForComparison(entry.handle || '') ||
                normalizeHandleForComparison(entry.canonicalHandle || '') ||
                normalizeHandleForComparison(entry.handleDisplay || '') ||
                normalizeHandleForComparison(entry.originalInput || '') ||
                normalizeCustomUrlForComparison(entry.customUrl || '') ||
                normalizeCustomUrlForComparison(entry.originalInput || '')
            );
            addId(entry.id);
            addId(entry.originalInput);

            addHandle(entry.handle);
            addHandle(entry.canonicalHandle);
            addHandle(entry.handleDisplay);
            addHandle(entry.originalInput);

            addCustomUrl(entry.customUrl);
            addCustomUrl(entry.originalInput);

            addName(entry.name, hasStableIdentity);
            addName(entry.handle, hasStableIdentity);
            addName(entry.originalInput, hasStableIdentity);

            const idKey = normalizeUcIdForComparison(entry.id || '');
            if (idKey) {
                const mappedHandle = normalizeHandleForComparison(lookupChannelMap(idKey));
                if (mappedHandle) handles.add(mappedHandle);
                strongAliases.add(idKey);
                [entry.handle, entry.canonicalHandle, entry.handleDisplay].forEach(value => {
                    const handle = normalizeHandleForComparison(typeof value === 'string' ? value : '');
                    if (handle) strongAliases.add(handle);
                });
                const ruleCustomUrl = normalizeCustomUrlForComparison(entry.customUrl || '');
                if (ruleCustomUrl) strongAliases.add(ruleCustomUrl);
            }
        }
    }

    const index = {
        sourceList: list,
        sourceChannelMap: channelMap,
        sourceChannelMapRevision: channelMapRevision,
        ids,
        handles,
        customUrls,
        names,
        stableNames,
        nameOnlyNames,
        strongAliases,
        blockTubeNameRules,
        blockTubeNameMatcher: buildFilterTubeDomBlockTubeChannelNameMatcher(blockTubeNameRules),
        unresolvedHandleKeys
    };

    compiledChannelFilterIndexCacheByList.set(list, index);
    if (perfEnabled) {
        perf.log('dom-channel-index-build', {
            durationMs: Number((perf.now() - perfStartedAt).toFixed(2)),
            rules: list.length,
            ids: ids.size,
            handles: handles.size,
            names: names.size,
            nameOnlyRules: nameOnlyNames.size,
            mapRevision: channelMapRevision
        });
    }
    return index;
}

function channelMetaMatchesIndex(meta, index, channelMap) {
    if (!meta || !index) return false;

    if (index.blockTubeNameMatcher && matchesFilterTubeDomBlockTubeChannelNameRules(meta.name, index.blockTubeNameMatcher)) {
        return true;
    }
    if (Array.isArray(index.blockTubeNameRules)) {
        for (const rule of index.blockTubeNameRules) {
            if (matchesFilterTubeDomBlockTubeChannelNameRule(rule, meta)) return true;
        }
    }

    const lookupChannelMap = getChannelMapLookup(channelMap || {});

    const metaId = normalizeUcIdForComparison(meta.id || '');
    if (metaId && index.ids.has(metaId)) return true;

    const metaHandle = normalizeHandleForComparison(meta.handle || meta.canonicalHandle || meta.handleDisplay || '');
    if (metaHandle && index.handles.has(metaHandle)) return true;

    const metaCustomUrl = normalizeCustomUrlForComparison(meta.customUrl || '');
    if (metaCustomUrl && index.customUrls.has(metaCustomUrl)) return true;

    const metaName = normalizeChannelNameForComparison(meta.name || '');
    if (metaName && index.nameOnlyNames?.has(metaName)) return true;
    // Android matches channel keys as one set (NativeOwnedFilterDecider matchesAnyChannel): a
    // rule's name or handle meets the card's name or handle whatever UC id either side carries.
    if (metaName && index.stableNames?.has(metaName)) return true;
    if (metaName && !/\s/.test(metaName) && index.handles.has(`@${metaName}`)) return true;
    if (
        metaName &&
        !index.nameOnlyNames &&
        !index.stableNames &&
        index.names.has(metaName)
    ) {
        return true;
    }

    if (metaHandle) {
        const withoutAt = metaHandle.replace(/^@/, '');
        if (withoutAt && index.nameOnlyNames?.has(withoutAt)) return true;
        if (withoutAt && index.stableNames?.has(withoutAt)) return true;
    }

    if (metaId) {
        const mappedHandle = normalizeHandleForComparison(lookupChannelMap(metaId));
        if (mappedHandle && index.handles.has(mappedHandle)) return true;
    }
    if (metaHandle) {
        const mappedId = normalizeUcIdForComparison(lookupChannelMap(metaHandle));
        if (mappedId && index.ids.has(mappedId)) return true;
    }
    if (metaCustomUrl) {
        const mappedId = normalizeUcIdForComparison(lookupChannelMap(metaCustomUrl));
        if (mappedId && index.ids.has(mappedId)) return true;
    }

    return false;
}

function isCreatorChannelPagePath(path = '') {
    try {
        const normalizedPath = String(path || '').trim();
        if (!normalizedPath) return false;
        return /^\/(@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)(?:\/|$)/i.test(normalizedPath);
    } catch (e) {
        return false;
    }
}

function getCurrentPageChannelMeta() {
    let path = '';
    try {
        path = String(document.location?.pathname || '').trim();
    } catch (e) {
        return null;
    }

    if (!path) return null;
    const baseMatch = isCreatorChannelPagePath(path)
        ? path.match(/^\/(@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)(?:\/|$)/i)
        : null;
    if (!baseMatch || !baseMatch[1]) return null;

    const basePath = `/${baseMatch[1]}`;
    if (currentPageChannelMetaCache.path === basePath) {
        return currentPageChannelMetaCache.meta ? { ...currentPageChannelMetaCache.meta } : null;
    }

    let meta = null;
    try {
        const headerAnchor = document.querySelector(
            '#channel-header-container a[href^="/@"], ' +
            '#channel-header-container a[href^="/channel/"], ' +
            '#channel-header-container a[href^="/c/"], ' +
            '#channel-header-container a[href^="/user/"], ' +
            'ytd-c4-tabbed-header-renderer a[href^="/@"], ' +
            'ytd-c4-tabbed-header-renderer a[href^="/channel/"], ' +
            'ytd-page-header-renderer a[href^="/@"], ' +
            'ytd-page-header-renderer a[href^="/channel/"], ' +
            '.yt-page-header-view-model__page-header-content-metadata a[href^="/@"], ' +
            '.yt-page-header-view-model__page-header-content-metadata a[href^="/channel/"], ' +
            '#channel-name a[href^="/@"], ' +
            '#channel-name a[href^="/channel/"], ' +
            '#channel-name a[href^="/c/"], ' +
            '#channel-name a[href^="/user/"]'
        );
        const headerRoot = headerAnchor?.closest?.(
            'ytd-page-header-renderer, ytd-c4-tabbed-header-renderer, ytd-channel-name, #channel-header-container, .yt-page-header-view-model'
        ) || document.querySelector(
            'ytd-page-header-renderer, ytd-c4-tabbed-header-renderer, ytd-channel-name, #channel-header-container, .yt-page-header-view-model'
        ) || document.body;
        const headerText = headerAnchor?.textContent?.trim() || '';
        meta = (typeof extractChannelMetadataFromElement === 'function')
            ? extractChannelMetadataFromElement(headerRoot, headerText, headerAnchor?.getAttribute?.('href') || basePath, {
                cacheTarget: headerAnchor || headerRoot,
                relatedElements: [headerAnchor, headerRoot].filter(Boolean)
            })
            : buildChannelMetadata(headerText, headerAnchor?.getAttribute?.('href') || basePath);

        if ((!meta || (!meta.handle && !meta.id && !meta.customUrl)) && basePath) {
            meta = {
                ...(meta || {}),
                ...buildChannelMetadata(headerText, basePath)
            };
        }
    } catch (e) {
        meta = buildChannelMetadata('', basePath);
    }

    const normalized = meta && (meta.handle || meta.id || meta.customUrl)
        ? {
            handle: meta.handle || '',
            id: meta.id || '',
            customUrl: meta.customUrl || null,
            name: meta.name || ''
        }
        : null;

    currentPageChannelMetaCache.path = basePath;
    currentPageChannelMetaCache.meta = normalized;
    return normalized ? { ...normalized } : null;
}

function getCurrentWatchVideoId() {
    try {
        const path = String(document.location?.pathname || '');
        if (path.startsWith('/watch')) {
            const params = new URLSearchParams(document.location?.search || '');
            const v = params.get('v') || '';
            return /^[a-zA-Z0-9_-]{11}$/.test(v) ? v : '';
        }
        const shortMatch = path.match(/^\/shorts\/([a-zA-Z0-9_-]{11})(?:\/|$)/);
        if (shortMatch) return shortMatch[1];
        const embedMatch = path.match(/^\/embed\/([a-zA-Z0-9_-]{11})(?:\/|$)/);
        if (embedMatch) return embedMatch[1];
    } catch (e) {
    }
    return '';
}

function getCurrentWatchOwnerMeta(settings) {
    const videoId = getCurrentWatchVideoId();
    if (!videoId) return null;

    let ownerRoot = null;
    let ownerAnchor = null;
    try {
        ownerRoot = document.querySelector(
            'ytm-slim-owner-renderer, ' +
            'ytd-video-owner-renderer, ' +
            '#owner.ytd-watch-metadata, ' +
            'ytd-video-secondary-info-renderer #owner, ' +
            'ytm-reel-player-overlay-renderer, ' +
            'ytd-reel-player-overlay-renderer, ' +
            'yt-reel-player-header-view-model'
        );
        ownerAnchor = ownerRoot?.querySelector?.(
            'a[href*="/channel/UC"], ' +
            'a[href*="/@"], ' +
            'a[href*="/c/"], ' +
            'a[href*="/user/"]'
        ) || null;
    } catch (e) {
    }

    const mappedId = (() => {
        try {
            const raw = settings?.videoChannelMap?.[videoId];
            return typeof raw === 'string' && /^UC[\w-]{22}$/i.test(raw.trim()) ? raw.trim() : '';
        } catch (e) {
            return '';
        }
    })();

    const ownerHref = ownerAnchor?.getAttribute?.('href') || ownerAnchor?.href || '';
    const ownerName = (() => {
        try {
            const direct = ownerAnchor?.textContent?.trim() || '';
            const cleaned = direct
                .replace(/\s+/g, ' ')
                .replace(/\b\d+(?:[.,]\d+)?\s*[kmb]?\s*(?:subscribers?|views?)\b.*$/i, '')
                .trim();
            if (cleaned) return cleaned;

            const rootText = ownerRoot?.textContent?.trim() || '';
            return rootText
                .replace(/\{[\s\S]*$/, '')
                .replace(/\s+/g, ' ')
                .replace(/\b\d+(?:[.,]\d+)?\s*[kmb]?\s*(?:subscribers?|views?)\b.*$/i, '')
                .replace(/\bSubscribe\b.*$/i, '')
                .trim();
        } catch (e) {
            return '';
        }
    })();

    let meta = null;
    try {
        meta = (typeof extractChannelMetadataFromElement === 'function')
            ? extractChannelMetadataFromElement(ownerRoot || document.body, ownerName, ownerHref, {
                cacheTarget: ownerAnchor || ownerRoot || document.body,
                relatedElements: [ownerAnchor, ownerRoot].filter(Boolean)
            })
            : buildChannelMetadata(ownerName, ownerHref);
    } catch (e) {
        meta = buildChannelMetadata(ownerName, ownerHref);
    }

    meta = meta || {};
    if (mappedId) {
        // During mobile YouTube SPA transitions the owner row can briefly retain the
        // previous video's @handle/name. The current video's videoChannelMap entry is
        // more reliable, so do not let stale owner text keep skipping allowed videos.
        meta = {
            id: mappedId,
            name: '',
            mappedIdAuthoritative: true
        };
    } else if (ownerName && !meta.name) {
        meta.name = ownerName;
    }

    if (!meta.id && !meta.handle && !meta.customUrl && !meta.name) return null;
    return {
        ...meta,
        videoId,
        ownerRoot,
        ownerAnchor
    };
}

function getCurrentWatchExactOwnerMeta(settings) {
    const videoId = getCurrentWatchVideoId();
    if (!videoId) return null;
    const exactMeta = settings?.videoMetaMap?.[videoId];
    if (!exactMeta || typeof exactMeta !== 'object' || exactMeta.identityVerified !== true) return null;

    const id = typeof exactMeta.channelId === 'string' && /^UC[\w-]{22}$/i.test(exactMeta.channelId.trim())
        ? exactMeta.channelId.trim()
        : '';
    const handle = typeof exactMeta.channelHandle === 'string'
        ? normalizeHandleForComparison(exactMeta.channelHandle)
        : '';
    const name = typeof exactMeta.channelName === 'string' ? exactMeta.channelName.trim() : '';
    if (!id && !handle && !name) return null;

    return {
        id,
        handle,
        customUrl: '',
        name,
        videoId,
        exactVideoIdentity: true,
        mappedIdAuthoritative: Boolean(id),
        ownerRoot: null,
        ownerAnchor: null
    };
}

/**
 * The owner of the Short playing on a /shorts/<id> route when the Player metadata isn't in yet:
 * first the learned videoId -> channel map, then the active reel's own channel link (the overlay's
 * channel bar or header), read only once the route has shown this video for a moment so a recycled
 * overlay can't lend the previous Short's channel. A UC id learned from the link is remembered.
 * Null when neither names the channel: in allow mode an unknown Short then stays held.
 */
function getCurrentShortOwnerMeta(settings, videoId, now = Date.now()) {
    if (!videoId) return null;
    const mapped = typeof settings?.videoChannelMap?.[videoId] === 'string' ? settings.videoChannelMap[videoId].trim() : '';
    if (/^UC[\w-]{22}$/.test(mapped)) {
        return { id: mapped, handle: '', customUrl: '', name: '', videoId, mappedIdAuthoritative: true, ownerRoot: null, ownerAnchor: null };
    }
    const route = window.__filtertubeShortRouteSince;
    if (!route || route.videoId !== videoId) {
        window.__filtertubeShortRouteSince = { videoId, at: now };
        return null;
    }
    if (now - route.at < 400) return null;
    let reel = null;
    let anchor = null;
    try {
        reel = document.querySelector('ytd-reel-video-renderer[is-active], ytm-reel-video-renderer[is-active]');
        anchor = reel?.querySelector?.(
            'yt-reel-channel-bar-view-model a[href], ' +
            'ytd-reel-player-header-renderer a[href], ' +
            'ytm-reel-player-header-renderer a[href], ' +
            '.ytReelChannelBarViewModelChannelName a[href], ' +
            'reel-player-header-renderer a[href]'
        ) || null;
    } catch (e) {
        return null;
    }
    const href = String(anchor?.getAttribute?.('href') || '');
    const idMatch = href.match(/\/channel\/(UC[\w-]{22})(?:[/?#]|$)/);
    const handleMatch = href.match(/\/(@[^/?#]+)/);
    if (!idMatch && !handleMatch) return null;
    const id = idMatch ? idMatch[1] : '';
    const handle = handleMatch ? normalizeHandleForComparison(decodeURIComponent(handleMatch[1])) : '';
    const name = String(anchor?.textContent || '').replace(/\s+/g, ' ').trim();
    if (id) {
        settings.videoChannelMap = { ...(settings.videoChannelMap || {}), [videoId]: id };
        try {
            const runtime = globalThis.browser?.runtime || globalThis.chrome?.runtime;
            runtime?.sendMessage?.({ action: 'updateVideoChannelMap', videoId, channelId: id });
        } catch (e) {
        }
    }
    return { id, handle, customUrl: '', name, videoId, fromShortOverlay: true, ownerRoot: reel, ownerAnchor: anchor };
}

function getCurrentShortPlayerHost() {
    try {
        return document.querySelector(
            'ytm-reel-video-renderer[is-active], ' +
            'ytd-reel-video-renderer[is-active], ' +
            'ytm-reel-video-renderer, ' +
            'ytd-reel-video-renderer, ' +
            '#shorts-player, #player-container'
        );
    } catch (e) {
        return null;
    }
}

function setLocalizedAdmissionOverlayMessage(overlay, state, message) {
    const sourceMessage = String(message || '');
    overlay.__filtertubeAdmissionSourceMessage = sourceMessage;
    overlay.__filtertubeAdmissionSourceState = state;
    overlay.__filtertubeAdmissionSourceQuiet = isQuietBlockingEnabled();

    const localizer = window.FilterTubeAdmissionOverlay;
    const renderMessage = localized => {
        const quiet = isQuietBlockingEnabled();
        if (typeof localizer?.render === 'function') {
            // Contained in the player before the first draw, and kept there even if a draw throws.
            overlay.setAttribute?.('data-filtertube-admission-contained', 'true');
            try {
                localizer.render(overlay, state, localized, { quiet });
            } finally {
                Object.assign(overlay.style, { position: 'absolute', width: '100%', height: '100%' });
            }
        } else {
            const text = quiet ? '' : localized;
            if (overlay.textContent !== text) overlay.textContent = text;
        }
    };
    const applyDirection = () => {
        try {
            const direction = localizer?.getDirection?.();
            if ((direction === 'ltr' || direction === 'rtl') && overlay.setAttribute) {
                overlay.setAttribute('dir', direction);
            }
        } catch (e) {
        }
    };
    applyDirection();

    let initialMessage = sourceMessage;
    try {
        const localized = localizer?.localizeMessage?.(sourceMessage);
        if (typeof localized === 'string') initialMessage = localized;
    } catch (e) {
    }
    renderMessage(initialMessage);

    try {
        const pending = localizer?.resolveMessage?.(sourceMessage);
        if (pending?.then) {
            pending.then(localized => {
                if (!overlay.isConnected ||
                    overlay.__filtertubeAdmissionSourceMessage !== sourceMessage ||
                    overlay.__filtertubeAdmissionSourceState !== state ||
                    overlay.getAttribute('data-state') !== state) return;
                applyDirection();
                if (typeof localized === 'string') renderMessage(localized);
            }).catch(() => {});
        }
    } catch (e) {
    }
}

// Quiet blocking (settings.quietBlocking, parent-locked): the player covers drop the brand and the
// reason. Presentation only; pause, play guard and decisions are unchanged.
function isQuietBlockingEnabled(settings) {
    try {
        const source = settings && typeof settings === 'object'
            ? settings
            : (typeof currentSettings !== 'undefined' ? currentSettings : null);
        return source?.quietBlocking === true;
    } catch (e) {
        return false;
    }
}

function setCurrentShortAdmissionOverlay(state, message) {
    const host = getCurrentShortPlayerHost();
    if (!host) return false;
    let overlay = document.getElementById('filtertube-current-short-admission-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'filtertube-current-short-admission-overlay';
        overlay.setAttribute('role', 'status');
        overlay.setAttribute('aria-live', 'polite');
    }
    if (overlay.parentElement !== host) host.appendChild(overlay);
    const nextState = state === 'blocked' ? 'blocked' : 'pending';
    const nextMessage = String(message || '');
    if (overlay.getAttribute('data-state') !== nextState) overlay.setAttribute('data-state', nextState);
    if (overlay.__filtertubeAdmissionSourceMessage !== nextMessage ||
        overlay.__filtertubeAdmissionSourceState !== nextState ||
        overlay.__filtertubeAdmissionSourceQuiet !== isQuietBlockingEnabled()) {
        setLocalizedAdmissionOverlayMessage(overlay, nextState, nextMessage);
    }
    host.setAttribute('data-filtertube-current-short-admission-host', 'true');
    return true;
}

function clearCurrentShortAdmissionOverlay() {
    try {
        const overlay = document.getElementById('filtertube-current-short-admission-overlay');
        const host = overlay?.parentElement || document.querySelector('[data-filtertube-current-short-admission-host="true"]');
        window.FilterTubeAdmissionOverlay?.clear?.(overlay);
        overlay?.remove();
        host?.removeAttribute?.('data-filtertube-current-short-admission-host');
    } catch (e) {
    }
}

function pauseCurrentShortPlayer() {
    try {
        const host = getCurrentShortPlayerHost();
        const video = host?.querySelector?.('video') || document.querySelector('video.html5-main-video');
        video?.pause?.();
    } catch (e) {
    }
}

function scheduleCurrentShortIdentityResolution(settings, videoId) {
    if (!videoId) return;
    const pending = window.__filtertubeCurrentShortIdentityPending || (window.__filtertubeCurrentShortIdentityPending = new Map());
    if (pending.has(videoId)) return;
    const runtime = globalThis.browser?.runtime || globalThis.chrome?.runtime;
    if (!runtime?.sendMessage) return;

    const promise = Promise.resolve(runtime.sendMessage({
        action: 'fetchShortsIdentity',
        type: 'fetchShortsIdentity',
        videoId,
        expectedHandle: ''
    })).then(response => {
        const identity = response?.success ? response.identity : null;
        const channelId = typeof identity?.id === 'string' && /^UC[\w-]{22}$/i.test(identity.id)
            ? identity.id
            : '';
        if (!channelId) return;
        settings.videoChannelMap = { ...(settings.videoChannelMap || {}), [videoId]: channelId };
        if (identity.handle) {
            settings.channelMap = { ...(settings.channelMap || {}), [channelId.toLowerCase()]: identity.handle };
        }
        if (typeof applyDOMFallback === 'function') {
            applyDOMFallback(settings, { preserveScroll: true, forceReprocess: true });
        }
    }).catch(() => {}).finally(() => pending.delete(videoId));
    pending.set(videoId, promise);
}

function getPlaylistRowVideoId(row) {
    if (!row || typeof row.querySelector !== 'function') return '';
    try {
        const cached = row.getAttribute?.('data-filtertube-video-id') || '';
        if (/^[a-zA-Z0-9_-]{11}$/.test(cached)) return cached;
    } catch (e) {
    }
    try {
        const href = row.querySelector('a[href*="watch?v="], a[href^="/watch?v="]')?.getAttribute?.('href') || '';
        const match = href.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
        return match ? match[1] : '';
    } catch (e) {
        return '';
    }
}

function getPlaylistRowChannelName(row) {
    if (!row) return '';
    try {
        const byline = row.querySelector?.(
            '#byline, #byline-container #byline, ' +
            '.ytmPlaylistPanelVideoRendererByline, ' +
            '.ytmPlaylistPanelVideoRendererV2Byline, ' +
            '.subhead .YtmCompactMediaItemByline:first-child, ' +
            '.YtmCompactMediaItemByline:first-child, ' +
            '.compact-media-item-byline, .metadata-row, ' +
            'ytm-badge-and-byline-renderer'
        );
        return extractPlaylistPanelBylineChannelName(byline?.textContent || row.textContent || '');
    } catch (e) {
        return '';
    }
}

function findNextAllowedWatchPlaylistLink(settings, currentVideoId = '') {
    try {
        const playlistPanel = getPlaylistPanelContainer() || document;
        const rows = getPlaylistPanelRows(playlistPanel);
        if (!rows.length) return null;

        const selected = rows.find(row => {
            try {
                return isSelectedPlaylistPanelRow(row);
            } catch (e) {
                return false;
            }
        }) || null;
        const selectedIndex = selected ? rows.indexOf(selected) : -1;
        const start = selectedIndex >= 0 ? selectedIndex + 1 : 0;

        const candidates = rows.slice(start).concat(rows.slice(0, Math.max(0, start)));
        for (const row of candidates) {
            if (!row) continue;
            const videoId = getPlaylistRowVideoId(row);
            if (currentVideoId && videoId === currentVideoId) continue;
            if (isExplicitlyHiddenByFilterTube(row)) continue;

            const channelMeta = {};
            const mappedId = videoId ? settings?.videoChannelMap?.[videoId] : '';
            if (typeof mappedId === 'string' && /^UC[\w-]{22}$/i.test(mappedId.trim())) {
                channelMeta.id = mappedId.trim();
            }
            const channelName = getPlaylistRowChannelName(row);
            if (channelName) {
                channelMeta.name = channelName;
            }
            if ((channelMeta.id || channelMeta.name) && shouldHideContent('', channelName, settings, {
                channelMeta,
                contentTag: (row.tagName || '').toLowerCase()
            })) {
                continue;
            }

            const link = row.querySelector('a[href*="watch?v="], a[href^="/watch?v="]');
            if (link) return link;
        }
    } catch (e) {
    }
    return null;
}

function openWatchPlaylistPanelIfCollapsed() {
    try {
        const existingRows = getPlaylistPanelRows(getPlaylistPanelContainer() || document);
        if (existingRows.length > 0) return false;

        const entry = document.querySelector(
            'ytm-playlist-panel-entry-point, ' +
            'ytm-playlist-engagement-panel-entry-point, ' +
            'ytm-engagement-panel-title-header-renderer'
        );
        if (!entry) return false;

        const clickable = entry.querySelector?.('button, [role="button"], a') || entry;
        if (!clickable || typeof clickable.click !== 'function') return false;
        clickable.click();
        return true;
    } catch (e) {
        return false;
    }
}

const FILTERTUBE_DIRECT_ACCESS_PENDING_TTL_MS = 6000;
const FILTERTUBE_DIRECT_ACCESS_OVERLAY_DELAY_MS = 180;

function getCurrentDirectAccessPlayerHost() {
    try {
        return document.querySelector(
            'ytd-watch-flexy #player-container-outer, ' +
            'ytd-watch-flexy #player, ' +
            'ytm-watch #player-container-outer, ' +
            'ytm-watch #player, ' +
            '#movie_player, .html5-video-player, #player-container'
        );
    } catch (e) {
        return null;
    }
}

function getDirectAccessState() {
    return window.__filtertubeDirectAccessState || (window.__filtertubeDirectAccessState = {
        videoId: '',
        decision: 'idle',
        pendingStartedAt: 0,
        pausedByGuard: false,
        wasPlaying: false,
        routeTransitionPending: false,
        recheckTimer: 0,
        latestSettings: null
    });
}

function hasCurrentVideoAdmissionRules(settings) {
    if (!isFilterTubeFilteringEnabled(settings)) return false;
    const requirements = getDirectAccessRuleRequirements(settings);
    return Boolean(
        requirements.hasExplicitVideoRules ||
        requirements.needsIdentity ||
        requirements.needsText ||
        requirements.needsDuration ||
        requirements.needsDates ||
        requirements.needsCategory ||
        requirements.needsLanguage ||
        settings?.listMode === 'whitelist'
    );
}

function clearCurrentVideoAdmissionPresentation() {
    clearDirectAccessOverlay();
    clearCurrentShortAdmissionOverlay();
    clearCurrentWatchCategoryOverlay();
    try {
        document.querySelectorAll('[data-filtertube-current-watch-blocked="true"]').forEach(element => {
            element.removeAttribute('data-filtertube-current-watch-blocked');
            element.removeAttribute('data-filtertube-hidden-by-channel');
            toggleVisibility(element, false, '', true);
        });
    } catch (e) {
    }
}

function beginCurrentVideoRouteTransition(settings = currentSettings) {
    try { if (typeof window !== 'undefined') window.FilterTubeContentPlayback?.invalidate?.('route_transition'); } catch (_) {}
    if (!isFilterTubeFilteringEnabled(settings)) {
        releaseDisabledDirectAccessState();
        return false;
    }
    if (!hasCurrentVideoAdmissionRules(settings)) {
        releaseDirectAccessGuard('', false);
        clearCurrentVideoAdmissionPresentation();
        return false;
    }

    const state = getDirectAccessState();
    if (state.recheckTimer) {
        clearTimeout(state.recheckTimer);
        state.recheckTimer = 0;
    }
    state.latestSettings = settings;
    // The old video ID and its receipt lose authority as soon as navigation
    // begins. Do not resume the recycled player here; YouTube's new-video play
    // attempt will be captured by the guard and resumed only after admission.
    state.videoId = '';
    state.decision = 'pending';
    state.routeTransitionPending = true;
    state.pendingStartedAt = Date.now();
    state.pausedByGuard = true;
    state.wasPlaying = false;
    clearCurrentVideoAdmissionPresentation();
    try {
        releaseCurrentWatchCategoryGuard('', false);
    } catch (e) {
    }
    installDirectAccessPlayGuard();
    try {
        document.querySelector('video.html5-main-video, video')?.pause?.();
    } catch (e) {
    }
    return true;
}

function enforceCurrentVideoAdmissionForRoute(settings = currentSettings) {
    if (!isFilterTubeFilteringEnabled(settings)) {
        releaseDisabledDirectAccessState();
        return;
    }
    const routeVideoId = getCurrentWatchVideoId();
    if (!routeVideoId) {
        releaseDirectAccessGuard('', false);
        clearCurrentVideoAdmissionPresentation();
        return;
    }
    const state = getDirectAccessState();
    // Bind a play attempt held during navigation to the now-established route.
    // Otherwise both pending and allowed paths discard its resume authority
    // because navigation-start deliberately cleared the previous video ID.
    if (state.routeTransitionPending && !state.videoId) state.videoId = routeVideoId;
    state.routeTransitionPending = false;
    enforceCurrentWatchOwnerBlock(settings);
}

function installDirectAccessPlayGuard() {
    const state = getDirectAccessState();
    if (state.playGuardInstalled) return;
    state.playGuardInstalled = true;
    try {
        document.addEventListener('play', event => {
            const current = getDirectAccessState();
            if (!isFilterTubeFilteringEnabled(current.latestSettings)) {
                releaseDisabledDirectAccessState();
                return;
            }
            const media = event?.target;
            if (String(media?.tagName || '').toLowerCase() !== 'video') return;
            if (media?.getAttribute?.('data-filtertube-admission-background') === 'true') return;
            // Between navigation-start/popstate and yt-navigate-finish, the URL
            // and recycled player can still describe the route we are leaving.
            // Keep playback closed without granting that stale route a receipt.
            if (current.routeTransitionPending) {
                current.wasPlaying = true;
                try {
                    media.pause?.();
                } catch (e) {
                }
                return;
            }
            const routeVideoId = getCurrentWatchVideoId();
            // YouTube can restore an already-buffered player on Back/Forward
            // before its normal SPA mutation pass reaches FilterTube. Never let
            // the preceding route's allowed decision authorize the new video.
            if (routeVideoId && current.videoId !== routeVideoId && current.latestSettings) {
                current.videoId = routeVideoId;
                current.decision = 'pending';
                current.pendingStartedAt = Date.now();
                current.pausedByGuard = true;
                current.wasPlaying = true;
                scheduleDirectAccessRecheck(0);
            }
            if (current.decision !== 'pending' && current.decision !== 'blocked') return;
            if (current.decision === 'pending') current.wasPlaying = true;
            try {
                media.pause?.();
            } catch (e) {
            }
        }, true);
    } catch (e) {
    }
}

// #77: remember the last current-video admission per tab. A settings snapshot
// (tab focus, storage refresh) may arrive without some session-only metadata;
// re-entering the pending state for a video that was already admitted under the
// same rules would pause it and flash the "Checking…" overlay again. A real rule
// change produces a different signature and is evaluated (and may block) as
// usual; Disabled releases everything and forgets the admission.
const currentVideoAdmissionSignatureCache = new WeakMap();
const CURRENT_VIDEO_ADMISSION_RULE_FIELDS = [
    'filterKeywords', 'whitelistKeywords', 'filterChannels', 'whitelistChannels',
    'blockedVideoIds', 'allowedVideoIds', 'contentFilters', 'categoryFilters', 'languageFilters'
];

function getCurrentVideoAdmissionRuleSignature(settings) {
    if (!isFilterTubeFilteringEnabled(settings)) return '';
    // Array lengths are recomputed every call so an in-place list edit on the
    // same snapshot object still invalidates the cached serialization.
    const shape = [
        settings.listMode === 'whitelist' ? 'whitelist' : 'blocklist',
        ...CURRENT_VIDEO_ADMISSION_RULE_FIELDS.map(field => Array.isArray(settings[field]) ? settings[field].length : (settings[field] ? 'o' : '-'))
    ].join('|');
    const cached = currentVideoAdmissionSignatureCache.get(settings);
    if (cached && cached.shape === shape) return cached.signature;
    let text = '';
    try {
        text = JSON.stringify(
            CURRENT_VIDEO_ADMISSION_RULE_FIELDS.map(field => settings[field] ?? null),
            (key, value) => (value instanceof RegExp ? `/${value.source}/${value.flags}` : value)
        );
    } catch (e) {
        return '';
    }
    let hash = 5381;
    for (let index = 0; index < text.length; index++) {
        hash = ((hash * 33) ^ text.charCodeAt(index)) >>> 0;
    }
    const signature = `${shape}:${text.length}:${hash.toString(36)}`;
    currentVideoAdmissionSignatureCache.set(settings, { shape, signature });
    return signature;
}

function rememberCurrentVideoAdmission(videoId, settings) {
    const signature = getCurrentVideoAdmissionRuleSignature(settings);
    window.__filtertubeCurrentVideoAdmission = (videoId && signature)
        ? { videoId, signature }
        : null;
}

function isCurrentVideoAdmittedUnderSettings(videoId, settings) {
    const record = window.__filtertubeCurrentVideoAdmission;
    if (!record || !videoId || record.videoId !== videoId) return false;
    const signature = getCurrentVideoAdmissionRuleSignature(settings);
    return Boolean(signature) && record.signature === signature;
}

// Used where admission would otherwise re-enter "pending" for missing metadata.
// Returns true (and keeps playback released) when this video is already admitted.
function keepAdmittedCurrentVideo(videoId, settings, isShortRoute = false) {
    if (!isCurrentVideoAdmittedUnderSettings(videoId, settings)) return false;
    releaseDirectAccessGuard(videoId, true);
    if (isShortRoute) clearCurrentShortAdmissionOverlay();
    return true;
}

function pauseCurrentWatchForDirectAccess(videoId, decision = 'pending') {
    try { if (typeof window !== 'undefined') window.FilterTubeContentPlayback?.invalidate?.('direct_admission_changed'); } catch (_) {}
    const state = getDirectAccessState();
    if (state.videoId !== videoId) {
        state.videoId = videoId;
        state.pendingStartedAt = 0;
        state.pausedByGuard = false;
        state.wasPlaying = false;
    }
    state.decision = decision === 'blocked' ? 'blocked' : 'pending';
    // A block decision revokes any remembered admission for this video (#77).
    if (state.decision === 'blocked' && window.__filtertubeCurrentVideoAdmission?.videoId === videoId) {
        window.__filtertubeCurrentVideoAdmission = null;
    }
    installDirectAccessPlayGuard();
    const video = document.querySelector('video.html5-main-video, video');
    if (!state.pausedByGuard) {
        state.wasPlaying = Boolean(video && !video.paused && !video.ended);
    }
    state.pausedByGuard = true;
    try {
        video?.pause?.();
    } catch (e) {
    }
    return state;
}

function setDirectAccessOverlay(stateValue, message) {
    const host = getCurrentDirectAccessPlayerHost();
    if (!host) return false;
    let overlay = document.getElementById('filtertube-direct-access-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'filtertube-direct-access-overlay';
        overlay.setAttribute('role', 'status');
        overlay.setAttribute('aria-live', 'polite');
    }
    if (overlay.parentElement !== host) host.appendChild(overlay);
    host.setAttribute('data-filtertube-direct-access-overlay-host', 'true');
    const nextState = stateValue === 'blocked' ? 'blocked' : 'pending';
    let nextMessage = String(message || (stateValue === 'blocked' ? 'Blocked by FilterTube' : 'Checking FilterTube rules…'));
    // A playlist or Mix with nothing allowed left that way says so on the card.
    const queueEndLine = nextState === 'blocked' && typeof getQueueBlockedSkipEndLine === 'function'
        ? getQueueBlockedSkipEndLine()
        : '';
    if (queueEndLine && !nextMessage.split('\n').includes(queueEndLine)) nextMessage = `${nextMessage}\n${queueEndLine}`;
    if (overlay.getAttribute('data-state') !== nextState) overlay.setAttribute('data-state', nextState);
    if (overlay.__filtertubeAdmissionSourceMessage !== nextMessage ||
        overlay.__filtertubeAdmissionSourceState !== nextState ||
        overlay.__filtertubeAdmissionSourceQuiet !== isQuietBlockingEnabled()) {
        setLocalizedAdmissionOverlayMessage(overlay, nextState, nextMessage);
    }
    return true;
}

function clearDirectAccessOverlay() {
    try {
        const overlay = document.getElementById('filtertube-direct-access-overlay');
        const host = overlay?.parentElement || document.querySelector('[data-filtertube-direct-access-overlay-host="true"]');
        window.FilterTubeAdmissionOverlay?.clear?.(overlay);
        overlay?.remove();
        host?.removeAttribute?.('data-filtertube-direct-access-overlay-host');
    } catch (e) {
    }
}

function releaseDirectAccessGuard(videoId, resumePlayback = true) {
    const state = getDirectAccessState();
    const playbackNeedsRefresh = state.decision !== 'allowed' || state.videoId !== (videoId || '');
    if (state.recheckTimer) {
        clearTimeout(state.recheckTimer);
        state.recheckTimer = 0;
    }
    clearDirectAccessOverlay();
    const shouldResume = Boolean(
        resumePlayback &&
        state.videoId === videoId &&
        state.pausedByGuard &&
        state.wasPlaying &&
        !document.getElementById('filtertube-current-watch-category-overlay')
    );
    state.videoId = videoId || '';
    state.decision = 'allowed';
    state.routeTransitionPending = false;
    state.pendingStartedAt = 0;
    state.pausedByGuard = false;
    state.wasPlaying = false;
    if (playbackNeedsRefresh) {
        try { queueMicrotask(() => window.FilterTubeContentPlayback?.refresh?.()); } catch (_) {}
    }
    if (!shouldResume) return;
    try {
        const playPromise = document.querySelector('video.html5-main-video, video')?.play?.();
        playPromise?.catch?.(() => {});
    } catch (e) {
    }
}

function isFilterTubeFilteringEnabled(settings) {
    return Boolean(settings && typeof settings === 'object' && settings.enabled !== false);
}

function releaseDisabledDirectAccessState() {
    window.__filtertubeCurrentVideoAdmission = null;
    if (typeof cancelBlockedAutoplaySkip === 'function') cancelBlockedAutoplaySkip();
    const videoId = getCurrentWatchVideoId();
    releaseDirectAccessGuard(videoId, true);
    getDirectAccessState().latestSettings = { enabled: false };
    clearCurrentVideoAdmissionPresentation();
    try {
        document.documentElement?.removeAttribute?.('data-filtertube-direct-channel-redirect');
        document.querySelectorAll('[data-filtertube-current-watch-blocked="true"]').forEach(element => {
            try {
                element.removeAttribute('data-filtertube-current-watch-blocked');
                element.removeAttribute('data-filtertube-hidden-by-channel');
                toggleVisibility(element, false, '', true);
            } catch (e) {
            }
        });
        const watchState = window.__filtertubeCurrentWatchBlockState;
        if (watchState) {
            watchState.lastVideoId = '';
            watchState.lastAttemptTs = 0;
            watchState.retryVideoId = '';
            watchState.retryCount = 0;
        }
    } catch (e) {
    }
}

function scheduleDirectAccessRecheck(delayMs = 250) {
    const state = getDirectAccessState();
    if (state.recheckTimer) return;
    state.recheckTimer = setTimeout(() => {
        state.recheckTimer = 0;
        try {
            // Admission waits on one route-bound Player response. Rechecking it
            // must not rescan the Watch rail or every card against a 15k+ list.
            if (state.latestSettings && typeof enforceCurrentWatchOwnerBlock === 'function') {
                enforceCurrentWatchOwnerBlock(state.latestSettings);
            }
        } catch (e) {
        }
    }, Math.max(0, Number(delayMs) || 0));
}

function showDirectAccessPendingState(state, isShortRoute, message) {
    const elapsed = Date.now() - Number(state?.pendingStartedAt || 0);
    if (elapsed < FILTERTUBE_DIRECT_ACCESS_OVERLAY_DELAY_MS) {
        clearDirectAccessOverlay();
        if (isShortRoute) clearCurrentShortAdmissionOverlay();
        scheduleDirectAccessRecheck(FILTERTUBE_DIRECT_ACCESS_OVERLAY_DELAY_MS - elapsed);
        return;
    }
    if (isShortRoute) {
        pauseCurrentShortPlayer();
        setCurrentShortAdmissionOverlay('pending', message);
    } else {
        setDirectAccessOverlay('pending', message);
    }
}

function showCurrentVideoAdmissionPendingState(state, isShortRoute) {
    const unavailable = Date.now() - Number(state?.pendingStartedAt || 0) > FILTERTUBE_DIRECT_ACCESS_PENDING_TTL_MS;
    const message = unavailable
        ? 'Unable to verify required metadata\nPlayback remains paused'
        : 'Checking FilterTube rules…';
    if (unavailable) {
        if (isShortRoute) {
            pauseCurrentShortPlayer();
            setCurrentShortAdmissionOverlay('pending', message);
        } else {
            setDirectAccessOverlay('pending', message);
        }
        return;
    }
    showDirectAccessPendingState(state, isShortRoute, message);
}

/** A study round on the Kids site with a Kids learning pack (study_engine KIDS_SPACE.LEARNING). */
function isKidsLearningRound(settings) {
    const study = settings && typeof settings === 'object' ? settings.study : null;
    return !!study && study.applied === true && study.kidsSpace === 'learning';
}

function getDirectAccessRuleRequirements(settings) {
    const hasList = value => Array.isArray(value) && value.length > 0;
    const contentFilters = settings?.contentFilters && typeof settings.contentFilters === 'object'
        ? settings.contentFilters
        : {};
    const keywordRules = [
        ...(Array.isArray(settings?.filterKeywords) ? settings.filterKeywords : []),
        ...(Array.isArray(settings?.whitelistKeywords) ? settings.whitelistKeywords : [])
    ];
    const needsKeywordDates = hasDateGatedKeywords(keywordRules);
    const needsRuleText = hasList(settings?.filterKeywords) || hasList(settings?.whitelistKeywords);
    return {
        hasExplicitVideoRules: hasList(settings?.blockedVideoIds) || hasList(settings?.allowedVideoIds),
        needsIdentity: hasList(settings?.filterChannels) || hasList(settings?.whitelistChannels),
        needsRuleText,
        needsUppercaseText: contentFilters.uppercase?.enabled === true,
        needsText: needsRuleText || contentFilters.uppercase?.enabled === true,
        needsDuration: contentFilters.duration?.enabled === true,
        needsUploadDate: contentFilters.uploadDate?.enabled === true,
        needsKeywordDates,
        needsDates: contentFilters.uploadDate?.enabled === true || needsKeywordDates,
        needsCategory: Boolean(getActiveCategoryPolicy(settings)),
        needsLanguage: Boolean(getActiveLanguagePolicy(settings))
    };
}

function scheduleCurrentVideoAdmissionMetadata(videoId, requirements, listMode) {
    const needs = {
        needDuration: requirements.needsDuration,
        needDates: requirements.needsDates,
        needCategory: requirements.needsCategory,
        needLanguage: requirements.needsLanguage,
        needIdentity: requirements.needsIdentity || listMode === 'whitelist',
        needText: requirements.needsText,
        priority: 'high'
    };
    if (typeof scheduleCurrentVideoAdmissionMetaFetch === 'function') {
        return scheduleCurrentVideoAdmissionMetaFetch(videoId, needs);
    }
    if (typeof scheduleVideoMetaFetch === 'function') {
        return scheduleVideoMetaFetch(videoId, needs);
    }
    return false;
}

function getCurrentWatchViewCountDecision(settings, metadata = {}) {
    const rule = settings?.contentFilters?.views;
    const isLive = metadata.isLive === true || metadata.isLiveContent === true || metadata.isUpcoming === true;
    if (window.FilterTubeViewCount?.shouldBlock?.(metadata.viewCount, rule, { isLive, kind: 'total' })) {
        return { blocked: true, kind: 'views', viewCount: metadata.viewCount };
    }
    return { blocked: false, kind: 'none' };
}

function shouldHideElementByViewCount(element, settings, metadata = {}) {
    const helper = window.FilterTubeViewCount;
    const rule = settings?.contentFilters?.views;
    if (settings?.enabled === false || rule?.enabled !== true || !helper?.parse || !helper?.shouldBlock || !element) return false;
    try {
        const tag = String(element.tagName || '').toLowerCase();
        if (/(?:^|-)(?:channel|playlist|radio|post|backstage)(?:-|$)/.test(tag)) return false;
        const owner = getFilterTubeVisualCardOwner(element);
        const belongsToOwner = node => {
            const nearest = node?.closest?.(VIDEO_CARD_SELECTORS);
            return nearest && getFilterTubeVisualCardOwner(nearest) === owner;
        };
        const liveNodes = element.querySelectorAll(
            '[overlay-style="LIVE"], [overlay-style="UPCOMING"], .badge-style-type-live-now, .yt-badge-shape--live'
        );
        if (metadata.isLive === true || metadata.isLiveContent === true || metadata.isUpcoming === true
            || Array.from(liveNodes).some(belongsToOwner)) return false;

        // Exact video-keyed Player totals take precedence over rounded DOM text.
        const exact = helper.parse(metadata.viewCount, { kind: 'total' });
        if (exact) return helper.shouldBlock(exact, rule);

        const dedicated = element.querySelectorAll('.view-count, .view-count-text, #view-count, yt-view-count-renderer, ytd-video-view-count-renderer');
        for (const node of dedicated) {
            if (!belongsToOwner(node)) continue;
            const evidence = helper.parse(node.textContent, { kind: 'total' });
            if (evidence) return helper.shouldBlock(evidence, rule);
        }
        // Generic metadata can also contain age, subscribers or duration. Only
        // an explicit localized views label is evidence; never parse card text.
        const labels = element.querySelectorAll(
            '#metadata-line .inline-metadata-item, ' +
            '.ytContentMetadataViewModelMetadataRow .yt-core-attributed-string, ' +
            '.yt-content-metadata-view-model__metadata-row .yt-core-attributed-string, ' +
            '.YtmVideoMetaBlockMetadata > span, .compact-media-item-stats'
        );
        for (const node of labels) {
            if (!belongsToOwner(node)) continue;
            const evidence = helper.parse(node.textContent, { kind: 'total', requireLabel: true });
            if (evidence) return helper.shouldBlock(evidence, rule);
        }
    } catch (e) {
    }
    return false;
}

function getCurrentWatchContentFilterDecision(settings, metadata = {}) {
    const viewCountDecision = getCurrentWatchViewCountDecision(settings, metadata);
    if (viewCountDecision.blocked) return viewCountDecision;
    const filters = settings?.contentFilters && typeof settings.contentFilters === 'object' ? settings.contentFilters : {};
    if (filters.duration?.enabled === true) {
        const seconds = Number(metadata.lengthSeconds);
        if (!Number.isFinite(seconds) || seconds <= 0) return { pending: true, kind: 'duration' };
        const minutes = seconds / 60;
        const rule = filters.duration;
        const condition = rule.condition || 'between';
        let min = Number(rule.minMinutes ?? rule.minutes ?? rule.valueMinutes ?? rule.minutesMin ?? rule.value ?? 0);
        let max = Number(rule.maxMinutes ?? rule.minutesMax ?? rule.valueMinutesMax ?? 0);
        if (!Number.isFinite(min)) min = 0;
        if (!Number.isFinite(max)) max = 0;
        if ((min <= 0 || max <= 0) && typeof rule.value === 'string') {
            const match = rule.value.trim().match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
            if (match) {
                if (min <= 0) min = Number(match[1]);
                if (max <= 0) max = Number(match[2]);
            }
        }
        if (max > 0 && min > max) [min, max] = [max, min];
        const mode = rule.mode === 'allow' || rule.mode === 'block' ? rule.mode : 'block';
        let blocked = false;
        if (condition === 'longer') {
            const matches = minutes > min;
            blocked = mode === 'allow' ? !matches : matches;
        } else if (condition === 'shorter') {
            const matches = minutes < min;
            blocked = mode === 'allow' ? !matches : matches;
        } else if (max > 0) {
            const inside = minutes >= min && minutes <= max;
            blocked = rule.mode === 'block' ? inside : !inside;
        }
        if (blocked) return { blocked: true, kind: 'duration', durationSeconds: seconds };
    }
    if (filters.uploadDate?.enabled === true) {
        const rawDate = metadata.publishDate || metadata.uploadDate || '';
        const publishedAt = rawDate ? new Date(rawDate).getTime() : NaN;
        if (!Number.isFinite(publishedAt)) return { pending: true, kind: 'upload-date' };
        const rule = filters.uploadDate;
        const parseDate = value => {
            const parsed = typeof value === 'string' && value ? new Date(value).getTime() : NaN;
            return Number.isFinite(parsed) ? parsed : null;
        };
        const condition = rule.condition || 'newer';
        let blocked = false;
        if (condition === 'newer') {
            const cutoff = parseDate(rule.fromDate);
            blocked = cutoff !== null && publishedAt < cutoff;
        } else if (condition === 'older') {
            const cutoff = parseDate(rule.toDate);
            blocked = cutoff !== null && publishedAt < cutoff;
        } else if (condition === 'between') {
            let from = parseDate(rule.fromDate);
            let to = parseDate(rule.toDate);
            if (from !== null && to !== null) {
                if (from > to) [from, to] = [to, from];
                blocked = publishedAt < from || publishedAt > to;
            }
        }
        if (blocked) return { blocked: true, kind: 'upload-date', publishDate: rawDate };
    }
    if (filters.uppercase?.enabled === true) {
        if (metadata.textVerified !== true) return { pending: true, kind: 'uppercase' };
        const title = String(metadata.title || '');
        const rule = filters.uppercase;
        const mode = rule.mode || 'single_word';
        const minLength = Number(rule.minWordLength) || 2;
        const lettersOnly = title.replace(/[^a-zA-Z]/g, '');
        const allCaps = lettersOnly.length > 3 && lettersOnly === lettersOnly.toUpperCase();
        const hasUppercaseWord = title.replace(/[^\w\s]/g, ' ').split(/\s+/).some(word => {
            const letters = word.replace(/[^a-zA-Z]/g, '');
            return letters.length >= minLength && letters.length === word.length && letters === letters.toUpperCase();
        });
        if ((mode === 'all_caps' && allCaps) || (mode === 'single_word' && hasUppercaseWord) || (mode === 'both' && (allCaps || hasUppercaseWord))) {
            return { blocked: true, kind: 'uppercase' };
        }
    }
    const categoryPolicy = getActiveCategoryPolicy(settings);
    if (categoryPolicy) {
        const category = String(metadata.category || '').trim();
        const decision = getCategoryPolicyDecision(settings, category);
        if (decision === 'unknown') return { pending: true, kind: 'category' };
        if (decision === 'blocked') return { blocked: true, kind: 'category', category };
    }
    const languagePolicy = getActiveLanguagePolicy(settings);
    if (languagePolicy) {
        const languageCode = String(metadata.languageCode || '').trim();
        const decision = getLanguagePolicyDecision(settings, languageCode);
        if (decision === 'unknown') return { pending: true, kind: 'language' };
        if (decision === 'blocked') return { blocked: true, kind: 'language', languageCode };
    }
    return { blocked: false, kind: 'none' };
}

function getCurrentWatchDescriptionText() {
    try {
        const description = document.querySelector(
            'ytd-watch-metadata #description-inline-expander, ' +
            'ytd-watch-metadata ytd-text-inline-expander#description, ' +
            'ytd-watch-metadata #description, ' +
            'ytm-watch ytm-expandable-video-description-body-renderer, ' +
            'ytm-watch ytm-structured-description-content-renderer, ' +
            'ytm-watch #description'
        );
        return description?.textContent?.trim() || '';
    } catch (e) {
        return '';
    }
}

function getCurrentWatchAdmissionDecision(settings, context = {}) {
    const videoId = typeof context.videoId === 'string' ? context.videoId : '';
    const ownerMeta = context.ownerMeta && typeof context.ownerMeta === 'object' ? context.ownerMeta : {};
    const searchText = typeof context.searchText === 'string' ? context.searchText : '';
    const textFields = Array.isArray(context.textFields) ? context.textFields : [];
    const publishTimestamp = Number.isFinite(context.publishTimestamp) ? context.publishTimestamp : null;
    const ownerName = ownerMeta.name || ownerMeta.handle || ownerMeta.id || '';
    const listMode = settings?.listMode === 'whitelist' ? 'whitelist' : 'blocklist';

    const keywordMatch = (keywords, includeOwner = false) => {
        if (!Array.isArray(keywords) || keywords.length === 0) return null;
        const compiled = getCompiledKeywordRegexes(keywords);
        for (let index = 0; index < compiled.length; index += 1) {
            const regex = compiled[index];
            if (!regex || !keywordDateFilterAllows(regex, publishTimestamp)) continue;
            // Title-only (study) rows: the feed card and the Watch gate decide on the same text.
            const titleOnly = regex.__filtertubeTitleOnly === true;
            const ruleText = titleOnly
                ? (textFields.find(field => field && field.label === 'title')?.text || '')
                : searchText;
            if (matchesKeyword(regex, ruleText)) {
                const source = textFields.find(field => (
                    field && typeof field.text === 'string' && field.text && matchesKeyword(regex, field.text)
                ));
                return describeCurrentWatchKeywordMatch(regex, source?.label || 'video metadata');
            }
            if (includeOwner && !titleOnly && ownerName && matchesKeyword(regex, ownerName)) {
                return describeCurrentWatchKeywordMatch(regex, 'channel identity');
            }
        }
        return null;
    };

    const channelMatch = channels => {
        if (!Array.isArray(channels) || channels.length === 0) return false;
        const index = getCompiledChannelFilterIndex(settings, channels);
        return Boolean(index && channelMetaMatchesIndex(ownerMeta, index, settings?.channelMap || {}));
    };

    const explicitlyBlocked = Boolean(
        videoId && Array.isArray(settings?.blockedVideoIds) && settings.blockedVideoIds.includes(videoId)
    );
    const explicitlyAllowed = Boolean(
        videoId && Array.isArray(settings?.allowedVideoIds) && settings.allowedVideoIds.includes(videoId)
    );
    const blockedChannel = channelMatch(settings?.filterChannels);
    const allowedChannel = channelMatch(settings?.whitelistChannels);
    const blockedKeyword = keywordMatch(settings?.filterKeywords);
    const allowedKeyword = keywordMatch(settings?.whitelistKeywords);

    const blockSpecificity = explicitlyBlocked ? 3 : (blockedChannel ? 2 : (blockedKeyword ? 1 : 0));
    const allowSpecificity = explicitlyAllowed ? 3 : (allowedChannel ? 2 : (allowedKeyword ? 1 : 0));
    if (blockSpecificity > 0 || allowSpecificity > 0) {
        // Layered rules: the block list always subtracts from what the allow list admits.
        const allowWins = settings?.listLayered === true
            ? blockSpecificity === 0 && allowSpecificity > 0
            : allowSpecificity >= blockSpecificity && allowSpecificity > 0;
        if (allowWins) {
            return { blocked: false, kind: 'allowed-rule' };
        }
        if (explicitlyBlocked) return { blocked: true, kind: 'video', videoId };
        if (blockedChannel) return { blocked: true, kind: 'channel', ownerName };
        return { blocked: true, kind: 'keyword', ...blockedKeyword };
    }

    if (listMode === 'whitelist') {
        return { blocked: true, kind: 'allow-only', videoId, ownerName };
    }

    // Preserve the DOM fallback's legacy blocklist behavior where a keyword can
    // match the rendered channel text even when no stable channel rule matches.
    const ownerKeyword = keywordMatch(settings?.filterKeywords, true);
    if (ownerKeyword) return { blocked: true, kind: 'keyword', ...ownerKeyword };
    return { blocked: false, kind: 'none' };
}

/**
 * A Watch-page keyword match as the user wrote the rule: { keyword, keywordMode, source }, where
 * source is title / description / tags / channel / metadata. The compiled pattern never leaves here.
 */
function describeCurrentWatchKeywordMatch(regex, sourceLabel) {
    const shared = globalThis.FilterTubeIdentity?.keywordMatchDecision;
    if (typeof shared === 'function') return shared(regex, sourceLabel);
    return { keyword: '', keywordMode: 'partial', source: 'metadata' };
}

// The Watch gate during Study (STUDY_ENFORCEMENT_SPEC P0.1): an off-list video never plays. The
// admission overlay (admission_overlay.js) turns these first lines into the study card.
const FILTERTUBE_STUDY_OFF_LIST = 'Not part of today\'s study';
const FILTERTUBE_STUDY_NOT_NOW = 'Not during study';

function getStudyAdmissionLine(settings) {
    const study = settings && typeof settings === 'object' ? settings.study : null;
    if (!study || typeof study !== 'object') return '';
    // The extension compiler writes {applied, phase}; the Android payload (FilterPayloadCompiler) writes
    // {phase: "study" | "rest" | "limit" | "normal", rest}.
    const applied = study.applied === true || ['study', 'rest', 'limit'].includes(study.phase);
    if (!applied) return '';
    return study.phase === 'study' && study.rest !== true ? FILTERTUBE_STUDY_OFF_LIST : FILTERTUBE_STUDY_NOT_NOW;
}

/**
 * Ask a parent (Android AskParentBlockedTarget): what a child could ask about on this blocked video.
 * The ask comes from the typed block reason, never from translated text: a channel rule offers
 * "Always allow this channel", the allow list or anything else offers "Allow once"; Study offers none.
 */
function rememberAskParentTarget(decision, ownerMeta = {}, studyLine = '') {
    try {
        const videoId = typeof getCurrentWatchVideoId === 'function' ? getCurrentWatchVideoId() : '';
        if (!videoId || studyLine) {
            window.__filtertubeAskParentTarget = null;
            return;
        }
        const settings = typeof currentSettings !== 'undefined' ? currentSettings : null;
        const meta = settings?.videoMetaMap?.[videoId] || {};
        const pageTitle = String(document.title || '').replace(/\s*-\s*YouTube\s*$/i, '').trim();
        const title = String(meta.title || pageTitle || videoId).slice(0, 120);
        window.__filtertubeAskParentTarget = {
            kind: 'video',
            videoId,
            title,
            channelId: String(ownerMeta.id || '').trim() || null,
            channelName: String(ownerMeta.name || ownerMeta.handle || decision?.ownerName || '').trim(),
            blockedBy: decision?.kind === 'channel' ? 'channel' : (decision?.kind === 'allow-only' ? 'allow_list' : 'other')
        };
    } catch (e) {
    }
}

function formatCurrentWatchAdmissionMessage(decision, ownerMeta = {}) {
    const ownerName = ownerMeta.name || ownerMeta.handle || ownerMeta.id || decision?.ownerName || '';
    const trimForOverlay = value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    const studyLine = getStudyAdmissionLine(typeof currentSettings !== 'undefined' ? currentSettings : null);
    rememberAskParentTarget(decision, ownerMeta, studyLine);
    if (studyLine) return `${studyLine}${ownerName ? `\n${trimForOverlay(ownerName)}` : ''}`;
    if (decision?.kind === 'video') {
        return `Blocked video\nVideo ID: ${trimForOverlay(decision.videoId)}`;
    }
    if (decision?.kind === 'channel') {
        return `Blocked channel${ownerName ? `\n${trimForOverlay(ownerName)}` : ''}`;
    }
    if (decision?.kind === 'views') {
        return `Blocked by View Count Filter\nViews: ${trimForOverlay(decision.viewCount)}`;
    }
    if (decision?.kind === 'keyword') {
        const lines = globalThis.FilterTubeIdentity?.keywordMatchReasonLines;
        return `Blocked keyword\n${typeof lines === 'function' ? lines(decision) : 'Matched: a blocked word'}`;
    }
    if (decision?.kind === 'allow-only') {
        const identity = ownerName || decision.videoId || '';
        return `Not in Allow only selected${identity ? `\n${trimForOverlay(identity)}` : ''}`;
    }
    if (decision?.kind === 'duration') return `Blocked by Duration Filter\nDuration: ${Math.round(Number(decision.durationSeconds) || 0)} seconds`;
    if (decision?.kind === 'upload-date') return `Blocked by Upload Date Filter\nPublished: ${trimForOverlay(decision.publishDate)}`;
    if (decision?.kind === 'uppercase') return 'Blocked by Uppercase Title Filter';
    if (decision?.kind === 'category') return `Blocked by Category Filter\nCategory: ${trimForOverlay(decision.category || 'Unknown')}`;
    if (decision?.kind === 'language') return `Blocked by Language Filter\nLanguage: ${trimForOverlay(decision.languageCode || 'Unavailable')}`;
    return 'Blocked by an active FilterTube rule';
}

const FILTERTUBE_BLOCKED_CHANNEL_PAGE_ID = 'filtertube-blocked-channel-page';

/** The channel a child could ask for: its UC id, else its @handle (what a channel rule can hold). */
function blockedChannelAskId(pageMeta = {}) {
    const id = String(pageMeta?.id || '').trim();
    if (/^UC[\w-]{22}$/.test(id)) return id;
    const handle = String(pageMeta?.handle || '').trim();
    if (handle) return handle.startsWith('@') ? handle : `@${handle}`;
    return '';
}

function clearBlockedChannelPage() {
    try {
        const overlay = document.getElementById(FILTERTUBE_BLOCKED_CHANNEL_PAGE_ID);
        if (!overlay) return;
        window.FilterTubeAdmissionOverlay?.clear?.(overlay);
        overlay.remove();
        if (window.__filtertubeAskParentTarget?.kind === 'channel') window.__filtertubeAskParentTarget = null;
    } catch (e) {
    }
}

/**
 * A blocked channel page for a child: a full-page blocked card (the admission overlay's look) with
 * "Ask for this channel" when a parent can answer, and Back to Home. The channel's own videos pause.
 * Returns false when there is nothing to draw it with, so the caller leaves the page as before.
 */
function showBlockedChannelPage(path, pageMeta, channelName, blockedBy) {
    try {
        const renderer = window.FilterTubeAdmissionOverlay;
        const host = document.body || document.documentElement;
        const channelId = blockedChannelAskId(pageMeta);
        if (typeof renderer?.render !== 'function' || !host || !channelId) return false;
        const name = String(channelName || pageMeta?.name || channelId).replace(/\s+/g, ' ').trim().slice(0, 120);
        window.__filtertubeAskParentTarget = {
            kind: 'channel', videoId: null, channelId, title: name, channelName: name,
            blockedBy: blockedBy === 'allow_list' || blockedBy === 'study' ? 'allow_list' : 'channel'
        };
        let overlay = document.getElementById(FILTERTUBE_BLOCKED_CHANNEL_PAGE_ID);
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = FILTERTUBE_BLOCKED_CHANNEL_PAGE_ID;
            overlay.setAttribute('role', 'dialog');
            overlay.setAttribute('aria-modal', 'true');
            overlay.setAttribute('data-state', 'blocked');
            host.appendChild(overlay);
        }
        // During study the card is the study card (admission_overlay.js STUDY_LINES): not in the plan, back later.
        const message = `${blockedBy === 'study' ? "This channel isn't in your study plan" : (blockedBy === 'allow_list' ? 'Not in Allow only selected' : 'Blocked channel')}\n${name}`;
        const quiet = isQuietBlockingEnabled();
        if (overlay.__filtertubeChannelPath !== path || overlay.__filtertubeAdmissionMessage !== message ||
            overlay.__filtertubeAdmissionQuiet !== quiet) {
            overlay.__filtertubeChannelPath = path;
            overlay.__filtertubeAdmissionKind = 'channel';
            renderer.render(overlay, 'blocked', message, { quiet });
        }
        try { document.querySelectorAll('video').forEach(video => video.pause?.()); } catch (e) {}
        return true;
    } catch (e) {
        return false;
    }
}

function enforceCurrentChannelPageDirectAccess(settings) {
    try {
        if (!isFilterTubeFilteringEnabled(settings)) {
            clearBlockedChannelPage();
            releaseDisabledDirectAccessState();
            return false;
        }
        const path = String(document.location?.pathname || '');
        if (!isCreatorChannelPagePath(path)) { clearBlockedChannelPage(); return false; }
        const routeMeta = buildChannelMetadata('', path) || {};
        const pageMeta = getCurrentPageChannelMeta() || routeMeta;
        const channelName = pageMeta?.name || pageMeta?.handle || pageMeta?.id || pageMeta?.customUrl || '';
        if (!channelName && !pageMeta?.handle && !pageMeta?.id && !pageMeta?.customUrl) return false;
        const channelMap = settings?.channelMap || {};
        const matchesChannelList = channels => {
            if (!Array.isArray(channels) || channels.length === 0) return false;
            const index = getCompiledChannelFilterIndex(settings, channels);
            return Boolean(index && channelMetaMatchesIndex(pageMeta, index, channelMap));
        };
        const blockMatch = matchesChannelList(settings?.filterChannels);
        const allowMatch = matchesChannelList(settings?.whitelistChannels);
        const shouldBlock = allowMatch
            ? false
            : (blockMatch || (
                settings?.listMode === 'whitelist' &&
                Array.isArray(settings?.whitelistChannels) &&
                settings.whitelistChannels.length > 0
            ));
        if (!shouldBlock) { clearBlockedChannelPage(); return false; }
        // A child may ask a parent for this channel (Android: the ask from a blocked channel): the page
        // stays behind a blocked card with "Ask for this channel" and Back instead of leaving at once.
        if (settings?.askParentChild === true && showBlockedChannelPage(path, pageMeta, channelName, blockMatch ? 'channel' : 'allow_list')) return true;
        // Allowed only and Study (the narrowed mode, narrowed_mode.js): a channel outside the list is held
        // with a card that says why, instead of a silent jump to Home (Android study_channel_off).
        const Narrowed = window.FilterTubeNarrowedMode;
        if (!blockMatch && Narrowed?.pagePlan?.(Narrowed.modeOf(settings), 'channel')?.holdChannel
            && showBlockedChannelPage(path, pageMeta, channelName, settings?.study?.phase === 'study' ? 'study' : 'allow_list')) return true;
        if (document.documentElement?.getAttribute('data-filtertube-direct-channel-redirect') === path) return true;
        document.documentElement?.setAttribute('data-filtertube-direct-channel-redirect', path);
        document.location.replace('/');
        return true;
    } catch (e) {
        return false;
    }
}

// Playlists and Mixes: a video blocked only once its Watch page loads (a description keyword or
// other late metadata) moves the queue on when the queue brought it here (Next, Previous,
// autoplay, media keys); a video the user opened directly keeps its blocked card. The decision
// model and the session-only verdict cache live in queue_blocked_skip.js.
let filterTubeQueueBlockedSkipController = null;
const FILTERTUBE_QUEUE_ROW_HIDE_MARKERS = [
    'data-filtertube-blocked-channel-id', 'data-filtertube-blocked-channel-handle', 'data-filtertube-blocked-channel-custom',
    'data-filtertube-hidden-by-channel', 'data-filtertube-hidden-by-keyword', 'data-filtertube-hidden-by-duration',
    'data-filtertube-hidden-by-upload-date', 'data-filtertube-hidden-by-category', 'data-filtertube-hidden-by-language',
    'data-filtertube-hidden-by-mix-radio', 'data-filtertube-hidden-by-hide-all-shorts', 'data-filtertube-current-watch-blocked'
];

function getQueueBlockedSkipController() {
    if (filterTubeQueueBlockedSkipController) return filterTubeQueueBlockedSkipController;
    const api = window.FilterTubeQueueBlockedSkip;
    if (!api || typeof api.createController !== 'function') return null;
    const onWatch = () => String(document.location?.pathname || '') === '/watch';
    const params = () => new URLSearchParams(document.location?.search || '');
    const panelRows = () => getPlaylistPanelRows(getPlaylistPanelContainer() || document);
    const rowLink = row => row?.querySelector?.('a[href*="watch?v="], a[href^="/watch?v="]') || null;
    filterTubeQueueBlockedSkipController = api.createController({
        document,
        window,
        now: () => Date.now(),
        setTimeout: (callback, delay) => setTimeout(callback, delay),
        clearTimeout: id => clearTimeout(id),
        currentVideoId: () => (onWatch() ? getCurrentWatchVideoId() : ''),
        currentList: () => (onWatch() ? (params().get('list') || '') : ''),
        currentIndex: () => {
            if (!onWatch()) return 0;
            const index = Number(params().get('index'));
            if (index > 0) return index;
            const selected = panelRows().find(row => isSelectedPlaylistPanelRow(row));
            return api.parseWatchHref(rowLink(selected)?.getAttribute?.('href')).index;
        },
        isEnabled: settings => isFilterTubeFilteringEnabled(settings),
        latestSettings: () => currentSettings,
        signature: settings => getCurrentVideoAdmissionRuleSignature(settings),
        rows: panelRows,
        rowVideoId: row => getPlaylistRowVideoId(row),
        rowLink,
        rowIsSelected: row => isSelectedPlaylistPanelRow(row),
        rowBlockedByPage: (row, settings) => {
            if (row.classList?.contains('filtertube-hidden') || row.hasAttribute?.('data-filtertube-hidden')) {
                return row.getAttribute?.('data-filtertube-whitelist-pending') !== 'true';
            }
            // The row's own title and channel (allow-only mode waits for the Watch page instead).
            if (settings?.listMode === 'whitelist') return false;
            const title = String(row.querySelector?.('#video-title, .ytmPlaylistPanelVideoRendererTitle, .ytmPlaylistPanelVideoRendererV2Title, h4')?.textContent || '').trim();
            const channel = getPlaylistRowChannelName(row);
            if (!title && !channel) return false;
            return Boolean(shouldHideContent(title, channel, settings, {
                videoId: getPlaylistRowVideoId(row),
                channelMeta: channel ? { name: channel } : {},
                contentTag: String(row.tagName || '').toLowerCase()
            }));
        },
        hideRow: (row, reason) => toggleVisibility(row, true, `Filtered video: ${String(reason || '').split('\n')[0]}`, true),
        restoreRow: row => {
            if (FILTERTUBE_QUEUE_ROW_HIDE_MARKERS.some(marker => row.hasAttribute?.(marker))) return;
            toggleVisibility(row, false, '', true);
        },
        skipOutsideLists: settings => isBlockedAutoplaySkipAllowed(settings),
        // The site's own autoplay switch (desktop player, then the mobile site's).
        autoplayOn: () => {
            const toggle = document.querySelector('.ytp-autonav-toggle-button, ytm-autonav-toggle-button-container [aria-pressed], .ytm-autonav-toggle-button-container [aria-pressed]');
            const value = toggle?.getAttribute?.('aria-checked') ?? toggle?.getAttribute?.('aria-pressed');
            return value === 'true';
        },
        isEnded: () => {
            const media = document.querySelector('video.html5-main-video');
            const player = document.querySelector('#movie_player, .html5-video-player');
            if (player?.classList?.contains('ad-showing')) return false;
            return Boolean(media?.ended || player?.classList?.contains('ended-mode'));
        },
        relatedCandidates: videoId => getBlockedAutoplayRelatedCandidates(videoId),
        isStillBlocked: videoId => {
            const admission = getDirectAccessState();
            return admission.decision === 'blocked' && admission.videoId === videoId;
        },
        media: () => document.querySelector('video.html5-main-video'),
        isQuiet: settings => isQuietBlockingEnabled(settings),
        text: (key, fallback) => window.FilterTubeAdmissionOverlay?.text?.(key, fallback) || fallback,
        loadLocale: () => window.FilterTubeAdmissionOverlay?.loadLocale?.(),
        refreshBlockedCard: () => {
            const overlay = document.getElementById('filtertube-direct-access-overlay');
            const message = overlay?.__filtertubeAdmissionSourceMessage;
            if (typeof message === 'string' && message) setDirectAccessOverlay('blocked', message);
        }
    });
    filterTubeQueueBlockedSkipController.install();
    return filterTubeQueueBlockedSkipController;
}

function getQueueBlockedSkipEndLine() {
    try {
        return filterTubeQueueBlockedSkipController?.endLineFor(getCurrentWatchVideoId()) || '';
    } catch (e) {
        return '';
    }
}

// Every blocked regular Watch video passes here after its pause and card; the queue model decides
// whether autoplay / Next moves on (queue_blocked_skip.js).
function handleCurrentWatchBlocked(videoId, settings, message) {
    try {
        getQueueBlockedSkipController()?.onBlocked(videoId, settings, message);
    } catch (e) {
    }
}

// Outside a playlist or Mix, "Skip blocked autoplay videos" (#82, on by default for new installs)
// lets autoplay and Next move past a blocked video; Disable autoplay keeps the site from moving.
function isBlockedAutoplaySkipAllowed(settings) {
    return Boolean(
        isFilterTubeFilteringEnabled(settings) &&
        settings.skipBlockedAutoplay === true &&
        settings.disableAutoplay !== true
    );
}

const FILTERTUBE_AUTOPLAY_SKIP_CARD_SELECTOR = [
    'ytd-watch-next-secondary-results-renderer yt-lockup-view-model',
    'ytd-watch-next-secondary-results-renderer ytd-compact-video-renderer',
    'ytm-single-column-watch-next-results-renderer ytm-video-with-context-renderer'
].join(', ');

// The Up next / related cards in page order, as skip candidates. A card FilterTube hides (or is still
// checking in Allow only selected) is blocked; other playlists and Clips are not single videos.
function getBlockedAutoplayRelatedCandidates(currentVideoId) {
    const candidates = [];
    const seen = new Set();
    try {
        for (const card of document.querySelectorAll(FILTERTUBE_AUTOPLAY_SKIP_CARD_SELECTOR)) {
            const link = card.querySelector('a[href*="/watch?v="]');
            const href = String(link?.getAttribute?.('href') || '');
            if (!href || href.includes('/shorts/')) continue;
            const match = href.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
            const videoId = match ? match[1] : '';
            if (!videoId || videoId === currentVideoId || seen.has(videoId)) continue;
            // Related cards now open as that video's own radio (list=RD<id>&start_radio=1); that
            // still plays this video first. A link into another playlist is not a single video.
            const list = (href.match(/[?&]list=([^&#]+)/) || [])[1] || '';
            if (list && list !== `RD${videoId}`) continue;
            seen.add(videoId);
            const hidden = Boolean(card.closest?.('.filtertube-hidden, [data-filtertube-hidden], [data-filtertube-whitelist-pending="true"]'));
            candidates.push({ videoId, link, precheckBlocked: hidden });
        }
    } catch (e) {
    }
    return candidates;
}

function enforceCurrentWatchOwnerBlock(settings) {
    try {
        // A coalesced DOM pass may finish after a settings update. Current-video
        // admission must always use the latest global settings, especially when
        // the update turned FilterTube off while the older pass was yielded.
        if (currentSettings && typeof currentSettings === 'object' && currentSettings !== settings) {
            settings = currentSettings;
        }
        if (!isFilterTubeFilteringEnabled(settings)) {
            releaseDisabledDirectAccessState();
            return;
        }
        const directAccessState = getDirectAccessState();
        directAccessState.latestSettings = settings;
        // Navigation signals (Next, Previous, end of video) are recorded from the first pass on.
        if (typeof getQueueBlockedSkipController === 'function') getQueueBlockedSkipController();
        if (directAccessState.routeTransitionPending) {
            clearCurrentVideoAdmissionPresentation();
            try {
                document.querySelector('video.html5-main-video, video')?.pause?.();
            } catch (e) {
            }
            return;
        }
        const path = String(document.location?.pathname || '');
        const isShortRoute = /^\/shorts\/[a-zA-Z0-9_-]{11}(?:\/|$)/.test(path);
        const isEmbedRoute = /^\/embed\/[a-zA-Z0-9_-]{11}(?:\/|$)/.test(path);
        if (!path.startsWith('/watch') && !isShortRoute && !isEmbedRoute) {
            releaseDirectAccessGuard('', false);
            clearCurrentShortAdmissionOverlay();
            return;
        }
        // The Kids site keeps its own watch flow, except during a Kids learning round: then a direct
        // watch link is checked like any other (only the round's packs play), not only by the data filter.
        if (String(document.location?.hostname || '').includes('youtubekids.com') && !isKidsLearningRound(settings)) {
            enforceKidsCurrentWatch(settings);
            return;
        }
        const listMode = (settings && settings.listMode === 'whitelist') ? 'whitelist' : 'blocklist';

        const routeVideoId = getCurrentWatchVideoId();
        if (!routeVideoId) return;
        // A parent's "Allow once" plays the asked video before any rule or content filter (Android
        // AskParentPasses); a study break or limit never compiles a pass.
        if (Array.isArray(settings?.askParentPassVideoIds) && settings.askParentPassVideoIds.includes(routeVideoId)) {
            rememberCurrentVideoAdmission(routeVideoId, settings);
            releaseDirectAccessGuard(routeVideoId, true);
            if (isShortRoute) clearCurrentShortAdmissionOverlay();
            return;
        }
        // Playlists and Mixes: rows this tab already saw blocked under the same rules stay hidden in
        // the panel, and such a video is blocked (and passed over) before it starts.
        const queueSkip = !isShortRoute && !isEmbedRoute && typeof getQueueBlockedSkipController === 'function'
            ? getQueueBlockedSkipController()
            : null;
        if (queueSkip) {
            queueSkip.applyPanelVerdicts(settings);
            const cachedVerdict = queueSkip.cachedVerdict(routeVideoId, settings);
            if (cachedVerdict) {
                const cachedMessage = cachedVerdict.reason || 'Blocked video';
                pauseCurrentWatchForDirectAccess(routeVideoId, 'blocked');
                setDirectAccessOverlay('blocked', cachedMessage);
                handleCurrentWatchBlocked(routeVideoId, settings, cachedMessage);
                return;
            }
        }
        // Views are optional evidence: a known low total can block immediately,
        // but missing totals never request metadata or create a pending state.
        const viewCountDecision = getCurrentWatchViewCountDecision(settings, settings?.videoMetaMap?.[routeVideoId] || {});
        if (viewCountDecision.blocked) {
            pauseCurrentWatchForDirectAccess(routeVideoId, 'blocked');
            const message = formatCurrentWatchAdmissionMessage(viewCountDecision);
            if (isShortRoute) {
                pauseCurrentShortPlayer();
                setCurrentShortAdmissionOverlay('blocked', message);
            } else {
                setDirectAccessOverlay('blocked', message);
                if (!isEmbedRoute && typeof handleCurrentWatchBlocked === 'function') handleCurrentWatchBlocked(routeVideoId, settings, message);
            }
            return;
        }
        const requirements = getDirectAccessRuleRequirements(settings);
        if (!requirements.hasExplicitVideoRules && !requirements.needsIdentity && !requirements.needsText &&
            !requirements.needsDuration && !requirements.needsDates && !requirements.needsCategory &&
            !requirements.needsLanguage && listMode !== 'whitelist') {
            releaseDirectAccessGuard(routeVideoId, true);
            return;
        }
        installDirectAccessPlayGuard();

        // On /shorts the reel player's own channel is read too (learned map, then the active overlay).
        const exactOwnerMeta = getCurrentWatchExactOwnerMeta(settings)
            || (isShortRoute ? getCurrentShortOwnerMeta(settings, routeVideoId) : null);
        let ownerMeta = requirements.needsIdentity
            ? exactOwnerMeta
            : (exactOwnerMeta || { videoId: routeVideoId, id: '', handle: '', customUrl: '', name: '' });
        const cachedVideoMeta = settings?.videoMetaMap?.[routeVideoId] || null;
        const currentVideoTextFields = [
            {
                label: 'title',
                text: cachedVideoMeta?.textVerified === true && typeof cachedVideoMeta?.title === 'string'
                    ? cachedVideoMeta.title
                    : ''
            },
            {
                label: 'player description',
                text: cachedVideoMeta?.textVerified === true && typeof cachedVideoMeta?.shortDescription === 'string'
                    ? cachedVideoMeta.shortDescription
                    : ''
            },
            {
                label: 'YouTube metadata keywords',
                text: cachedVideoMeta?.textVerified === true && Array.isArray(cachedVideoMeta?.keywords)
                    ? cachedVideoMeta.keywords.join(' ')
                    : ''
            }
        ];
        const currentVideoSearchText = currentVideoTextFields.map(field => field.text).filter(Boolean).join(' ');
        const hasPlayerText = cachedVideoMeta?.textVerified === true;
        const hasPlayerDuration = Number(cachedVideoMeta?.lengthSeconds) > 0;
        const hasPlayerDates = Boolean(cachedVideoMeta?.publishDate || cachedVideoMeta?.uploadDate);
        const hasPlayerCategory = Boolean(String(cachedVideoMeta?.category || '').trim());
        const hasPlayerLanguage = Boolean(String(cachedVideoMeta?.languageCode || '').trim());
        const publishTimestamp = hasPlayerDates
            ? new Date(cachedVideoMeta.publishDate || cachedVideoMeta.uploadDate).getTime()
            : null;
        const explicitlyBlocked = Array.isArray(settings?.blockedVideoIds) && settings.blockedVideoIds.includes(routeVideoId);

        if (!explicitlyBlocked && !requirements.needsIdentity && !requirements.needsText &&
            !requirements.needsDuration && !requirements.needsDates && !requirements.needsCategory &&
            !requirements.needsLanguage && listMode !== 'whitelist') {
            releaseDirectAccessGuard(routeVideoId, true);
            return;
        }

        if (
            !explicitlyBlocked &&
            listMode === 'whitelist' &&
            Array.isArray(settings?.allowedVideoIds) && settings.allowedVideoIds.length > 0 &&
            !requirements.needsIdentity &&
            !requirements.needsText
        ) {
            ownerMeta = ownerMeta || { videoId: routeVideoId, id: '', handle: '', customUrl: '', name: '' };
        }

        if (explicitlyBlocked) {
            ownerMeta = ownerMeta || { videoId: routeVideoId, id: '', handle: '', customUrl: '', name: '' };
        }

        const missingRuleMetadata = !explicitlyBlocked && (
            (requirements.needsIdentity && (!ownerMeta || !ownerMeta.videoId)) ||
            (requirements.needsRuleText && !hasPlayerText) ||
            (requirements.needsKeywordDates && !hasPlayerDates)
        );
        if (missingRuleMetadata) {
            scheduleCurrentVideoAdmissionMetadata(routeVideoId, requirements, listMode);
            if (keepAdmittedCurrentVideo(routeVideoId, settings, isShortRoute)) return;
            const state = pauseCurrentWatchForDirectAccess(routeVideoId, 'pending');
            if (!state.pendingStartedAt) state.pendingStartedAt = Date.now();
            showCurrentVideoAdmissionPendingState(state, isShortRoute);
            scheduleDirectAccessRecheck(Date.now() - state.pendingStartedAt > FILTERTUBE_DIRECT_ACCESS_PENDING_TTL_MS ? 1000 : 250);
            return;
        }

        if (!ownerMeta || !ownerMeta.videoId) {
            if (isShortRoute && routeVideoId) {
                scheduleCurrentShortIdentityResolution(settings, routeVideoId);
            }

            const earlyKeywordBlock = listMode !== 'whitelist' && currentVideoSearchText
                ? shouldHideContent(currentVideoSearchText, '', settings, {
                    videoId: routeVideoId,
                    channelMeta: {},
                    contentTag: 'watch-current-video'
                })
                : false;
            if (earlyKeywordBlock) {
                ownerMeta = { videoId: routeVideoId, id: '', handle: '', customUrl: '', name: '' };
            } else {
                scheduleCurrentVideoAdmissionMetadata(routeVideoId, requirements, listMode);
                if (keepAdmittedCurrentVideo(routeVideoId, settings, isShortRoute)) return;
                const state = pauseCurrentWatchForDirectAccess(routeVideoId, 'pending');
                if (!state.pendingStartedAt) state.pendingStartedAt = Date.now();
                showCurrentVideoAdmissionPendingState(state, isShortRoute);
                scheduleDirectAccessRecheck(Date.now() - state.pendingStartedAt > FILTERTUBE_DIRECT_ACCESS_PENDING_TTL_MS ? 1000 : 250);
                return;
            }
        }

        if (!explicitlyBlocked && requirements.needsText && !hasPlayerText) {
            const channelOnlyBlocked = shouldHideContent('', ownerMeta.name || ownerMeta.handle || ownerMeta.id || '', settings, {
                skipKeywords: true,
                videoId: routeVideoId,
                channelMeta: ownerMeta,
                contentTag: 'watch-current-video'
            });
            if (!channelOnlyBlocked) {
                scheduleCurrentVideoAdmissionMetadata(routeVideoId, requirements, listMode);
                if (keepAdmittedCurrentVideo(routeVideoId, settings, isShortRoute)) return;
                const state = pauseCurrentWatchForDirectAccess(routeVideoId, 'pending');
                if (!state.pendingStartedAt) state.pendingStartedAt = Date.now();
                showCurrentVideoAdmissionPendingState(state, isShortRoute);
                scheduleDirectAccessRecheck(Date.now() - state.pendingStartedAt > FILTERTUBE_DIRECT_ACCESS_PENDING_TTL_MS ? 1000 : 250);
                return;
            }
        }

        const ownerName = ownerMeta.name || ownerMeta.handle || ownerMeta.id || '';
        let admissionDecision = getCurrentWatchAdmissionDecision(settings, {
            videoId: ownerMeta.videoId,
            ownerMeta,
            searchText: currentVideoSearchText,
            textFields: currentVideoTextFields,
            publishTimestamp
        });
        if (!admissionDecision.blocked) {
            const missingContentMetadata = (
                (requirements.needsDuration && !hasPlayerDuration) ||
                (requirements.needsUploadDate && !hasPlayerDates) ||
                (requirements.needsUppercaseText && !hasPlayerText) ||
                (requirements.needsCategory && !hasPlayerCategory) ||
                (requirements.needsLanguage && !hasPlayerLanguage)
            );
            if (missingContentMetadata) {
                scheduleCurrentVideoAdmissionMetadata(routeVideoId, requirements, listMode);
                if (keepAdmittedCurrentVideo(routeVideoId, settings, isShortRoute)) return;
                const state = pauseCurrentWatchForDirectAccess(routeVideoId, 'pending');
                if (!state.pendingStartedAt) state.pendingStartedAt = Date.now();
                showCurrentVideoAdmissionPendingState(state, isShortRoute);
                scheduleDirectAccessRecheck(Date.now() - state.pendingStartedAt > FILTERTUBE_DIRECT_ACCESS_PENDING_TTL_MS ? 1000 : 250);
                return;
            }
            const contentDecision = getCurrentWatchContentFilterDecision(settings, cachedVideoMeta || {});
            if (contentDecision.pending) {
                if (keepAdmittedCurrentVideo(routeVideoId, settings, isShortRoute)) return;
                const state = pauseCurrentWatchForDirectAccess(routeVideoId, 'pending');
                if (!state.pendingStartedAt) state.pendingStartedAt = Date.now();
                scheduleCurrentVideoAdmissionMetadata(routeVideoId, requirements, listMode);
                showCurrentVideoAdmissionPendingState(state, isShortRoute);
                scheduleDirectAccessRecheck(Date.now() - state.pendingStartedAt > FILTERTUBE_DIRECT_ACCESS_PENDING_TTL_MS ? 1000 : 250);
                return;
            }
            if (contentDecision.blocked) {
                pauseCurrentWatchForDirectAccess(routeVideoId, 'blocked');
                if (isShortRoute) {
                    pauseCurrentShortPlayer();
                    setCurrentShortAdmissionOverlay('blocked', formatCurrentWatchAdmissionMessage(contentDecision, ownerMeta || {}));
                } else {
                    const contentMessage = formatCurrentWatchAdmissionMessage(contentDecision, ownerMeta || {});
                    setDirectAccessOverlay('blocked', contentMessage);
                    if (!isEmbedRoute && typeof handleCurrentWatchBlocked === 'function') handleCurrentWatchBlocked(routeVideoId, settings, contentMessage);
                }
                return;
            }
        }

        const shouldBlock = admissionDecision.blocked;
        if (!shouldBlock) {
            rememberCurrentVideoAdmission(ownerMeta.videoId, settings);
            if (queueSkip) queueSkip.onAllowed(ownerMeta.videoId);
            releaseDirectAccessGuard(ownerMeta.videoId, true);
            if (isShortRoute) clearCurrentShortAdmissionOverlay();
            try {
                ownerMeta.ownerRoot?.removeAttribute?.('data-filtertube-current-watch-blocked');
                const shell = document.querySelector('ytm-watch, ytd-watch-flexy');
                shell?.removeAttribute?.('data-filtertube-current-watch-blocked');
            } catch (e) {
            }
            return;
        }

        if (isShortRoute) {
            pauseCurrentWatchForDirectAccess(ownerMeta.videoId, 'blocked');
            pauseCurrentShortPlayer();
            setCurrentShortAdmissionOverlay(
                'blocked',
                formatCurrentWatchAdmissionMessage(admissionDecision, ownerMeta)
            );
            return;
        }

        pauseCurrentWatchForDirectAccess(ownerMeta.videoId, 'blocked');
        const admissionMessage = formatCurrentWatchAdmissionMessage(admissionDecision, ownerMeta);
        setDirectAccessOverlay('blocked', admissionMessage);

        try {
            ownerMeta.ownerRoot?.setAttribute?.('data-filtertube-current-watch-blocked', 'true');
            ownerMeta.ownerRoot?.setAttribute?.('data-filtertube-channel-id', ownerMeta.id || '');
        } catch (e) {
        }
        try {
            const video = document.querySelector('video.html5-main-video');
            if (video && typeof video.pause === 'function') {
                video.pause();
            }
        } catch (e) {
        }

        const state = window.__filtertubeCurrentWatchBlockState || (window.__filtertubeCurrentWatchBlockState = {
            lastVideoId: '',
            lastAttemptTs: 0
        });
        const now = Date.now();
        const hasPlaylistRowsNow = (() => {
            try {
                return getPlaylistPanelRows(getPlaylistPanelContainer() || document).length > 0;
            } catch (e) {
                return false;
            }
        })();
        if (state.lastVideoId === ownerMeta.videoId && now - (state.lastAttemptTs || 0) < 1200 && !hasPlaylistRowsNow) {
            return;
        }
        state.lastVideoId = ownerMeta.videoId;
        state.lastAttemptTs = now;

        try {
            ownerMeta.ownerRoot?.setAttribute?.('data-filtertube-current-watch-blocked', 'true');
            ownerMeta.ownerRoot?.setAttribute?.('data-filtertube-channel-id', ownerMeta.id || '');
        } catch (e) {
        }

        try {
            const selected = getPlaylistPanelRows(getPlaylistPanelContainer() || document)
                .find(row => isSelectedPlaylistPanelRow(row));
            if (selected) {
                // Admission pauses the current player; hiding its selected row
                // can make YouTube move the playlist to another video.
                selected.removeAttribute('data-filtertube-hidden-by-channel');
                selected.setAttribute('data-filtertube-current-watch-blocked', 'true');
                if (ownerMeta.id) selected.setAttribute('data-filtertube-channel-id', ownerMeta.id);
                toggleVisibility(selected, false, `Current watch blocked: ${ownerName}`, true);
            }
        } catch (e) {
        }

        try {
            const video = document.querySelector('video.html5-main-video');
            if (video && typeof video.pause === 'function') {
                video.pause();
            }
        } catch (e) {
        }

        if (isEmbedRoute) return;

        // A rejection owns this video's admission; it never clicks anything here.
        // handleCurrentWatchBlocked decides what happens next
        // (queue_blocked_skip.js): a video the user opened directly keeps this
        // card. One that autoplay or Next brought here moves once to the first
        // allowed video that way, at most 25 in a row:
        // - in a playlist or Mix (always on): the next allowed row (Previous
        //   goes back), never wrapping;
        // - elsewhere, with "Skip blocked autoplay videos" (#82): the first
        //   allowed Up next / related video.
        // Skips are generation-guarded and re-check the live enabled state and
        // video identity when they fire, so no delayed action survives
        // Disable (#77).
        const shell = document.querySelector('ytm-watch, ytd-watch-flexy');
        if (shell) {
            shell.setAttribute('data-filtertube-current-watch-blocked', 'true');
        }
        if (typeof handleCurrentWatchBlocked === 'function') handleCurrentWatchBlocked(ownerMeta.videoId, settings, admissionMessage);
        return;
    } catch (e) {
    }
}

const FILTERTUBE_CATEGORY_PENDING_TTL_MS = 8000;

function scheduleWatchCategoryPendingRecheck() {
    const state = window.__filtertubeWatchCategoryPendingRecheck || (window.__filtertubeWatchCategoryPendingRecheck = {
        timer: 0
    });
    if (state.timer) return;
    state.timer = setTimeout(() => {
        state.timer = 0;
        try {
            if (typeof applyDOMFallback === 'function') {
                applyDOMFallback(null, { preserveScroll: true, forceReprocess: true });
            }
        } catch (e) {
        }
    }, FILTERTUBE_CATEGORY_PENDING_TTL_MS + 120);
}

// ---- YouTube Kids: the playing video after a rules update (kids_current_watch_decision.js) ----
// Armed when the page loads, when the video changes and when a rules update arrives; checked on each
// pass while armed until the decision is definite. "Unknown" (metadata still loading) keeps playing
// and stays armed, so the video stops once its data shows it is blocked.
const filterTubeKidsCurrentWatch = { armed: true, videoId: '', blockedByUs: '' };

function filterTubeArmKidsCurrentWatchRecheck() {
    filterTubeKidsCurrentWatch.armed = true;
}

function enforceKidsCurrentWatch(settings) {
    try {
        const state = filterTubeKidsCurrentWatch;
        const videoId = getCurrentWatchVideoId();
        if (videoId !== state.videoId) {
            if (state.blockedByUs && state.blockedByUs !== videoId) {
                releaseDirectAccessGuard(state.blockedByUs, false);
                clearDirectAccessOverlay();
                state.blockedByUs = '';
            }
            state.videoId = videoId;
            state.armed = true;
        }
        if (!videoId || !state.armed) return;
        const decider = (typeof window !== 'undefined' && window.FilterTubeKidsCurrentWatchDecision) || null;
        if (!decider) return;
        const decision = decider.decide({
            videoId,
            settings,
            matches: (title, channelId) => shouldHideContent(title, '', settings, {
                videoId,
                channelMeta: channelId ? { id: channelId, handle: '', customUrl: '', name: '' } : {},
                contentTag: 'kids-watch-current'
            })
        });
        if (decision.state === 'unknown') return;
        state.armed = false;
        if (decision.state === 'blocked') {
            // The same blocked card as youtube.com; the play guard keeps it from starting again.
            pauseCurrentWatchForDirectAccess(videoId, 'blocked');
            setDirectAccessOverlay('blocked', 'Blocked by FilterTube');
            state.blockedByUs = videoId;
        } else if (state.blockedByUs === videoId) {
            releaseDirectAccessGuard(videoId, false);
            clearDirectAccessOverlay();
            state.blockedByUs = '';
        }
    } catch (e) {
    }
}

function getCurrentWatchVideoId() {
    try {
        const path = String(document.location?.pathname || '');
        const shortMatch = path.match(/^\/shorts\/([a-zA-Z0-9_-]{11})(?:\/|$)/);
        if (shortMatch) return shortMatch[1];
        const embedMatch = path.match(/^\/embed\/([a-zA-Z0-9_-]{11})(?:\/|$)/);
        if (embedMatch) return embedMatch[1];
        if (!path.startsWith('/watch')) return '';
        const videoId = new URLSearchParams(document.location?.search || '').get('v') || '';
        return /^[a-zA-Z0-9_-]{11}$/.test(videoId) ? videoId : '';
    } catch (e) {
        return '';
    }
}

// A settings delivery or Disable revokes a skip that has not fired yet when the live settings no
// longer allow it (queue_blocked_skip.js also re-checks them when a skip fires).
function cancelBlockedAutoplaySkip() {
    try {
        filterTubeQueueBlockedSkipController?.cancel();
    } catch (e) {
    }
}

function getCurrentWatchCategoryOverlayHost() {
    try {
        return document.querySelector(
            'ytd-watch-flexy #player-container-outer, ' +
            'ytd-watch-flexy #player, ' +
            'ytm-watch #player-container-outer, ' +
            'ytm-watch #player'
        );
    } catch (e) {
        return null;
    }
}

function setCurrentWatchCategoryOverlay(state, message) {
    const host = getCurrentWatchCategoryOverlayHost();
    if (!host) return false;

    let overlay = document.getElementById('filtertube-current-watch-category-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'filtertube-current-watch-category-overlay';
        overlay.setAttribute('role', 'status');
        overlay.setAttribute('aria-live', 'polite');
    }
    if (overlay.parentElement !== host) {
        host.appendChild(overlay);
    }
    host.setAttribute('data-filtertube-current-category-overlay-host', 'true');
    const normalizedState = state === 'blocked'
        ? 'blocked'
        : (state === 'unavailable' ? 'unavailable' : 'pending');
    overlay.setAttribute('data-state', normalizedState);
    const overlayMessage = message || (state === 'blocked' ? 'Blocked by Category Filter' : 'Checking category…');
    const quiet = isQuietBlockingEnabled();
    if (window.FilterTubeAdmissionOverlay) {
        overlay.setAttribute('data-filtertube-admission-contained', 'true');
        try {
            window.FilterTubeAdmissionOverlay.render(overlay, normalizedState, overlayMessage, { quiet });
        } finally {
            Object.assign(overlay.style, { position: 'absolute', width: '100%', height: '100%' });
        }
    } else overlay.textContent = quiet ? '' : overlayMessage;
    return true;
}

function clearCurrentWatchCategoryOverlay() {
    try {
        const overlay = document.getElementById('filtertube-current-watch-category-overlay');
        window.FilterTubeAdmissionOverlay?.clear(overlay);
        const host = overlay?.parentElement || document.querySelector('[data-filtertube-current-category-overlay-host="true"]');
        overlay?.remove();
        host?.removeAttribute?.('data-filtertube-current-category-overlay-host');
    } catch (e) {
    }
}

function pauseCurrentWatchForCategory(videoId) {
    try { if (typeof window !== 'undefined') window.FilterTubeContentPlayback?.invalidate?.('category_admission_changed'); } catch (_) {}
    const state = window.__filtertubeCurrentWatchCategoryState || (window.__filtertubeCurrentWatchCategoryState = {
        videoId: '',
        pendingStartedAt: 0,
        pausedByGuard: false,
        wasPlaying: false
    });
    const video = document.querySelector('video.html5-main-video');
    if (state.videoId !== videoId) {
        state.videoId = videoId;
        state.pendingStartedAt = 0;
        state.pausedByGuard = false;
        state.wasPlaying = false;
    }
    if (!state.pausedByGuard) {
        state.wasPlaying = Boolean(video && !video.paused && !video.ended);
    }
    state.pausedByGuard = true;
    try {
        video?.pause?.();
    } catch (e) {
    }
    return state;
}

function releaseCurrentWatchCategoryGuard(videoId, resumePlayback = true) {
    const state = window.__filtertubeCurrentWatchCategoryState;
    clearCurrentWatchCategoryOverlay();
    if (!state) return;
    const playbackNeedsRefresh = state.pausedByGuard === true;

    const shouldResume = Boolean(
        resumePlayback &&
        state.videoId === videoId &&
        state.pausedByGuard &&
        state.wasPlaying &&
        !document.querySelector('[data-filtertube-current-watch-blocked="true"]')
    );
    state.videoId = videoId || '';
    state.pendingStartedAt = 0;
    state.pausedByGuard = false;
    state.wasPlaying = false;
    if (playbackNeedsRefresh) {
        try { queueMicrotask(() => window.FilterTubeContentPlayback?.refresh?.()); } catch (_) {}
    }
    if (!shouldResume) return;

    try {
        const playPromise = document.querySelector('video.html5-main-video')?.play?.();
        playPromise?.catch?.(() => {});
    } catch (e) {
    }
}

function enforceCurrentWatchCategoryPolicy(settings) {
    try {
        const videoId = getCurrentWatchVideoId();
        const policy = getActiveCategoryPolicy(settings);
        const languagePolicy = getActiveLanguagePolicy(settings);
        if (!videoId || (!policy && !languagePolicy) || String(document.location?.hostname || '').includes('youtubekids.com')) {
            releaseCurrentWatchCategoryGuard(videoId, true);
            return;
        }

        const directAccessState = window.__filtertubeDirectAccessState;
        if (
            directAccessState?.videoId === videoId &&
            (directAccessState.decision === 'pending' || directAccessState.decision === 'blocked')
        ) {
            return;
        }

        const state = window.__filtertubeCurrentWatchCategoryState || (window.__filtertubeCurrentWatchCategoryState = {
            videoId: '',
            pendingStartedAt: 0,
            pausedByGuard: false,
            wasPlaying: false
        });
        if (state.videoId && state.videoId !== videoId) {
            releaseCurrentWatchCategoryGuard(state.videoId, false);
        }
        state.videoId = videoId;

        const category = String(settings?.videoMetaMap?.[videoId]?.category || '').trim();
        const decision = getCategoryPolicyDecision(settings, category);
        const languageCode = String(settings?.videoMetaMap?.[videoId]?.languageCode || '').trim();
        const languageDecision = getLanguagePolicyDecision(settings, languageCode);
        if ((decision === 'allowed' || decision === 'inactive') && (languageDecision === 'allowed' || languageDecision === 'inactive')) {
            releaseCurrentWatchCategoryGuard(videoId, true);
            return;
        }

        if (decision === 'blocked') {
            pauseCurrentWatchForCategory(videoId);
            const allowedCopy = policy.mode === 'allow' && policy.labels.length > 0
                ? `\nAllowed: ${policy.labels.join(', ')}`
                : '';
            setCurrentWatchCategoryOverlay(
                'blocked',
                `Blocked by Category Filter\nCategory: ${category || 'Unknown'}${allowedCopy}`
            );
            return;
        }

        if (languageDecision === 'blocked') {
            pauseCurrentWatchForCategory(videoId);
            const allowedCopy = languagePolicy.mode === 'allow' && languagePolicy.labels.length > 0
                ? `\nAllowed language codes: ${languagePolicy.labels.join(', ')}`
                : '';
            setCurrentWatchCategoryOverlay(
                'blocked',
                `Blocked by Language Filter\nLanguage: ${languageCode || 'Unavailable'}${allowedCopy}`
            );
            return;
        }

        if (typeof scheduleVideoMetaFetch === 'function') {
            scheduleVideoMetaFetch(videoId, {
                needDuration: false,
                needDates: false,
                needCategory: decision === 'unknown',
                needLanguage: languageDecision === 'unknown',
                priority: 'high'
            });
        }

        // Category allow-only retains its strict admission gate. Language
        // lookups do not pause playback while evidence is missing: many valid
        // videos have no caption/audio-language metadata at all. If language
        // later resolves to a disallowed value, the normal blocked branch runs.
        const requiresKnownMetadata = decision === 'unknown' && policy?.mode === 'allow';
        if (!requiresKnownMetadata) {
            releaseCurrentWatchCategoryGuard(videoId, false);
            return;
        }
        // #77: an already admitted video is not paused again merely because a
        // newer snapshot arrived before its category was re-supplied.
        if (isCurrentVideoAdmittedUnderSettings(videoId, settings)) {
            releaseCurrentWatchCategoryGuard(videoId, true);
            return;
        }

        const now = Date.now();
        if (!state.pendingStartedAt) state.pendingStartedAt = now;
        if (now - state.pendingStartedAt > FILTERTUBE_CATEGORY_PENDING_TTL_MS) {
            pauseCurrentWatchForCategory(videoId);
            const unavailableParts = [];
            if (decision === 'unknown' && policy?.mode === 'allow') unavailableParts.push(`categories: ${policy.labels.join(', ')}`);
            setCurrentWatchCategoryOverlay(
                'unavailable',
                `Video metadata unavailable\nAllowed ${unavailableParts.join(' · ')}`
            );
            return;
        }

        pauseCurrentWatchForCategory(videoId);
        setCurrentWatchCategoryOverlay('pending', 'Checking official YouTube metadata…');
        scheduleWatchCategoryPendingRecheck();
    } catch (e) {
    }
}

const FILTERTUBE_WATCH_RAIL_CATEGORY_SELECTOR = [
    '#secondary ytd-compact-video-renderer',
    '#secondary yt-lockup-view-model',
    '#secondary ytd-compact-radio-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-compact-video-renderer',
    'ytd-watch-next-secondary-results-renderer yt-lockup-view-model',
    'ytd-watch-next-secondary-results-renderer ytd-compact-radio-renderer'
].join(',');

function getWatchRailCategoryStateTargets(card) {
    const targets = new Set();
    if (!card) return targets;
    targets.add(card);
    try {
        for (const selector of ['ytd-compact-video-renderer', 'ytd-compact-radio-renderer', 'yt-lockup-view-model']) {
            const owner = card.closest?.(selector);
            if (owner) targets.add(owner);
        }
        card.querySelectorAll?.('ytd-compact-video-renderer, ytd-compact-radio-renderer, yt-lockup-view-model').forEach(node => {
            targets.add(node);
        });
    } catch (e) {
    }
    return targets;
}

function getWatchRailCategoryCardOwner(candidate) {
    if (!candidate) return null;
    try {
        return candidate.closest?.('ytd-compact-video-renderer, ytd-compact-radio-renderer')
            || candidate.closest?.('yt-lockup-view-model')
            || candidate;
    } catch (e) {
        return candidate;
    }
}

function clearWatchRailCategoryState(root = document) {
    try {
        root.querySelectorAll?.('[data-filtertube-watch-category-state]').forEach(card => {
            card.removeAttribute('data-filtertube-watch-category-state');
            card.removeAttribute('data-filtertube-watch-category-message');
            card.removeAttribute('data-filtertube-watch-category-ts');
            card.removeAttribute('data-filtertube-pending-category');
            card.removeAttribute('data-filtertube-pending-category-ts');
        });
    } catch (e) {
    }
}

function setWatchRailCategoryState(card, state, message) {
    if (!card) return;
    getWatchRailCategoryStateTargets(card).forEach(target => {
        target.setAttribute('data-filtertube-watch-category-state', state);
        target.removeAttribute('data-filtertube-pending-category');
        target.removeAttribute('data-filtertube-pending-category-ts');
        if (state === 'pending') {
            target.setAttribute('data-filtertube-watch-category-message', message || 'Checking category…');
            if (!target.hasAttribute('data-filtertube-watch-category-ts')) {
                target.setAttribute('data-filtertube-watch-category-ts', String(Date.now()));
            }
        } else {
            target.removeAttribute('data-filtertube-watch-category-message');
            target.removeAttribute('data-filtertube-watch-category-ts');
        }
    });
}

function clearWatchRailCategoryCard(card) {
    if (!card) return;
    getWatchRailCategoryStateTargets(card).forEach(target => {
        target.removeAttribute('data-filtertube-watch-category-state');
        target.removeAttribute('data-filtertube-watch-category-message');
        target.removeAttribute('data-filtertube-watch-category-ts');
        target.removeAttribute('data-filtertube-pending-category');
        target.removeAttribute('data-filtertube-pending-category-ts');
    });
}

function isWatchRailCardInCategoryViewport(card) {
    try {
        const rect = card.getBoundingClientRect();
        const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 800;
        return rect.bottom > 0 && rect.top < viewportHeight + 160;
    } catch (e) {
        return false;
    }
}

function enforceWatchRailCategoryPolicy(settings) {
    try {
        const path = String(document.location?.pathname || '');
        const policy = getActiveCategoryPolicy(settings);
        const languagePolicy = getActiveLanguagePolicy(settings);
        if (!path.startsWith('/watch') || (!policy && !languagePolicy)) {
            clearWatchRailCategoryState();
            return;
        }

        const seen = new Set();
        const cards = Array.from(document.querySelectorAll(FILTERTUBE_WATCH_RAIL_CATEGORY_SELECTOR));
        for (const candidate of cards) {
            const card = getWatchRailCategoryCardOwner(candidate);
            if (!card || seen.has(card)) continue;
            seen.add(card);
            if (card.closest?.('ytd-playlist-panel-renderer, ytd-playlist-panel-video-renderer')) {
                clearWatchRailCategoryCard(card);
                continue;
            }

            const videoId = ensureVideoIdForCard(card);
            if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId || '')) {
                clearWatchRailCategoryCard(card);
                continue;
            }

            const category = String(settings?.videoMetaMap?.[videoId]?.category || '').trim();
            const decision = getCategoryPolicyDecision(settings, category);
            const languageCode = String(settings?.videoMetaMap?.[videoId]?.languageCode || '').trim();
            const languageDecision = getLanguagePolicyDecision(settings, languageCode);
            if (decision === 'blocked' || languageDecision === 'blocked') {
                setWatchRailCategoryState(card, 'blocked', '');
                continue;
            }
            if ((decision === 'allowed' || decision === 'inactive') && (languageDecision === 'allowed' || languageDecision === 'inactive')) {
                setWatchRailCategoryState(card, 'allowed', '');
                continue;
            }

            if (!isWatchRailCardInCategoryViewport(card)) {
                clearWatchRailCategoryCard(card);
                continue;
            }

            const scheduled = typeof scheduleVideoMetaFetch === 'function'
                ? scheduleVideoMetaFetch(videoId, {
                    needDuration: false,
                    needDates: false,
                    needCategory: decision === 'unknown',
                    needLanguage: languageDecision === 'unknown',
                    priority: 'high'
                })
                : false;

            const requiresKnownMetadata = decision === 'unknown' && policy?.mode === 'allow';
            if (requiresKnownMetadata) {
                const previousTs = Number(card.getAttribute('data-filtertube-watch-category-ts') || 0);
                if (!scheduled && previousTs && Date.now() - previousTs > FILTERTUBE_CATEGORY_PENDING_TTL_MS) {
                    setWatchRailCategoryState(card, 'unavailable', '');
                } else {
                    setWatchRailCategoryState(card, 'pending', 'Checking video metadata…');
                    scheduleWatchCategoryPendingRecheck();
                }
            } else if (
                (decision === 'allowed' || decision === 'inactive') &&
                languageDecision === 'unknown'
            ) {
                // Experimental language filtering is fail-open while the
                // Player lookup is unresolved. Stamp the card as admitted so
                // a simultaneous strict Category veil cannot hide it.
                setWatchRailCategoryState(card, 'allowed', '');
            } else {
                clearWatchRailCategoryCard(card);
            }
        }
    } catch (e) {
    }
}

function markedChannelIsStillBlocked(settings, blockedChannelId, blockedChannelHandle, blockedChannelCustom) {
    if (!settings || typeof settings !== 'object') return false;
    if (!Array.isArray(settings.filterChannels) || settings.filterChannels.length === 0) return false;

    const index = getCompiledChannelFilterIndex(settings);
    if (!index) return false;

    const channelMap = settings.channelMap || {};
    const lookupChannelMap = getChannelMapLookup(channelMap);

    const id = normalizeUcIdForComparison(blockedChannelId || '');
    if (id && index.ids.has(id)) return true;

    const handle = normalizeHandleForComparison(blockedChannelHandle || '');
    if (handle && index.handles.has(handle)) return true;

    const customUrl = normalizeCustomUrlForComparison(blockedChannelCustom || '');
    if (customUrl && index.customUrls.has(customUrl)) return true;

    if (handle) {
        const mappedId = normalizeUcIdForComparison(lookupChannelMap(handle));
        if (mappedId && index.ids.has(mappedId)) return true;
    }
    if (customUrl) {
        const mappedId = normalizeUcIdForComparison(lookupChannelMap(customUrl));
        if (mappedId && index.ids.has(mappedId)) return true;
    }

    return false;
}

function channelMatchesFilter(meta, filterChannel, channelMap = {}) {
    const sharedChannelMatchesFilter = window.FilterTubeIdentity?.channelMatchesFilter;
    if (typeof sharedChannelMatchesFilter === 'function') {
        return sharedChannelMatchesFilter(meta, filterChannel, channelMap);
    }
    return false;
}

function markElementAsBlocked(element, channelInfo, state = 'pending') {
    if (!element || !channelInfo) return;

    if (channelInfo.id) {
        element.setAttribute('data-filtertube-blocked-channel-id', channelInfo.id);
    }
    if (channelInfo.handle) {
        element.setAttribute('data-filtertube-blocked-channel-handle', channelInfo.handle);
    }
    if (channelInfo.customUrl) {
        element.setAttribute('data-filtertube-blocked-channel-custom', channelInfo.customUrl);
    }
    if (channelInfo.name) {
        element.setAttribute('data-filtertube-blocked-channel-name', channelInfo.name);
    }
    element.setAttribute('data-filtertube-blocked-state', state);
    element.setAttribute('data-filtertube-blocked-ts', Date.now().toString());
}

function clearBlockedElementAttributes(element) {
    if (!element) return;
    element.removeAttribute('data-filtertube-blocked-channel-id');
    element.removeAttribute('data-filtertube-blocked-channel-handle');
    element.removeAttribute('data-filtertube-blocked-channel-custom');
    element.removeAttribute('data-filtertube-blocked-channel-name');
    element.removeAttribute('data-filtertube-blocked-state');
    element.removeAttribute('data-filtertube-blocked-ts');
}

function isExplicitlyHiddenByFilterTube(element) {
    if (!element) return false;
    const isHidden = element.classList.contains('filtertube-hidden') || element.hasAttribute('data-filtertube-hidden');
    if (!isHidden) return false;

    const hasExplicitMarker = Boolean(
        element.getAttribute('data-filtertube-blocked-channel-id')
        || element.getAttribute('data-filtertube-blocked-channel-handle')
        || element.getAttribute('data-filtertube-blocked-channel-custom')
        || element.getAttribute('data-filtertube-hidden-by-channel')
        || element.getAttribute('data-filtertube-hidden-by-keyword')
        || element.getAttribute('data-filtertube-hidden-by-duration')
        || element.getAttribute('data-filtertube-hidden-by-upload-date')
        || element.getAttribute('data-filtertube-hidden-by-category')
        || element.getAttribute('data-filtertube-hidden-by-language')
        || element.getAttribute('data-filtertube-hidden-by-hide-all-shorts')
        || element.getAttribute('data-filtertube-hidden-by-watch-verdict')
    );
    if (hasExplicitMarker) return true;

    const liveVideoId = extractVideoIdFromCard(element) || '';
    const stampedVideoId = element.getAttribute('data-filtertube-video-id') || '';
    const processedVideoId = element.getAttribute('data-filtertube-last-processed-id') || '';
    const candidateProcessedId = processedVideoId || stampedVideoId;

    if (liveVideoId && candidateProcessedId && liveVideoId !== candidateProcessedId) {
        // Stale recycled row: clear hidden state immediately so autoplay/nav does not skip past it.
        clearBlockedElementAttributes(element);
        element.classList.remove('filtertube-hidden');
        element.removeAttribute('data-filtertube-hidden');
        element.removeAttribute('data-filtertube-hidden-by-channel');
        element.removeAttribute('data-filtertube-hidden-by-keyword');
        element.removeAttribute('data-filtertube-hidden-by-duration');
        element.removeAttribute('data-filtertube-hidden-by-upload-date');
        element.removeAttribute('data-filtertube-hidden-by-category');
        element.removeAttribute('data-filtertube-hidden-by-language');
        element.removeAttribute('data-filtertube-pending-language');
        element.removeAttribute('data-filtertube-pending-language-ts');
        element.removeAttribute('data-filtertube-category-unavailable');
        element.removeAttribute('data-filtertube-category-unavailable-message');
        element.removeAttribute('data-filtertube-hidden-by-hide-all-shorts');
        try {
            element.style.removeProperty('display');
        } catch (e) {
        }
        return false;
    }

    return Boolean(
        candidateProcessedId &&
        (!liveVideoId || liveVideoId === candidateProcessedId) &&
        element.getAttribute('data-filtertube-processed') === 'true'
    );
}

function scheduleFilterTubeContinuationNudge(reason) {
    try {
        const path = String(document.location?.pathname || '');
        if (path !== '/results' && !path.startsWith('/watch')) return;

        const scrollingElement = document.scrollingElement || document.documentElement || document.body;
        if (!scrollingElement) return;

        const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 800;
        const currentTop = Number(scrollingElement.scrollTop) || Number(window.pageYOffset) || 0;
        const scrollHeight = Number(scrollingElement.scrollHeight) || 0;
        if (scrollHeight <= viewportHeight) return;

        const distanceFromBottom = scrollHeight - (currentTop + viewportHeight);
        if (distanceFromBottom > Math.max(900, viewportHeight * 1.25)) return;

        const scrollState = window.__filtertubeScrollState || {};
        const now = Date.now();
        const recentlyScrolled = now - (scrollState.lastScrollTs || 0) < 450;

        const state = window.__filtertubeContinuationNudgeState || (window.__filtertubeContinuationNudgeState = {
            lastNudgeTs: 0,
            timer: 0,
            lastReason: ''
        });
        if (now - (state.lastNudgeTs || 0) < 1600) return;
        if (state.timer) return;

        state.timer = setTimeout(() => {
            state.timer = 0;
            try {
                const activeScrollState = window.__filtertubeScrollState || {};
                const nudgeNow = Date.now();
                if (nudgeNow - (activeScrollState.lastScrollTs || 0) < 450) return;

                const activeScrollingElement = document.scrollingElement || document.documentElement || document.body;
                if (!activeScrollingElement) return;
                const activeViewportHeight = window.innerHeight || document.documentElement?.clientHeight || 800;
                const activeTop = Number(activeScrollingElement.scrollTop) || Number(window.pageYOffset) || 0;
                const activeHeight = Number(activeScrollingElement.scrollHeight) || 0;
                if (activeHeight <= activeViewportHeight) return;

                const activeDistance = activeHeight - (activeTop + activeViewportHeight);
                if (activeDistance > Math.max(900, activeViewportHeight * 1.25)) return;

                const nextTop = Math.min(
                    Math.max(activeHeight - activeViewportHeight - 1, activeTop),
                    activeTop + Math.max(320, Math.floor(activeViewportHeight * 0.6))
                );
                if (nextTop > activeTop + 2) {
                    try {
                        window.scrollTo({ top: nextTop, behavior: 'auto' });
                    } catch (e) {
                        window.scrollTo(0, nextTop);
                    }
                }
                try {
                    window.dispatchEvent(new Event('scroll'));
                    window.dispatchEvent(new Event('resize'));
                } catch (e) {
                }
                state.lastNudgeTs = nudgeNow;
                state.lastReason = reason || '';
            } catch (e) {
            }
        }, recentlyScrolled ? 650 : 180);
    } catch (e) {
    }
}

function hasExplicitHideReasonMarker(element) {
    if (!element) return false;
    return Boolean(
        element.getAttribute('data-filtertube-blocked-channel-id')
        || element.getAttribute('data-filtertube-blocked-channel-handle')
        || element.getAttribute('data-filtertube-blocked-channel-custom')
        || element.getAttribute('data-filtertube-hidden-by-channel')
        || element.getAttribute('data-filtertube-hidden-by-keyword')
        || element.getAttribute('data-filtertube-hidden-by-duration')
        || element.getAttribute('data-filtertube-hidden-by-upload-date')
        || element.getAttribute('data-filtertube-hidden-by-category')
        || element.getAttribute('data-filtertube-hidden-by-language')
        || element.getAttribute('data-filtertube-hidden-by-hide-all-shorts')
        || element.getAttribute('data-filtertube-search-filter-hidden')
    );
}

function ensureContentControlStyles(settings) {
    if (!settings || typeof settings !== 'object') return;
    if (!document.head) return;
    const routePath = document.location?.pathname || '';
    try {
        document.documentElement.setAttribute('data-filtertube-route-home', routePath === '/' ? 'true' : 'false');
        document.documentElement.setAttribute('data-filtertube-route-watch', routePath === '/watch' ? 'true' : 'false');
        document.documentElement.setAttribute('data-filtertube-route-search', routePath === '/results' ? 'true' : 'false');
    } catch (e) {
    }

    const supportsHasSelector = (() => {
        try {
            return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('selector(:has(*))');
        } catch (e) {
            return false;
        }
    })();

    const styleId = 'filtertube-content-controls-style';
    let style = document.getElementById(styleId);
    if (!style) {
        style = document.createElement('style');
        style.id = styleId;
        document.head.appendChild(style);
    }

    const rules = [];

    rules.push(`
        ytm-button-renderer a[href^="intent://"],
        ytm-button-renderer a[href*="youtube://"],
        ytm-button-renderer a[href*="open_app"],
        ytm-button-renderer a[href*="play.google.com/store/apps/details"],
        a[href^="intent://"] {
            display: none !important;
        }
    `);

    rules.push(`
        html[data-filtertube-route-search="true"] [data-filtertube-hidden-search-inline="true"] {
            display: none !important;
        }
    `);

    if (settings.hideHomeFeed) {
        rules.push(`
            html[data-filtertube-route-home="true"] ytm-browse ytm-rich-grid-renderer,
            html[data-filtertube-route-home="true"] ytm-browse ytm-rich-section-renderer,
            html[data-filtertube-route-home="true"] ytm-browse ytm-item-section-renderer,
            html[data-filtertube-route-home="true"] ytm-browse ytm-section-list-renderer,
            ytd-browse[page-subtype="home"] .ytd-rich-grid-renderer,
            ytd-browse[page-subtype="home"] ytd-rich-grid-renderer {
                display: none !important;
            }
        `);
    }

    if (settings.hideSponsoredCards) {
        rules.push(`
            ytd-ad-slot-renderer,
            ytm-ad-slot-renderer,
            ytd-in-feed-ad-layout-renderer,
            ytd-promoted-sparkles-web-renderer,
            ytd-promoted-sparkles-text-search-renderer,
            ytd-promoted-video-renderer,
            ytd-video-masthead-ad-renderer,
            ytd-video-masthead-ad-v3-renderer,
            ytm-video-masthead-ad-v3-renderer,
            ytd-search-pyv-renderer,
            ytd-display-ad-renderer,
            ytd-companion-slot-renderer,
            ytd-action-companion-ad-renderer,
            ytm-companion-slot,
            ytm-companion-ad-renderer,
            ytm-visit-site-cta-renderer,
            .ytmCompanionSlotRendererHost,
            .YtmCompanionAdRendererHost,
            .ytmVisitSiteCtaRendererHost,
            ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"] {
                display: none !important;
            }
        `);
    }

    if (settings.hidePlayables) {
        rules.push(`
            ytd-rich-section-renderer:has(a[href^="/playables"]),
            ytd-rich-shelf-renderer:has(a[href^="/playables"]),
            ytd-shelf-renderer:has(a[href^="/playables"]),
            ytm-rich-section-renderer:has(a[href^="/playables"]),
            ytm-rich-shelf-renderer:has(a[href^="/playables"]),
            ytd-guide-entry-renderer:has(a[href^="/playables"]),
            ytd-mini-guide-entry-renderer:has(a[href^="/playables"]),
            ytm-pivot-bar-item-renderer:has(a[href^="/playables"]),
            mini-game-card-view-model,
            yt-playables-game-card-view-model {
                display: none !important;
            }
        `);
    }

    if (settings.hideWatchPlaylistPanel) {
        rules.push(`
            ytd-playlist-panel-renderer,
            ytm-playlist-panel-renderer,
            ytm-playlist-panel-renderer-v2 {
                display: none !important;
            }
        `);
    }

    if (settings.hidePlaylistCards) {
        rules.push(`
            ytd-playlist-renderer,
            ytd-grid-playlist-renderer,
            ytd-compact-playlist-renderer,
            /* New lockup-based playlist cards (Home/Search) */
            /* Avoid matching Mix/Radio lockups (they are also collection stacks) */
            yt-lockup-view-model.yt-lockup-view-model--collection-stack-2:has(yt-collection-thumbnail-view-model):not(:has(a[href*="start_radio=1"])),
            yt-lockup-view-model:has(yt-collections-stack):not(:has(a[href*="start_radio=1"])),
            /* Playlist shelves on channel/home using lockup stacks */
            ytd-horizontal-list-renderer:has(yt-lockup-view-model.yt-lockup-view-model--collection-stack-2):not(:has(a[href*="start_radio=1"])),
            ytd-shelf-renderer:has(yt-lockup-view-model.yt-lockup-view-model--collection-stack-2):not(:has(a[href*="start_radio=1"])) {
                display: none !important;
            }
        `);
    }

    if (settings.hideMixPlaylists) {
        rules.push(`
            ytd-radio-renderer,
            ytd-compact-radio-renderer,
            ytm-radio-renderer,
            ytm-compact-radio-renderer,
            ytm-rich-item-renderer:has(ytm-radio-renderer),
            ytm-rich-item-renderer:has(ytm-compact-radio-renderer),
            ytd-rich-item-renderer:has(a[href*="start_radio=1"]),
            yt-lockup-view-model:has(a[href*="start_radio=1"]),
            .ytp-videowall-still[data-is-mix="true"] {
                display: none !important;
            }
        `);
    }

    if (settings.hideMembersOnly) {
        rules.push(`
            /* Feed and shelf cards with Members-only badge or aria label */
            ytd-grid-video-renderer:has(.yt-badge-shape--membership),
            ytd-grid-video-renderer:has([aria-label*="Members only"]),
            ytd-grid-video-renderer:has([aria-label*="Member-only"]),
            ytd-rich-grid-media:has(.yt-badge-shape--membership),
            ytd-rich-grid-media:has([aria-label*="Members only"]),
            ytd-rich-grid-media:has([aria-label*="Member-only"]),
            yt-lockup-view-model:has(.yt-badge-shape--membership),
            yt-lockup-view-model:has([aria-label*="Members only"]),
            yt-lockup-view-model:has([aria-label*="Member-only"]),
            ytd-rich-item-renderer:has(.yt-badge-shape--membership),
            ytd-rich-item-renderer:has([aria-label*="Members only"]),
            ytd-rich-item-renderer:has([aria-label*="Member-only"]),
            ytd-video-renderer:has(.yt-badge-shape--membership),
            ytd-video-renderer:has([aria-label*="Members only"]),
            ytd-video-renderer:has([aria-label*="Member-only"]),
            ytd-compact-video-renderer:has(.yt-badge-shape--membership),
            ytd-compact-video-renderer:has([aria-label*="Members only"]),
            ytd-compact-video-renderer:has([aria-label*="Member-only"]),
            ytd-playlist-video-renderer:has(.yt-badge-shape--membership),
            ytd-playlist-video-renderer:has([aria-label*="Members only"]),
            ytd-playlist-video-renderer:has([aria-label*="Member-only"]),
            /* Metadata block fallback */
            ytd-video-meta-block:has([aria-label*="Members only"]),
            ytd-video-meta-block:has([aria-label*="Member-only"]),
            /* Only explicit members-only playlist evidence, not one child badge */
            ytd-shelf-renderer:has(a[href*="list=UUMO"]),
            ytd-playlist-video-renderer:has(a[href*="list=UUMO"]) {
                display: none !important;
            }
        `);
    }

    // If :has() isn't supported (common in some Firefox versions), the CSS rules above won't apply.
    // In that case we rely on a JS fallback in applyDOMFallback().
    if (!supportsHasSelector) {
        // Keep CSS empty for these features to avoid giving a false sense of support.
        // (Other non-:has rules still apply.)
    }

    if (settings.hideVideoSidebar) {
        rules.push(`
            #secondary.ytd-watch-flexy {
                display: none !important;
            }
        `);
    }

    if (settings.hideRecommended) {
        rules.push(`
            #related,
            #items.ytd-watch-next-secondary-results-renderer {
                display: none !important;
            }
        `);
    }

    if (settings.hideLiveChat) {
        rules.push(`
            ytd-live-chat-frame#chat,
            #chat-container {
                display: none !important;
            }
        `);
    }

    if (settings.hideAllComments === true) {
        rules.push(`
            #comments,
            ytd-comments,
            ytd-item-section-renderer[section-identifier="comment-item-section"],
            ytm-comment-section-renderer,
            ytm-comments-entry-point-header-renderer,
            ytm-comments-entry-point-renderer,
            ytm-comments-entry-point-teaser-renderer,
            ytm-comments-header-renderer,
            ytm-item-section-renderer[section-identifier*="comment"],
            html[data-filtertube-route-watch="true"] [data-filtertube-mobile-comments-card="true"] {
                display: none !important;
            }
        `);
    }

    const listMode = (settings && settings.listMode === 'whitelist') ? 'whitelist' : 'blocklist';
    const hideInfoMaster = (listMode !== 'whitelist') && !!settings.hideVideoInfo;

    if ((listMode !== 'whitelist') && (hideInfoMaster || settings.hideVideoButtonsBar)) {
        rules.push(`
            #actions.ytd-watch-metadata,
            #info > #menu-container {
                display: none !important;
            }
        `);
    }

    if (hideInfoMaster || settings.hideAskButton) {
        rules.push(`
            a[aria-label="Ask"],
            button[aria-label="Ask"] {
                display: none !important;
            }
        `);
    }

    if ((listMode !== 'whitelist') && (hideInfoMaster || settings.hideVideoChannelRow)) {
        rules.push(`
            #owner.ytd-watch-metadata,
            #top-row.ytd-video-secondary-info-renderer {
                display: none !important;
            }
        `);
    }

    if ((listMode !== 'whitelist') && (hideInfoMaster || settings.hideVideoDescription)) {
        rules.push(`
            #description.ytd-watch-metadata,
            ytd-expander.ytd-video-secondary-info-renderer {
                display: none !important;
            }
        `);
    }

    if (hideInfoMaster || settings.hideMerchTicketsOffers) {
        rules.push(`
            #ticket-shelf,
            ytd-merch-shelf-renderer,
            #offer-module,
            #clarify-box {
                display: none !important;
            }
        `);
    }

    if (settings.hideEndscreenVideowall) {
        rules.push(`
            #movie_player .ytp-endscreen-content,
            #movie_player .ytp-fullscreen-grid-stills-container {
                display: none !important;
            }
        `);
    }

    if (settings.hideEndscreenCards) {
        rules.push(`
            #movie_player .ytp-ce-element {
                display: none !important;
            }
        `);
    }

    if (settings.disableAutoplay) {
        rules.push(`
            button[data-tooltip-target-id="ytp-autonav-toggle-button"],
            .autonav-endscreen {
                display: none !important;
            }
        `);
    }

    if (settings.disableAnnotations) {
        rules.push(`
            .annotation,
            .iv-branding {
                display: none !important;
            }
        `);
    }

    if (settings.hideTopHeader) {
        rules.push(`
            #masthead-container {
                display: none !important;
            }
        `);
    }

    if (settings.hideNotificationBell) {
        rules.push(`
            ytd-notification-topbar-button-renderer,
            ytd-notification-topbar-button-shape-renderer {
                display: none !important;
            }
        `);
    }

    if (settings.hideExploreTrending) {
        rules.push(`
            .yt-simple-endpoint[href^="/feed/explore"],
            .yt-simple-endpoint[href^="/feed/trending"],
            ytd-browse[page-subtype="trending"] {
                display: none !important;
            }
        `);
    }

    if (settings.hideMoreFromYouTube) {
        rules.push(`
            #sections > ytd-guide-section-renderer:nth-last-child(2) {
                display: none !important;
            }
        `);
    }

    if (settings.hideSubscriptions) {
        rules.push(`
            .yt-simple-endpoint[href^="/feed/subscriptions"],
            ${supportsHasSelector ? '#sections > ytd-guide-section-renderer:has(ytd-guide-collapsible-section-entry-renderer):has(a[href^="/@"]):not(:has(a[href="/feed/history"])),' : ''}
            ytd-browse[page-subtype="subscriptions"] {
                display: none !important;
            }
        `);
    }

    if (settings.hideSearchShelves) {
        rules.push(`
            #primary > .ytd-two-column-search-results-renderer ytd-shelf-renderer,
            #primary > .ytd-two-column-search-results-renderer ytd-horizontal-card-list-renderer {
                display: none !important;
            }
        `);
    }

    style.textContent = rules.join('\n');
    hideYouTubeOpenAppButtons();
}

const INLINE_MOBILE_SEARCH_CONTROL_HOST_SELECTORS = [
    'ytm-searchbox',
    'ytm-search-box',
    'ytm-search-box-renderer',
    'ytm-searchbox-renderer',
    'ytm-searchbox-suggestions-container',
    'ytm-searchbox-dropdown',
    'ytm-searchbox-form',
    'ytm-searchbox-input',
    'ytm-search-suggestions-section-renderer',
    'form[role="search"]',
    '.searchbox-input-container',
    '.searchbox-dropdown'
];

const INLINE_MOBILE_SEARCH_CONTROL_SELECTORS = [
    ...INLINE_MOBILE_SEARCH_CONTROL_HOST_SELECTORS,
    'ytm-search-suggestion-renderer',
    '.searchbox-input'
];

const INLINE_MOBILE_SEARCH_RESULT_ROOT_SELECTOR = [
    'ytm-search',
    'ytm-browse',
    'ytm-section-list-renderer',
    'ytm-item-section-renderer',
    'ytm-search-results-renderer',
    'ytd-search',
    'ytd-section-list-renderer'
].join(',');

const INLINE_MOBILE_SEARCH_CONTROL_HOST_SELECTOR = INLINE_MOBILE_SEARCH_CONTROL_HOST_SELECTORS.join(',');

const MOBILE_SEARCH_HEADER_ROOT_SELECTOR = [
    'ytm-mobile-topbar-renderer',
    'ytm-searchbox-bar-renderer',
    'ytm-pivot-bar-renderer',
    'ytd-masthead',
    '#masthead-container',
    '[role="dialog"]',
    'tp-yt-paper-dialog'
].join(',');

function restoreInlineMobileSearchResultControls() {
    try {
        document.querySelectorAll('[data-filtertube-hidden-search-inline="true"]').forEach(element => {
            element.removeAttribute('data-filtertube-hidden-search-inline');
            element.style.removeProperty('display');
        });
    } catch (e) {
    }
}

function clearContentControlStyles() {
    try {
        const contentControlStyle = document.getElementById('filtertube-content-controls-style');
        if (contentControlStyle) {
            contentControlStyle.textContent = '';
        }
    } catch (e) {
    }
}

function isInlineMobileSearchResultControl(element) {
    if (!element) return false;
    if (element.closest?.(MOBILE_SEARCH_HEADER_ROOT_SELECTOR)) return false;
    return Boolean(element.closest?.(INLINE_MOBILE_SEARCH_RESULT_ROOT_SELECTOR));
}

function inlineMobileSearchResultControlHost(element) {
    if (!element) return null;
    const host = element.closest?.(INLINE_MOBILE_SEARCH_CONTROL_HOST_SELECTOR) || element;
    if (host.closest?.(MOBILE_SEARCH_HEADER_ROOT_SELECTOR)) return null;
    if (!host.closest?.(INLINE_MOBILE_SEARCH_RESULT_ROOT_SELECTOR)) return null;
    return host;
}

function hideInlineMobileSearchResultControls() {
    try {
        const path = document.location?.pathname || '';
        if (path !== '/results') {
            restoreInlineMobileSearchResultControls();
            return;
        }

        document.querySelectorAll(INLINE_MOBILE_SEARCH_CONTROL_SELECTORS.join(',')).forEach(element => {
            if (!isInlineMobileSearchResultControl(element)) return;
            const host = inlineMobileSearchResultControlHost(element);
            if (!host) return;
            host.setAttribute('data-filtertube-hidden-search-inline', 'true');
            host.style.setProperty('display', 'none', 'important');
        });
    } catch (e) {
    }
}

function syncRouteScopedContentControls(settings) {
    if (!settings || typeof settings !== 'object' || settings.enabled === false) {
        clearContentControlStyles();
        restoreInlineMobileSearchResultControls();
        return;
    }
    ensureStyles();
    ensureContentControlStyles(settings);
    hideInlineMobileSearchResultControls();
}

function hideYouTubeOpenAppButtons() {
    try {
        document.querySelectorAll('ytm-button-renderer a, a[href^="intent://"]').forEach(anchor => {
            const label = (anchor.getAttribute('aria-label') || anchor.textContent || '').toLowerCase();
            const href = (anchor.getAttribute('href') || '').toLowerCase();
            const isOpenAppAction =
                label.includes('open app') ||
                href.startsWith('intent://') ||
                href.includes('youtube://') ||
                href.includes('open_app') ||
                href.includes('play.google.com/store/apps/details');
            if (!isOpenAppAction) return;

            const button = anchor.closest('ytm-button-renderer');
            const target = button || anchor;
            target.style.setProperty('display', 'none', 'important');
            target.setAttribute('data-filtertube-hidden-open-app', 'true');
        });
    } catch (e) {
    }
}

function normalizeTextForMatching(value) {
    if (!value || typeof value !== 'string') return '';

    let normalized = value;
    try {
        normalized = value.normalize('NFKD');
    } catch (error) {
        // Some environments may not support String.prototype.normalize
        normalized = value;
    }

    // Strip combining marks and zero-width joiners/variation selectors that can interfere with matching
    normalized = normalized.replace(/[\u0300-\u036f]/g, '');
    normalized = normalized.replace(/[\u200D\uFE0E\uFE0F]/g, '');
    return normalized;
}

function extractPlainKeyword(keywordData) {
    if (!keywordData) return '';

    if (keywordData instanceof RegExp) {
        return keywordData.source.replace(/\\b/g, '').replace(/\\/g, '');
    }

    if (keywordData.pattern) {
        return keywordData.pattern.replace(/\\b/g, '').replace(/\\/g, '');
    }

    if (typeof keywordData === 'string') {
        return keywordData;
    }

    return '';
}

function sanitizeKeywordDateFilter(value) {
    const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const condition = raw.condition === 'before' || raw.condition === 'between'
        ? raw.condition
        : 'after';
    const fromDate = typeof raw.fromDate === 'string' ? raw.fromDate.trim() : '';
    const toDate = typeof raw.toDate === 'string' ? raw.toDate.trim() : '';
    const enabled = raw.enabled === true && (
        (condition === 'after' && !!fromDate) ||
        (condition === 'before' && !!toDate) ||
        (condition === 'between' && (!!fromDate || !!toDate))
    );
    return { enabled, condition, fromDate, toDate };
}

function parseKeywordDateBoundary(value, endOfDay = false) {
    if (!value || typeof value !== 'string') return null;
    const trimmed = value.trim();
    const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateOnly) {
        const year = Number(dateOnly[1]);
        const month = Number(dateOnly[2]) - 1;
        const day = Number(dateOnly[3]);
        const date = endOfDay
            ? new Date(year, month, day, 23, 59, 59, 999)
            : new Date(year, month, day, 0, 0, 0, 0);
        const ms = date.getTime();
        return Number.isFinite(ms) ? ms : null;
    }
    const ms = new Date(trimmed).getTime();
    return Number.isFinite(ms) ? ms : null;
}

function keywordDateFilterAllows(regex, publishTimestamp) {
    const dateFilter = regex?.__filtertubeDateFilter;
    if (!dateFilter?.enabled) return true;
    if (typeof publishTimestamp !== 'number' || !Number.isFinite(publishTimestamp)) return false;

    const fromMs = parseKeywordDateBoundary(dateFilter.fromDate, false);
    const toMs = parseKeywordDateBoundary(dateFilter.toDate, true);
    if (dateFilter.condition === 'before') {
        return toMs !== null && publishTimestamp <= toMs;
    }
    if (dateFilter.condition === 'between') {
        const lower = fromMs !== null ? fromMs : Number.NEGATIVE_INFINITY;
        const upper = toMs !== null ? toMs : Number.POSITIVE_INFINITY;
        return publishTimestamp >= lower && publishTimestamp <= upper;
    }
    return fromMs !== null && publishTimestamp >= fromMs;
}

function hasDateGatedKeywords(rawList) {
    return Array.isArray(rawList) && rawList.some(entry => {
        if (entry?.__filtertubeDateFilter?.enabled) return true;
        return sanitizeKeywordDateFilter(entry?.dateFilter).enabled;
    });
}

function resolveVideoMetaPublishTimestampForKeywords(videoId, settings) {
    if (!videoId || !settings?.videoMetaMap || typeof settings.videoMetaMap !== 'object') return null;
    const meta = settings.videoMetaMap[videoId];
    const candidates = [meta?.uploadDate, meta?.publishDate];
    for (const raw of candidates) {
        const ms = parseKeywordDateBoundary(raw, false);
        if (ms !== null) return ms;
    }
    return null;
}

function parseRelativeTimeToTimestampForKeywords(timeText) {
    if (!timeText || typeof timeText !== 'string') return null;
    const text = timeText.toLowerCase().trim();
    const now = Date.now();
    const msPerDay = 24 * 60 * 60 * 1000;
    const patterns = [
        { regex: /(\d+)\s*(?:year|years|anno|anni|año|años|jahr|jahre|an|ans)\b/, multiplier: 365 * msPerDay },
        { regex: /(\d+)\s*(?:month|months|mese|mesi|mes|meses|monat|monate|mois)\b/, multiplier: 30 * msPerDay },
        { regex: /(\d+)\s*(?:week|weeks|settimana|settimane|semana|semanas|woche|wochen|semaine|semaines)\b/, multiplier: 7 * msPerDay },
        { regex: /(\d+)\s*(?:day|days|giorno|giorni|día|días|tag|tage|jour|jours)\b/, multiplier: msPerDay },
        { regex: /(\d+)\s*(?:hour|hours|ora|ore|hora|horas|stunde|stunden|heure|heures)\b/, multiplier: 60 * 60 * 1000 },
        { regex: /(\d+)\s*(?:minute|minutes|minuto|minuti|minuto|minutos|min\.?|minute|minuten)\b/, multiplier: 60 * 1000 },
        { regex: /(\d+)\s*(?:second|seconds|secondo|secondi|segundo|segundos|sekunde|sekunden|seconde|secondes)\b/, multiplier: 1000 }
    ];
    for (const { regex, multiplier } of patterns) {
        const match = text.match(regex);
        if (match) {
            const count = parseInt(match[1], 10);
            if (!isNaN(count)) return now - (count * multiplier);
        }
    }
    if (
        text.includes('just now') ||
        text.includes('moments ago') ||
        text.includes('proprio ora') ||
        text.includes('ahora mismo') ||
        text.includes('gerade eben') ||
        text.includes("à l'instant")
    ) {
        return now - (60 * 1000);
    }
    if (text.includes('yesterday') || text.includes('ieri') || text.includes('ayer') || text.includes('gestern') || text.includes('hier')) {
        return now - msPerDay;
    }
    return null;
}

function resolveElementPublishTimestampForKeywords(element, settings) {
    if (!element || !settings || typeof settings !== 'object') return null;
    const tagName = String(element.tagName || '').toLowerCase();
    const isCommentElement = tagName.includes('comment') || Boolean(element.closest?.(
        'ytd-comment-thread-renderer, ' +
        'ytm-comment-thread-renderer, ' +
        'ytd-comment-renderer, ' +
        'ytm-comment-renderer, ' +
        'ytd-comment-view-model, ' +
        'ytm-comment-view-model'
    ));
    if (isCommentElement) {
        const currentVideoId = getCurrentWatchVideoId();
        const timestamp = resolveVideoMetaPublishTimestampForKeywords(currentVideoId, settings);
        if (timestamp !== null) return timestamp;
        if (currentVideoId && typeof scheduleVideoMetaFetch === 'function') {
            try {
                scheduleVideoMetaFetch(currentVideoId, { needDuration: false, needDates: true });
            } catch (e) {
            }
        }
        return null;
    }

    const videoId = ensureVideoIdForCard(element);
    const videoMetaTimestamp = resolveVideoMetaPublishTimestampForKeywords(videoId, settings);
    if (videoMetaTimestamp !== null) {
        return videoMetaTimestamp;
    }

    const possibleTextNodes = [
        element.querySelector('#metadata-line'),
        element.querySelector('.ytd-video-meta-block'),
        element.querySelector('.yt-lockup-metadata-view-model__metadata'),
        element.querySelector('.yt-content-metadata-view-model__metadata-row'),
        element.querySelector('#video-info')
    ].filter(Boolean);

    const rawCandidates = [];
    for (const node of possibleTextNodes) {
        try {
            const text = node?.textContent?.trim() || '';
            if (text) rawCandidates.push(text);
        } catch (e) {
        }
    }
    try {
        const aria = element.getAttribute('aria-label') || '';
        if (aria) rawCandidates.push(aria);
    } catch (e) {
    }

    for (const raw of rawCandidates) {
        const parts = String(raw || '')
            .split('•')
            .map(part => part.trim())
            .filter(Boolean);
        const relativeCandidate = parts.find(part => /ago|yesterday|just now|moments ago/i.test(part)) ||
            parts.find(part => /(year|month|week|day|hour|minute|second)/i.test(part)) ||
            '';
        const ms = parseRelativeTimeToTimestampForKeywords(relativeCandidate) ?? parseKeywordDateBoundary(relativeCandidate, false);
        if (ms !== null) return ms;
    }

    if (videoId && typeof scheduleVideoMetaFetch === 'function') {
        try {
            scheduleVideoMetaFetch(videoId, { needDuration: false, needDates: true });
        } catch (e) {
        }
    }

    return null;
}

function isAlphanumeric(char) {
    if (!char) return false;

    if (char.length !== 1) return false;

    const code = char.charCodeAt(0);
    if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
        return true;
    }

    // Basic heuristic for extended Unicode letters
    return char.toUpperCase() !== char.toLowerCase();
}

function matchesKeyword(regex, rawText) {
    if (!rawText) return false;
    // The page scan matches exactly as the data-level filter and the app do: the compiled
    // pattern against the text as written, with no accent folding ("cafe" does not hide "café").
    regex.lastIndex = 0;
    return regex.test(rawText);
}

// ============================================================================
// FALLBACK FILTERING LOGIC
// ============================================================================

function isFilterTubeCommentSurfaceElement(element) {
    if (!element || typeof element.closest !== 'function') return false;
    try {
        return Boolean(element.closest([
            '#comments',
            'ytd-comments',
            'ytd-item-section-renderer[section-identifier="comment-item-section"]',
            'ytd-comment-thread-renderer',
            'ytd-comment-renderer',
            'ytd-comment-view-model',
            '.ytwCommentViewModelHost',
            '.ytCommentViewModelHost',
            '.ytGhostCommentsHost',
            '.ytwPinnedCommentBadgeRendererHost',
            'yt-comment-thread-renderer',
            'yt-comment-renderer',
            'yt-comment-view-model',
            'ytd-engagement-panel-section-list-renderer[target-id*="comment"]',
            'ytd-engagement-panel-section-list-renderer[target-id*="comments"]',
            'ytm-comment-section-renderer',
            'ytm-comments-entry-point-header-renderer',
            'ytm-comments-entry-point-renderer',
            'ytm-comments-entry-point-teaser-renderer',
            'ytm-comments-header-renderer',
            'ytm-item-section-renderer[section-identifier*="comment"]',
            'ytm-comment-thread-renderer',
            'ytm-comment-renderer',
            'ytm-comment-view-model'
        ].join(', ')));
    } catch (e) {
        return false;
    }
}

function collectMobileCommentEntryCards() {
    const path = document.location?.pathname || '';
    if (path !== '/watch') return [];
    const candidates = document.querySelectorAll([
        'ytm-comment-section-renderer',
        'ytm-comments-entry-point-header-renderer',
        'ytm-comments-entry-point-renderer',
        'ytm-comments-entry-point-teaser-renderer',
        'ytm-comments-header-renderer',
        'ytm-item-section-renderer',
        '[data-filtertube-mobile-comments-card="true"]'
    ].join(','));
    const results = new Set();
    candidates.forEach(candidate => {
        if (!candidate) return;
        const text = (candidate.textContent || '').replace(/\s+/g, ' ').trim();
        const label = [
            candidate.getAttribute?.('aria-label') || '',
            candidate.getAttribute?.('title') || ''
        ].join(' ');
        const combined = `${label} ${text}`.toLowerCase();
        const looksLikeComments = /\bcomments?\b/.test(combined) || /^comments\s*\d*/i.test(text);
        if (!looksLikeComments) return;
        const target = candidate.closest?.(
            'ytm-comment-section-renderer, ytm-item-section-renderer, ytm-comments-entry-point-renderer, ytm-comments-entry-point-header-renderer, ytm-comments-entry-point-teaser-renderer'
        ) || candidate;
        results.add(target);
    });
    return Array.from(results);
}

function handleHomeFeedFallback(settings) {
    const path = document.location?.pathname || '';
    const isHomeRoute = path === '/';
    const homeFeedSelectors = [
        'ytd-browse[page-subtype="home"] ytd-rich-grid-renderer',
        'ytd-browse[page-subtype="home"] .ytd-rich-grid-renderer',
        'html[data-filtertube-route-home="true"] ytm-browse ytm-rich-grid-renderer',
        'html[data-filtertube-route-home="true"] ytm-browse ytm-rich-section-renderer',
        'html[data-filtertube-route-home="true"] ytm-browse ytm-item-section-renderer',
        'html[data-filtertube-route-home="true"] ytm-browse ytm-section-list-renderer',
        '[data-filtertube-hidden-by-hide-home-feed="true"]'
    ].join(',');
    document.querySelectorAll(homeFeedSelectors).forEach(element => {
        if (!element) return;
        if (settings.hideHomeFeed && isHomeRoute) {
            element.setAttribute('data-filtertube-hidden-by-hide-home-feed', 'true');
            toggleVisibility(element, true, 'Hide Home Feed', true);
        } else if (element.getAttribute('data-filtertube-hidden-by-hide-home-feed') === 'true') {
            element.removeAttribute('data-filtertube-hidden-by-hide-home-feed');
            toggleVisibility(element, false, '', true);
        }
    });
}

// Allowed-only mode flips comments as it flips cards (Android commentHidden): a comment
// shows only when its author is allowed or its words match an allowed word; with layered
// rules a blocked word in it still hides it.
function commentHiddenByAllowList(settings, commentText, channelMeta) {
    if (!settings || settings.listMode !== 'whitelist') return false;
    const allowChannels = Array.isArray(settings.whitelistChannels) ? settings.whitelistChannels : [];
    const allowKeywords = Array.isArray(settings.whitelistKeywords) ? settings.whitelistKeywords : [];
    let allowed = false;
    if (allowChannels.length > 0 && channelMeta && (channelMeta.id || channelMeta.handle || channelMeta.customUrl || channelMeta.name)) {
        const index = getCompiledChannelFilterIndex(settings, allowChannels);
        allowed = !!(index && channelMetaMatchesIndex(channelMeta, index, settings.channelMap || {}));
    }
    if (!allowed && commentText && allowKeywords.length > 0) {
        allowed = getCompiledKeywordRegexes(allowKeywords).some(regex => matchesKeyword(regex, commentText));
    }
    if (!allowed) return true;
    if (settings.listLayered === true && commentText && Array.isArray(settings.filterKeywords) && settings.filterKeywords.length > 0) {
        return getCompiledKeywordRegexes(settings.filterKeywords).some(regex => matchesKeyword(regex, commentText));
    }
    return false;
}

function handleCommentsFallback(settings) {
    const commentContainers = document.querySelectorAll(
        '#comments, ytd-comments, ytd-item-section-renderer[section-identifier="comment-item-section"], ' +
        'ytm-comment-section-renderer, ytm-comments-entry-point-header-renderer, ' +
        'ytm-comments-entry-point-renderer, ytm-comments-entry-point-teaser-renderer, ' +
        'ytm-comments-header-renderer, ytm-item-section-renderer[section-identifier*="comment"]'
    );
    const commentThreads = document.querySelectorAll('ytd-comment-thread-renderer, ytm-comment-thread-renderer, yt-comment-thread-renderer');
    const commentRenderers = document.querySelectorAll('ytd-comment-renderer, ytm-comment-renderer, yt-comment-renderer');
    const commentViewModels = document.querySelectorAll('ytd-comment-view-model, ytm-comment-view-model, yt-comment-view-model');
    const mobileCommentCards = collectMobileCommentEntryCards();
    const threadSelector = 'ytd-comment-thread-renderer, ytm-comment-thread-renderer, yt-comment-thread-renderer';
    const replySelector = 'ytd-comment-replies-renderer, ytm-comment-replies-renderer, yt-comment-replies-renderer, #replies';
    const rootComments = new Map();
    const getThreadRootComment = thread => {
        if (rootComments.has(thread)) return rootComments.get(thread);
        const candidates = Array.from(thread.querySelectorAll?.(
            'ytd-comment-renderer, ytm-comment-renderer, yt-comment-renderer, ' +
            'ytd-comment-view-model, ytm-comment-view-model, yt-comment-view-model'
        ) || []);
        const root = candidates.find(comment => {
            if (comment.closest(threadSelector) !== thread) return false;
            const replies = comment.closest(replySelector);
            return !replies || !thread.contains(replies);
        }) || (candidates.length === 0 && !thread.querySelector(replySelector) ? thread : null);
        rootComments.set(thread, root);
        return root;
    };
    const isThreadRootComment = (comment, thread) => {
        if (!thread) return false;
        const replies = comment.closest(replySelector);
        if (replies && thread.contains(replies)) return false;
        const root = getThreadRootComment(thread);
        return root === comment || (root && root !== thread && root.contains(comment));
    };

    try {
        const listMode = (settings && settings.listMode === 'whitelist') ? 'whitelist' : 'blocklist';
        if (listMode === 'whitelist') {
            commentContainers.forEach(container => {
                toggleVisibility(container, false, '', true);
            });

            const composer = document.querySelector('#simple-box, ytd-comment-simplebox-renderer');
            if (composer) {
                toggleVisibility(composer, false, '', true);
            }
        }
    } catch (e) {
    }

    // 1. Global Hide
    if (settings.hideAllComments === true) {
        commentContainers.forEach(container => {
            toggleVisibility(container, true, 'Hide All Comments');
        });
        commentThreads.forEach(thread => {
            toggleVisibility(thread, true, 'Hide All Comments');
        });
        mobileCommentCards.forEach(card => {
            card.setAttribute('data-filtertube-mobile-comments-card', 'true');
            toggleVisibility(card, true, 'Hide All Comments', true);
        });
        return;
    }

    // 2. Ensure containers are visible when not globally hidden
    commentContainers.forEach(container => {
        // Comment sheets are not video cards. Older broad DOM passes could leave
        // video/category metadata or shelf visibility on these hosts, especially
        // while YouTube upgrades comment renderers in place. Clear only that
        // non-comment ownership before restoring the sheet; per-comment keyword
        // and channel filtering remains handled below.
        container.removeAttribute('data-filtertube-duration');
        container.removeAttribute('data-filtertube-video-id');
        container.removeAttribute('data-filtertube-unique-id');
        container.removeAttribute('data-filtertube-last-processed-id');
        container.removeAttribute('data-filtertube-last-processed-mode');
        container.removeAttribute('data-filtertube-processed');
        container.removeAttribute('data-filtertube-pending-category');
        container.removeAttribute('data-filtertube-pending-category-ts');
        container.removeAttribute('data-filtertube-category-unavailable');
        container.removeAttribute('data-filtertube-category-unavailable-message');
        container.removeAttribute('data-filtertube-pending-upload-date');
        container.removeAttribute('data-filtertube-pending-upload-date-ts');
        container.removeAttribute('data-filtertube-hidden-by-category');
        container.removeAttribute('data-filtertube-hidden-by-duration');
        container.removeAttribute('data-filtertube-hidden-by-upload-date');
        container.classList.remove('filtertube-hidden-shelf');
        toggleVisibility(container, false, '', true);
    });
    mobileCommentCards.forEach(card => {
        if (card.getAttribute('data-filtertube-mobile-comments-card') === 'true') {
            card.removeAttribute('data-filtertube-mobile-comments-card');
            toggleVisibility(card, false, '', true);
        }
    });

    const hasChannelFilters = Array.isArray(settings.filterChannels) && settings.filterChannels.length > 0;
    const commentKeywordList = Array.isArray(settings.filterKeywordsComments)
        ? settings.filterKeywordsComments
        : settings.filterKeywords;
    const shouldFilterKeywords = Boolean(commentKeywordList?.length > 0);
    const allowOnlyComments = settings?.listMode === 'whitelist';

    // 3. Per-thread filtering
    commentThreads.forEach(thread => {
        // A thread's aggregate text includes every reply. Only its own root
        // comment may decide whether the entire conversation is hidden.
        const rootComment = getThreadRootComment(thread);
        if (!rootComment) return;
        const authorAnchor = rootComment.querySelector(
            '#author-text.yt-simple-endpoint, ' +
            'a#author-text, ' +
            '#author-text a'
        );

        const channelName = authorAnchor?.textContent?.trim() || rootComment.querySelector('#author-text')?.textContent?.trim() || '';
        const channelHref = authorAnchor?.getAttribute?.('href') || authorAnchor?.href || '';
        const channelMeta = (typeof extractChannelMetadataFromElement === 'function')
            ? extractChannelMetadataFromElement(rootComment, channelName, channelHref, {
                cacheTarget: authorAnchor || rootComment,
                relatedElements: [authorAnchor].filter(Boolean)
            })
            : buildChannelMetadata(channelName, channelHref);

        // Honour pending/confirmed hides from the 3-dot UI, even if keyword filtering is off.
        const blockedChannelId = thread.getAttribute('data-filtertube-blocked-channel-id') || '';
        const blockedChannelHandle = thread.getAttribute('data-filtertube-blocked-channel-handle') || '';
        const blockedChannelCustom = thread.getAttribute('data-filtertube-blocked-channel-custom') || '';
        const blockedChannelState = thread.getAttribute('data-filtertube-blocked-state') || '';
        const blockedTimestamp = parseInt(thread.getAttribute('data-filtertube-blocked-ts') || '0', 10);
        const blockAgeMs = blockedTimestamp ? Date.now() - blockedTimestamp : Number.POSITIVE_INFINITY;

        if (blockedChannelId || blockedChannelHandle || blockedChannelCustom) {
            const isStillBlocked = hasChannelFilters && markedChannelIsStillBlocked(settings, blockedChannelId, blockedChannelHandle, blockedChannelCustom);

            if (isStillBlocked) {
                markElementAsBlocked(thread, {
                    id: blockedChannelId,
                    handle: blockedChannelHandle,
                    customUrl: blockedChannelCustom
                }, 'confirmed');
                toggleVisibility(thread, true, `Blocked comment author: ${blockedChannelHandle || blockedChannelCustom || blockedChannelId}`);
                return;
            }

            const waitForConfirmation = blockedChannelState === 'pending' && blockAgeMs < 8000;
            if (waitForConfirmation) {
                toggleVisibility(thread, true, `Pending channel block: ${blockedChannelHandle || blockedChannelCustom || blockedChannelId}`);
                return;
            }

            clearBlockedElementAttributes(thread);
            toggleVisibility(thread, false, '', true);
        }

        // If nothing is enabled, restore and stop.
        if (!hasChannelFilters && !shouldFilterKeywords && !allowOnlyComments) {
            toggleVisibility(thread, false, '', true);
            return;
        }

        const commentText = rootComment.textContent || '';
        const shouldHide = shouldHideContent(commentText, channelName, {
            ...settings,
            filterKeywords: commentKeywordList
        }, {
            skipKeywords: !shouldFilterKeywords,
            channelHref,
            channelMeta,
            contentTag: (thread.tagName || '').toLowerCase()
        });
        const hiddenByAllowList = !shouldHide && commentHiddenByAllowList(settings, commentText, channelMeta);

        let reason = 'Comment Filter';
        if (shouldHide && hasChannelFilters && (channelMeta.handle || channelMeta.id || channelMeta.customUrl)) {
            const blockedLabel = channelMeta.handle || channelMeta.customUrl || channelMeta.id;
            if (blockedLabel) {
                reason = `Blocked comment author: ${blockedLabel}`;
            }
        }

        toggleVisibility(thread, shouldHide || hiddenByAllowList, hiddenByAllowList ? 'Comment not on the allowed list' : reason);
    });

    // 4. Reply/comment-renderer filtering (replies are often separate commentRenderer nodes)
    commentRenderers.forEach(commentEl => {
        try {
            if (!commentEl || !(commentEl instanceof Element)) return;

            const parentThread = commentEl.closest(threadSelector);
            const isRootOfThread = isThreadRootComment(commentEl, parentThread);
            if (isRootOfThread) return;

            const blockedChannelId = commentEl.getAttribute('data-filtertube-blocked-channel-id') || '';
            const blockedChannelHandle = commentEl.getAttribute('data-filtertube-blocked-channel-handle') || '';
            const blockedChannelCustom = commentEl.getAttribute('data-filtertube-blocked-channel-custom') || '';
            const blockedChannelState = commentEl.getAttribute('data-filtertube-blocked-state') || '';
            const blockedTimestamp = parseInt(commentEl.getAttribute('data-filtertube-blocked-ts') || '0', 10);
            const blockAgeMs = blockedTimestamp ? Date.now() - blockedTimestamp : Number.POSITIVE_INFINITY;

            if (blockedChannelId || blockedChannelHandle || blockedChannelCustom) {
                const isStillBlocked = hasChannelFilters && markedChannelIsStillBlocked(settings, blockedChannelId, blockedChannelHandle, blockedChannelCustom);
                if (isStillBlocked) {
                    markElementAsBlocked(commentEl, { id: blockedChannelId, handle: blockedChannelHandle, customUrl: blockedChannelCustom }, 'confirmed');
                    toggleVisibility(commentEl, true, `Blocked comment author: ${blockedChannelHandle || blockedChannelCustom || blockedChannelId}`);
                    return;
                }

                const waitForConfirmation = blockedChannelState === 'pending' && blockAgeMs < 8000;
                if (waitForConfirmation) {
                    toggleVisibility(commentEl, true, `Pending channel block: ${blockedChannelHandle || blockedChannelCustom || blockedChannelId}`);
                    return;
                }

                clearBlockedElementAttributes(commentEl);
                toggleVisibility(commentEl, false, '', true);
            }

            if (!hasChannelFilters && !shouldFilterKeywords && !allowOnlyComments) {
                toggleVisibility(commentEl, false, '', true);
                return;
            }

            const authorAnchor = commentEl.querySelector(
                '#author-text.yt-simple-endpoint, ' +
                'a#author-text, ' +
                '#author-text a'
            );
            const channelName = authorAnchor?.textContent?.trim() || commentEl.querySelector('#author-text')?.textContent?.trim() || '';
            const channelHref = authorAnchor?.getAttribute?.('href') || authorAnchor?.href || '';
            const channelMeta = (typeof extractChannelMetadataFromElement === 'function')
                ? extractChannelMetadataFromElement(commentEl, channelName, channelHref, {
                    cacheTarget: authorAnchor || commentEl,
                    relatedElements: [authorAnchor].filter(Boolean)
                })
                : buildChannelMetadata(channelName, channelHref);

            const commentText = commentEl.textContent || '';
            const shouldHide = shouldHideContent(commentText, channelName, {
                ...settings,
                filterKeywords: commentKeywordList
            }, {
                skipKeywords: !shouldFilterKeywords,
                channelHref,
                channelMeta,
                contentTag: (commentEl.tagName || '').toLowerCase()
            });
            const hiddenByAllowList = !shouldHide && commentHiddenByAllowList(settings, commentText, channelMeta);

            let reason = 'Comment Filter';
            if (shouldHide && hasChannelFilters && (channelMeta.handle || channelMeta.id || channelMeta.customUrl)) {
                const blockedLabel = channelMeta.handle || channelMeta.customUrl || channelMeta.id;
                if (blockedLabel) {
                    reason = `Blocked comment author: ${blockedLabel}`;
                }
            }

            toggleVisibility(commentEl, shouldHide || hiddenByAllowList, hiddenByAllowList ? 'Comment not on the allowed list' : reason);
        } catch (e) {
        }
    });

    // 5. Modern YouTube comments use ytd-comment-view-model and yt-comment-view-model for both top-level and reply nodes.
    commentViewModels.forEach(commentVm => {
        try {
            if (!commentVm || !(commentVm instanceof Element)) return;
            if (commentVm.closest('ytd-comment-simplebox-renderer, ytm-comment-simplebox-renderer, yt-comment-simplebox-renderer, #simple-box')) return;

            const parentThread = commentVm.closest(threadSelector);
            const containerToHide = isThreadRootComment(commentVm, parentThread) ? parentThread : commentVm;

            const readBlocked = (el) => {
                if (!el) return { id: '', handle: '', customUrl: '', state: '', ts: 0 };
                return {
                    id: el.getAttribute('data-filtertube-blocked-channel-id') || '',
                    handle: el.getAttribute('data-filtertube-blocked-channel-handle') || '',
                    customUrl: el.getAttribute('data-filtertube-blocked-channel-custom') || '',
                    state: el.getAttribute('data-filtertube-blocked-state') || '',
                    ts: parseInt(el.getAttribute('data-filtertube-blocked-ts') || '0', 10)
                };
            };

            const blockedOnVm = readBlocked(commentVm);
            const blockedOnContainer = containerToHide !== commentVm ? readBlocked(containerToHide) : { id: '', handle: '', customUrl: '', state: '', ts: 0 };
            const blocked = blockedOnVm.id || blockedOnVm.handle || blockedOnVm.customUrl
                ? blockedOnVm
                : blockedOnContainer;

            const blockedTimestamp = blocked.ts || 0;
            const blockAgeMs = blockedTimestamp ? Date.now() - blockedTimestamp : Number.POSITIVE_INFINITY;
            const hasStampedBlock = Boolean(blocked.id || blocked.handle || blocked.customUrl);

            if (hasStampedBlock) {
                const isStillBlocked = hasChannelFilters && markedChannelIsStillBlocked(settings, blocked.id, blocked.handle, blocked.customUrl);
                if (isStillBlocked) {
                    markElementAsBlocked(containerToHide, { id: blocked.id, handle: blocked.handle, customUrl: blocked.customUrl }, 'confirmed');
                    toggleVisibility(containerToHide, true, `Blocked comment author: ${blocked.handle || blocked.customUrl || blocked.id}`);
                    return;
                }

                const waitForConfirmation = blocked.state === 'pending' && blockAgeMs < 8000;
                if (waitForConfirmation) {
                    toggleVisibility(containerToHide, true, `Pending channel block: ${blocked.handle || blocked.customUrl || blocked.id}`);
                    return;
                }

                try {
                    clearBlockedElementAttributes(containerToHide);
                    clearBlockedElementAttributes(commentVm);
                } catch (e) {
                }
                toggleVisibility(containerToHide, false, '', true);
            }

            if (!hasChannelFilters && !shouldFilterKeywords && !allowOnlyComments) {
                toggleVisibility(containerToHide, false, '', true);
                return;
            }

            const authorAnchor = commentVm.querySelector(
                '#header #author-text.yt-simple-endpoint, ' +
                '#header a#author-text, ' +
                '#header #author-text a, ' +
                '#header ytd-author-comment-badge-renderer a[href^="/@"], ' +
                '#header ytd-author-comment-badge-renderer a[href^="/channel/"], ' +
                '#header ytd-channel-name a[href^="/@"], ' +
                '#header ytd-channel-name a[href^="/channel/"]'
            );

            const thumbnailButton = commentVm.querySelector('#author-thumbnail-button[aria-label]');
            const channelName = authorAnchor?.textContent?.trim() || commentVm.querySelector('#author-text')?.textContent?.trim() || thumbnailButton?.getAttribute('aria-label') || '';
            const channelHref = authorAnchor?.getAttribute?.('href') || authorAnchor?.href || '';
            const channelMeta = (typeof extractChannelMetadataFromElement === 'function')
                ? extractChannelMetadataFromElement(commentVm, channelName, channelHref, {
                    cacheTarget: authorAnchor || commentVm,
                    relatedElements: [authorAnchor].filter(Boolean)
                })
                : buildChannelMetadata(channelName, channelHref);

            const commentText = commentVm.textContent || '';
            const shouldHide = shouldHideContent(commentText, channelName, {
                ...settings,
                filterKeywords: commentKeywordList
            }, {
                skipKeywords: !shouldFilterKeywords,
                channelHref,
                channelMeta,
                contentTag: (commentVm.tagName || '').toLowerCase()
            });
            const hiddenByAllowList = !shouldHide && commentHiddenByAllowList(settings, commentText, channelMeta);

            let reason = 'Comment Filter';
            if (shouldHide && hasChannelFilters && (channelMeta.handle || channelMeta.id || channelMeta.customUrl)) {
                const blockedLabel = channelMeta.handle || channelMeta.customUrl || channelMeta.id;
                if (blockedLabel) {
                    reason = `Blocked comment author: ${blockedLabel}`;
                }
            }

            toggleVisibility(containerToHide, shouldHide || hiddenByAllowList, hiddenByAllowList ? 'Comment not on the allowed list' : reason);
        } catch (e) {
        }
    });
}

function handleGuideSubscriptionsFallback(settings) {
    try {
        const listMode = (settings && settings.listMode === 'whitelist') ? 'whitelist' : 'blocklist';
        if (listMode !== 'whitelist') return;
        if (!Array.isArray(settings.whitelistChannels) || settings.whitelistChannels.length === 0) {
            return;
        }

        const anchors = document.querySelectorAll(
            'ytd-guide-renderer a#endpoint[href^="/@"], ' +
            'ytd-guide-renderer a#endpoint[href^="/channel/"], ' +
            'ytd-guide-renderer a#endpoint[href^="/c/"], ' +
            'ytd-guide-renderer a#endpoint[href^="/user/"]'
        );

        anchors.forEach(anchor => {
            try {
                const href = anchor?.getAttribute?.('href') || anchor?.href || '';
                if (!href) return;

                const entry = anchor.closest('ytd-guide-entry-renderer');
                if (!entry) return;

                const labelNode = entry.querySelector('yt-formatted-string.title') || entry.querySelector('.title');
                const channelText = labelNode?.textContent?.trim() || anchor.getAttribute('title') || '';

                const channelMeta = (typeof extractChannelMetadataFromElement === 'function')
                    ? extractChannelMetadataFromElement(entry, channelText, href, { cacheTarget: anchor, relatedElements: [anchor] })
                    : buildChannelMetadata(channelText, href);

                const shouldHide = shouldHideContent('', channelText, settings, {
                    skipKeywords: true,
                    channelHref: href,
                    channelMeta,
                    contentTag: 'ytd-guide-entry-renderer'
                });

                toggleVisibility(entry, shouldHide, shouldHide ? `Guide: ${channelText}` : '', true);
            } catch (e) {
            }
        });
    } catch (e) {
    }
}

function hasActiveDOMFallbackWork(settings) {
    try {
        if (!settings || typeof settings !== 'object') return false;
        if (settings.enabled === false) return false;
        const listMode = settings.listMode === 'whitelist' ? 'whitelist' : 'blocklist';
        if (listMode === 'whitelist') return true;

        // Search filters ("Search in", dates, likes, watched) judge result cards on their own,
        // so they need this pass even when the profile has no other rule.
        if (typeof window !== 'undefined'
            && window.FilterTubeSearchFilters?.isActiveOnResultsPage?.(window.currentSettings?.searchFilters || settings.searchFilters)) {
            return true;
        }

        const hasList = (value) => Array.isArray(value) && value.length > 0;
        if (
            hasList(settings.filterKeywords) ||
            hasList(settings.filterChannels) ||
            hasList(settings.filterKeywordsComments) ||
            hasList(settings.blockedVideoIds) ||
            hasList(settings.allowedVideoIds)
        ) {
            return true;
        }

        const booleanFilterKeys = [
            'hideAllComments',
            'hideAllShorts',
            'hideShorts',
            'hideComments',
            'filterComments',
            'hideHomeFeed',
            // Sponsored surfaces are handled by route-scoped CSS and the
            // MAIN-world Advert Void runtime. They do not require the generic
            // video-card mutation observer or repeated renderer scans.
            'hidePlayables',
            'hideWatchPlaylistPanel',
            'hidePlaylistCards',
            'hideMembersOnly',
            'hideMixPlaylists',
            'hideVideoSidebar',
            'hideRecommended',
            'hideLiveChat',
            'hideVideoInfo',
            'hideVideoButtonsBar',
            'hideAskButton',
            'hideVideoChannelRow',
            'hideVideoDescription',
            'hideMerchTicketsOffers',
            'hideEndscreenVideowall',
            'hideEndscreenCards',
            'hideTopHeader',
            'hideNotificationBell',
            'hideExploreTrending',
            'hideMoreFromYouTube',
            'hideSubscriptions',
            'hideSearchShelves'
        ];
        if (booleanFilterKeys.some(key => settings[key] === true)) return true;

        const contentFilters = settings.contentFilters && typeof settings.contentFilters === 'object'
            ? settings.contentFilters
            : null;
        if (
            contentFilters?.duration?.enabled === true ||
            contentFilters?.uploadDate?.enabled === true ||
            contentFilters?.uppercase?.enabled === true ||
            contentFilters?.views?.enabled === true
        ) {
            return true;
        }

        const categoryFilters = settings.categoryFilters && typeof settings.categoryFilters === 'object'
            ? settings.categoryFilters
            : null;
        return categoryFilters?.enabled === true && hasList(categoryFilters.selected);
    } catch (e) {
        return true;
    }
}

function clearStaleDOMFallbackVisibility() {
    try {
        const hiddenSelector = [
            '[data-filtertube-hidden]',
            '.filtertube-hidden',
            '.filtertube-hidden-shelf',
            '[data-filtertube-whitelist-pending="true"]',
            '[data-filtertube-pending-category]',
            '[data-filtertube-pending-language]',
            '[data-filtertube-category-unavailable]',
            '[data-filtertube-pending-upload-date]',
            '[data-filtertube-hidden-by-hide-all-shorts]'
        ].join(', ');
        const hidden = document.querySelectorAll(hiddenSelector);
        hidden.forEach(el => {
            try {
                toggleVisibility(el, false, '', true);
                el.removeAttribute('data-filtertube-whitelist-pending');
                el.removeAttribute('data-filtertube-pending-category');
                el.removeAttribute('data-filtertube-pending-language');
                el.removeAttribute('data-filtertube-pending-language-ts');
                el.removeAttribute('data-filtertube-category-unavailable');
                el.removeAttribute('data-filtertube-category-unavailable-message');
                el.removeAttribute('data-filtertube-pending-upload-date');
                el.removeAttribute('data-filtertube-pending-category-ts');
                el.removeAttribute('data-filtertube-pending-upload-date-ts');
                el.removeAttribute('data-filtertube-hidden-by-hide-all-shorts');
                el.removeAttribute('data-filtertube-ignore-empty-hide');
            } catch (e) {
            }
        });
        const contentControlStyle = document.getElementById('filtertube-content-controls-style');
        if (contentControlStyle) {
            contentControlStyle.textContent = '';
        }
        clearWatchRailCategoryState();
        releaseCurrentWatchCategoryGuard(getCurrentWatchVideoId(), true);
    } catch (e) {
    }
}

function installFilterTubeHomeFeedPolish() {
    try {
        if (document.getElementById('filtertube-home-feed-polish-style')) return;
        const style = document.createElement('style');
        style.id = 'filtertube-home-feed-polish-style';
        // Do not change Home card metrics after YouTube has started laying out
        // the feed. Late font, flex, padding, and fixed/sticky rail rules were
        // causing visible reflow while infinite-scroll batches hydrated. Keep
        // only interaction affordances and disable rail animation.
        style.textContent = `
        html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] [data-filtertube-channel-row-clickable="true"] {
            cursor: pointer !important;
            touch-action: manipulation !important;
            -webkit-tap-highlight-color: rgba(0, 0, 0, 0.08) !important;
        }

        html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] [data-filtertube-channel-row-clickable="true"]:active {
            opacity: 0.72 !important;
        }

        html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] ytm-chip-cloud-renderer,
        html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] ytm-feed-filter-chip-bar-renderer,
        html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] yt-chip-cloud-renderer,
        html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] ytd-feed-filter-chip-bar-renderer {
            transition: none !important;
            will-change: auto !important;
        }`;
        document.head?.appendChild(style);
    } catch (e) {
    }
}

function getFilterTubeChannelHrefFromCard(card) {
    try {
        const anchor = card?.querySelector?.(
            'ytm-channel-thumbnail-with-link-renderer a[href^="/@"], ' +
            'ytm-channel-thumbnail-with-link-renderer a[href^="/channel/"], ' +
            'ytm-channel-thumbnail-with-link-renderer a[href^="/c/"], ' +
            'ytm-channel-thumbnail-with-link-renderer a[href^="/user/"], ' +
            'ytm-media-item a[href^="/@"], ytm-media-item a[href^="/channel/"], ytm-media-item a[href^="/c/"], ytm-media-item a[href^="/user/"], ' +
            '.subhead a[href^="/@"], .subhead a[href^="/channel/"], .subhead a[href^="/c/"], .subhead a[href^="/user/"], ' +
            'ytm-badge-and-byline-renderer a[href^="/@"], ytm-badge-and-byline-renderer a[href^="/channel/"], ' +
            'ytm-badge-and-byline-renderer a[href^="/c/"], ytm-badge-and-byline-renderer a[href^="/user/"], ' +
            '.ytContentMetadataViewModelMetadataRow a[href^="/@"], ' +
            '.ytContentMetadataViewModelMetadataRow a[href^="/channel/"], ' +
            '.ytContentMetadataViewModelMetadataRow a[href^="/c/"], ' +
            '.ytContentMetadataViewModelMetadataRow a[href^="/user/"], ' +
            '.yt-content-metadata-view-model__metadata-row a[href^="/@"], ' +
            '.yt-content-metadata-view-model__metadata-row a[href^="/channel/"], ' +
            '.yt-content-metadata-view-model__metadata-row a[href^="/c/"], ' +
            '.yt-content-metadata-view-model__metadata-row a[href^="/user/"], ' +
            '.ytLockupMetadataViewModelMetadata a[href^="/@"], ' +
            '.ytLockupMetadataViewModelMetadata a[href^="/channel/"], ' +
            '.ytLockupMetadataViewModelMetadata a[href^="/c/"], ' +
            '.ytLockupMetadataViewModelMetadata a[href^="/user/"], ' +
            '.yt-lockup-metadata-view-model__metadata a[href^="/@"], ' +
            '.yt-lockup-metadata-view-model__metadata a[href^="/channel/"], ' +
            '.yt-lockup-metadata-view-model__metadata a[href^="/c/"], ' +
            '.yt-lockup-metadata-view-model__metadata a[href^="/user/"]'
        );
        const href = anchor?.getAttribute?.('href') || '';
        if (/^\/(@|channel\/|c\/|user\/)/.test(href)) return href;
    } catch (e) {
    }
    return '';
}

function getFilterTubeHomeChannelRow(card) {
    try {
        return card?.querySelector?.(
            '.subhead .YtmCompactMediaItemByline:first-child, ' +
            '.YtmCompactMediaItemByline:first-child, ' +
            '.compact-media-item-byline:first-child, ' +
            'ytm-badge-and-byline-renderer, ' +
            '.ytContentMetadataViewModelMetadataRow:first-child, ' +
            '.yt-content-metadata-view-model__metadata-row:first-child, ' +
            '.ytLockupMetadataViewModelMetadata .ytAttributedStringHost:first-child, ' +
            '.yt-lockup-metadata-view-model__metadata .yt-core-attributed-string:first-child'
        ) || null;
    } catch (e) {
        return null;
    }
}

function getFilterTubeHomeBylineRows(card) {
    try {
        return Array.from(card?.querySelectorAll?.(
            '.subhead .YtmCompactMediaItemByline, ' +
            '.YtmCompactMediaItemByline, ' +
            '.compact-media-item-byline, ' +
            '.subhead, ' +
            'ytm-badge-and-byline-renderer, ' +
            '.ytContentMetadataViewModelMetadataRow, ' +
            '.yt-content-metadata-view-model__metadata-row, ' +
            'yt-content-metadata-view-model, ' +
            '.ytLockupMetadataViewModelMetadata, ' +
            '.ytLockupMetadataViewModelMetadata .ytAttributedStringHost, ' +
            '.yt-lockup-metadata-view-model__metadata, ' +
            '.yt-lockup-metadata-view-model__metadata .yt-core-attributed-string'
        ) || []);
    } catch (e) {
        return [];
    }
}

function getFilterTubeHomeTitleNode(card) {
    try {
        return card?.querySelector?.(
            'h3 a, h3, ' +
            '.compact-media-item-headline, .media-item-headline, ' +
            '.ytLockupMetadataViewModelTitle, .ytLockupMetadataViewModelHeadingReset, ' +
            '.yt-lockup-metadata-view-model__title, ' +
            '.yt-lockup-metadata-view-model-wiz__title'
        ) || null;
    } catch (e) {
        return null;
    }
}

function normalizeFilterTubeHomeText(value) {
    return (value || '')
        .replace(/\u00a0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function filterTubeHomeVideoMetadataPattern() {
    return '(?:no\\s+views?|[\\d,.]+\\s*(?:k|m|b|thousand|million|billion|lakh|lakhs|crore|crores)?\\s*(?:views?|v(?:iews?)?(?:\\.{1,3}|…)?|watching)|[\\d,.]+\\s*(?:k|m|b|thousand|million|billion|lakh|lakhs|crore|crores)?\\s+(?:views?|watching)|streamed|premiered)';
}

function filterTubeHomePublishedAgePattern() {
    return '(?:\\d+\\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|sec|min|hr|s|m|h|d|w|mo|y)(?:\\s+ago)?|yesterday|today|live)';
}

function filterTubeEscapeRegex(value) {
    return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function filterTubeHomeVisibleChannelText(card) {
    try {
        const channel = normalizeFilterTubeHomeText(
            card?.querySelector?.('.filtertube-home-channel-line')?.textContent ||
            getFilterTubeHomeChannelRow(card)?.textContent ||
            ''
        );
        if (!channel) return '';
        return channel
            .replace(/\s*[•·|]\s*.*$/, '')
            .trim();
    } catch (e) {
        return '';
    }
}

function filterTubeHomeVisibleMetadataText(card) {
    try {
        return normalizeFilterTubeHomeText(
            card?.querySelector?.('.filtertube-home-meta-line')?.textContent || ''
        );
    } catch (e) {
        return '';
    }
}

function cleanFilterTubeHomeVideoTitle(card) {
    try {
        const titleNode = getFilterTubeHomeTitleNode(card);
        if (!titleNode) return;
        const rawText = normalizeFilterTubeHomeText(titleNode.textContent);
        if (!rawText) return;
        if (
            titleNode.getAttribute('data-filtertube-home-title-cleaned') === 'true' &&
            titleNode.getAttribute('data-filtertube-home-title-source') === rawText
        ) {
            return;
        }

        const metadata = filterTubeHomeVideoMetadataPattern();
        const age = filterTubeHomePublishedAgePattern();
        const channelText = filterTubeHomeVisibleChannelText(card);
        const metaText = filterTubeHomeVisibleMetadataText(card);
        const exactChannelTail = channelText ?
            new RegExp(`\\s+by\\s+${filterTubeEscapeRegex(channelText)}\\s+.*(?:${metadata}|${age}).*$`, 'i') :
            null;
        const exactChannelNoByTail = channelText && metaText ?
            new RegExp(`\\s+${filterTubeEscapeRegex(channelText)}\\s+${filterTubeEscapeRegex(metaText)}\\s*$`, 'i') :
            null;
        const bylineTail = new RegExp(`\\s+by\\s+\\S.*?\\s+${metadata}(?:\\s*[•·|]?\\s*${age})?.*$`, 'i');
        const bylineTruncatedCountTail = new RegExp('\\s+by\\s+\\S.*?\\s+[\\d,.]{4,}\\s*(?:\\.{2,3}|…)?\\s*$', 'i');
        const looseMetadataTail = new RegExp(`\\s+(?:${metadata}\\s*[•·|]?\\s*${age}|${metadata}(?:\\.{2,3}|…)?)\\s*$`, 'i');
        let cleaned = rawText;
        if (exactChannelTail?.test(cleaned)) cleaned = cleaned.replace(exactChannelTail, '');
        if (exactChannelNoByTail?.test(cleaned)) cleaned = cleaned.replace(exactChannelNoByTail, '');
        cleaned = cleaned
            .replace(bylineTail, '')
            .replace(bylineTruncatedCountTail, '')
            .replace(looseMetadataTail, '')
            .trim();
        if (!cleaned || cleaned === rawText || cleaned.length < 4) return;
        titleNode.textContent = cleaned;
        titleNode.setAttribute('data-filtertube-home-title-cleaned', 'true');
        titleNode.setAttribute('data-filtertube-home-title-source', cleaned);
    } catch (e) {
    }
}

function splitFilterTubeHomeCombinedByline(row) {
    try {
        if (!row || row.getAttribute('data-filtertube-home-byline-split') === 'true') return;
        if (row.querySelector?.('img, ytm-channel-thumbnail-with-link-renderer, yt-img-shadow')) {
            let splitChild = false;
            row.querySelectorAll?.(
                '.YtmCompactMediaItemByline, ' +
                '.compact-media-item-byline, ' +
                '.yt-content-metadata-view-model__metadata-row, ' +
                '.yt-lockup-metadata-view-model__metadata .yt-core-attributed-string'
            )?.forEach(child => {
                if (child !== row && !child.querySelector?.('img, ytm-channel-thumbnail-with-link-renderer, yt-img-shadow')) {
                    splitFilterTubeHomeCombinedByline(child);
                    splitChild = splitChild || child.getAttribute('data-filtertube-home-byline-split') === 'true';
                }
            });
            if (splitChild) return;
            const rawText = normalizeFilterTubeHomeText(row.textContent);
            if (rawText) {
                const textHost = document.createElement('span');
                textHost.className = 'filtertube-home-inline-byline-text';
                textHost.textContent = rawText;
                row.appendChild(textHost);
                splitFilterTubeHomeCombinedByline(textHost);
                if (textHost.getAttribute('data-filtertube-home-byline-split') === 'true') {
                    row.setAttribute('data-filtertube-channel-label', textHost.getAttribute('data-filtertube-channel-label') || '');
                    return;
                }
                textHost.remove?.();
            }
            return;
        }
            if (row.querySelector?.('.filtertube-home-byline-split')) return;
        const rawText = normalizeFilterTubeHomeText(row.textContent);
        if (!rawText) return;
        const metadata = filterTubeHomeVideoMetadataPattern();
        const age = filterTubeHomePublishedAgePattern();
        const metaMatch = rawText.match(new RegExp(`(?:^|\\s|[•·|])${metadata}\\b.*$`, 'i')) ||
            rawText.match(new RegExp(`(?:[•·|]\\s*|\\s{2,})(${age})\\b.*$`, 'i'));
        if (!metaMatch || metaMatch.index == null || metaMatch.index <= 0) return;
        const channelText = rawText.slice(0, metaMatch.index).replace(/\s*[•·|]\s*$/, '').trim();
        const metaText = rawText.slice(metaMatch.index).replace(/^\s*[•·|]\s*/, '').trim();
        if (!channelText || !metaText || channelText.length > 90) return;

        row.setAttribute('data-filtertube-home-byline-split', 'true');
        row.classList?.add('filtertube-home-byline-split');
        row.setAttribute('aria-label', `${channelText}. ${metaText}`);
        row.textContent = '';

        const channelLine = document.createElement('span');
        channelLine.className = 'filtertube-home-channel-line';
        channelLine.textContent = channelText;

        const metaLine = document.createElement('span');
        metaLine.className = 'filtertube-home-meta-line';
        metaLine.textContent = metaText;

        row.appendChild(channelLine);
        row.appendChild(metaLine);
        row.setAttribute('data-filtertube-channel-label', channelText);
    } catch (e) {
    }
}

function applyFilterTubeHomeChannelTapTargets() {
    try {
        const cards = document.querySelectorAll(
            'html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] ytm-video-with-context-renderer, ' +
            'html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] ytm-video-card-renderer, ' +
            'html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] ytm-compact-video-renderer, ' +
            'html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] ytm-media-item, ' +
            'html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] .YtmCompactMediaItemHost, ' +
            'html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] .YtmCompactVideoRendererHost, ' +
            'html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] .YtmCompactChannelRendererHost, ' +
            'html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] .ytLockupViewModelWrapper, ' +
            'html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] .ytLockupViewModelHost, ' +
            'html[data-filtertube-mobile-surface="true"][data-filtertube-route-home="true"] ytm-rich-item-renderer'
        );
        cards.forEach(card => {
            try {
                const href = getFilterTubeChannelHrefFromCard(card);
                const row = getFilterTubeHomeChannelRow(card);
                if (!row) return;
                const getPolishSignature = () => [
                    href,
                    row.getAttribute('data-filtertube-channel-label') || '',
                    row.textContent || ''
                ].map(value => normalizeFilterTubeHomeText(String(value || ''))).join('\u0001');
                if (card.getAttribute('data-filtertube-home-polish-signature') === getPolishSignature()) {
                    return;
                }
                // Home cards are still being laid out when YouTube hydrates a
                // feed batch. Only annotate the existing row here; rewriting
                // its text or child tree makes the card reflow after paint.
                if (!href) {
                    row.removeAttribute('data-filtertube-channel-row-clickable');
                    row.removeAttribute('data-filtertube-channel-href');
                    row.removeAttribute('role');
                    row.removeAttribute('tabindex');
                    card.setAttribute('data-filtertube-home-polish-signature', getPolishSignature());
                    return;
                }
                row.setAttribute('data-filtertube-channel-row-clickable', 'true');
                row.setAttribute('data-filtertube-channel-href', href);
                row.setAttribute('role', 'link');
                row.setAttribute('tabindex', '0');
                const label = (
                    row.getAttribute('data-filtertube-channel-label') ||
                    row.querySelector?.('.filtertube-home-channel-line')?.textContent ||
                    row.textContent ||
                    ''
                ).replace(/\s+/g, ' ').trim();
                if (label) row.setAttribute('aria-label', `Open ${label} channel`);
                card.setAttribute('data-filtertube-home-polish-signature', getPolishSignature());
            } catch (e) {
            }
        });
    } catch (e) {
    }
}

function installFilterTubeHomeChannelTapTargetHandler() {
    try {
        const root = document.documentElement;
        if (!root || root.hasAttribute('data-filtertube-home-channel-handler-bound')) return;
        root.setAttribute('data-filtertube-home-channel-handler-bound', 'true');
        const openChannel = event => {
            try {
                const row = event.target?.closest?.('[data-filtertube-channel-row-clickable="true"]');
                if (!row) return;
                if (event.target?.closest?.('a, button, ytm-menu, ytd-menu-renderer, [role="button"]')) return;
                const href = row.getAttribute('data-filtertube-channel-href') || '';
                if (!href) return;
                event.preventDefault?.();
                event.stopPropagation?.();
                window.location.assign(href);
            } catch (e) {
            }
        };
        const openChannelFromKeyboard = event => {
            try {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                openChannel(event);
            } catch (e) {
            }
        };
        document.addEventListener('click', openChannel, true);
        document.addEventListener('keydown', openChannelFromKeyboard, true);
    } catch (e) {
    }
}

function isFilterTubeHomeRoute() {
    try {
        return (document.location?.pathname || '') === '/';
    } catch (e) {
        return false;
    }
}

function isFilterTubeChipFilterRoute() {
    try {
        const path = document.location?.pathname || '';
        return path === '/' || path === '/results';
    } catch (e) {
        return false;
    }
}

function getFilterTubeHomeChipRails() {
    try {
        if (!isFilterTubeHomeRoute()) return [];
        return Array.from(document.querySelectorAll(
            'ytm-chip-cloud-renderer, ytm-feed-filter-chip-bar-renderer, yt-chip-cloud-renderer, ytd-feed-filter-chip-bar-renderer'
        ));
    } catch (e) {
        return [];
    }
}

function getFilterTubeHorizontalScroller(root) {
    try {
        if (!root) return null;
        const preferred = [
            root,
            ...Array.from(root.querySelectorAll(
                '[role="tablist"], ' +
                '#scroll-container, ' +
                '#chips, ' +
                '.chip-container, ' +
                '.chip-cloud-chip-container, ' +
                '.yt-chip-cloud-renderer, ' +
                '.ytm-chip-cloud-renderer'
            ))
        ];
        const candidates = preferred.concat(Array.from(root.querySelectorAll('*')));
        for (let i = 0; i < candidates.length; i++) {
            const candidate = candidates[i];
            if (!candidate) continue;
            if ((candidate.scrollWidth || 0) > (candidate.clientWidth || 0) + 8) {
                return candidate;
            }
        }
    } catch (e) {
    }
    return root || null;
}

function normalizeFilterTubeHomeChipLabel(chip) {
    try {
        return (chip?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
    } catch (e) {
        return '';
    }
}

function getFilterTubeHomeChipFromEvent(event) {
    try {
        return event?.target?.closest?.('yt-chip-cloud-chip-renderer, ytm-chip-cloud-chip-renderer, [role="tab"], chip-shape') || null;
    } catch (e) {
        return null;
    }
}

function restoreFilterTubeHomeChipRailPosition() {
    try {
        if (!isFilterTubeHomeRoute()) return;
        const state = window.__filtertubeHomeChipRailState;
        if (!state) return;
        const rails = getFilterTubeHomeChipRails();
        rails.forEach(rail => {
            try {
                const scroller = getFilterTubeHorizontalScroller(rail);
                if (scroller && Number.isFinite(state.chipScrollLeft)) {
                    const current = Number(scroller.scrollLeft) || 0;
                    // Keep this restoration horizontal-only. scrollIntoView() also
                    // changes the document's vertical scroll position and fights
                    // YouTube's scroll anchoring while infinite-scroll batches land.
                    if (Math.abs(current - state.chipScrollLeft) > 1) {
                        scroller.scrollLeft = state.chipScrollLeft;
                    }
                }
            } catch (e) {
            }
        });
    } catch (e) {
    }
}

function scheduleFilterTubeHomeChipRailRestore() {
    try {
        if (!isFilterTubeHomeRoute()) return;
        const state = window.__filtertubeHomeChipRailState || (window.__filtertubeHomeChipRailState = {});
        if (state.restoreTimer) clearTimeout(state.restoreTimer);
        state.restoreTimer = setTimeout(() => {
            state.restoreTimer = 0;
            restoreFilterTubeHomeChipRailPosition();
        }, 120);
    } catch (e) {
    }
}

function installFilterTubeHomeChipRailReveal() {
    try {
        const root = document.documentElement;
        if (!root || root.hasAttribute('data-filtertube-home-chip-rail-bound')) return;
        root.setAttribute('data-filtertube-home-chip-rail-bound', 'true');
        const chipRailSelector = 'ytm-chip-cloud-renderer, ytm-feed-filter-chip-bar-renderer, yt-chip-cloud-renderer, ytd-feed-filter-chip-bar-renderer';
        const state = window.__filtertubeHomeChipRailState || (window.__filtertubeHomeChipRailState = {
            lastTop: 0,
            hideTimer: 0
        });
        const rememberChipRailPositionFromRail = rail => {
            try {
                const scroller = getFilterTubeHorizontalScroller(rail);
                if (!scroller) return;
                state.chipScrollLeft = Number(scroller.scrollLeft) || 0;
            } catch (e) {
            }
        };
        const rememberChipRailPosition = event => {
            try {
                if (!isFilterTubeHomeRoute()) return;
                const rail = event.target?.closest?.(
                    'ytm-chip-cloud-renderer, ytm-feed-filter-chip-bar-renderer, yt-chip-cloud-renderer, ytd-feed-filter-chip-bar-renderer'
                );
                if (rail) {
                    rememberChipRailPositionFromRail(rail);
                    const chip = getFilterTubeHomeChipFromEvent(event);
                    const label = normalizeFilterTubeHomeChipLabel(chip);
                    if (label) state.selectedChipLabel = label;
                    scheduleFilterTubeHomeChipRailRestore();
                    return;
                }
                const chip = getFilterTubeHomeChipFromEvent(event);
                if (!chip) return;
                const label = normalizeFilterTubeHomeChipLabel(chip);
                if (label) state.selectedChipLabel = label;
                rememberChipRailPositionFromRail(chip.closest?.(
                    'ytm-chip-cloud-renderer, ytm-feed-filter-chip-bar-renderer, yt-chip-cloud-renderer, ytd-feed-filter-chip-bar-renderer'
                ));
                scheduleFilterTubeHomeChipRailRestore();
            } catch (e) {
            }
        };
        const bindChipRailScrollMemory = () => {
            try {
                if (!isFilterTubeHomeRoute()) return;
                getFilterTubeHomeChipRails().forEach(rail => {
                    if (!rail) return;
                    const scroller = getFilterTubeHorizontalScroller(rail);
                    if (!scroller) return;
                    if (scroller.getAttribute?.('data-filtertube-chip-scroll-bound') !== 'true') {
                        scroller.setAttribute?.('data-filtertube-chip-scroll-bound', 'true');
                        scroller.addEventListener('scroll', () => rememberChipRailPositionFromRail(rail), { passive: true });
                    }
                    rail.setAttribute('data-filtertube-chip-rail-scroll-bound', 'true');
                });
            } catch (e) {
            }
        };
        const scheduleChipRailBinding = () => {
            try {
                if (!isFilterTubeHomeRoute() || state.bindTimer) return;
                state.bindTimer = setTimeout(() => {
                    state.bindTimer = 0;
                    bindChipRailScrollMemory();
                }, 100);
            } catch (e) {
            }
        };
        const update = () => {
            try {
                const scrollingElement = document.scrollingElement || document.documentElement || document.body;
                const top = Number(scrollingElement?.scrollTop) || Number(window.pageYOffset) || 0;
                const isHome = (document.location?.pathname || '') === '/';
                const previousTop = state.lastTop || 0;
                const goingUp = top + 8 < previousTop;
                const goingDown = top > previousTop + 16;
                state.lastTop = top;
                if (!isHome || top < 96) {
                    root.removeAttribute('data-filtertube-home-chip-rail-reveal');
                    return;
                }
                if (goingUp) {
                    root.setAttribute('data-filtertube-home-chip-rail-reveal', 'true');
                    if (state.hideTimer) clearTimeout(state.hideTimer);
                    state.hideTimer = setTimeout(() => {
                        root.removeAttribute('data-filtertube-home-chip-rail-reveal');
                        state.hideTimer = 0;
                    }, 2400);
                    return;
                }
                if (goingDown) {
                    root.removeAttribute('data-filtertube-home-chip-rail-reveal');
                }
            } catch (e) {
            }
        };
        document.addEventListener('pointerdown', rememberChipRailPosition, { passive: true, capture: true });
        document.addEventListener('click', rememberChipRailPosition, { passive: true, capture: true });
        window.addEventListener('scroll', update, { passive: true, capture: true });
        document.addEventListener('touchmove', update, { passive: true, capture: true });
        try {
            const observer = new MutationObserver((mutations = []) => {
                // YouTube appends/recycles many nodes per feed batch. Do not
                // schedule a chip pass for ordinary card insertions; only a
                // mutation inside/replacing the chip rail can require rebinding.
                const touchesChipRail = mutations.some(mutation => {
                    const target = mutation?.target;
                    try {
                        if (target?.nodeType === 1 && (
                            target.matches?.(chipRailSelector) ||
                            target.closest?.(chipRailSelector)
                        )) {
                            return true;
                        }
                    } catch (e) {
                    }
                    for (const node of [...(mutation?.addedNodes || []), ...(mutation?.removedNodes || [])]) {
                        if (!node || node.nodeType !== 1) continue;
                        try {
                            if (node.matches?.(chipRailSelector) || node.querySelector?.(chipRailSelector)) return true;
                        } catch (e) {
                        }
                    }
                    return false;
                });
                if (touchesChipRail) scheduleChipRailBinding();
            });
            observer.observe(document.documentElement, { childList: true, subtree: true });
            state.chipRailObserver = observer;
        } catch (e) {
        }
        bindChipRailScrollMemory();
        scheduleChipRailBinding();
    } catch (e) {
    }
}

function applyFilterTubeHomeFeedPolish() {
    if (!isFilterTubeHomeRoute()) {
        try {
            document.documentElement?.removeAttribute?.('data-filtertube-home-chip-rail-reveal');
        } catch (e) {
        }
        return;
    }
    installFilterTubeHomeFeedPolish();
    installFilterTubeHomeChannelTapTargetHandler();
    installFilterTubeHomeChipRailReveal();
    applyFilterTubeHomeChannelTapTargets();
}

// DOM fallback function that processes already-rendered content
async function applyDOMFallback(settings, options = {}) {
    // Settings delivery publishes currentSettings before requesting a DOM pass.
    // Delayed hydration, enrichment and queued passes may still hold an older
    // snapshot; they must not restore its rules or discard verified metadata.
    const effectiveSettings = currentSettings && typeof currentSettings === 'object'
        ? currentSettings : settings;
    if (!effectiveSettings || typeof effectiveSettings !== 'object') return;

    currentSettings = effectiveSettings;
    if (!isFilterTubeFilteringEnabled(effectiveSettings)) {
        releaseDisabledDirectAccessState();
        clearContentControlStyles();
        clearStaleDOMFallbackVisibility();
        const state = window.__filtertubeDomFallbackPerfState || (window.__filtertubeDomFallbackPerfState = {
            hadActiveWork: false,
            lastCleanupTs: 0
        });
        state.hadActiveWork = false;
        state.lastCleanupTs = Date.now();
        return;
    }

    const perf = window.FilterTubePerfDebug;
    const perfEnabled = perf?.enabled?.() === true;
    const perfStartedAt = perfEnabled ? perf.now() : 0;
    const perfRun = {
        route: (() => {
            try { return document.location?.pathname || ''; } catch (e) { return ''; }
        })(),
        mode: options.incrementalHomeCards === true ? 'incremental-home' : 'full',
        requestedCandidates: Array.isArray(options.candidateElements) ? options.candidateElements.length : 0,
        cards: 0,
        forceReprocess: options.forceReprocess === true,
        activeWork: false
    };

    syncCategoryPolicyShellState(effectiveSettings);

    const listMode = (effectiveSettings && effectiveSettings.listMode === 'whitelist') ? 'whitelist' : 'blocklist';

    const runState = window.__filtertubeDomFallbackRunState || (window.__filtertubeDomFallbackRunState = {
        running: false,
        pending: false,
        latestSettings: null,
        latestOptions: null
    });

    runState.latestSettings = effectiveSettings;
    if (runState.running) {
        const priorOptions = runState.latestOptions || {};
        const priorIncremental = priorOptions.incrementalHomeCards === true || priorOptions.incrementalVideoCards === true;
        const nextIncremental = options.incrementalHomeCards === true || options.incrementalVideoCards === true;
        if (priorIncremental && nextIncremental) {
            runState.latestOptions = {
                ...priorOptions,
                ...options,
                candidateElements: Array.from(new Set([
                    ...(Array.isArray(priorOptions.candidateElements) ? priorOptions.candidateElements : []),
                    ...(Array.isArray(options.candidateElements) ? options.candidateElements : [])
                ]))
            };
        } else if (!priorIncremental || !nextIncremental) {
            // A full pass dominates an incremental pass while one is running.
            runState.latestOptions = priorIncremental ? options : priorOptions;
        }
        runState.pending = true;
        return;
    }
    runState.latestOptions = options;
    runState.running = true;

    const yieldToMain = () => {
        // Home feed cards are laid out in a compacting grid. A timer yield lets
        // the browser paint after every chunk of hides, so the surviving cards
        // visibly move several times. Keep Home filtering in one render turn;
        // retain timer yields on heavier non-Home surfaces.
        if (isFilterTubeHomeRoute()) return Promise.resolve();
        return new Promise(resolve => setTimeout(resolve, 0));
    };

    try {

    const supportsHasSelector = (() => {
        try {
            return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('selector(:has(*))');
        } catch (e) {
            return false;
        }
    })();

    const {
        forceReprocess = false,
        preserveScroll = true,
        onlyWhitelistPending = false,
        incrementalHomeCards = false,
        incrementalVideoCards = false,
        candidateElements = null
    } = options;
    const useIncrementalHomeCards = Boolean(
        incrementalHomeCards === true &&
        isFilterTubeHomeRoute() &&
        Array.isArray(candidateElements) &&
        candidateElements.length > 0
    );
    const useIncrementalVideoCards = useIncrementalHomeCards || Boolean(
        incrementalVideoCards === true &&
        ['/watch', '/results'].includes(document.location?.pathname || '') &&
        Array.isArray(candidateElements) && candidateElements.length > 0
    );
    if (enforceCurrentChannelPageDirectAccess(effectiveSettings)) return;
    enforceCurrentWatchOwnerBlock(effectiveSettings);
    syncRouteScopedContentControls(effectiveSettings);
    applyFilterTubeHomeFeedPolish();
    try {
        ensureSearchFiltersUi(effectiveSettings, (document.location?.pathname || '') === '/results');
    } catch (e) { }

    const hasActiveFallbackWork = hasActiveDOMFallbackWork(effectiveSettings);
    perfRun.activeWork = hasActiveFallbackWork || onlyWhitelistPending;
    if (!hasActiveFallbackWork && !onlyWhitelistPending) {
        const state = window.__filtertubeDomFallbackPerfState || (window.__filtertubeDomFallbackPerfState = {
            hadActiveWork: false,
            lastCleanupTs: 0
        });
        const cleanupDue = state.hadActiveWork || forceReprocess || (Date.now() - (state.lastCleanupTs || 0) > 5000);
        if (cleanupDue) {
            clearStaleDOMFallbackVisibility();
            state.lastCleanupTs = Date.now();
        }
        state.hadActiveWork = false;
        // The last search filter was just turned off: bring back its cards and drop its note.
        if (document.querySelector?.('.ft-sf-banner, [data-filtertube-search-filter-hidden]')) {
            try { applySearchFilterExactData(effectiveSettings); } catch (e) { }
        }
        return;
    }
    try {
        const state = window.__filtertubeDomFallbackPerfState || (window.__filtertubeDomFallbackPerfState = {
            hadActiveWork: false,
            lastCleanupTs: 0
        });
        state.hadActiveWork = true;
    } catch (e) {
    }

    const scrollState = window.__filtertubeScrollState || (window.__filtertubeScrollState = {
        lastScrollTs: 0,
        listenerAttached: false
    });
    if (!scrollState.listenerAttached) {
        scrollState.listenerAttached = true;
        try {
            window.addEventListener('scroll', () => {
                scrollState.lastScrollTs = Date.now();
            }, { passive: true, capture: true });
        } catch (e) {
        }
    }

    const now = Date.now();
    const isUserScrolling = now - (scrollState.lastScrollTs || 0) < 150;
    const allowPreserveScroll = preserveScroll && !forceReprocess && !isUserScrolling;
    const runStartedAt = now;

    // Start tracking hide/restore operations
    getFilteringTracker().reset();

    // Removed diagnostic logging - issue identified and fixed
    const scrollingElement = document.scrollingElement || document.documentElement || document.body;
    const previousScrollTop = scrollingElement ? scrollingElement.scrollTop : window.pageYOffset;
    const previousScrollLeft = scrollingElement ? scrollingElement.scrollLeft : window.pageXOffset;
    const previousScrollHeight = scrollingElement ? Number(scrollingElement.scrollHeight) || 0 : 0;
    const previousClientHeight = scrollingElement ? Number(scrollingElement.clientHeight) || 0 : 0;

    try {
        const path = document.location?.pathname || '';
        if (path === '/feed/channels') {
            document.querySelectorAll('[data-filtertube-whitelist-pending="true"], [data-filtertube-hidden], .filtertube-hidden, .filtertube-hidden-shelf').forEach(el => {
                try {
                    toggleVisibility(el, false, '', true);
                } catch (e) {
                }
            });
            return;
        }
    } catch (e) {
    }

    if (listMode === 'whitelist') {
        try {
            const watchTargets = [
                document.querySelector('ytd-watch-metadata'),
                document.querySelector('ytd-video-primary-info-renderer'),
                document.querySelector('ytd-video-secondary-info-renderer')
            ].filter(Boolean);
            watchTargets.forEach(el => toggleVisibility(el, false, '', true));
            document.querySelectorAll('#actions.ytd-watch-metadata, #owner.ytd-watch-metadata, #description.ytd-watch-metadata').forEach(el => {
                toggleVisibility(el, false, '', true);
            });

            // Some watch-page sub-elements get marked whitelist-pending or hidden during SPA swaps.
            // Ensure we clear those flags inside the watch metadata container so the description/
            // channel row/buttons don't get stuck hidden.
            const watchMeta = document.querySelector('ytd-watch-metadata');
            if (watchMeta) {
                watchMeta.querySelectorAll('[data-filtertube-whitelist-pending="true"], [data-filtertube-hidden], .filtertube-hidden, .filtertube-hidden-shelf').forEach(el => {
                    try {
                        toggleVisibility(el, false, '', true);
                    } catch (e) {
                    }
                });
            }
        } catch (e) {
        }
    }

    // Robust DOM-based passes (needed because :has() support varies across browsers and YouTube markup).
    // We run these even if :has() is supported, because they are cheap and ensure consistent behavior.
    try {
        if (effectiveSettings.hideMembersOnly) {
            // 1) Aria-label on titles (most reliable; includes watch sidebar)
            const titleNodes = document.querySelectorAll('#video-title, #video-title-link, .yt-lockup-metadata-view-model__title');
            titleNodes.forEach(titleNode => {
                const aria = (titleNode.getAttribute('aria-label') || '').toLowerCase();
                if (aria.includes('members only') || aria.includes('member-only') || aria.includes('member only')) {
                    const host = titleNode.closest(
                        'ytd-grid-video-renderer, ytd-rich-grid-media, ytd-rich-item-renderer, ' +
                        'ytd-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model, ' +
                        'ytd-playlist-video-renderer, ytd-watch-card-compact-video-renderer'
                    );
                    if (host) {
                        host.style.setProperty('display', 'none', 'important');
                        host.setAttribute('data-filtertube-hidden', 'true');
                        host.setAttribute('data-filtertube-members-only-hidden', 'true');
                    }
                }
            });

            // 1) Badge/aria detection on cards (includes compact/watch sidebar and lockups)
            const membershipBadges = document.querySelectorAll('.yt-badge-shape--membership, [aria-label="Members only"], .badge-style-type-membership, ytd-badge-supported-renderer, .yt-badge-shape');
            membershipBadges.forEach(badge => {
                const text = (badge.textContent || '').toLowerCase();
                const aria = (badge.getAttribute('aria-label') || '').toLowerCase();
                const isMembership = badge.classList.contains('yt-badge-shape--membership') ||
                    text.includes('members only') ||
                    text.includes('member-only') ||
                    aria.includes('members only');
                if (!isMembership) return;

                const host = badge.closest(
                    'ytd-grid-video-renderer, ytd-rich-grid-media, ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model, ytd-playlist-video-renderer'
                );
                if (host) {
                    host.style.setProperty('display', 'none', 'important');
                    host.setAttribute('data-filtertube-hidden', 'true');
                    host.setAttribute('data-filtertube-members-only-hidden', 'true');

                    // A badge proves only this card is members-only, not the
                    // surrounding search section or other cards in its shelf.
                }
            });

            // 2) Shelves/playlists identified by UUMO playlist id or label text
            const membershipLinks = document.querySelectorAll('a[href*="list=UUMO"], a[title="Members-only videos"], a[href*="Members-only videos"]');
            membershipLinks.forEach(link => {
                const shelf = link.closest('ytd-shelf-renderer, ytd-horizontal-list-renderer, ytd-rich-section-renderer, ytd-item-section-renderer');
                if (shelf) {
                    shelf.style.setProperty('display', 'none', 'important');
                    shelf.setAttribute('data-filtertube-hidden', 'true');
                    shelf.setAttribute('data-filtertube-members-only-hidden', 'true');
                }
            });

            // 3) Shelf title fallback
            const memberShelfTitles = document.querySelectorAll('ytd-shelf-renderer h2, ytd-shelf-renderer #title');
            memberShelfTitles.forEach(titleNode => {
                const txt = (titleNode.textContent || '').toLowerCase();
                if (txt.includes('members-only') || txt.includes('members only')) {
                    const shelf = titleNode.closest('ytd-shelf-renderer');
                    if (shelf) {
                        shelf.style.setProperty('display', 'none', 'important');
                        shelf.setAttribute('data-filtertube-hidden', 'true');
                        shelf.setAttribute('data-filtertube-members-only-hidden', 'true');
                    }
                }
            });
        } else {
            // Restore anything we hid for members-only when the toggle is off.
            const previouslyHidden = document.querySelectorAll('[data-filtertube-members-only-hidden]');
            previouslyHidden.forEach(el => {
                el.style.removeProperty('display');
                el.removeAttribute('data-filtertube-hidden');
                el.removeAttribute('data-filtertube-members-only-hidden');
            });
        }

        if (effectiveSettings.hidePlaylistCards) {
            // Hide playlist lockups but exclude Mix/Radio (start_radio=1)
            const lockups = document.querySelectorAll('yt-lockup-view-model.yt-lockup-view-model--collection-stack-2');
            lockups.forEach(lockup => {
                const isRadio = !!lockup.querySelector('a[href*="start_radio=1"]');
                if (isRadio) return;
                const hasStack = !!lockup.querySelector('yt-collections-stack, yt-collection-thumbnail-view-model');
                if (!hasStack) return;
                const a = lockup.querySelector('a[href*="list="]');
                const href = a?.getAttribute('href') || '';
                if (!href.includes('list=')) return;
                lockup.style.setProperty('display', 'none', 'important');
                lockup.setAttribute('data-filtertube-hidden', 'true');

                const shelf = lockup.closest('ytd-shelf-renderer');
                if (shelf) {
                    shelf.style.setProperty('display', 'none', 'important');
                    shelf.setAttribute('data-filtertube-hidden', 'true');
                }
                const horiz = lockup.closest('ytd-horizontal-list-renderer');
                if (horiz) {
                    horiz.style.setProperty('display', 'none', 'important');
                    horiz.setAttribute('data-filtertube-hidden', 'true');
                }
            });
        }

        if (effectiveSettings.hideMixPlaylists && isFilterTubeChipFilterRoute()) {
            // Hide the "Mixes" filter chip on Home when mixes are hidden.
            const chips = document.querySelectorAll('yt-chip-cloud-chip-renderer, ytm-chip-cloud-chip-renderer');
            chips.forEach(chip => {
                const txt = (chip.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
                if (txt === 'mixes') {
                    chip.style.setProperty('display', 'none', 'important');
                    chip.setAttribute('data-filtertube-hidden', 'true');
                }
            });
        } else if (isFilterTubeChipFilterRoute()) {
            // Restore any previously hidden Mixes chip when the toggle is off.
            const hiddenMixChips = document.querySelectorAll('yt-chip-cloud-chip-renderer[data-filtertube-hidden], ytm-chip-cloud-chip-renderer[data-filtertube-hidden]');
            hiddenMixChips.forEach(chip => {
                const txt = (chip.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
                if (txt === 'mixes') {
                    chip.style.removeProperty('display');
                    chip.removeAttribute('data-filtertube-hidden');
                }
            });
        }
    } catch (e) {
    }

    if (effectiveSettings.enabled === false) {
        try {
            clearContentControlStyles();
            document.querySelectorAll('[data-filtertube-hidden], .filtertube-hidden, [data-filtertube-pending-category], [data-filtertube-pending-language], [data-filtertube-category-unavailable], [data-filtertube-pending-upload-date]').forEach(el => {
                toggleVisibility(el, false, '', true);
                try {
                    el.removeAttribute('data-filtertube-pending-category');
                    el.removeAttribute('data-filtertube-pending-language');
                    el.removeAttribute('data-filtertube-pending-language-ts');
                    el.removeAttribute('data-filtertube-category-unavailable');
                    el.removeAttribute('data-filtertube-category-unavailable-message');
                    el.removeAttribute('data-filtertube-pending-upload-date');
                    el.removeAttribute('data-filtertube-pending-category-ts');
                    el.removeAttribute('data-filtertube-pending-upload-date-ts');
                } catch (e) {
                }
            });
        } catch (e) {
        }
        return;
    }

    // 1. Video/Content Filtering
    const videoSelector = (onlyWhitelistPending && listMode === 'whitelist')
        ? `${VIDEO_CARD_SELECTORS}[data-filtertube-whitelist-pending="true"]`
        : VIDEO_CARD_SELECTORS;
    const videoElements = useIncrementalVideoCards
        ? collectFilterTubeVisualCardOwnersFromCandidates(candidateElements, videoSelector)
        : collectFilterTubeVisualCardOwners(videoSelector);
    perfRun.mode = useIncrementalHomeCards ? 'incremental-home' : (useIncrementalVideoCards ? 'incremental-video' : 'full');
    perfRun.cards = videoElements.length;
    const categoryPolicySignature = getCategoryPolicySignature(effectiveSettings);
    const languagePolicySignature = getLanguagePolicySignature(effectiveSettings);
    const isWatchPage = (() => {
        try {
            return (document.location?.pathname || '').startsWith('/watch');
        } catch (e) {
            return false;
        }
    })();

    if (!window.__filtertubePlaylistNavGuardInstalled) {
        window.__filtertubePlaylistNavGuardInstalled = true;
        document.addEventListener('click', (event) => {
            try {
                if (currentSettings?.enabled === false) return;
                const target = event?.target;
                if (!(target instanceof Element)) return;
                const btn = target.closest('.ytp-next-button, .ytp-prev-button');
                if (!btn) return;

                const isWatch = (document.location?.pathname || '').startsWith('/watch');
                const params = new URLSearchParams(document.location?.search || '');
                const isPlaylistWatch = params.has('list');
                if (!isWatch || !isPlaylistWatch) return;
                if (currentSettings?.listMode === 'whitelist') return;

                const playlistPanel = getPlaylistPanelContainer() || document;
                const items = getPlaylistPanelRows(playlistPanel);
                if (items.length === 0) return;

                const selected = items.find(el => isSelectedPlaylistPanelRow(el)) || null;
                if (!selected) return;
                const idx = items.indexOf(selected);
                if (idx < 0) return;

                const state = window.__filtertubePlaylistSkipState || (window.__filtertubePlaylistSkipState = { lastAttemptTs: 0, lastSelectedVideoId: '', lastDirection: 1 });
                const direction = btn.classList.contains('ytp-prev-button') ? -1 : 1;
                state.lastDirection = direction;

                const pickNext = (start, step) => {
                    for (let i = start; i >= 0 && i < items.length; i += step) {
                        const cand = items[i];
                        if (!cand) continue;
                        const candHidden = isExplicitlyHiddenByFilterTube(cand);
                        if (candHidden) continue;
                        const link = cand.querySelector('a[href*="watch?v="]');
                        if (link) return link;
                    }
                    return null;
                };

                const immediate = items[idx + direction];
                const immediateHidden = immediate && isExplicitlyHiddenByFilterTube(immediate);
                if (!immediateHidden) return;

                const targetLink = pickNext(idx + direction, direction);
                if (!targetLink) return;

                event.preventDefault();
                event.stopImmediatePropagation();
                event.stopPropagation();

                try {
                    const video = document.querySelector('video.html5-main-video');
                    if (video && typeof video.pause === 'function') {
                        video.pause();
                    }
                } catch (e) {
                }

                targetLink.click();
            } catch (e) {
            }
        }, true);

    }

    let filterTubeHiddenRowsThisRun = 0;

    try {
        for (let elementIndex = 0; elementIndex < videoElements.length; elementIndex++) {
            const element = videoElements[elementIndex];
            try {
                if (isFilterTubeCommentSurfaceElement(element)) {
                    // Category/content-card filtering does not own comment sheets.
                    // Clear only stale card-category residue; comment author/keyword
                    // visibility remains owned by handleCommentsFallback below.
                    const hadCategoryVisibilityState = Boolean(
                        element.hasAttribute('data-filtertube-pending-category') ||
                        element.hasAttribute('data-filtertube-hidden-by-category') ||
                        element.hasAttribute('data-filtertube-pending-language') ||
                        element.hasAttribute('data-filtertube-hidden-by-language')
                    );
                    element.removeAttribute('data-filtertube-pending-category');
                    element.removeAttribute('data-filtertube-pending-category-ts');
                    element.removeAttribute('data-filtertube-category-unavailable');
                    element.removeAttribute('data-filtertube-category-unavailable-message');
                    element.removeAttribute('data-filtertube-hidden-by-category');
                    element.removeAttribute('data-filtertube-pending-language');
                    element.removeAttribute('data-filtertube-pending-language-ts');
                    element.removeAttribute('data-filtertube-hidden-by-language');
                    element.removeAttribute('data-filtertube-duration');
                    if (hadCategoryVisibilityState) {
                        toggleVisibility(element, false, '', true);
                    }
                    continue;
                }

                const elementTag = (element.tagName || '').toLowerCase();
                const isYtmCompactMediaClassHost = Boolean(element.classList?.contains('YtmCompactMediaItemHost'));
                const isYtmCompactVideoClassHost = Boolean(element.classList?.contains('YtmCompactVideoRendererHost'));
                const isYtmCompactRadioClassHost = Boolean(element.classList?.contains('YtmCompactRadioRendererHost'));
                const isYtmCompactChannelClassHost = Boolean(element.classList?.contains('YtmCompactChannelRendererHost'));
                const isYtmPlaylistPanelV2ClassHost = Boolean(element.classList?.contains('ytmPlaylistPanelVideoRendererV2Host'));
                const isYtmLockupClassHost = Boolean(element.classList?.contains('ytLockupViewModelWrapper') || element.classList?.contains('ytLockupViewModelHost'));
                const isYtmClassContentHost = isYtmCompactMediaClassHost || isYtmCompactVideoClassHost || isYtmCompactRadioClassHost || isYtmCompactChannelClassHost || isYtmPlaylistPanelV2ClassHost || isYtmLockupClassHost;

            try {
                const path = document.location?.pathname || '';
                const isSearchSecondary = path === '/results' && !!element.closest('ytd-secondary-search-container-renderer');
                const isSearchRightRailWatchCard = (
                    elementTag === 'ytd-universal-watch-card-renderer' ||
                    elementTag === 'ytd-watch-card-compact-video-renderer' ||
                    elementTag === 'ytd-watch-card-hero-video-renderer' ||
                    elementTag === 'ytd-watch-card-rhs-panel-video-renderer'
                );
                if (isSearchSecondary && isSearchRightRailWatchCard) {
                    // Continue with normal filtering.
                }
            } catch (e) {
            }

            let hideByCategory = false;
            let pendingCategoryMeta = false;
            let categoryAllowOnlyUnknown = false;
            let categoryFetchScheduled = false;
            let categoryUnknown = false;
            let categoryVideoId = '';
            let resolvedCategoryForState = '';
            try {
                const catFilters = effectiveSettings && typeof effectiveSettings === 'object' ? effectiveSettings.categoryFilters : null;
                const enabled = !!catFilters?.enabled;
                const selected = Array.isArray(catFilters?.selected) ? catFilters.selected : [];
                if (enabled && selected.length > 0) {
                    const mode = catFilters?.mode === 'allow' ? 'allow' : 'block';
                    const videoId = ensureVideoIdForCard(element);
                    categoryVideoId = videoId;
                    const isCategoryEligible = (typeof isCategoryPolicyEligibleVideoElement === 'function')
                        ? isCategoryPolicyEligibleVideoElement(element, videoId)
                        : Boolean(videoId);
                    let categoryRaw = '';
                    if (isCategoryEligible && effectiveSettings.videoMetaMap && typeof effectiveSettings.videoMetaMap === 'object') {
                        categoryRaw = (effectiveSettings.videoMetaMap[videoId]?.category || '').trim();
                    }

                    if (isCategoryEligible && !categoryRaw && typeof scheduleVideoMetaFetch === 'function') {
                        let isVisibleOrNear = false;
                        try {
                            const rect = element.getBoundingClientRect();
                            const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 800;
                            isVisibleOrNear = rect.bottom > 0 && rect.top < viewportHeight;
                        } catch (e) {
                        }
                        if (isVisibleOrNear) {
                            categoryFetchScheduled = scheduleVideoMetaFetch(videoId, {
                                needDuration: false,
                                needDates: false,
                                needCategory: true,
                                priority: 'high'
                            });
                            // Allow-only remains fail-closed even when a lookup is
                            // temporarily suppressed. Block-selected never veils:
                            // the card stays usable and is hidden only once its
                            // official category is a confirmed match (#79).
                            pendingCategoryMeta = mode === 'allow';
                        }
                    }

                    categoryUnknown = isCategoryEligible && !categoryRaw;
                    categoryAllowOnlyUnknown = categoryUnknown && mode === 'allow';

                    if (categoryRaw) {
                        resolvedCategoryForState = categoryRaw;
                        const selectedSet = new Set(selected.map(v => String(v || '').trim().toLowerCase()).filter(Boolean));
                        const categoryKey = categoryRaw.toLowerCase();
                        hideByCategory = (mode === 'allow')
                            ? !selectedSet.has(categoryKey)
                            : selectedSet.has(categoryKey);
                    }
                }
            } catch (e) {
            }
            const categoryWaitState = getCategoryMetadataWaitState(
                element, categoryVideoId, categoryPolicySignature, categoryUnknown,
                categoryAllowOnlyUnknown, categoryFetchScheduled, Date.now(), pendingCategoryMeta
            );
            pendingCategoryMeta = categoryWaitState.pending;
            let hideByLanguage = false;
            let pendingLanguageMeta = false;
            let languageFetchScheduled = false;
            let resolvedLanguageForState = '';
            try {
                const languageFilters = effectiveSettings && typeof effectiveSettings === 'object'
                    ? effectiveSettings.languageFilters
                    : null;
                const selected = Array.isArray(languageFilters?.selected) ? languageFilters.selected : [];
                if (languageFilters?.enabled === true && selected.length > 0) {
                    const mode = languageFilters.mode === 'allow' ? 'allow' : 'block';
                    const videoId = categoryVideoId || ensureVideoIdForCard(element);
                    categoryVideoId = videoId;
                    const eligible = (typeof isCategoryPolicyEligibleVideoElement === 'function')
                        ? isCategoryPolicyEligibleVideoElement(element, videoId)
                        : Boolean(videoId);
                    const languageMeta = eligible ? effectiveSettings.videoMetaMap?.[videoId] : null;
                    const rawLanguage = eligible
                        ? String(languageMeta?.languageCode || '').trim()
                        : '';
                    resolvedLanguageForState = rawLanguage;
                    const languageKey = normalizeLanguageForPolicy(rawLanguage);
                    const languageExplicitlyUnavailable = rawLanguage.toLowerCase() === 'und'
                        && String(languageMeta?.languageSource || '').trim() !== 'player-unavailable';
                    if (eligible && !languageKey && !languageExplicitlyUnavailable && typeof scheduleVideoMetaFetch === 'function') {
                        let isVisibleOrNear = false;
                        try {
                            const rect = element.getBoundingClientRect();
                            const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 800;
                            isVisibleOrNear = rect.bottom > 0 && rect.top < viewportHeight;
                        } catch (e) {
                        }
                        if (isVisibleOrNear) {
                            languageFetchScheduled = scheduleVideoMetaFetch(videoId, {
                                needDuration: false,
                                needDates: false,
                                needCategory: false,
                                needLanguage: true,
                                priority: 'high'
                            });
                            // Keep the card usable while language is unresolved.
                            // Captionless videos may never produce authoritative
                            // audio-language metadata; the queued lookup can still
                            // hide the card later if it resolves as disallowed.
                            pendingLanguageMeta = false;
                        }
                    }
                    if (languageKey) {
                        const selectedSet = new Set(selected.map(normalizeLanguageForPolicy).filter(Boolean));
                        hideByLanguage = mode === 'allow'
                            ? !selectedSet.has(languageKey)
                            : selectedSet.has(languageKey);
                    }
                }
            } catch (e) {
            }
            const alreadyProcessed = element.hasAttribute('data-filtertube-processed');
            const hasWhitelistPending = element.getAttribute('data-filtertube-whitelist-pending') === 'true';
            const uniqueId = element.getAttribute('data-filtertube-unique-id') || (elementTag.startsWith('ytk-') ? ensureVideoIdForCard(element) : extractVideoIdFromCard(element)) || '';
            const lastProcessedId = element.getAttribute('data-filtertube-last-processed-id') || '';
            const lastProcessedMode = element.getAttribute('data-filtertube-last-processed-mode') || '';
            if (!categoryVideoId) {
                categoryVideoId = ensureVideoIdForCard(element);
            }
            if (!resolvedCategoryForState && categoryVideoId) {
                resolvedCategoryForState = String(
                    effectiveSettings.videoMetaMap?.[categoryVideoId]?.category || ''
                ).trim();
            }
            const hideByViews = Boolean(
                /^[a-zA-Z0-9_-]{11}$/.test(categoryVideoId || '')
                && shouldHideElementByViewCount(element, effectiveSettings, effectiveSettings.videoMetaMap?.[categoryVideoId] || {})
            );
            const categoryStateSignature = `${categoryPolicySignature}:${resolvedCategoryForState.toLowerCase()}:${languagePolicySignature}:${resolvedLanguageForState.toLowerCase()}:views:${hideByViews ? 'blocked' : 'visible'}`;
            const lastCategoryStateSignature = element.getAttribute('data-filtertube-last-category-state') || '';
            const contentChanged = alreadyProcessed && uniqueId && lastProcessedId && uniqueId !== lastProcessedId;
            const currentPageMetaForState = getCurrentPageChannelMeta();
            const hasCurrentPageIdentity = Boolean(
                currentPageMetaForState &&
                (currentPageMetaForState.id || currentPageMetaForState.handle || currentPageMetaForState.customUrl)
            );
            const hasStampedIdentityAttr = (
                element.hasAttribute('data-filtertube-channel-id') ||
                element.hasAttribute('data-filtertube-channel-handle') ||
                element.hasAttribute('data-filtertube-channel-custom')
            );
            const isWatchRightRailCard = Boolean(isWatchPage && element.closest('#secondary, ytd-watch-next-secondary-results-renderer'));
            const hasStaleGenericHiddenState = (
                listMode === 'whitelist' &&
                hasCurrentPageIdentity &&
                !hasWhitelistPending &&
                !hasStampedIdentityAttr &&
                (element.classList.contains('filtertube-hidden') || element.hasAttribute('data-filtertube-hidden')) &&
                !hasExplicitHideReasonMarker(element)
            );

            if (hasStaleGenericHiddenState) {
                try {
                    toggleVisibility(element, false, '', true);
                } catch (e) {
                }
                element.removeAttribute('data-filtertube-processed');
                element.removeAttribute('data-filtertube-last-processed-id');
                clearCachedChannelMetadata(element);
            }

            if (alreadyProcessed && hasWhitelistPending) {
                element.removeAttribute('data-filtertube-processed');
                element.removeAttribute('data-filtertube-last-processed-id');
                clearCachedChannelMetadata(element);
            }

            if (alreadyProcessed && !lastProcessedMode) {
                element.removeAttribute('data-filtertube-processed');
                element.removeAttribute('data-filtertube-last-processed-id');
                clearCachedChannelMetadata(element);
            }

            if (alreadyProcessed && lastProcessedMode && lastProcessedMode !== listMode) {
                element.removeAttribute('data-filtertube-processed');
                element.removeAttribute('data-filtertube-last-processed-id');
                clearCachedChannelMetadata(element);
            }

            if (alreadyProcessed && lastCategoryStateSignature !== categoryStateSignature) {
                element.removeAttribute('data-filtertube-processed');
                element.removeAttribute('data-filtertube-last-processed-id');
                clearCachedChannelMetadata(element);
            }

            const cachedVideoId = element.getAttribute('data-filtertube-video-id') || '';
            if (cachedVideoId) {
                try {
                    const extractedVideoId = extractVideoIdFromCard(element) || '';
                    if (extractedVideoId && cachedVideoId !== extractedVideoId) {
                        element.removeAttribute('data-filtertube-processed');
                        element.removeAttribute('data-filtertube-last-processed-id');
                        element.removeAttribute('data-filtertube-duration');
                        element.removeAttribute('data-filtertube-video-id');
                        element.removeAttribute('data-filtertube-unique-id');
                        clearCachedChannelMetadata(element);
                        clearBlockedElementAttributes(element);
                        element.removeAttribute('data-filtertube-hidden-by-channel');
                        element.removeAttribute('data-filtertube-hidden-by-keyword');
                        element.removeAttribute('data-filtertube-hidden-by-duration');
                        element.removeAttribute('data-filtertube-hidden-by-upload-date');
                        element.removeAttribute('data-filtertube-hidden-by-category');
                        element.removeAttribute('data-filtertube-pending-language');
                        element.removeAttribute('data-filtertube-pending-language-ts');
                        element.removeAttribute('data-filtertube-hidden-by-language');
                        element.removeAttribute('data-filtertube-category-unavailable');
                        element.removeAttribute('data-filtertube-category-unavailable-message');
                        element.removeAttribute('data-filtertube-hidden-by-hide-all-shorts');
                        try {
                            toggleVisibility(element, false, '', true);
                        } catch (e) {
                        }
                    }
                } catch (e) {
                }
            }

            if ((forceReprocess || contentChanged) && alreadyProcessed) {
                element.removeAttribute('data-filtertube-processed');
                element.removeAttribute('data-filtertube-last-processed-id');
                clearCachedChannelMetadata(element);
            } else if (contentChanged) {
                clearCachedChannelMetadata(element);
            }

            if (alreadyProcessed && !forceReprocess && !contentChanged &&
                !pendingCategoryMeta && !categoryWaitState.unavailable &&
                !element.hasAttribute('data-filtertube-pending-category') &&
                !element.closest?.('[data-filtertube-pending-category]')) {
                const hasIdentityAttr =
                    element.hasAttribute('data-filtertube-channel-id') ||
                    element.hasAttribute('data-filtertube-channel-handle') ||
                    element.hasAttribute('data-filtertube-channel-custom');
                const canUseCurrentPageIdentity = Boolean(
                    hasCurrentPageIdentity
                );

                // Some surfaces (notably Search + Watch right-rail) render the card first and inject the
                // channel/byline anchor later. In whitelist mode, that can cause the card to be hidden
                // before identity exists and then never re-evaluated. If we now see a real channel link,
                // allow one reprocess pass.
                if (!hasIdentityAttr) {
                    try {
                        const hasChannelLinkNow = !!element.querySelector(
                            'a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]'
                        );
                        if (hasChannelLinkNow) {
                            element.removeAttribute('data-filtertube-processed');
                            element.removeAttribute('data-filtertube-last-processed-id');
                            clearCachedChannelMetadata(element);
                        }
                    } catch (e) {
                    }

                    if (
                        element.hasAttribute('data-filtertube-processed') &&
                        (canUseCurrentPageIdentity || isWatchRightRailCard) &&
                        !hasExplicitHideReasonMarker(element)
                    ) {
                        element.removeAttribute('data-filtertube-processed');
                        element.removeAttribute('data-filtertube-last-processed-id');
                        clearCachedChannelMetadata(element);
                    }
                }

                const wasClearedForReprocess = !element.hasAttribute('data-filtertube-processed');
                if (wasClearedForReprocess) {
                    // Continue with normal processing below.
                } else {

                const hasVideoChannelMap = effectiveSettings.videoChannelMap && typeof effectiveSettings.videoChannelMap === 'object';
                if (!hasIdentityAttr && hasVideoChannelMap) {
                    const fromUniqueId = (uniqueId && /^[a-zA-Z0-9_-]{11}$/.test(uniqueId)) ? uniqueId : '';
                    const videoId = elementTag.startsWith('ytk-')
                        ? ensureVideoIdForCard(element)
                        : (fromUniqueId || extractVideoIdFromCard(element));

                    if (videoId && effectiveSettings.videoChannelMap[videoId]) {
                        element.removeAttribute('data-filtertube-processed');
                        element.removeAttribute('data-filtertube-last-processed-id');
                        clearCachedChannelMetadata(element);
                    } else {
                        // Skip already processed elements to avoid duplicate counting
                        continue;
                    }
                } else {
                    // Skip already processed elements to avoid duplicate counting
                    continue;
                }
                }
            }

            // Extract Metadata
            const titleElement = element.querySelector(
                '#video-title, .ytd-video-meta-block #video-title, h3 a, .metadata-snippet-container #video-title, ' +
                '#video-title-link, .yt-lockup-metadata-view-model-wiz__title, .yt-lockup-metadata-view-model__title, ' +
                '.ytLockupMetadataViewModelTitle, .ytLockupMetadataViewModelHeadingReset, ' +
                '.yt-lockup-metadata-view-model__heading-reset, yt-formatted-string#title, span#title, ' +
                '.media-item-headline, .compact-media-item-headline, .large-media-item-headline, ' +
                '.YtmCompactMediaItemHeadline, .YtmVideoWithContextRendererHeadline, ' +
                '.media-item-headline .yt-core-attributed-string, .compact-media-item-headline .yt-core-attributed-string, ' +
                '.large-media-item-headline .yt-core-attributed-string, .YtmCompactMediaItemHeadline .yt-core-attributed-string, ' +
                'ytm-media-item h3, ytm-compact-video-renderer h3, ytm-video-with-context-renderer h3, ' +
                'ytm-watch-card-hero-video-renderer h3, ytm-watch-card-rich-header-renderer h3, ' +
                'yt-dynamic-text-view-model h1, .yt-page-header-view-model__page-header-title, .dynamicTextViewModelH1, ' +
                '#home-content-text, #content-text, #contentText, ytd-expander#expander, ytm-expander'
                + ', .ytmBackstagePostRendererHostContentText, .ytPostHeaderHostAuthorText'
            );
            const isPlaylistPanelRow = isPlaylistPanelRowElement(element);
            let channelElement = null;
            if (isPlaylistPanelRow) {
                channelElement = element.querySelector(
                    '#byline, #byline-container #byline, ' +
                    '.ytmPlaylistPanelVideoRendererByline, ' +
                    '.ytmPlaylistPanelVideoRendererV2Byline, ' +
                    '.subhead .YtmCompactMediaItemByline:first-child, ' +
                    '.YtmCompactMediaItemByline:first-child, ' +
                    '.compact-media-item-byline, .metadata-row, ' +
                    'ytm-badge-and-byline-renderer'
                );
            }
            if (!channelElement && elementTag === 'ytd-video-renderer') {
                channelElement = element.querySelector(
                    '#channel-info ytd-channel-name a, ' +
                    '#channel-info a[href^="/@"], ' +
                    '#channel-info a[href^="/channel/"], ' +
                    '#channel-info a[href^="/c/"], ' +
                    '#channel-info a[href^="/user/"]'
                );
            }
            if (!channelElement && (elementTag === 'ytd-reel-item-renderer' || elementTag === 'ytm-shorts-lockup-view-model' || elementTag === 'ytm-shorts-lockup-view-model-v2')) {
                channelElement = element.querySelector(
                    '#channel-name a, ' +
                    'ytd-channel-name a, ' +
                    'a[href^="/@"]:not([href*="/shorts"]):not([href*="/watch"]), ' +
                    'a[href^="/channel/"], ' +
                    'a[href^="/c/"], ' +
                    'a[href^="/user/"]'
                );
            }
            if (!channelElement && (
                elementTag === 'ytd-channel-renderer' ||
                elementTag === 'ytd-grid-channel-renderer' ||
                elementTag === 'ytd-universal-watch-card-renderer' ||
                elementTag === 'ytd-watch-card-rich-header-renderer' ||
                elementTag === 'ytd-secondary-search-container-renderer'
            )) {
                channelElement = element.querySelector(
                    '#main-link[href^="/@"], ' +
                    '#main-link[href^="/channel/"], ' +
                    '#main-link[href^="/c/"], ' +
                    '#main-link[href^="/user/"], ' +
                    '#channel-title a[href^="/@"], ' +
                    '#channel-title a[href^="/channel/"], ' +
                    '#channel-title a[href^="/c/"], ' +
                    '#channel-title a[href^="/user/"], ' +
                    '#watch-card-subtitle a[href^="/@"], ' +
                    '#watch-card-subtitle a[href^="/channel/"], ' +
                    '#watch-card-subtitle a[href^="/c/"], ' +
                    '#watch-card-subtitle a[href^="/user/"], ' +
                    'ytd-channel-name a[href^="/@"], ' +
                    'ytd-channel-name a[href^="/channel/"], ' +
                    'ytd-channel-name a[href^="/c/"], ' +
                    'ytd-channel-name a[href^="/user/"], ' +
                    'a[href^="/@"]:not([href*="/watch"]):not([href*="/shorts"]), ' +
                    'a[href^="/channel/UC"], ' +
                    'a[href^="/c/"], ' +
                    'a[href^="/user/"]'
                );
            }
            if (!channelElement && (
                elementTag === 'ytd-post-renderer' ||
                elementTag === 'ytd-backstage-post-renderer' ||
                elementTag === 'ytd-backstage-post-thread-renderer' ||
                elementTag === 'ytm-post-renderer' ||
                elementTag === 'ytm-backstage-post-renderer' ||
                elementTag === 'ytm-backstage-post-thread-renderer' ||
                elementTag === 'ytm-rich-item-renderer' ||
                elementTag === 'ytm-media-item' ||
                elementTag === 'ytm-video-with-context-renderer' ||
                elementTag === 'ytm-video-card-renderer' ||
                elementTag === 'ytm-compact-video-renderer' ||
                elementTag === 'ytm-watch-card-hero-video-renderer' ||
                elementTag === 'ytm-watch-card-rich-header-renderer' ||
                elementTag === 'ytm-playlist-panel-video-renderer' ||
                elementTag === 'ytm-playlist-video-renderer' ||
                elementTag === 'ytm-radio-renderer' ||
                elementTag === 'ytm-compact-radio-renderer' ||
                elementTag === 'ytm-compact-playlist-renderer' ||
                elementTag === 'ytm-channel-renderer' ||
                elementTag === 'ytm-compact-channel-renderer' ||
                elementTag === 'ytm-universal-watch-card-renderer' ||
                isYtmClassContentHost
            )) {
                channelElement = element.querySelector(
                    '#author-text a[href^="/@"], ' +
                    '#author-text a[href^="/channel/"], ' +
                    '#author-text a[href^="/c/"], ' +
                    '#author-text a[href^="/user/"], ' +
                    'a#author-text[href^="/@"], ' +
                    'a#author-text[href^="/channel/"], ' +
                    '#author-name a[href^="/@"], ' +
                    '#author-name a[href^="/channel/"], ' +
                    '#author-name, #author-text, ' +
                    'ytm-channel-thumbnail-with-link-renderer a[href^="/@"], ' +
                    'ytm-channel-thumbnail-with-link-renderer a[href^="/channel/"], ' +
                    'ytm-channel-thumbnail-with-link-renderer a[href^="/c/"], ' +
                    'ytm-channel-thumbnail-with-link-renderer a[href^="/user/"], ' +
                    '.media-channel a[href^="/@"], ' +
                    '.media-channel a[href^="/channel/"], ' +
                    '.media-channel a[href^="/c/"], ' +
                    '.media-channel a[href^="/user/"], ' +
                    '.subhead a[href^="/@"], ' +
                    '.subhead a[href^="/channel/"], ' +
                    '.subhead a[href^="/c/"], ' +
                    '.subhead a[href^="/user/"], ' +
                    'ytm-badge-and-byline-renderer a[href^="/@"], ' +
                    'ytm-badge-and-byline-renderer a[href^="/channel/"], ' +
                    'ytm-badge-and-byline-renderer a[href^="/c/"], ' +
                    'ytm-badge-and-byline-renderer a[href^="/user/"], ' +
                    '.ytm-channel-name a[href^="/@"], ' +
                    '.ytm-channel-name a[href^="/channel/"], ' +
                    '.ytm-channel-name a[href^="/c/"], ' +
                    '.ytm-channel-name a[href^="/user/"], ' +
                    '.YtmBadgeAndBylineRendererItemByline'
                );
            }
            if (!channelElement) {
                channelElement = element.querySelector(
                    '.ytContentMetadataViewModelMetadataRow a[href^="/@"], ' +
                    '.ytContentMetadataViewModelMetadataRow a[href^="/channel/"], ' +
                    '.ytContentMetadataViewModelMetadataRow a[href^="/c/"], ' +
                    '.ytContentMetadataViewModelMetadataRow a[href^="/user/"], ' +
                    '.yt-content-metadata-view-model__metadata-row a[href^="/@"], ' +
                    '.yt-content-metadata-view-model__metadata-row a[href^="/channel/"], ' +
                    '.yt-content-metadata-view-model__metadata-row a[href^="/c/"], ' +
                    '.yt-content-metadata-view-model__metadata-row a[href^="/user/"], ' +
                    '.ytLockupMetadataViewModelMetadata a[href^="/@"], ' +
                    '.ytLockupMetadataViewModelMetadata a[href^="/channel/"], ' +
                    '.ytLockupMetadataViewModelMetadata a[href^="/c/"], ' +
                    '.ytLockupMetadataViewModelMetadata a[href^="/user/"], ' +
                    '.yt-lockup-metadata-view-model__metadata a[href^="/@"], ' +
                    '.yt-lockup-metadata-view-model__metadata a[href^="/channel/"], ' +
                    '.yt-lockup-metadata-view-model__metadata a[href^="/c/"], ' +
                    '.yt-lockup-metadata-view-model__metadata a[href^="/user/"]'
                );
            }
            if (!channelElement) {
                channelElement = element.querySelector(
                    '#channel-name a, ' +
                    '.ytd-channel-name a, ' +
                    'ytd-channel-name a, ' +
                    '#byline-container #byline, ' +
                    '#text, ' +
                    '.ytd-video-owner-renderer a, ' +
                    '.yt-lockup-metadata-view-model-wiz__metadata, ' +
                    '.ytContentMetadataViewModelMetadataText, ' +
                    '.yt-content-metadata-view-model__metadata-text, ' +
                    'yt-formatted-string[slot="subtitle"], ' +
                    '.watch-card-tertiary-text a'
                );
            }
            if (!channelElement && elementTag === 'yt-official-card-view-model') {
                channelElement = element.querySelector(
                    '.yt-page-header-view-model__page-header-content-metadata .yt-content-metadata-view-model__metadata-text, ' +
                    '.yt-page-header-view-model__page-header-content-metadata [role="text"]'
                );
            }
            const channelSubtitleElement = element.querySelector('#watch-card-subtitle, #watch-card-subtitle yt-formatted-string');
            let channelAnchor = (channelElement || channelSubtitleElement)?.closest('a') || element.querySelector(
                'a[href*="/channel/UC"], a[href^="/@"], a[href*="/user/"], a[href*="/c/"], ' +
                '.media-channel a[href^="/@"], .media-channel a[href^="/channel/"], .media-channel a[href^="/c/"], .media-channel a[href^="/user/"], ' +
                '.subhead a[href^="/@"], .subhead a[href^="/channel/"], .subhead a[href^="/c/"], .subhead a[href^="/user/"], ' +
                'ytm-badge-and-byline-renderer a[href^="/@"], ytm-badge-and-byline-renderer a[href^="/channel/"], ytm-badge-and-byline-renderer a[href^="/c/"], ytm-badge-and-byline-renderer a[href^="/user/"], ' +
                '.yt-page-header-view-model__page-header-content-metadata a[href^="/@"], ' +
                '.ytFlexibleActionsViewModelAction a[href^="/@"], .ytFlexibleActionsViewModelAction a[href*="/channel/UC"]'
            );
            if (elementTag === 'yt-official-card-view-model') {
                const officialCardAnchor = element.querySelector('.ytFlexibleActionsViewModelAction a[href^="/@"]');
                if (officialCardAnchor) {
                    channelAnchor = officialCardAnchor;
                }
            }

            let title = titleElement?.textContent?.trim() || '';
            if (!title) {
                const ownAriaLabel = element.getAttribute('aria-label');
                if (ownAriaLabel) {
                    title = ownAriaLabel.trim();
                }
            }
            if (!title) {
                const titleAria = titleElement?.getAttribute?.('aria-label');
                if (titleAria) {
                    title = titleAria.trim();
                }
            }
            if (!title) {
                const labelledById = element.getAttribute('aria-labelledby');
                if (labelledById) {
                    const labelSource = document.getElementById(labelledById.trim());
                    if (labelSource?.textContent) {
                        title = labelSource.textContent.trim();
                    }
                }
            }
            if (!title) {
                const titledAnchor = element.querySelector('a[title]');
                if (titledAnchor?.getAttribute) {
                    const anchorTitle = titledAnchor.getAttribute('title');
                    if (anchorTitle) {
                        title = anchorTitle.trim();
                    }
                }
            }
            if (!title && (
                elementTag === 'ytd-post-renderer' ||
                elementTag === 'ytd-backstage-post-renderer' ||
                elementTag === 'ytd-backstage-post-thread-renderer' ||
                elementTag === 'ytm-post-renderer' ||
                elementTag === 'ytm-backstage-post-renderer' ||
                elementTag === 'ytm-backstage-post-thread-renderer' ||
                elementTag === 'ytm-rich-item-renderer' ||
                elementTag === 'ytm-media-item' ||
                elementTag === 'ytm-video-with-context-renderer' ||
                elementTag === 'ytm-video-card-renderer' ||
                elementTag === 'ytm-compact-video-renderer' ||
                elementTag === 'ytm-watch-card-hero-video-renderer' ||
                elementTag === 'ytm-watch-card-rich-header-renderer' ||
                isYtmCompactMediaClassHost ||
                isYtmCompactVideoClassHost ||
                isYtmCompactRadioClassHost ||
                isYtmLockupClassHost
            )) {
                const mobileTitleAria = element.querySelector(
                    '.YtmCompactMediaItemHeadline .yt-core-attributed-string[aria-label], ' +
                    '.YtmVideoWithContextRendererHeadline .yt-core-attributed-string[aria-label], ' +
                    '.media-item-headline .yt-core-attributed-string[aria-label], ' +
                    '.compact-media-item-headline .yt-core-attributed-string[aria-label], ' +
                    '.large-media-item-headline .yt-core-attributed-string[aria-label], ' +
                    '.yt-core-attributed-string[aria-label]'
                )?.getAttribute?.('aria-label') || '';
                if (mobileTitleAria) {
                    title = mobileTitleAria.trim();
                }
            }
            if (!title && (
                elementTag === 'ytm-channel-renderer' ||
                elementTag === 'ytm-compact-channel-renderer' ||
                elementTag === 'ytm-universal-watch-card-renderer' ||
                elementTag === 'ytm-watch-card-rich-header-renderer' ||
                isYtmCompactChannelClassHost
            )) {
                const mobileChannelTitle = element.querySelector(
                    'h3, h2, .channel-title, .ytm-channel-name, .yt-core-attributed-string, [role="heading"]'
                )?.textContent?.trim() || '';
                if (mobileChannelTitle && !mobileChannelTitle.includes('•')) {
                    title = mobileChannelTitle;
                }
            }
            const channelPrimaryText = channelElement?.textContent?.trim() || '';
            const channelSubtitleText = channelSubtitleElement?.textContent?.trim() || '';
            let channel = [channelPrimaryText, channelSubtitleText].filter(Boolean).join(' | ');
            if (!channel) {
                try {
                    const avatarChannelLabel = element.querySelector(
                        'yt-avatar-shape [aria-label*="Go to channel" i], ' +
                        '.ytSpecAvatarShapeHost[aria-label*="Go to channel" i], ' +
                        '[aria-label*="Go to channel" i][role="button"]'
                    )?.getAttribute?.('aria-label') || '';
                    const avatarChannelName = avatarChannelLabel
                        .replace(/\s+/g, ' ')
                        .replace(/^Go to channel\s+/i, '')
                        .trim();
                    if (
                        avatarChannelName &&
                        !avatarChannelName.startsWith('@') &&
                        !/^UC[\w-]{22}$/i.test(avatarChannelName) &&
                        !/\b(views?|subscribers?|watching|ago)\b/i.test(avatarChannelName)
                    ) {
                        channel = avatarChannelName;
                    }
                } catch (e) {
                }
            }
            if (!channel && (
                elementTag === 'ytm-channel-renderer' ||
                elementTag === 'ytm-compact-channel-renderer' ||
                elementTag === 'ytm-universal-watch-card-renderer' ||
                isYtmCompactChannelClassHost
            )) {
                const mobileHandleText = element.querySelector(
                    'a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"], ' +
                    '.subhead, .secondary-text, .ytm-channel-name, ytm-badge-and-byline-renderer'
                )?.textContent?.trim() || '';
                channel = mobileHandleText || title;
            }
            if (elementTag === 'yt-official-card-view-model') {
                const officialHandleText = (
                    element.querySelector('.yt-page-header-view-model__page-header-content-metadata [role="text"]')?.textContent || ''
                ).trim();
                const officialHandle = normalizeHandleForComparison(officialHandleText);
                const officialTitle = (
                    element.querySelector('.yt-page-header-view-model__page-header-title [role="text"], .dynamicTextViewModelH1 [role="text"]')?.textContent || ''
                ).trim();
                if (officialHandle) {
                    channel = officialHandle;
                } else if (!channel && officialTitle) {
                    channel = officialTitle;
                }
            }

            // YouTube Kids specific extraction from aria-label
            if (!channel && elementTag.startsWith('ytk-')) {
                const labelElement = element.querySelector('[aria-label]') || (element.getAttribute('aria-label') ? element : null);
                const label = labelElement?.getAttribute?.('aria-label') || '';
                if (label) {
                    // Pattern 1: "... by [Channel Name] [Stats/Duration]"
                    const byMatch = label.match(/\s+by\s+(.+?)(?:\s+\d|$)/i);
                    if (byMatch && byMatch[1]) {
                        channel = byMatch[1].trim();
                    }
                    // Pattern 2: "Video [Title] I [Channel Name] I [Duration]"
                    else if (label.includes(' I ')) {
                        const parts = label.split(' I ');
                        if (parts.length >= 2) {
                            channel = parts[1].trim();
                        }
                    }
                    // Pattern 3: "Channel [Name]"
                    else if (label.toLowerCase().startsWith('channel ')) {
                        channel = label.substring(8).trim();
                    }
                    // Pattern 4: Fallback for channel card
                    else if (elementTag === 'ytk-compact-channel-renderer') {
                        channel = label.replace(/^Channel\s+/i, '').trim();
                    }
                }
            }
            if (isPlaylistPanelRow) {
                const compact = extractPlaylistPanelBylineChannelName(
                    channelPrimaryText
                        .split('\n')[0]
                        .trim()
                ) || extractPlaylistPanelBylineChannelName(channelPrimaryText);
                channel = compact;
            }
            if (typeof cleanVideoTitleText === 'function') {
                title = cleanVideoTitleText(title, channel);
            }

            let descriptionText = '';
            try {
                const descEl = element.querySelector(
                    '#description-text, ' +
                    '.metadata-snippet-container, ' +
                    'ytd-text-inline-expander#description, ' +
                    'ytd-text-inline-expander #expanded, ' +
                    '#home-content-text, #content-text, #contentText, ytd-expander#expander, ytm-expander, ' +
                    '.yt-lockup-metadata-view-model-wiz__description, ' +
                    '.yt-lockup-metadata-view-model__description'
                );
                const desc = descEl?.textContent?.trim() || '';
                if (desc) descriptionText = desc;
            } catch (e) {
            }
            const channelHref = channelAnchor?.getAttribute('href') || channelAnchor?.href || '';
            const playlistVideoId = isPlaylistPanelRow ? ensureVideoIdForCard(element) : '';
            const playlistMappedChannelId = (() => {
                if (!playlistVideoId) return '';
                const mapped = effectiveSettings?.videoChannelMap?.[playlistVideoId] || '';
                if (typeof mapped === 'string' && /^UC[\w-]{22}$/i.test(mapped.trim())) {
                    return mapped.trim();
                }
                return '';
            })();
            const playlistHasExplicitChannelHref = Boolean(channelHref && /\/(@|channel\/|c\/|user\/)/i.test(channelHref));
            if (isPlaylistPanelRow && !playlistHasExplicitChannelHref) {
                const stampedId = (element.getAttribute('data-filtertube-channel-id') || '').trim();
                const stampedHandle = (element.getAttribute('data-filtertube-channel-handle') || '').trim();
                const hasNestedStampedIdentity = Boolean(
                    element.querySelector('[data-filtertube-channel-id], [data-filtertube-channel-handle]')
                );
                const shouldPurgeStaleIdentity = Boolean(
                    stampedHandle ||
                    hasNestedStampedIdentity ||
                    (stampedId && (!playlistMappedChannelId || stampedId !== playlistMappedChannelId))
                );
                if (shouldPurgeStaleIdentity) {
                    clearCachedChannelMetadata(element);
                    element.removeAttribute('data-filtertube-channel-custom');
                    element.removeAttribute('data-filtertube-channel-name');
                }
            }

            // Search page: YouTube often places FilterTube-stamped channel attributes on the thumbnail
            // anchor, while the visible channel name link renders later. Include that node so handle/id
            // can be extracted immediately (prevents first-batch whitelist false-negatives).
            let searchThumbAnchor = null;
            if (elementTag === 'ytd-video-renderer') {
                try {
                    searchThumbAnchor = element.querySelector(
                        '#thumbnail a[data-filtertube-channel-handle], ' +
                        '#thumbnail a[data-filtertube-channel-id], ' +
                        'a#thumbnail[data-filtertube-channel-handle], ' +
                        'a#thumbnail[data-filtertube-channel-id], ' +
                        '#thumbnail[data-filtertube-channel-handle], ' +
                        '#thumbnail[data-filtertube-channel-id]'
                    );
                } catch (e) {
                }
            }

            let channelThumbnailAnchor = null;
            if (elementTag === 'ytd-video-renderer') {
                try {
                    channelThumbnailAnchor = element.querySelector(
                        '#channel-info a#channel-thumbnail[data-filtertube-channel-id], ' +
                        '#channel-info a#channel-thumbnail[data-filtertube-channel-handle], ' +
                        '#channel-info a[data-filtertube-channel-id], ' +
                        '#channel-info a[data-filtertube-channel-handle]'
                    );
                } catch (e) {
                }
            }

            const relatedElements = [channelAnchor, channelElement, channelSubtitleElement, searchThumbAnchor, channelThumbnailAnchor];
            let channelMeta = extractChannelMetadataFromElement(element, channel, channelHref, {
                cacheTarget: channelAnchor || element,
                relatedElements
            });
            const currentPageChannelMeta = getCurrentPageChannelMeta();
            if (
                currentPageChannelMeta &&
                !channelMeta.handle &&
                !channelMeta.id &&
                !channelMeta.customUrl
            ) {
                channelMeta = {
                    ...currentPageChannelMeta,
                    ...channelMeta,
                    name: channelMeta.name || currentPageChannelMeta.name || ''
                };
                try {
                    if (channelMeta.handle) {
                        element.setAttribute('data-filtertube-channel-handle', channelMeta.handle);
                    }
                    if (channelMeta.id) {
                        element.setAttribute('data-filtertube-channel-id', channelMeta.id);
                    }
                } catch (e) {
                }
            }
            if (elementTag === 'yt-official-card-view-model') {
                try {
                    if (!channelMeta.handle) {
                        const officialHandleHref = element.querySelector('.ytFlexibleActionsViewModelAction a[href^="/@"]')?.getAttribute('href') || '';
                        const officialHandleText = (
                            element.querySelector('.yt-page-header-view-model__page-header-content-metadata [role="text"]')?.textContent || ''
                        ).trim();
                        const officialHandle = normalizeHandleForComparison(officialHandleText) || normalizeHandleForComparison(officialHandleHref);
                        if (officialHandle) {
                            channelMeta = { ...channelMeta, handle: officialHandle };
                        }
                    }
                    if (!channelMeta.id) {
                        const nestedStampedId = element.querySelector('[data-filtertube-channel-id]')?.getAttribute('data-filtertube-channel-id') || '';
                        if (nestedStampedId && /^UC[\w-]{22}$/i.test(nestedStampedId)) {
                            channelMeta = { ...channelMeta, id: nestedStampedId };
                        }
                    }
                    if (!channelMeta.id) {
                        const nestedChannelHref = element.querySelector('a[href*="/channel/UC"]')?.getAttribute('href') || '';
                        const nestedChannelId = (typeof extractChannelIdFromString === 'function')
                            ? extractChannelIdFromString(nestedChannelHref)
                            : '';
                        if (nestedChannelId) {
                            channelMeta = { ...channelMeta, id: nestedChannelId };
                        }
                    }
                } catch (e) {
                }
            }
            const collaboratorMetas = Array.isArray(extractCollaboratorMetadataFromElement(element))
                ? extractCollaboratorMetadataFromElement(element)
                : [];
            if (
                elementTag === 'ytd-secondary-search-container-renderer' ||
                elementTag === 'ytd-universal-watch-card-renderer' ||
                elementTag === 'ytd-watch-card-rich-header-renderer'
            ) {
                try {
                    const richRoots = [
                        element,
                        element.closest?.('ytd-universal-watch-card-renderer'),
                        element.closest?.('ytd-secondary-search-container-renderer'),
                        element.querySelector?.('ytd-universal-watch-card-renderer'),
                        element.querySelector?.('ytd-watch-card-rich-header-renderer')
                    ].filter(Boolean);
                    const seenRichRoots = new Set();
                    const addRichMeta = (meta) => {
                        if (!meta || typeof meta !== 'object') return;
                        if (!meta.id && !meta.handle && !meta.customUrl && !meta.name) return;
                        const key = [
                            meta.id || '',
                            meta.handle || '',
                            meta.customUrl || '',
                            meta.name || ''
                        ].join('|').toLowerCase();
                        if (!key || seenRichRoots.has(key)) return;
                        seenRichRoots.add(key);
                        collaboratorMetas.push(meta);
                    };
                    richRoots.forEach(root => {
                        if (!root || typeof root.querySelectorAll !== 'function') return;
                        const header = root.matches?.('ytd-watch-card-rich-header-renderer')
                            ? root
                            : root.querySelector('ytd-watch-card-rich-header-renderer');
                        const headerTitle = (
                            header?.querySelector?.('#title, #channel-title, h2, h3, yt-formatted-string[role="text"], [role="heading"]')?.textContent ||
                            ''
                        ).trim();
                        const headerSubtitle = (
                            header?.querySelector?.('#subtitle, #watch-card-subtitle, .subtitle, yt-formatted-string#subtitle')?.textContent ||
                            ''
                        ).trim();

                        const anchors = root.querySelectorAll(
                            'ytd-watch-card-rich-header-renderer a[href^="/@"], ' +
                            'ytd-watch-card-rich-header-renderer a[href^="/channel/"], ' +
                            'ytd-watch-card-rich-header-renderer a[href^="/c/"], ' +
                            'ytd-watch-card-rich-header-renderer a[href^="/user/"], ' +
                            '#watch-card-subtitle a[href^="/@"], ' +
                            '#watch-card-subtitle a[href^="/channel/"], ' +
                            '#watch-card-subtitle a[href^="/c/"], ' +
                            '#watch-card-subtitle a[href^="/user/"], ' +
                            '#header a[href^="/@"], ' +
                            '#header a[href^="/channel/"], ' +
                            '#header a[href^="/c/"], ' +
                            '#header a[href^="/user/"], ' +
                            'a[href^="/channel/UC"], ' +
                            'a[href^="/@"]:not([href*="/watch"]):not([href*="/shorts"]), ' +
                            'a[href^="/c/"], ' +
                            'a[href^="/user/"]'
                        );
                        anchors.forEach(anchor => {
                            const text = (anchor.textContent || headerTitle || headerSubtitle || '').trim();
                            const href = anchor.getAttribute('href') || anchor.href || '';
                            const meta = extractChannelMetadataFromElement(root, text, href, {
                                cacheTarget: anchor,
                                relatedElements: [anchor, header].filter(Boolean)
                            });
                            if (headerTitle && !meta.name) {
                                meta.name = headerTitle;
                            }
                            addRichMeta(meta);
                        });

                        if (headerTitle) {
                            addRichMeta(buildChannelMetadata(headerTitle, ''));
                        }
                        if (headerSubtitle) {
                            addRichMeta(buildChannelMetadata(headerSubtitle, ''));
                        }
                        if (headerTitle || headerSubtitle) {
                            const handle = normalizeHandleForComparison(headerSubtitle) || normalizeHandleForComparison(headerTitle);
                            if (handle) {
                                addRichMeta({
                                    handle,
                                    name: headerTitle || headerSubtitle,
                                    id: '',
                                    customUrl: null
                                });
                            }
                        }
                    });
                } catch (e) {
                }
            }
            try {
                const stampedName = element.getAttribute('data-filtertube-channel-name') || '';
                const inferredName = stampedName || (channelPrimaryText || '').trim() || (channel || '').trim();
                if (inferredName) {
                    channelMeta = { ...channelMeta, name: inferredName };
                }
            } catch (e) {
            }

            if (isPlaylistPanelRow && playlistMappedChannelId) {
                if (channelMeta.id !== playlistMappedChannelId) {
                    channelMeta = { ...channelMeta, id: playlistMappedChannelId };
                }
                try {
                    element.setAttribute('data-filtertube-channel-id', playlistMappedChannelId);
                } catch (e) {
                }
            }

            try {
                const map = effectiveSettings?.channelMap && typeof effectiveSettings.channelMap === 'object'
                    ? effectiveSettings.channelMap
                    : null;
                const rawId = (channelMeta && typeof channelMeta.id === 'string') ? channelMeta.id.trim() : '';
                const rawHandle = (channelMeta && typeof channelMeta.handle === 'string') ? channelMeta.handle.trim() : '';
                if (map && rawId && rawHandle) {
                    const idKey = rawId.toLowerCase();
                    const handleKey = rawHandle.toLowerCase();
                    const fromHandle = typeof map[handleKey] === 'string' ? map[handleKey] : '';
                    const fromId = typeof map[idKey] === 'string' ? map[idKey] : '';

                    if (fromHandle && typeof fromHandle === 'string' && fromHandle.startsWith('UC') && fromHandle !== rawId) {
                        channelMeta = { ...channelMeta, id: fromHandle };
                        try {
                            element.setAttribute('data-filtertube-channel-id', fromHandle);
                        } catch (e) {
                        }
                    } else if (fromId && typeof fromId === 'string' && fromId.startsWith('@') && fromId !== handleKey) {
                        channelMeta = { ...channelMeta, id: '' };
                        try {
                            element.removeAttribute('data-filtertube-channel-id');
                        } catch (e) {
                        }
                    }
                }
            } catch (e) {
            }

            let hideByUploadDate = false;
            let pendingUploadDateMeta = false;
            try {
                const contentFilters = effectiveSettings && typeof effectiveSettings === 'object' ? effectiveSettings.contentFilters : null;
                const uploadSettings = contentFilters && typeof contentFilters === 'object' ? contentFilters.uploadDate : null;
                if (uploadSettings && uploadSettings.enabled) {
                    const parseDateMs = (value) => {
                        if (!value || typeof value !== 'string') return null;
                        const ms = new Date(value).getTime();
                        return Number.isFinite(ms) ? ms : null;
                    };

                    const parseRelativeTimeToTimestamp = (timeText) => {
                        if (!timeText || typeof timeText !== 'string') return null;
                        const text = timeText.toLowerCase().trim();
                        const now = Date.now();
                        const msPerDay = 24 * 60 * 60 * 1000;
                        const patterns = [
                            { regex: /(\d+)\s*(?:year|years|anno|anni|año|años|jahr|jahre|an|ans)\b/, multiplier: 365 * msPerDay },
                            { regex: /(\d+)\s*(?:month|months|mese|mesi|mes|meses|monat|monate|mois)\b/, multiplier: 30 * msPerDay },
                            { regex: /(\d+)\s*(?:week|weeks|settimana|settimane|semana|semanas|woche|wochen|semaine|semaines)\b/, multiplier: 7 * msPerDay },
                            { regex: /(\d+)\s*(?:day|days|giorno|giorni|día|días|tag|tage|jour|jours)\b/, multiplier: msPerDay },
                            { regex: /(\d+)\s*(?:hour|hours|ora|ore|hora|horas|stunde|stunden|heure|heures)\b/, multiplier: 60 * 60 * 1000 },
                            { regex: /(\d+)\s*(?:minute|minutes|minuto|minuti|minuto|minutos|min\.?|minute|minuten)\b/, multiplier: 60 * 1000 },
                            { regex: /(\d+)\s*(?:second|seconds|secondo|secondi|segundo|segundos|sekunde|sekunden|seconde|secondes)\b/, multiplier: 1000 }
                        ];
                        for (const { regex, multiplier } of patterns) {
                            const match = text.match(regex);
                            if (match) {
                                const count = parseInt(match[1], 10);
                                if (!isNaN(count)) {
                                    return now - (count * multiplier);
                                }
                            }
                        }
                        if (
                            text.includes('just now') ||
                            text.includes('moments ago') ||
                            text.includes('proprio ora') ||
                            text.includes('ahora mismo') ||
                            text.includes('gerade eben') ||
                            text.includes("à l'instant")
                        ) {
                            return now - (60 * 1000);
                        }
                        if (text.includes('yesterday') || text.includes('ieri') || text.includes('ayer') || text.includes('gestern') || text.includes('hier')) {
                            return now - msPerDay;
                        }
                        return null;
                    };

                    let didScheduleMetaFetch = false;
                    const resolvePublishTimestamp = () => {
                        const videoId = ensureVideoIdForCard(element);
                        if (videoId && effectiveSettings.videoMetaMap && typeof effectiveSettings.videoMetaMap === 'object') {
                            const meta = effectiveSettings.videoMetaMap[videoId];
                            const candidates = [meta?.uploadDate, meta?.publishDate];
                            for (const raw of candidates) {
                                const ms = parseDateMs(raw);
                                if (ms !== null) return ms;
                            }
                        }

                        const possibleTextNodes = [
                            element.querySelector('#metadata-line'),
                            element.querySelector('.ytd-video-meta-block'),
                            element.querySelector('.yt-lockup-metadata-view-model__metadata'),
                            element.querySelector('.yt-content-metadata-view-model__metadata-row'),
                            element.querySelector('#video-info')
                        ].filter(Boolean);

                        const rawCandidates = [];
                        for (const node of possibleTextNodes) {
                            try {
                                const t = node?.textContent?.trim() || '';
                                if (t) rawCandidates.push(t);
                            } catch (e) {
                            }
                        }
                        try {
                            const aria = element.getAttribute('aria-label') || '';
                            if (aria) rawCandidates.push(aria);
                        } catch (e) {
                        }

                        for (const raw of rawCandidates) {
                            const parts = String(raw || '')
                                .split('•')
                                .map(s => s.trim())
                                .filter(Boolean);
                            const likely = parts.find(p => /ago|yesterday|just now|moments ago/i.test(p)) || '';
                            const relativeCandidate = likely || parts.find(p => /(year|month|week|day|hour|minute|second)/i.test(p)) || '';
                            const ms = parseRelativeTimeToTimestamp(relativeCandidate) ?? parseDateMs(relativeCandidate);
                            if (ms !== null) return ms;
                        }

                        if (videoId && typeof scheduleVideoMetaFetch === 'function') {
                            try {
                                didScheduleMetaFetch = true;
                                scheduleVideoMetaFetch(videoId, { needDuration: false, needDates: true });
                            } catch (e) {
                            }
                        }

                        return null;
                    };

                    const publishTimestamp = resolvePublishTimestamp();
                    const isWatchPlaylistRow = (() => {
                        try {
                            const path = document.location?.pathname || '';
                            if (path !== '/watch') return false;
                            const params = new URLSearchParams(document.location?.search || '');
                            if (!params.has('list')) return false;
                            return isPlaylistPanelRowElement(element);
                        } catch (e) {
                            return false;
                        }
                    })();

                    const condition = uploadSettings.condition || 'newer';
                    if (publishTimestamp !== null) {
                        if (condition === 'newer') {
                            const cutoffMs = parseDateMs(uploadSettings.fromDate);
                            if (cutoffMs !== null) hideByUploadDate = publishTimestamp < cutoffMs;
                        } else if (condition === 'older') {
                            const cutoffMs = parseDateMs(uploadSettings.toDate);
                            if (cutoffMs !== null) hideByUploadDate = publishTimestamp < cutoffMs;
                        } else if (condition === 'between') {
                            let fromMs = parseDateMs(uploadSettings.fromDate);
                            let toMs = parseDateMs(uploadSettings.toDate);
                            if (fromMs !== null && toMs !== null) {
                                if (fromMs > toMs) {
                                    const tmp = fromMs;
                                    fromMs = toMs;
                                    toMs = tmp;
                                }
                                hideByUploadDate = publishTimestamp < fromMs || publishTimestamp > toMs;
                            }
                        }
                    } else if (isWatchPlaylistRow) {
                        let isSelectedRow = false;
                        try {
                            isSelectedRow = isSelectedPlaylistPanelRow(element);
                        } catch (e) {
                        }

                        if (!isSelectedRow) {
                            hideByUploadDate = true;
                        }
                    }
                    // A scheduled upload-date lookup never veils the card. Upload
                    // date hides on a confirmed out-of-range match only, so the
                    // card stays visible and interactive meanwhile (#79); the
                    // metadata response re-runs this pass and hides it on a match.
                }
            } catch (e) {
            }
            try {
                const path = document.location?.pathname || '';
                const isRightRail = !!element.closest('#secondary');
                const isRightRailWatchCardItem = (
                    elementTag === 'ytd-watch-card-compact-video-renderer' ||
                    elementTag === 'ytd-watch-card-hero-video-renderer' ||
                    elementTag === 'ytd-watch-card-rhs-panel-video-renderer'
                );
                const hasChannelIdentityNow = Boolean(channelMeta.handle || channelMeta.id || channelMeta.customUrl);

                if (listMode === 'whitelist' && path === '/results' && isRightRail && isRightRailWatchCardItem && !hasChannelIdentityNow) {
                    const universal = element.closest('ytd-universal-watch-card-renderer');
                    if (universal) {
                        const headerAnchor = universal.querySelector(
                            '#header a[href^="/channel/"], ' +
                            '#header a[href^="/@"], ' +
                            '#header a[href^="/c/"], ' +
                            '#header a[href^="/user/"], ' +
                            'a[href^="/channel/"], a[href^="/@"], a[href^="/c/"], a[href^="/user/"]'
                        );
                        const parentName = headerAnchor?.textContent?.trim() || '';
                        const parentHref = headerAnchor?.getAttribute?.('href') || headerAnchor?.href || '';
                        if (parentHref) {
                            const parentMeta = extractChannelMetadataFromElement(universal, parentName, parentHref, {
                                cacheTarget: headerAnchor || universal,
                                relatedElements: [headerAnchor].filter(Boolean)
                            });
                            if (parentMeta && (parentMeta.handle || parentMeta.id || parentMeta.customUrl)) {
                                channelMeta = {
                                    ...channelMeta,
                                    handle: channelMeta.handle || parentMeta.handle || '',
                                    id: channelMeta.id || parentMeta.id || '',
                                    customUrl: channelMeta.customUrl || parentMeta.customUrl || null
                                };
                            }
                        }
                    }
                }
            } catch (e) {
            }

            try {
                const isShortsLockup = (
                    elementTag === 'ytm-shorts-lockup-view-model' ||
                    elementTag === 'ytm-shorts-lockup-view-model-v2'
                );
                if (isShortsLockup && effectiveSettings.videoChannelMap) {
                    const videoId = ensureVideoIdForCard(element);
                    const mapped = (videoId && effectiveSettings.videoChannelMap[videoId]) ? effectiveSettings.videoChannelMap[videoId] : '';
                    if (mapped && typeof mapped === 'string' && mapped.startsWith('UC') && mapped !== channelMeta.id) {
                        channelMeta = { ...channelMeta, id: mapped };
                        try {
                            element.setAttribute('data-filtertube-channel-id', mapped);
                        } catch (e) {
                        }
                    }
                }
            } catch (e) {
            }

            try {
                const extractedId = (channelMeta && typeof channelMeta.id === 'string') ? channelMeta.id.trim() : '';
                const hrefId = (typeof extractChannelIdFromString === 'function')
                    ? (extractChannelIdFromString(channelHref) || extractChannelIdFromString(channelMeta?.customUrl || '') || '')
                    : '';
                const shouldStamp = extractedId && /^UC[\w-]{22}$/i.test(extractedId) && (!hrefId || hrefId === extractedId);
                if (shouldStamp && !element.hasAttribute('data-filtertube-channel-id')) {
                    element.setAttribute('data-filtertube-channel-id', extractedId);
                }
            } catch (e) {
            }

            // If channel identity is missing, try videoChannelMap lookup (Shorts + playlist panels + other DOM-heavy cards).
            const hasChannelIdentity = Boolean(channelMeta.handle || channelMeta.id || channelMeta.customUrl);
            let mappedChannelId = '';
            if (!hasChannelIdentity && effectiveSettings.videoChannelMap) {
                const videoId = ensureVideoIdForCard(element);
                if (videoId && effectiveSettings.videoChannelMap[videoId]) {
                    mappedChannelId = effectiveSettings.videoChannelMap[videoId];
                    channelMeta = { ...channelMeta, id: mappedChannelId };
                    try {
                        element.setAttribute('data-filtertube-channel-id', mappedChannelId);
                    } catch (e) {
                    }
                }
            }

            // Determine Visibility
            const shortThumbnailAnchor = element.querySelector('#thumbnail[href^="/shorts"], #video-title[href^="/shorts"], a[href^="/shorts/"]');
            const shortOverlay = element.querySelector('ytd-thumbnail-overlay-time-status-renderer[overlay-style="SHORTS"], badge-shape[aria-label="Shorts"]');
            const shortBadgeText = element.querySelector('.yt-badge-shape__text')?.textContent?.trim()?.toLowerCase() || '';
            const shortBadgeDetected = shortBadgeText.includes('short');

            const isShortVideoRenderer = elementTag === 'ytd-video-renderer' && (
                element.hasAttribute('is-shorts-video') ||
                Boolean(shortThumbnailAnchor) ||
                Boolean(shortOverlay) ||
                shortBadgeDetected
            );

            if (isShortVideoRenderer) {
                element.setAttribute('data-filtertube-short', 'true');
            } else {
                element.removeAttribute('data-filtertube-short');
            }

            let hideByDuration = false;
            let durationSeconds = null;
            try {
                const contentFilters = effectiveSettings && typeof effectiveSettings === 'object' ? effectiveSettings.contentFilters : null;
                const durationSettings = contentFilters && typeof contentFilters === 'object' ? contentFilters.duration : null;
                if (durationSettings && durationSettings.enabled && typeof extractVideoDuration === 'function') {
                    durationSeconds = extractVideoDuration(element);

                    if (!(typeof durationSeconds === 'number' && durationSeconds > 0) && effectiveSettings.videoMetaMap && typeof effectiveSettings.videoMetaMap === 'object') {
                        const videoId = ensureVideoIdForCard(element);
                        const meta = (videoId && effectiveSettings.videoMetaMap[videoId]) ? effectiveSettings.videoMetaMap[videoId] : null;
                        const raw = meta?.lengthSeconds;
                        let parsed = null;
                        if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
                            parsed = raw;
                        } else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
                            const num = parseInt(raw.trim(), 10);
                            parsed = Number.isFinite(num) && num > 0 ? num : null;
                        }

                        if (parsed && parsed > 0) {
                            durationSeconds = parsed;
                            try {
                                element.setAttribute('data-filtertube-duration', String(parsed));
                            } catch (e) {
                            }
                        } else {
                            try {
                                const isKidsHost = (() => {
                                    try {
                                        return typeof location !== 'undefined' && String(location.hostname || '').includes('youtubekids.com');
                                    } catch (e) {
                                        return false;
                                    }
                                })();
                                const isKidsCard = elementTag.startsWith('ytk-');
                                if ((isKidsHost || isKidsCard) && videoId && typeof scheduleVideoMetaFetch === 'function') {
                                    scheduleVideoMetaFetch(videoId, { needDuration: true, needDates: false, needCategory: false });
                                }
                            } catch (e) {
                            }
                            try {
                                const href = element.querySelector('a[href]')?.getAttribute('href') || '';
                                const isMixLike = href.includes('start_radio=1')
                                    || !!element.querySelector('a[href*="start_radio=1"]')
                                    || String(element.querySelector('.yt-badge-shape__text')?.textContent || '').trim().toLowerCase() === 'mix';
                                if (isMixLike && videoId && typeof scheduleVideoMetaFetch === 'function') {
                                    scheduleVideoMetaFetch(videoId);
                                }
                            } catch (e) {
                            }
                        }
                    }

                    if (typeof durationSeconds === 'number' && durationSeconds > 0) {
                        const durationMinutes = durationSeconds / 60;
                        const condition = durationSettings.condition || 'between';
                        const min = Number(durationSettings.minMinutes ?? durationSettings.minutes ?? durationSettings.value ?? durationSettings.minutesMin ?? 0) || 0;
                        const max = Number(durationSettings.maxMinutes ?? durationSettings.minutesMax ?? 0) || 0;

                        if (condition === 'longer') {
                            hideByDuration = durationMinutes > min;
                        } else if (condition === 'shorter') {
                            hideByDuration = durationMinutes < min;
                        } else if (max > 0) {
                            const insideRange = durationMinutes >= min && durationMinutes <= max;
                            // FilterTube's normal/default behavior is "only
                            // between" (hide outside). BlockTube imports set
                            // mode=block to hide videos inside the range.
                            hideByDuration = durationSettings.mode === 'block'
                                ? insideRange
                                : !insideRange;
                        }
                    }
                }
            } catch (e) {
            }

            const skipKeywordFiltering = listMode !== 'whitelist' && CHANNEL_ONLY_TAGS.has(elementTag);
            const keywordVideoId = ensureVideoIdForCard(element);
            const keywordVideoMeta = keywordVideoId && effectiveSettings?.videoMetaMap?.[keywordVideoId]
                ? effectiveSettings.videoMetaMap[keywordVideoId]
                : null;
            const keywordTarget = [
                title,
                descriptionText,
                typeof keywordVideoMeta?.shortDescription === 'string' ? keywordVideoMeta.shortDescription : '',
                Array.isArray(keywordVideoMeta?.keywords) ? keywordVideoMeta.keywords.join(' ') : ''
            ].filter(Boolean).join(' ');

            const isKidsHost = (() => {
                try {
                    return typeof location !== 'undefined' && String(location.hostname || '').includes('youtubekids.com');
                } catch (e) {
                    return false;
                }
            })();

            const debugEnabled = (() => {
                try {
                    return !!window.__filtertubeDebug || document.documentElement?.getAttribute('data-filtertube-debug') === 'true';
                } catch (e) {
                    return !!window.__filtertubeDebug;
                }
            })();

            const hasActiveBlockRules = (() => {
                try {
                    const hasChannels = Array.isArray(effectiveSettings.filterChannels) && effectiveSettings.filterChannels.length > 0;
                    const hasKeywords = Array.isArray(effectiveSettings.filterKeywords) && effectiveSettings.filterKeywords.length > 0;
                    return hasChannels || hasKeywords;
                } catch (e) {
                    return false;
                }
            })();

            const hasEnabledContentFilters = (() => {
                try {
                    const cf = effectiveSettings && typeof effectiveSettings === 'object' ? effectiveSettings.contentFilters : null;
                    if (!cf || typeof cf !== 'object') return false;
                    const hasContent = Boolean(
                        cf.duration?.enabled ||
                        cf.uploadDate?.enabled ||
                        cf.uppercase?.enabled ||
                        cf.views?.enabled
                    );

                    const cat = effectiveSettings && typeof effectiveSettings === 'object' ? effectiveSettings.categoryFilters : null;
                    const hasCategory = Boolean(cat?.enabled && Array.isArray(cat?.selected) && cat.selected.length > 0);
                    return hasContent || hasCategory;
                } catch (e) {
                    return false;
                }
            })();

            const keywordPublishTimestamp = (() => {
                try {
                    const keywordRules = listMode === 'whitelist'
                        ? effectiveSettings.whitelistKeywords
                        : effectiveSettings.filterKeywords;
                    if (!hasDateGatedKeywords(keywordRules)) return null;
                    return resolveElementPublishTimestampForKeywords(element, effectiveSettings);
                } catch (e) {
                    return null;
                }
            })();

            const matchesFilters = shouldHideContent(keywordTarget, channel, effectiveSettings, {
                skipKeywords: skipKeywordFiltering,
                channelHref,
                channelMeta,
                collaborators: collaboratorMetas,
                contentTag: isShortVideoRenderer ? 'ytd-video-renderer-short' : elementTag,
                publishTimestamp: keywordPublishTimestamp,
                videoId: keywordVideoId || '',
                expectedCollaboratorCount: Math.max(
                    parseInt(element.getAttribute?.('data-filtertube-expected-collaborators') || '0', 10) || 0,
                    window.FilterTubeIdentity?.collapsedCollaboratorExpectedCount?.(channel) || 0
                )
            });

            // Handle Container Logic (e.g., rich-grid-media inside rich-item)
            let targetToHide = element;
            if (elementTag.startsWith('ytk-')) {
                // YouTube Kids frequently uses component nodes that act like display: contents.
                // In that case, hiding the component itself may not hide the visually-rendered box.
                // Prefer a real layout wrapper when possible.
                const listItem = element.closest('[role="listitem"]');
                if (listItem) {
                    targetToHide = listItem;
                } else {
                    try {
                        const computed = window.getComputedStyle(element);
                        if (computed && computed.display === 'contents' && element.parentElement) {
                            targetToHide = element.parentElement;
                        }
                    } catch (e) {
                    }
                }
            } else if (elementTag === 'ytd-rich-grid-media') {
                const parent = element.closest('ytd-rich-item-renderer, ytd-item-section-renderer');
                if (parent) targetToHide = parent;
            } else if (elementTag === 'yt-lockup-view-model' || elementTag === 'yt-lockup-metadata-view-model') {
                const parent = element.closest('ytd-rich-item-renderer');
                if (parent) targetToHide = parent;
            } else if (elementTag === 'ytd-watch-card-rich-header-renderer') {
                const wrapper = element.closest('ytd-secondary-search-container-renderer, ytd-universal-watch-card-renderer');
                if (wrapper) targetToHide = wrapper;
            } else if (isPlaylistPanelRow) {
                const wrapper = element.closest('ytd-playlist-panel-video-wrapper-renderer');
                if (wrapper) targetToHide = wrapper;
            } else if (elementTag === 'ytm-radio-renderer' || elementTag === 'ytm-compact-radio-renderer' || isYtmCompactRadioClassHost) {
                const wrapper = element.closest('ytm-rich-item-renderer');
                if (wrapper) targetToHide = wrapper;
            }

            let hideReason = `Content: ${title}`;
            let shouldHide = matchesFilters || hideByDuration || hideByUploadDate || hideByCategory || hideByLanguage || hideByViews;
            if (listMode === 'whitelist' && isWatchRightRailCard && matchesFilters) {
                const hasCardIdentity = Boolean(
                    channelMeta?.id ||
                    channelMeta?.handle ||
                    channelMeta?.customUrl ||
                    collaboratorMetas.some(meta => Boolean(meta?.id || meta?.handle || meta?.customUrl))
                );
                const hasCardText = Boolean((keywordTarget || '').trim() || (channel || '').trim());
                if (!hasCardIdentity && !hasCardText) {
                    hideReason = 'Pending whitelist identity';
                    targetToHide.setAttribute('data-filtertube-whitelist-pending', 'true');
                    targetToHide.classList.remove('filtertube-hidden-shelf');
                }
            }
            if (hideByDuration) {
                hideReason = `Duration filter: ${title}`;
            }
            if (hideByUploadDate) {
                hideReason = `Upload date filter: ${title}`;
            }
            if (hideByCategory) {
                hideReason = `Category filter: ${title}`;
            }
            if (hideByLanguage) {
                hideReason = `Language filter: ${title}`;
            }
            if (hideByViews) {
                hideReason = `View count filter: ${title}`;
            }

            if (effectiveSettings.hideMixPlaylists && isFilterTubeMixOrRadioElement(element)) {
                shouldHide = true;
                hideReason = `Mix/radio hidden: ${title || 'Mix / Radio'}`;
                try {
                    targetToHide.setAttribute('data-filtertube-hidden-by-mix-radio', 'true');
                } catch (e) {
                }
            } else {
                try {
                    targetToHide.removeAttribute('data-filtertube-hidden-by-mix-radio');
                } catch (e) {
                }
            }

            const pendingMetaTtlMs = 8000;
            const nowMetaTs = Date.now();
            const categoryUnavailableMeta = categoryWaitState.unavailable;
            try {
                if (pendingUploadDateMeta) {
                    const raw = targetToHide.getAttribute('data-filtertube-pending-upload-date-ts') || '';
                    const prev = raw && /^\d+$/.test(raw) ? parseInt(raw, 10) : 0;
                    if (prev && (nowMetaTs - prev > pendingMetaTtlMs)) {
                        pendingUploadDateMeta = false;
                    }
                }
            } catch (e) {
            }

            const pendingMetaOnly = (pendingCategoryMeta || pendingLanguageMeta || pendingUploadDateMeta) && !shouldHide;
            const categoryUnavailableOnly = categoryUnavailableMeta && !shouldHide;
            try {
                if (pendingMetaOnly && pendingCategoryMeta) {
                    targetToHide.setAttribute('data-filtertube-pending-category', 'true');
                    if (!targetToHide.hasAttribute('data-filtertube-pending-category-ts')) {
                        targetToHide.setAttribute('data-filtertube-pending-category-ts', String(nowMetaTs));
                    }
                    const pendingTimerState = window.__filtertubePendingMetaRecheck || (window.__filtertubePendingMetaRecheck = { timer: 0 });
                    if (!pendingTimerState.timer) {
                        pendingTimerState.timer = setTimeout(() => {
                            pendingTimerState.timer = 0;
                            try {
                                if (typeof applyDOMFallback === 'function') {
                                    applyDOMFallback(null, { preserveScroll: true, forceReprocess: true });
                                }
                            } catch (e) {
                            }
                        }, categoryWaitState.remainingMs + 120);
                    }
                } else {
                    targetToHide.removeAttribute('data-filtertube-pending-category');
                    targetToHide.removeAttribute('data-filtertube-pending-category-ts');
                }
                if (pendingMetaOnly && pendingLanguageMeta) {
                    targetToHide.setAttribute('data-filtertube-pending-language', 'true');
                    if (!targetToHide.hasAttribute('data-filtertube-pending-language-ts')) {
                        targetToHide.setAttribute('data-filtertube-pending-language-ts', String(nowMetaTs));
                    }
                } else {
                    targetToHide.removeAttribute('data-filtertube-pending-language');
                    targetToHide.removeAttribute('data-filtertube-pending-language-ts');
                }
                if (categoryUnavailableOnly) {
                    targetToHide.setAttribute('data-filtertube-category-unavailable', 'true');
                    targetToHide.removeAttribute('data-filtertube-category-unavailable-message');
                } else {
                    targetToHide.removeAttribute('data-filtertube-category-unavailable');
                    targetToHide.removeAttribute('data-filtertube-category-unavailable-message');
                }
                if (pendingMetaOnly && pendingUploadDateMeta) {
                    targetToHide.setAttribute('data-filtertube-pending-upload-date', 'true');
                    const hadTs = targetToHide.hasAttribute('data-filtertube-pending-upload-date-ts');
                    if (!hadTs) {
                        targetToHide.setAttribute('data-filtertube-pending-upload-date-ts', String(nowMetaTs));
                        const pendingTimerState = window.__filtertubePendingMetaRecheck || (window.__filtertubePendingMetaRecheck = { timer: 0 });
                        if (!pendingTimerState.timer) {
                            pendingTimerState.timer = setTimeout(() => {
                                pendingTimerState.timer = 0;
                                try {
                                    if (typeof applyDOMFallback === 'function') {
                                        applyDOMFallback(null, { preserveScroll: true });
                                    }
                                } catch (e) {
                                }
                            }, pendingMetaTtlMs + 120);
                        }
                    }
                } else {
                    targetToHide.removeAttribute('data-filtertube-pending-upload-date');
                    targetToHide.removeAttribute('data-filtertube-pending-upload-date-ts');
                }
            } catch (e) {
            }

            if (pendingMetaOnly) {
                hideReason = pendingCategoryMeta ? 'Pending category metadata' : 'Pending upload date metadata';
            } else if (categoryUnavailableOnly) {
                hideReason = 'Category unavailable in Allow only selected mode';
            }

            if (isKidsHost && listMode === 'blocklist' && !hasActiveBlockRules && !hasEnabledContentFilters && shouldHide) {
                if (debugEnabled) {
                    console.warn('[FilterTube] Fail-open: suppressing hide on Kids blocklist with empty rules', {
                        title,
                        channel,
                        hideByDuration,
                        hideByUploadDate,
                        matchesFilters,
                        hideReason
                    });
                }
                shouldHide = false;
            }

            // Never hide the currently-selected playlist row. Hiding it can trigger
            // repeated Next/autoplay transitions and visible flicker on SPA updates.
            if (isPlaylistPanelRow) {
                let isSelectedRow = false;
                try {
                    isSelectedRow = isSelectedPlaylistPanelRow(element);
                } catch (e) {
                }

                if (isSelectedRow) {
                    // Admission owns the current video's pause/banner. Never hide
                    // its selected row or advance playback as a filtering side effect.
                    shouldHide = false;
                    for (const marker of ['data-filtertube-hidden-by-keyword', 'data-filtertube-hidden-by-hide-all-shorts', 'data-filtertube-hidden-by-duration', 'data-filtertube-hidden-by-upload-date', 'data-filtertube-pending-category', 'data-filtertube-pending-upload-date', 'data-filtertube-pending-category-ts', 'data-filtertube-pending-upload-date-ts']) {
                        targetToHide.removeAttribute(marker);
                    }
                } else {
                    // Sticky-hide for watch-playlist panel rows:
                    // If a row was already hidden, and we can't currently resolve identity, do NOT restore it.
                    // This prevents temporarily restored-but-blocked items from becoming playable during enrichment.
                    const wasHidden = targetToHide.classList.contains('filtertube-hidden') || targetToHide.hasAttribute('data-filtertube-hidden');
                    const identityResolvedNow = Boolean(hasChannelIdentity || mappedChannelId);
                    const hasActiveListFilters = (() => {
                        try {
                            const hasChannels = Array.isArray(effectiveSettings.filterChannels) && effectiveSettings.filterChannels.length > 0;
                            const hasKeywords = Array.isArray(effectiveSettings.filterKeywords) && effectiveSettings.filterKeywords.length > 0;
                            const hasWhitelistPending = Array.isArray(effectiveSettings.whitelistChannels) && effectiveSettings.whitelistChannels.length > 0;
                            return hasChannels || hasKeywords || hasWhitelistPending;
                        } catch (e) {
                            return false;
                        }
                    })();

                    const hasExplicitHiddenMarker = (() => {
                        try {
                            return Boolean(
                                targetToHide.getAttribute('data-filtertube-blocked-channel-id')
                                || targetToHide.getAttribute('data-filtertube-blocked-channel-handle')
                                || targetToHide.getAttribute('data-filtertube-blocked-channel-custom')
                                || targetToHide.getAttribute('data-filtertube-hidden-by-channel')
                                || targetToHide.getAttribute('data-filtertube-hidden-by-keyword')
                                || targetToHide.getAttribute('data-filtertube-hidden-by-duration')
                                || targetToHide.getAttribute('data-filtertube-hidden-by-upload-date')
                                || targetToHide.getAttribute('data-filtertube-hidden-by-category')
                                || targetToHide.getAttribute('data-filtertube-hidden-by-mix-radio')
                                || targetToHide.getAttribute('data-filtertube-hidden-by-hide-all-shorts')
                                || targetToHide.getAttribute('data-filtertube-hidden-by-watch-verdict')
                            );
                        } catch (e) {
                            return false;
                        }
                    })();

                    if (hasActiveListFilters && wasHidden && !identityResolvedNow && !shouldHide && hasExplicitHiddenMarker) {
                        shouldHide = true;
                        hideReason = hideReason || 'Playlist row (pending identity)';
                    }
                }
            }

            if (isShortVideoRenderer) {
                const hideByGlobalShorts = Boolean(effectiveSettings.hideAllShorts);

                if (hideByGlobalShorts) {
                    shouldHide = true;
                    hideReason = 'Shorts hidden globally';
                    targetToHide.setAttribute('data-filtertube-hidden-by-hide-all-shorts', 'true');
                    targetToHide.removeAttribute('data-filtertube-hidden-by-keyword');
                } else {
                    targetToHide.removeAttribute('data-filtertube-hidden-by-hide-all-shorts');

                    if (matchesFilters) {
                        targetToHide.setAttribute('data-filtertube-hidden-by-keyword', 'true');
                    } else {
                        targetToHide.removeAttribute('data-filtertube-hidden-by-keyword');
                    }
                }
            }

            try {
                if (hideByDuration && shouldHide) {
                    targetToHide.setAttribute('data-filtertube-hidden-by-duration', 'true');
                } else {
                    targetToHide.removeAttribute('data-filtertube-hidden-by-duration');
                }
            } catch (e) {
            }

            try {
                if (hideByUploadDate && shouldHide) {
                    targetToHide.setAttribute('data-filtertube-hidden-by-upload-date', 'true');
                } else {
                    targetToHide.removeAttribute('data-filtertube-hidden-by-upload-date');
                }
            } catch (e) {
            }

            try {
                if (hideByCategory && shouldHide) {
                    targetToHide.setAttribute('data-filtertube-hidden-by-category', 'true');
                } else {
                    targetToHide.removeAttribute('data-filtertube-hidden-by-category');
                }
            } catch (e) {
            }

            try {
                if (hideByLanguage && shouldHide) {
                    targetToHide.setAttribute('data-filtertube-hidden-by-language', 'true');
                } else {
                    targetToHide.removeAttribute('data-filtertube-hidden-by-language');
                }
            } catch (e) {
            }

            reconcileFilterTubeCardVisibility(
                targetToHide,
                shouldHide,
                hideReason,
                pendingMetaOnly || categoryUnavailableOnly
            );
            if (shouldHide) {
                filterTubeHiddenRowsThisRun += 1;
            }
            element.setAttribute('data-filtertube-processed', 'true');
            element.setAttribute('data-filtertube-last-processed-mode', listMode);
            element.setAttribute('data-filtertube-last-category-state', categoryStateSignature);
            if (uniqueId) {
                element.setAttribute('data-filtertube-last-processed-id', uniqueId);
            } else {
                element.removeAttribute('data-filtertube-last-processed-id');
            }
            } catch (e) {
            }

            if (elementIndex > 0 && elementIndex % 60 === 0) {
                await yieldToMain();
                if (currentSettings !== effectiveSettings) return;
            }
        }
    } catch (e) {
    }

    if (filterTubeHiddenRowsThisRun > 0) {
        scheduleFilterTubeContinuationNudge(`hidden rows: ${filterTubeHiddenRowsThisRun}`);
    }

    if (useIncrementalVideoCards) {
        return;
    }

    if (onlyWhitelistPending && listMode === 'whitelist') {
        return;
    }

    // Inline survey containers embed filtered videos; hide shell when everything inside is hidden
    try {
        const surveys = document.querySelectorAll('ytd-inline-survey-renderer');
        for (let i = 0; i < surveys.length; i++) {
            const survey = surveys[i];
            const embeddedItems = survey.querySelectorAll('ytd-compact-video-renderer, ytd-video-renderer, ytd-rich-grid-media, ytd-rich-item-renderer');
            if (embeddedItems.length === 0) continue;

            const hasVisibleItem = Array.from(embeddedItems).some(item =>
                !(item.classList.contains('filtertube-hidden') || item.hasAttribute('data-filtertube-hidden'))
            );

            const shouldHideSurvey = !hasVisibleItem;
            // SKIP STATS: This is just a wrapper/container cleanup
            toggleVisibility(survey, shouldHideSurvey, 'Inline Survey Shell', true);

            const sectionContainer = survey.closest('ytd-rich-section-renderer');
            if (sectionContainer) {
                // SKIP STATS: Wrapper cleanup
                toggleVisibility(sectionContainer, shouldHideSurvey, 'Inline Survey Section', true);
            }

            if (i > 0 && i % 40 === 0) {
                await yieldToMain();
                if (currentSettings !== effectiveSettings) return;
            }
        }
    } catch (e) {
    }

    // 2. Chip Filtering (Home/Search chip bars)
    if (isFilterTubeChipFilterRoute()) {
        try {
            const chips = document.querySelectorAll('yt-chip-cloud-chip-renderer, ytm-chip-cloud-chip-renderer');
            for (let i = 0; i < chips.length; i++) {
                const chip = chips[i];
                const label = chip.textContent?.trim() || '';
                const normalizedLabel = label.replace(/\s+/g, ' ').trim().toLowerCase();
                if (effectiveSettings.hideMixPlaylists && normalizedLabel === 'mixes') {
                    toggleVisibility(chip, true, 'Chip: Mixes', true);
                    continue;
                }
                if (listMode === 'whitelist') {
                    toggleVisibility(chip, false, '', true);
                    continue;
                }
                const hideChip = shouldHideContent(label, '', effectiveSettings);
                toggleVisibility(chip, hideChip, `Chip: ${label}`);
                if (i > 0 && i % 60 === 0) {
                    await yieldToMain();
                    if (currentSettings !== effectiveSettings) return;
                }
            }
        } catch (e) {
        }
    }

    // Hide any rich items that ended up empty after filtering to avoid blank cards
    try {
        const richItems = document.querySelectorAll('ytd-rich-item-renderer');
        for (let i = 0; i < richItems.length; i++) {
            const item = richItems[i];
            const contentEl = item.querySelector('#content');
            if (!contentEl) continue;
            const hasVisibleChild = Array.from(contentEl.children).some(child => child.offsetParent !== null);
            if (!hasVisibleChild && !item.hasAttribute('data-filtertube-hidden')) {
                // SKIP STATS: This is container cleanup, not actual content filtering
                // The actual video inside was already counted when it was hidden
                toggleVisibility(item, true, 'Empty Rich Item', true);
            }
            if (i > 0 && i % 60 === 0) {
                await yieldToMain();
                if (currentSettings !== effectiveSettings) return;
            }
        }
    } catch (e) {
    }

    handleHomeFeedFallback(effectiveSettings);

    // 3. Shorts Filtering
    const shortsContainerSelectors = 'grid-shelf-view-model, ytd-rich-shelf-renderer[is-shorts], ytd-reel-shelf-renderer';
    const shortContainers = document.querySelectorAll(shortsContainerSelectors);

    // Also target the Shorts guide entry in the sidebar
    const shortsGuideEntries = document.querySelectorAll('ytd-guide-entry-renderer a[title="Shorts"]');
    const shortsGuideRenderers = Array.from(shortsGuideEntries).map(a => a.closest('ytd-guide-entry-renderer')).filter(Boolean);
    const mobileShortsNavEntries = Array.from(document.querySelectorAll([
        'ytm-pivot-bar-renderer a[href*="/shorts"]',
        'ytm-pivot-bar-item-renderer a[href*="/shorts"]',
        'ytm-pivot-bar-item-renderer',
        'ytm-pivot-bar-renderer [role="tab"]',
        'ytm-pivot-bar-renderer [aria-label*="Shorts"]'
    ].join(','))).map(node => {
        const navItem = node.closest?.('ytm-pivot-bar-item-renderer, [role="tab"], a') || node;
        const href = node.getAttribute?.('href') || node.querySelector?.('a[href]')?.getAttribute?.('href') || '';
        const label = [
            node.getAttribute?.('aria-label') || '',
            node.getAttribute?.('title') || '',
            navItem.getAttribute?.('aria-label') || '',
            navItem.getAttribute?.('title') || '',
            node.textContent || '',
            navItem.textContent || ''
        ].join(' ').toLowerCase();
        return (href.includes('/shorts') || /\bshorts\b/.test(label)) ? navItem : null;
    }).filter(Boolean);

    const allShortsElements = [...shortContainers, ...shortsGuideRenderers, ...mobileShortsNavEntries];

    if (effectiveSettings.hideAllShorts) {
        allShortsElements.forEach(container => {
            container.setAttribute('data-filtertube-hidden-by-hide-all-shorts', 'true');
            container.removeAttribute('data-filtertube-ignore-empty-hide');
            // SKIP STATS: Container hiding - individual shorts inside are counted separately
            toggleVisibility(container, true, 'Hide Shorts container', true);
        });
    } else {
        allShortsElements.forEach(container => {
            if (container.hasAttribute('data-filtertube-hidden-by-hide-all-shorts')) {
                container.removeAttribute('data-filtertube-hidden-by-hide-all-shorts');
                container.setAttribute('data-filtertube-ignore-empty-hide', 'true');
                container.classList.remove('filtertube-hidden-shelf');
                // Only unhide if it's not also hidden by a shelf title
                if (!container.hasAttribute('data-filtertube-hidden-by-shelf-title')) {
                    // SKIP STATS: Container unhiding
                    toggleVisibility(container, false, '', true);
                }
            }
        });
    }

    // Detect Shorts that are rendered as normal video cards (e.g., watch sidebar)
    const disguisedShortsSelectors = 'ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-watch-card-compact-video-renderer';
    try {
        const disguisedCards = document.querySelectorAll(disguisedShortsSelectors);
        for (let i = 0; i < disguisedCards.length; i++) {
            const card = disguisedCards[i];
            // Skip if already marked as a Short
            if (card.getAttribute('data-filtertube-short') === 'true') continue;

        const hrefShort = card.querySelector('a#thumbnail[href*="/shorts/"], a#video-title[href*="/shorts/"], a.yt-simple-endpoint[href*="/shorts/"]');
        const ariaLabel = card.querySelector('#video-title')?.getAttribute('aria-label') || '';
        const overlayStyle = card.querySelector('ytd-thumbnail-overlay-time-status-renderer')?.getAttribute('overlay-style') || '';

        const isShortLike = Boolean(
            hrefShort ||
            (ariaLabel && ariaLabel.toLowerCase().includes('play short')) ||
            (overlayStyle && overlayStyle.toUpperCase().includes('SHORTS'))
        );

            if (isShortLike) {
                card.setAttribute('data-filtertube-short', 'true');
            }
            if (i > 0 && i % 60 === 0) {
                await yieldToMain();
                if (currentSettings !== effectiveSettings) return;
            }
        }
    } catch (e) {
    }

    const shortsSelectors = [
        'ytd-reel-item-renderer',
        'ytm-shorts-lockup-view-model',
        'ytm-shorts-lockup-view-model-v2',
        '.shortsLockupViewModelHost',
        '.ytGridShelfViewModelGridShelfItem',
        'ytd-video-renderer[data-filtertube-short]',
        'ytd-grid-video-renderer[data-filtertube-short]',
        'ytd-compact-video-renderer[data-filtertube-short]',
        'ytd-watch-card-compact-video-renderer[data-filtertube-short]'
    ].join(', ');

    // Helper: robustly extract Shorts videoId from multiple attribute patterns
    function extractShortsVideoId(node) {
        if (!node) return null;

        // 1) Direct data attributes commonly used in yt-lockup
        const directAttrs = ['data-video-id', 'video-id', 'data-videoid'];
        for (const attr of directAttrs) {
            const val = node.getAttribute(attr);
            if (val && /^[a-zA-Z0-9_-]{11}$/.test(val)) return val;
        }

        // 2) Anchors with shorts links
        const linkSelectors = [
            'a[href*="/shorts/"]',
            'a[href^="/shorts/"]',
            'a[href*="shorts/"]'
        ];
        for (const sel of linkSelectors) {
            const link = node.querySelector(sel);
            const href = link?.getAttribute('href') || link?.href || '';
            if (href) {
                const m = href.match(/\/shorts\/([a-zA-Z0-9_-]{11})/);
                if (m && m[1]) return m[1];
            }
        }

        // 3) Any attribute value containing a shorts URL
        for (const attr of node.getAttributeNames ? node.getAttributeNames() : []) {
            const val = node.getAttribute(attr) || '';
            if (typeof val === 'string') {
                const m = val.match(/\/shorts\/([a-zA-Z0-9_-]{11})/);
                if (m && m[1]) return m[1];
            }
        }

        // 4) Fallback: search child anchors generically
        const anyLink = node.querySelector('a[href]');
        const href = anyLink?.getAttribute('href') || anyLink?.href || '';
        const m = href.match(/\/shorts\/([a-zA-Z0-9_-]{11})/);
        if (m && m[1]) return m[1];

        return null;
    }

    try {
        const shortsCards = document.querySelectorAll(shortsSelectors);
        for (let elementIndex = 0; elementIndex < shortsCards.length; elementIndex++) {
            const element = shortsCards[elementIndex];
        let target = element;
        // 1. Check for Desktop container (ytd-rich-item-renderer)
        const richItemParent = element.closest('ytd-rich-item-renderer');
        if (richItemParent) {
            target = richItemParent;
        }
        // 2. Check for Grid Shelf container (The specific issue you found)
        // This div holds the width/margin styles, so we MUST hide this to collapse the gap
        else {
            const gridShelfItem = element.closest('.ytGridShelfViewModelGridShelfItem');
            if (gridShelfItem) {
                target = gridShelfItem;
            }
        }

        let title = '';
        const titleSelectors = [
            '#video-title',
            '.shortsLockupViewModelHostMetadataTitle',
            '.shortsLockupViewModelHostOutsideMetadataTitle',
            'a[title]',
            'h3',
            'yt-formatted-string[role="text"]',
            'span[role="text"]'
        ];

        for (const selector of titleSelectors) {
            const node = element.querySelector(selector);
            const text = node?.textContent?.trim();
            if (text) {
                title = text;
                break;
            }
        }

        if (!title) {
            const ariaLabel = element.getAttribute('aria-label');
            if (ariaLabel) title = ariaLabel.trim();
        }

        // Check if this element was blocked via 3-dot menu (has blocked channel attributes)
        const blockedChannelId = target.getAttribute('data-filtertube-blocked-channel-id');
        const blockedChannelHandle = target.getAttribute('data-filtertube-blocked-channel-handle');
        const blockedChannelCustom = target.getAttribute('data-filtertube-blocked-channel-custom');
        const blockedChannelState = target.getAttribute('data-filtertube-blocked-state');
        const blockedTimestamp = parseInt(target.getAttribute('data-filtertube-blocked-ts') || '0', 10);
        const blockAgeMs = blockedTimestamp ? Date.now() - blockedTimestamp : Number.POSITIVE_INFINITY;

        // If this card was blocked via 3-dot UI, honour pending/confirmed states
        if (blockedChannelId || blockedChannelHandle || blockedChannelCustom) {
            const isStillBlocked = markedChannelIsStillBlocked(effectiveSettings, blockedChannelId, blockedChannelHandle, blockedChannelCustom);

            if (isStillBlocked) {
                // Keep it hidden - mark as confirmed so future passes don't treat it as pending
                markElementAsBlocked(target, {
                    id: blockedChannelId,
                    handle: blockedChannelHandle,
                    customUrl: blockedChannelCustom
                }, 'confirmed');
                toggleVisibility(target, true, `Blocked channel: ${blockedChannelHandle || blockedChannelCustom || blockedChannelId}`);
                continue; // Skip further processing for this element
            } else {
                // If blocklist no longer contains this channel but the state is still pending,
                // keep it hidden for a short grace period to avoid flicker while background saves
                const waitForConfirmation = blockedChannelState === 'pending' && blockAgeMs < 8000;
                if (waitForConfirmation) {
                    toggleVisibility(target, true, `Pending channel block: ${blockedChannelHandle || blockedChannelCustom || blockedChannelId}`);
                    continue;
                }

                // Channel was unblocked, remove the attributes and let normal filtering proceed
                clearBlockedElementAttributes(target);
                // Also clear it on the card itself if the target was a container
                if (target !== element) {
                    clearBlockedElementAttributes(element);
                }

                // Immediately restore visibility so layout snaps back before keyword logic reruns
                toggleVisibility(target, false, '', true);
            }
        }

        const channelAnchor = element.querySelector(
            '#channel-info ytd-channel-name a, ' +
            'ytd-video-meta-block ytd-channel-name a, ' +
            '#byline-container ytd-channel-name a, ' +
            '.ytContentMetadataViewModelMetadataRow a[href^="/@"], ' +
            '.ytContentMetadataViewModelMetadataRow a[href^="/channel/"], ' +
            '.ytContentMetadataViewModelMetadataRow a[href^="/c/"], ' +
            '.ytContentMetadataViewModelMetadataRow a[href^="/user/"], ' +
            '.yt-content-metadata-view-model__metadata-row a[href^="/@"], ' +
            '.yt-content-metadata-view-model__metadata-row a[href^="/channel/"], ' +
            '.yt-content-metadata-view-model__metadata-row a[href^="/c/"], ' +
            '.yt-content-metadata-view-model__metadata-row a[href^="/user/"], ' +
            '.ytLockupMetadataViewModelMetadata a[href^="/@"], ' +
            '.ytLockupMetadataViewModelMetadata a[href^="/channel/"], ' +
            '.ytLockupMetadataViewModelMetadata a[href^="/c/"], ' +
            '.ytLockupMetadataViewModelMetadata a[href^="/user/"], ' +
            '.yt-lockup-metadata-view-model__metadata a[href^="/@"], ' +
            '.yt-lockup-metadata-view-model__metadata a[href^="/channel/"], ' +
            '.yt-lockup-metadata-view-model__metadata a[href^="/c/"], ' +
            '.yt-lockup-metadata-view-model__metadata a[href^="/user/"], ' +
            'a[href^="/channel/UC"], ' +
            'a[href^="/@"], ' +
            'a[href^="/c/"], ' +
            'a[href^="/user/"]'
        );
        const channelText = channelAnchor?.textContent?.trim() || '';
        const channelHref = channelAnchor?.getAttribute('href') || channelAnchor?.href || '';
        let channelMeta = extractChannelMetadataFromElement(element, channelText, channelHref, {
            cacheTarget: channelAnchor || element
        });

        // For Shorts without channel identity, try videoChannelMap lookup
        const hasChannelIdentity = Boolean(channelMeta.handle || channelMeta.id || channelMeta.customUrl);
        if (!hasChannelIdentity && effectiveSettings.videoChannelMap) {
            // Extract videoId from Shorts card (support lockup/home/search variants)
            const videoId = extractShortsVideoId(element);

            if (videoId && effectiveSettings.videoChannelMap[videoId]) {
                // Found channel ID from videoChannelMap
                channelMeta = { ...channelMeta, id: effectiveSettings.videoChannelMap[videoId] };
            }
        }

        const hideByKeywords = shouldHideContent(title, channelText, effectiveSettings, {
            channelHref,
            channelMeta
        });

        if (hideByKeywords) {
            target.setAttribute('data-filtertube-hidden-by-keyword', 'true');
        } else if (!effectiveSettings.hideAllShorts) {
            target.removeAttribute('data-filtertube-hidden-by-keyword');
        }

        const shouldHideShort = effectiveSettings.hideAllShorts || hideByKeywords;
        const reason = effectiveSettings.hideAllShorts ? 'Hide All Shorts' : `Short: ${title || channelText}`;
        toggleVisibility(target, shouldHideShort, reason);
            if (elementIndex > 0 && elementIndex % 60 === 0) {
                await yieldToMain();
                if (currentSettings !== effectiveSettings) return;
            }
        }
    } catch (e) {
    }

    // 4. Comments Filtering
    handleCommentsFallback(effectiveSettings);

    // 4b. Left guide (subscriptions) filtering
    handleGuideSubscriptionsFallback(effectiveSettings);

    // 5. Container Cleanup (Shelves, Grids)
    // Hide shelves if all their items are hidden
    try {
        const shelves = document.querySelectorAll('ytd-shelf-renderer, ytd-rich-shelf-renderer, ytd-reel-shelf-renderer, ytd-item-section-renderer, ytd-horizontal-card-list-renderer, grid-shelf-view-model, yt-section-header-view-model');
        for (let i = 0; i < shelves.length; i++) {
            const shelf = shelves[i];
            if (isFilterTubeCommentSurfaceElement(shelf)) {
                // Comments have their own visibility owner above. Never let the
                // generic empty/all-hidden shelf heuristic collapse the sheet.
                shelf.classList.remove('filtertube-hidden-shelf');
                shelf.removeAttribute('data-filtertube-container-had-children');
                continue;
            }
            const shelfTitle = extractShelfTitle(shelf);
            const path = document.location?.pathname || '';
            const isWatchRailShelf = Boolean(path.startsWith('/watch') && shelf.closest('#secondary, ytd-watch-next-secondary-results-renderer'));
            const shelfTitleText = (shelfTitle || '').toLowerCase();
            const shelfTitleMatches = shelfTitle && (
                (listMode !== 'whitelist' && shouldHideContent(shelfTitle, '', effectiveSettings)) ||
                (listMode === 'whitelist' && path === '/results' && shelfTitleText.includes('people also search for'))
            );

            if (shelfTitleMatches) {
                shelf.setAttribute('data-filtertube-hidden-by-shelf-title', 'true');
                toggleVisibility(shelf, true, `Shelf title: ${shelfTitle}`);
                continue;
            }

            if (shelf.hasAttribute('data-filtertube-hidden-by-shelf-title')) {
                shelf.removeAttribute('data-filtertube-hidden-by-shelf-title');
                toggleVisibility(shelf, false);
            }

            if (listMode === 'whitelist' && isWatchRailShelf) {
                shelf.classList.remove('filtertube-hidden-shelf');
                if (shelf.classList.contains('filtertube-hidden')) {
                    shelf.classList.remove('filtertube-hidden');
                    shelf.removeAttribute('data-filtertube-hidden');
                }
            } else {
                updateContainerVisibility(shelf, 'ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-video-renderer, ytd-reel-item-renderer, ytd-channel-renderer, ytd-grid-channel-renderer, ytd-universal-watch-card-renderer, ytd-secondary-search-container-renderer, yt-lockup-view-model, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-search-refinement-card-renderer, .ytGridShelfViewModelGridShelfItem');
            }

            try {
                const shelfTag = (shelf.tagName || '').toLowerCase();
                if (path === '/' && shelfTag === 'ytd-rich-shelf-renderer') {
                    const isShortsShelf = shelfTitleText.includes('short') || shelf.hasAttribute('is-shorts');
                    if (isShortsShelf && !effectiveSettings.hideAllShorts && !shelf.hasAttribute('data-filtertube-hidden-by-hide-all-shorts')) {
                        const section = shelf.closest('ytd-rich-section-renderer') || shelf;
                        const items = shelf.querySelectorAll('ytd-rich-item-renderer, ytd-reel-item-renderer, yt-lockup-view-model, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2');
                        const hasVisibleItem = Array.from(items).some(item => {
                            if (!item) return false;
                            if (item.classList.contains('filtertube-hidden') || item.classList.contains('filtertube-hidden-shelf')) return false;
                            if (item.hasAttribute('data-filtertube-hidden')) return false;
                            try {
                                const style = window.getComputedStyle(item);
                                if (style && style.display === 'none') return false;
                            } catch (e) {
                            }
                            return true;
                        });

                        if (!hasVisibleItem) {
                            toggleVisibility(section, true, 'Empty Shorts shelf', true);
                        } else {
                            toggleVisibility(section, false, '', true);
                        }
                    }
                }

                if (path === '/results' && shelfTag === 'grid-shelf-view-model') {
                    const isShortsShelf = shelfTitleText.includes('short');
                    if (isShortsShelf && !effectiveSettings.hideAllShorts && !shelf.hasAttribute('data-filtertube-hidden-by-hide-all-shorts')) {
                        const items = shelf.querySelectorAll('.ytGridShelfViewModelGridShelfItem, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-reel-item-renderer');
                        const hasVisibleItem = Array.from(items).some(item => {
                            if (!item) return false;
                            if (item.classList.contains('filtertube-hidden') || item.classList.contains('filtertube-hidden-shelf')) return false;
                            if (item.hasAttribute('data-filtertube-hidden')) return false;
                            return true;
                        });

                        if (!hasVisibleItem) {
                            toggleVisibility(shelf, true, 'Empty Shorts shelf', true);
                        } else {
                            toggleVisibility(shelf, false, '', true);
                        }
                    }
                }
            } catch (e) {
            }

            if (i > 0 && i % 30 === 0) {
                await yieldToMain();
                if (currentSettings !== effectiveSettings) return;
            }
        }
    } catch (e) {
    }

    try {
        const path = document.location?.pathname || '';
        if (path === '/' && listMode === 'whitelist') {
            const items = document.querySelectorAll('ytd-rich-grid-renderer ytd-rich-item-renderer');
            if (items && items.length > 0) {
                const seen = new Map();
                for (const item of items) {
                    if (!item || typeof item.getAttribute !== 'function') continue;
                    const videoId = item.getAttribute('data-filtertube-video-id') || extractVideoIdFromCard(item) || '';
                    if (!videoId) continue;

                    const existing = seen.get(videoId);
                    if (!existing) {
                        seen.set(videoId, item);
                        continue;
                    }

                    const href = item.querySelector('a[href*="watch?v="], a[href^="/shorts/"]')?.getAttribute('href') || '';
                    const existingHref = existing.querySelector('a[href*="watch?v="], a[href^="/shorts/"]')?.getAttribute('href') || '';
                    if (href && existingHref && href !== existingHref) continue;

                    toggleVisibility(item, true, 'Duplicate item', true);
                }
            }
        }
    } catch (e) {
    }

    const currentScrollHeight = scrollingElement ? Number(scrollingElement.scrollHeight) || 0 : 0;
    const currentClientHeight = scrollingElement ? Number(scrollingElement.clientHeight) || 0 : 0;
    const layoutChangedDuringRun = Boolean(
        filterTubeHiddenRowsThisRun > 0 ||
        (previousScrollHeight > 0 && Math.abs(currentScrollHeight - previousScrollHeight) > 4) ||
        (previousClientHeight > 0 && Math.abs(currentClientHeight - previousClientHeight) > 4)
    );

    // When filtering changed the page height, let the browser's scroll anchoring
    // keep the user's viewport with the surviving cards. Re-applying the old
    // absolute offset here makes the grid visibly jump after YouTube compacts a
    // newly loaded batch.
    if (allowPreserveScroll && scrollingElement && !layoutChangedDuringRun) {
        const didScrollDuringRun = (scrollState.lastScrollTs || 0) > runStartedAt;
        const now2 = Date.now();
        const isUserScrollingNow = now2 - (scrollState.lastScrollTs || 0) < 150;
        if (didScrollDuringRun || isUserScrollingNow) {
            // User scrolled while we were processing; do not fight the scroll position.
        } else {
        try {
            if (typeof scrollingElement.scrollTo === 'function') {
                scrollingElement.scrollTo({ top: previousScrollTop, left: previousScrollLeft, behavior: 'auto' });
            } else {
                window.scrollTo(previousScrollLeft, previousScrollTop);
            }
        } catch (e) {
            try {
                window.scrollTo(previousScrollLeft, previousScrollTop);
            } catch (e2) {
            }
        }
        }
    }

    // Log hide/restore summary
    try {
        if (window.__filtertubeDebug) {
            getFilteringTracker().logSummary();
        }
    } catch (e) {
    }

    try {
        enforceCurrentWatchOwnerBlock(effectiveSettings);
    } catch (e) {
    }

    try {
        enforceCurrentWatchCategoryPolicy(effectiveSettings);
    } catch (e) {
    }

    try {
        enforceWatchRailCategoryPolicy(effectiveSettings);
    } catch (e) {
    }

    try {
        applySearchFilterExactData(effectiveSettings);
    } catch (e) {
    }

    } finally {
        if (perfEnabled) {
            const durationMs = perf.now() - perfStartedAt;
            if (durationMs >= 1) {
                perf.log('dom-fallback', {
                    ...perfRun,
                    durationMs: Number(durationMs.toFixed(2)),
                    channelRules: Array.isArray(effectiveSettings.filterChannels) ? effectiveSettings.filterChannels.length : 0,
                    keywordRules: Array.isArray(effectiveSettings.filterKeywords) ? effectiveSettings.filterKeywords.length : 0
                });
            }
        }
        runState.running = false;
        if (runState.pending) {
            runState.pending = false;
            setTimeout(() => applyDOMFallback(runState.latestSettings, runState.latestOptions), 0);
        }
    }
}

// Helper function to check if content should be hidden
const FILTERTUBE_DOM_SHORT_TAGS = new Set([
    'ytd-reel-item-renderer',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
    'ytd-video-renderer-short'
]);

/**
 * The page scan's half of Android's "channel identity pending" (NativeOwnedFilterDecider lines
 * 884-999). 'block', 'allow', 'wait' (hidden until the channel arrives) or null (the channel is
 * known, or the extension keeps its own fallback for an unmatched weak solo card in block mode).
 */
function domPendingChannelIdentityDecision(input) {
    const Identity = window.FilterTubeIdentity;
    if (!Identity || typeof Identity.decidePendingChannelIdentity !== 'function') return null;
    const { title, settings, channelMeta, videoId, tag, skipKeywords, publishTimestamp, listMode } = input;
    if (!videoId || !settings) return null;
    const allowMode = listMode === 'whitelist';
    const isShort = FILTERTUBE_DOM_SHORT_TAGS.has(tag);
    const filterChannels = Array.isArray(settings.filterChannels) ? settings.filterChannels : [];
    const whitelistChannels = Array.isArray(settings.whitelistChannels) ? settings.whitelistChannels : [];
    if (filterChannels.length === 0 && whitelistChannels.length === 0 && !(allowMode && isShort)) return null;
    const layered = settings.listLayered === true;
    const blockedVideo = Array.isArray(settings.blockedVideoIds) && settings.blockedVideoIds.includes(videoId);
    const allowedVideo = Array.isArray(settings.allowedVideoIds) && settings.allowedVideoIds.includes(videoId);
    if (blockedVideo || (!layered && allowedVideo)) return null;
    const channelMap = settings.channelMap || {};
    const blockIndex = getCompiledChannelFilterIndex(settings, filterChannels);
    const allowIndex = getCompiledChannelFilterIndex(settings, whitelistChannels);
    const usable = meta => meta && typeof meta === 'object' && (meta.id || meta.handle || meta.customUrl || meta.name);
    const collaboratorList = (Array.isArray(input.collaborators) ? input.collaborators : []).filter(usable);
    const roster = collaboratorList.length > 0 ? collaboratorList : [channelMeta].filter(usable);
    const strength = Identity.channelIdentityStrength(roster, {
        indexes: [blockIndex, allowIndex],
        channelMap,
        expectedCollaboratorCount: Number(input.expectedCollaboratorCount) || 0
    });
    if (strength === 'strong') return null;
    if (strength === 'weak') {
        try {
            const path = document.location?.pathname || '';
            if (isCreatorChannelPagePath(path) && getCurrentPageChannelMeta()) return null;
        } catch (e) {
        }
    }
    const keywordMatch = keywords => {
        if (skipKeywords || !Array.isArray(keywords) || keywords.length === 0) return false;
        return getCompiledKeywordRegexes(keywords).some(regex =>
            matchesKeyword(regex, title) && keywordDateFilterAllows(regex, publishTimestamp));
    };
    const nameRows = index => !!index && roster.some(meta =>
        (index.blockTubeNameMatcher && matchesFilterTubeDomBlockTubeChannelNameRules(meta.name, index.blockTubeNameMatcher)) ||
        (Array.isArray(index.blockTubeNameRules) && !index.blockTubeNameMatcher &&
            index.blockTubeNameRules.some(rule => matchesFilterTubeDomBlockTubeChannelNameRule(rule, meta))));
    const decision = Identity.decidePendingChannelIdentity({
        layered,
        allowMode,
        isShort,
        blockedKeyword: keywordMatch(settings.filterKeywords),
        allowedKeyword: keywordMatch(settings.whitelistKeywords),
        blockedChannelName: nameRows(blockIndex),
        allowedChannelName: nameRows(allowIndex),
        allowedVideo,
        hasBlockedChannelRules: filterChannels.some(entry => entry && !isFilterTubeDomBlockTubeChannelNameRule(entry))
    });
    if (decision !== 'wait') return decision;
    return (strength === 'resolving' || allowMode || layered) ? 'wait' : null;
}

function shouldHideContent(title, channel, settings, options = {}) {
    const {
        skipKeywords = false,
        channelHref = '',
        channelMeta: providedChannelMeta = null,
        collaborators = [],
        contentTag = '',
        publishTimestamp = null,
        videoId = '',
        expectedCollaboratorCount = 0
    } = options;
    const channelMeta = providedChannelMeta || buildChannelMetadata(channel, channelHref);
    const hasChannelIdentity = Boolean(channelMeta.handle || channelMeta.id || channelMeta.customUrl);

    const listMode = (settings && settings.listMode === 'whitelist') ? 'whitelist' : 'blocklist';
    const logWhitelistDecision = (reason, extra = {}) => {
        try {
            if (listMode !== 'whitelist') return;
            const debugEnabled = (() => {
                try {
                    return !!window.__filtertubeDebug || document.documentElement?.getAttribute('data-filtertube-debug') === 'true';
                } catch (e) {
                    return !!window.__filtertubeDebug;
                }
            })();
            if (!debugEnabled) return;
            console.log('FilterTube Whitelist (DOM):', {
                reason,
                title: (title || '').slice(0, 120),
                channel: (channel || '').slice(0, 120),
                contentTag,
                channelMeta,
                collaborators,
                ...extra
            });
        } catch (e) {
        }
    };
    const tag = (contentTag || '').toLowerCase();
    const isKidsVideoCard = (
        tag === 'ytk-compact-video-renderer' ||
        tag === 'ytk-grid-video-renderer' ||
        tag === 'ytk-video-renderer' ||
        tag === 'ytk-compact-playlist-renderer' ||
        tag === 'ytk-compact-channel-renderer'
    );
    try {
        const path = document.location?.pathname || '';
        if (path === '/feed/channels') {
            return false;
        }
    } catch (e) {
    }

    if (!title && !channel && !hasChannelIdentity && !videoId && (!collaborators || collaborators.length === 0)) {
        // In whitelist mode on Kids, treat identity-less cards as blocked by default.
        // This prevents "indeterminate" Kids suggestions from remaining visible.
        if (listMode === 'whitelist' && isKidsVideoCard) {
            return true;
        }
        return false;
    }
    const isCommentContext = typeof contentTag === 'string' && contentTag.toLowerCase().includes('comment');

    // A parent's "Allow once" (Android AskParentPasses) lets the asked video through before any list rule.
    if (!isCommentContext && videoId && Array.isArray(settings?.askParentPassVideoIds) && settings.askParentPassVideoIds.includes(videoId)) {
        return false;
    }

    // A card whose channel isn't known yet decides like the app (see filter_logic.js
    // _pendingChannelIdentityDecision and FilterTubeIdentity.decidePendingChannelIdentity).
    if (!isCommentContext) {
        const pending = domPendingChannelIdentityDecision({
            title, settings, channelMeta, collaborators, videoId, tag, skipKeywords, publishTimestamp,
            expectedCollaboratorCount, listMode
        });
        if (pending === 'block' || pending === 'wait') {
            logWhitelistDecision(`${pending}:channel_identity_pending`);
            return true;
        }
        if (pending === 'allow') {
            logWhitelistDecision('allow:channel_identity_pending');
            return false;
        }
    }

    // Keep block and allow rules active together in the DOM fallback too. This
    // mirrors the JSON-first evaluator: channel rules outrank keyword rules and
    // allow wins an equal-specificity tie.
    if (!isCommentContext) {
        const ruleSpecificity = (channels, keywords) => {
            const channelList = Array.isArray(channels) ? channels : [];
            if (channelList.length > 0) {
                const channelMap = settings.channelMap || {};
                const index = getCompiledChannelFilterIndex(settings, channelList);
                const candidates = [channelMeta, ...(Array.isArray(collaborators) ? collaborators : [])];
                if (index) {
                    for (const candidate of candidates) {
                        if (candidate && channelMetaMatchesIndex(candidate, index, channelMap)) {
                            return 2;
                        }
                    }
                }
            }
            if (!skipKeywords && Array.isArray(keywords) && keywords.length > 0) {
                const compiled = getCompiledKeywordRegexes(keywords);
                for (const regex of compiled) {
                    if (matchesKeyword(regex, title) && keywordDateFilterAllows(regex, publishTimestamp)) {
                        return 1;
                    }
                }
            }
            return 0;
        };

        const blockSpecificity = videoId && Array.isArray(settings.blockedVideoIds) && settings.blockedVideoIds.includes(videoId)
            ? 3
            : ruleSpecificity(settings.filterChannels, settings.filterKeywords);
        const allowSpecificity = videoId && Array.isArray(settings.allowedVideoIds) && settings.allowedVideoIds.includes(videoId)
            ? 3
            : ruleSpecificity(settings.whitelistChannels, settings.whitelistKeywords);
        if (blockSpecificity > 0 || allowSpecificity > 0) {
            if (settings.listLayered === true) return blockSpecificity > 0 || allowSpecificity === 0;
            return !(allowSpecificity >= blockSpecificity && allowSpecificity > 0);
        }
    }

    if (listMode === 'whitelist' && !isCommentContext) {
        const whitelistChannels = Array.isArray(settings.whitelistChannels) ? settings.whitelistChannels : [];
        const whitelistKeywords = Array.isArray(settings.whitelistKeywords) ? settings.whitelistKeywords : [];

        const hasChannelRules = whitelistChannels.length > 0;
        const hasKeywordRules = !skipKeywords && whitelistKeywords.length > 0;

        if (!hasChannelRules && !hasKeywordRules) return true;

        if (hasKeywordRules) {
            const compiled = getCompiledKeywordRegexes(whitelistKeywords);
            for (const regex of compiled) {
                if (matchesKeyword(regex, title) && keywordDateFilterAllows(regex, publishTimestamp)) {
                    logWhitelistDecision('allow:matched_keyword', { keyword: globalThis.FilterTubeIdentity?.keywordRuleLabel?.(regex) || '' });
                    return false;
                }
            }
        }

        if (hasChannelRules) {
            const channelMap = settings.channelMap || {};
            const index = getCompiledChannelFilterIndex(settings, whitelistChannels);
            if (index) {
                const whitelistMeta = { ...(channelMeta || {}) };
                const identityOnlyMeta = { ...whitelistMeta };
                if (identityOnlyMeta.id || identityOnlyMeta.handle || identityOnlyMeta.customUrl) {
                    identityOnlyMeta.name = '';
                }

                if (channelMetaMatchesIndex(identityOnlyMeta, index, channelMap)) {
                    logWhitelistDecision('allow:matched_channel', { matched: identityOnlyMeta.handle || identityOnlyMeta.customUrl || identityOnlyMeta.id || identityOnlyMeta.name || '' });
                    return false;
                }
                if (!identityOnlyMeta.id && whitelistMeta.name && channelMetaMatchesIndex(whitelistMeta, index, channelMap)) {
                    logWhitelistDecision('allow:matched_channel_name_fallback', { matched: whitelistMeta.name || '' });
                    return false;
                }
                const collaboratorMetas = Array.isArray(collaborators) ? collaborators : [];
                if (collaboratorMetas.length > 0) {
                    for (const collaborator of collaboratorMetas) {
                        const whitelistCollab = collaborator && typeof collaborator === 'object'
                            ? { ...collaborator }
                            : collaborator;
                        const identityOnlyCollab = whitelistCollab && typeof whitelistCollab === 'object'
                            ? { ...whitelistCollab }
                            : whitelistCollab;
                        if (identityOnlyCollab && typeof identityOnlyCollab === 'object' && (identityOnlyCollab.id || identityOnlyCollab.handle || identityOnlyCollab.customUrl)) {
                            identityOnlyCollab.name = '';
                        }
                        if (channelMetaMatchesIndex(identityOnlyCollab, index, channelMap)) {
                            logWhitelistDecision('allow:matched_collaborator', { matched: identityOnlyCollab.handle || identityOnlyCollab.customUrl || identityOnlyCollab.id || identityOnlyCollab.name || '' });
                            return false;
                        }
                        if (
                            whitelistCollab &&
                            typeof whitelistCollab === 'object' &&
                            !identityOnlyCollab?.id &&
                            whitelistCollab.name &&
                            channelMetaMatchesIndex(whitelistCollab, index, channelMap)
                        ) {
                            logWhitelistDecision('allow:matched_collaborator_name_fallback', { matched: whitelistCollab.name || '' });
                            return false;
                        }
                    }
                }

                // Some cards render before channel identity exists. Only fail open on actual
                // creator/channel pages, where the page identity can vouch for the shelf items.
                // On homepage/feed/mobile surfaces, unresolved cards should remain blocked until
                // identity arrives so non-whitelisted channels do not leak through.
                try {
                    const hasNameSignal = Boolean(normalizeChannelNameForComparison(channelMeta?.name || '') || normalizeChannelNameForComparison(channel || ''));
                    const hasCollaboratorIdentity = collaboratorMetas.some(collaborator => Boolean(
                        collaborator && (collaborator.id || collaborator.handle || collaborator.customUrl)
                    ));
                    if (!hasChannelIdentity && !hasNameSignal && !hasCollaboratorIdentity) {
                        const tag = (contentTag || '').toLowerCase();
                        const isLikelyShorts = (
                            tag === 'ytd-reel-item-renderer' ||
                            tag === 'ytm-shorts-lockup-view-model' ||
                            tag === 'ytm-shorts-lockup-view-model-v2' ||
                            tag === 'ytd-video-renderer-short'
                        );

                        if (isKidsVideoCard || isLikelyShorts) {
                            return true;
                        }

                        const path = document.location?.pathname || '';
                        const pageMeta = isCreatorChannelPagePath(path) ? getCurrentPageChannelMeta() : null;
                        if (pageMeta && channelMetaMatchesIndex(pageMeta, index, channelMap)) {
                            logWhitelistDecision('allow:creator_page_whitelisted', { pageMeta });
                            return false;
                        }

                        logWhitelistDecision('block:unresolved_identity');
                        return true;
                    }
                } catch (e) {
                }
            }
        }

        logWhitelistDecision('block:no_whitelist_match');
        return true;
    }

    // Debug logging (disabled by default - set to true for troubleshooting)
    const debugFiltering = false;
    if (debugFiltering && (channelMeta.handle || channelMeta.id)) {
        console.log(`FilterTube DEBUG: Checking "${title.substring(0, 50)}..."`, {
            channelHandle: channelMeta.handle,
            channelId: channelMeta.id,
            hasFilters: settings.filterChannels?.length || 0,
            filterChannelsArray: settings.filterChannels,
            keywords: settings.filterKeywords?.length || 0
        });
    }

    // Keyword filtering
    if (!skipKeywords && settings.filterKeywords && settings.filterKeywords.length > 0) {
        const compiled = getCompiledKeywordRegexes(settings.filterKeywords);
        for (const regex of compiled) {
            const ownerText = regex.__filtertubeTitleOnly === true ? '' : channel;
            if ((matchesKeyword(regex, title) || matchesKeyword(regex, ownerText)) && keywordDateFilterAllows(regex, publishTimestamp)) {
                return true;
            }
        }
    }

    if (settings.filterChannels && settings.filterChannels.length > 0 && !hasChannelIdentity && (!collaborators || collaborators.length === 0)) {
        const tag = (contentTag || '').toLowerCase();
        const isPlaylistPanelItem = isPlaylistPanelRowElement(tag);
        if (isPlaylistPanelItem) {
            const index = getCompiledChannelFilterIndex(settings);
            const candidate = normalizeChannelNameForComparison(channel);
            if (index && candidate && channelMetaMatchesIndex({ name: channel }, index, settings.channelMap || {})) {
                return true;
            }
        }
    }

    // Channel filtering
    if (settings.filterChannels && settings.filterChannels.length > 0 && (hasChannelIdentity || collaborators.length > 0)) {
        const channelMap = settings.channelMap || {};
        const index = getCompiledChannelFilterIndex(settings);
        if (index) {
            // 1. Normal Check (Fast path - direct match or existing channelMap lookup)
            if (hasChannelIdentity && channelMetaMatchesIndex(channelMeta, index, channelMap)) {
                return true;
            }
            const collaboratorMetas = Array.isArray(collaborators) ? collaborators : [];
            if (collaboratorMetas.length > 0) {
                for (const collaborator of collaboratorMetas) {
                    if (channelMetaMatchesIndex(collaborator, index, channelMap)) {
                        return true;
                    }
                }
            }

            // 2. Active Resolution (Safety net for missing mappings)
            // This runs when the blocklist has a Handle (e.g. @shakira)
            // but the content on screen only shows a UC ID (UC...)
            if (channelMeta.id && !channelMeta.handle && Array.isArray(index.unresolvedHandleKeys) && index.unresolvedHandleKeys.length > 0) {
                try {
                    const contentId = normalizeUcIdForComparison(channelMeta.id);
                    if (contentId) {
                        const hasResolvedCache = typeof resolvedHandleCache !== 'undefined' && resolvedHandleCache && typeof resolvedHandleCache.get === 'function';
                        const hasFetchId = typeof fetchIdForHandle === 'function';
                        if (!hasResolvedCache && !hasFetchId) {
                            return false;
                        }

                        const state = window.__filtertubeActiveHandleResolveState || (window.__filtertubeActiveHandleResolveState = { idx: 0, lastTs: 0 });
                        const now = Date.now();
                        if (now - (state.lastTs || 0) > 1500) {
                            state.lastTs = now;
                            const key = index.unresolvedHandleKeys[state.idx % index.unresolvedHandleKeys.length];
                            state.idx = (state.idx + 1) % index.unresolvedHandleKeys.length;
                            const safeKey = String(key || '').trim().replace(/^@+/, '');
                            const isBogusUcAsHandle = /^uc[\w-]{22}$/i.test(safeKey);
                            if (!safeKey || isBogusUcAsHandle) {
                                return false;
                            }
                            const cachedState = hasResolvedCache ? resolvedHandleCache.get(safeKey) : null;
                            if (cachedState && cachedState !== 'PENDING') {
                                if (String(cachedState).toLowerCase() === contentId) {
                                    return true;
                                }
                            } else if (!cachedState && hasFetchId) {
                                const attempts = window.__filtertubeActiveHandleResolveAttempts || (window.__filtertubeActiveHandleResolveAttempts = new Map());
                                const lastAttemptTs = attempts.get(safeKey) || 0;
                                if (now - lastAttemptTs < 10 * 60 * 1000) {
                                    return false;
                                }
                                attempts.set(safeKey, now);
                                if (attempts.size > 500) {
                                    const staleBefore = now - 10 * 60 * 1000;
                                    for (const [attemptKey, attemptTs] of attempts) {
                                        if (attemptTs < staleBefore || attempts.size > 500) {
                                            attempts.delete(attemptKey);
                                        }
                                        if (attempts.size <= 400) break;
                                    }
                                }
                                // DOM fallback runs often and should not trigger page-context
                                // /@handle/about fetches; YouTube can redirect those through
                                // CORS-blocked pages. Use the background resolver so UC-only
                                // block rows can still hide handle-only DOM cards.
                                fetchIdForHandle(`@${safeKey}`, { skipNetwork: true, backgroundOnly: true });
                            }
                        }
                    }
                } catch (e) {
                }
            }
        }
    }

    return false;
}

function installFilterTubeRoutineConsoleGate() {
    try {
        if (globalThis.__filterTubeRoutineConsoleGateInstalled) return;
        const originalLog = typeof console?.log === 'function' ? console.log.bind(console) : null;
        const originalInfo = typeof console?.info === 'function' ? console.info.bind(console) : null;
        const originalDebug = typeof console?.debug === 'function' ? console.debug.bind(console) : null;
        const isEnabled = () => {
            try {
                return globalThis.__filtertubeDebug === true
                    || document.documentElement?.getAttribute('data-filtertube-debug') === 'true';
            } catch (e) {
                return globalThis.__filtertubeDebug === true;
            }
        };

        if (originalLog) console.log = (...args) => { if (isEnabled()) originalLog(...args); };
        if (originalInfo) console.info = (...args) => { if (isEnabled()) originalInfo(...args); };
        if (originalDebug) console.debug = (...args) => { if (isEnabled()) originalDebug(...args); };
        globalThis.__filterTubeRoutineConsoleGateInstalled = true;
    } catch (e) {
    }
}


// Search filters: exact publish dates (and likes when cached) come from the shared
// watch-metadata queue and videoMetaMap. Only results on or near the screen are
// requested; a card waits as pending and is never hidden before its data lands.
const SEARCH_FILTER_PENDING_ATTR = 'data-filtertube-pending-search-meta';
const SEARCH_FILTER_HIDDEN_ATTR = 'data-filtertube-search-filter-hidden';
const SEARCH_FILTER_EXACT_KEYS = ['enabled', 'datePreset', 'publishedAfterMs', 'publishedBeforeMs', 'viewsPerDayMin', 'viewsPerDayMax', 'likesMin', 'likesMax', 'watchedMode', 'subscriptionsOnly', 'channelInclude', 'librarySource'];

// "Search in" id sources. Read from the signed-in account's own pages on this
// same origin (history feed, WL and LL playlists), kept in memory for this tab.
// A child profile never reads them: the browser keeps no per-profile lists.
const FT_SEARCH_LIBRARY_BROWSE_IDS = { history: 'FEhistory', later: 'VLWL', likes: 'VLLL' };
const FT_SEARCH_LIBRARY_MAX_PAGES = { history: 5, later: 10, likes: 10 };
const FT_SEARCH_LIBRARY_TTL_MS = { history: 2 * 60 * 1000, later: 10 * 60 * 1000, likes: 6 * 60 * 60 * 1000 };
const ftSearchLibraryCache = new Map();

function extractSearchLibraryPage(json) {
    const ids = new Set();
    let continuationToken = null;
    const walk = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 32) return;
        if (Array.isArray(node)) {
            node.forEach(item => walk(item, depth + 1));
            return;
        }
        if (isAdBrowseNode(node)) return;
        if (typeof node.videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(node.videoId)) ids.add(node.videoId);
        const lockup = node.lockupViewModel;
        if (lockup && typeof lockup.contentId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(lockup.contentId)
            && (!lockup.contentType || /VIDEO/.test(String(lockup.contentType)))) {
            ids.add(lockup.contentId);
        }
        const token = node.continuationCommand?.token;
        if (typeof token === 'string' && token && !continuationToken) continuationToken = token;
        for (const k of Object.keys(node)) {
            if (FT_AD_BROWSE_KEYS.has(k)) continue;
            const child = node[k];
            if (child && typeof child === 'object') walk(child, depth + 1);
        }
    };
    walk(json, 0);
    return { ids, continuationToken };
}

async function fetchSearchLibraryBrowsePage({ browseId, continuation }) {
    const cfg = typeof window.ytcfg?.get === 'function' ? window.ytcfg : null;
    const context = cfg?.get?.('INNERTUBE_CONTEXT') || {
        client: { clientName: 'WEB', clientVersion: '2.20250101.00.00', hl: document.documentElement?.lang || 'en' }
    };
    const body = continuation ? { context, continuation } : { context, browseId };
    const apiKey = cfg?.get?.('INNERTUBE_API_KEY') || '';
    const url = apiKey
        ? `/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}&prettyPrint=false`
        : '/youtubei/v1/browse?prettyPrint=false';
    const resp = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
    });
    if (!resp.ok) return null;
    return resp.json();
}

/**
 * Returns { status, ids } for a "Search in" scope without waiting. status is
 * ready | loading | unavailable | signed_out | child. Only ready filters;
 * every other state shows results unfiltered with a short note.
 */
function getSearchLibraryState(source, settings, onLoaded) {
    const engine = window.FilterTubeSearchFilters;
    const clean = engine?.librarySourceOf ? engine.librarySourceOf(source) : null;
    if (!clean) return { status: 'unavailable', ids: null };
    if (isChildSearchProfile(settings || window.currentSettings)) return { status: 'child', ids: null };
    if (detectSearchSignInState() === false) return { status: 'signed_out', ids: null };
    const cached = ftSearchLibraryCache.get(clean);
    const now = Date.now();
    if (cached && cached.status === 'loading') return cached;
    if (cached && now - cached.fetchedAt < FT_SEARCH_LIBRARY_TTL_MS[clean]) return cached;
    const loading = { status: 'loading', ids: cached?.ids || null, fetchedAt: now };
    ftSearchLibraryCache.set(clean, loading);
    (async () => {
        const ids = new Set();
        let continuation = null;
        let ok = false;
        try {
            for (let page = 0; page < FT_SEARCH_LIBRARY_MAX_PAGES[clean]; page += 1) {
                const json = await fetchSearchLibraryBrowsePage({ browseId: FT_SEARCH_LIBRARY_BROWSE_IDS[clean], continuation });
                if (!json) break;
                ok = true;
                const result = extractSearchLibraryPage(json);
                result.ids.forEach(id => ids.add(id));
                if (!result.continuationToken || result.continuationToken === continuation) break;
                continuation = result.continuationToken;
            }
        } catch (_) { }
        // An empty or unreadable list can't be told apart from a page we failed to parse,
        // so it never hides every result.
        ftSearchLibraryCache.set(clean, ok && ids.size > 0
            ? { status: 'ready', ids, fetchedAt: Date.now() }
            : { status: 'unavailable', ids: null, fetchedAt: Date.now() });
        if (typeof onLoaded === 'function') onLoaded();
    })();
    return loading;
}

function searchLibraryNoteFor(status) {
    if (status === 'loading') return sfText('searchFilters.searchInLoading', 'Loading your list…');
    if (status === 'signed_out') return sfText('searchFilters.searchInSignedOut', 'Sign in to search this list. Showing all results.');
    if (status === 'child') return sfText('searchFilters.searchInChildProfile', 'Search in isn’t available on this profile. Showing all results.');
    if (status === 'unavailable') return sfText('searchFilters.searchInUnavailable', 'Couldn’t read this list. Showing all results.');
    return '';
}

const FT_SEARCH_SCAN_DEFAULT_LIMIT = 8;
let ftSearchScanUrl = '';
let ftSearchScanPageLimit = FT_SEARCH_SCAN_DEFAULT_LIMIT;
let ftSearchScanAutoTimer = null;

function readJsonSearchScanStats() {
    try {
        const rootEl = document.documentElement;
        if (!rootEl) return { checked: 0, matched: 0, hidden: 0, pages: 0 };
        const recordedUrl = rootEl.getAttribute('data-ft-search-more-hidden-url') || '';
        const currentUrl = document.location?.href || '';
        if (!recordedUrl || recordedUrl !== currentUrl) {
            return { checked: 0, matched: 0, hidden: 0, pages: 0 };
        }
        const intAttr = name => {
            const n = Number(rootEl.getAttribute(name));
            return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
        };
        return {
            checked: intAttr('data-ft-search-checked'),
            matched: intAttr('data-ft-search-matched'),
            hidden: intAttr('data-ft-search-more-hidden'),
            pages: intAttr('data-ft-search-pages')
        };
    } catch (_) {
        return { checked: 0, matched: 0, hidden: 0, pages: 0 };
    }
}

function resetSearchScanStateForUrl(href) {
    if (ftSearchScanUrl === href) return;
    ftSearchScanUrl = href || '';
    ftSearchScanPageLimit = FT_SEARCH_SCAN_DEFAULT_LIMIT;
    if (ftSearchScanAutoTimer) {
        clearTimeout(ftSearchScanAutoTimer);
        ftSearchScanAutoTimer = null;
    }
}

function triggerNextSearchScanPage() {
    try {
        const cont = document.querySelector('ytd-search ytd-continuation-item-renderer, ytd-section-list-renderer ytd-continuation-item-renderer');
        if (cont && typeof cont.scrollIntoView === 'function') {
            cont.scrollIntoView({ behavior: 'auto', block: 'center' });
            return true;
        }
        const docEl = document.documentElement;
        if (docEl && typeof window.scrollTo === 'function') {
            window.scrollTo(0, docEl.scrollHeight);
            return true;
        }
    } catch (_) { }
    return false;
}

function extractDomWatchedPercent(card) {
    if (!card || typeof card.querySelector !== 'function') return null;
    try {
        const bar = card.querySelector('ytd-thumbnail-overlay-resume-playback-renderer #progress, .ytThumbnailOverlayProgressBarHostWatchedProgressBarSegment');
        if (!bar) return null;
        const rawWidth = String(bar.style?.width || bar.getAttribute?.('style') || '');
        const m = rawWidth.match(/(\d+(?:\.\d+)?)%/);
        if (m) {
            const pct = Number(m[1]);
            return Number.isFinite(pct) && pct >= 0 ? pct : null;
        }
        return 1;
    } catch (_) {
        return null;
    }
}

function extractDomCardChannelId(card, settings) {
    if (!card) return '';
    try {
        const stamped = card.getAttribute?.('data-filtertube-channel-id') || '';
        if (/^UC[a-zA-Z0-9_-]{22}$/.test(stamped)) return stamped;
        const chLink = card.querySelector?.('a[href*="/channel/UC"], ytd-channel-name a[href], #channel-info a[href]');
        const href = chLink?.getAttribute?.('href') || '';
        const ucMatch = href.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})/);
        if (ucMatch) return ucMatch[1];
        const handleMatch = href.match(/\/(@[^/?#]+)/);
        if (handleMatch && settings?.channelMap) {
            const mapped = settings.channelMap[handleMatch[1].toLowerCase()];
            if (typeof mapped === 'string' && /^UC[a-zA-Z0-9_-]{22}$/.test(mapped)) return mapped;
        }
    } catch (_) { }
    return '';
}

function applySearchFilterExactData(settings) {
    const engine = window.FilterTubeSearchFilters;
    const path = document.location?.pathname || '';
    const href = document.location?.href || '';
    resetSearchScanStateForUrl(href);
    ensureChannelVideosSearchUi(settings);
    if (path === '/results') {
        syncSearchQueryShortcuts(settings);
    }
    const raw = (window.currentSettings && window.currentSettings.searchFilters) || settings?.searchFilters;
    ensureSearchFiltersUi(settings, path === '/results');
    const cards = document.querySelectorAll(`ytd-search ytd-video-renderer, [${SEARCH_FILTER_PENDING_ATTR}], [${SEARCH_FILTER_HIDDEN_ATTR}]`);
    const hasAdvanced = !!engine && path === '/results' && typeof engine.hasMoreFilters === 'function' && engine.hasMoreFilters(raw);
    const scanStats = hasAdvanced ? readJsonSearchScanStats() : { checked: 0, matched: 0, hidden: 0, pages: 0 };
    const normFilters = engine ? engine.normalize(raw) : null;
    const needsWatched = Boolean(normFilters?.enabled && normFilters.watchedMode && normFilters.watchedMode !== 'all');
    const needsSubs = Boolean(normFilters?.enabled && normFilters.subscriptionsOnly === true);
    const needsChannelInclude = Boolean(normFilters?.enabled && normFilters.channelInclude);
    const needsLibrary = Boolean(normFilters?.enabled && normFilters.librarySource);
    let libraryState = null;
    let libraryNote = '';
    if (needsLibrary && path === '/results') {
        libraryState = getSearchLibraryState(normFilters.librarySource, settings, () => {
            applySearchFilterExactData(window.currentSettings || settings);
        });
        libraryNote = libraryState.status === 'ready' ? '' : searchLibraryNoteFor(libraryState.status);
    }
    const libraryIds = libraryState && libraryState.status === 'ready' && libraryState.ids instanceof Set ? libraryState.ids : null;
    let followingEmptyReason = null;
    let followingLoading = false;
    if (needsSubs && path === '/results') {
        const subsState = window.__filtertubeSubscribedChannelsState || null;
        const hasSubs = window.__filtertubeSubscribedChannelIds instanceof Set && window.__filtertubeSubscribedChannelIds.size > 0;
        const isChildProfile = isChildSearchProfile(settings || window.currentSettings);
        const detectedSignedIn = detectSearchSignInState();
        if (isChildProfile || detectedSignedIn === false || subsState?.status === 'signed_out') {
            followingEmptyReason = 'signed_out';
        } else if (!hasSubs) {
            if (subsState?.status === 'empty') {
                followingEmptyReason = 'no_followed_channels';
            } else if (typeof window.FilterTubeEnsureSearchSubscriptions === 'function' && !window.__filtertubeSubsLoadQueued) {
                followingLoading = true;
                window.__filtertubeSubsLoadQueued = true;
                window.FilterTubeEnsureSearchSubscriptions()
                    .then(() => {
                        window.__filtertubeSubsLoadQueued = false;
                        applySearchFilterExactData(window.currentSettings || settings);
                    })
                    .catch(() => {
                        window.__filtertubeSubsLoadQueued = false;
                        applySearchFilterExactData(window.currentSettings || settings);
                    });
            } else if (subsState?.status === 'loading' || window.__filtertubeSubsLoadQueued) {
                followingLoading = true;
            }
        }
    }
    const active = !!engine && path === '/results' && (engine.needsExactDate(raw) || engine.needsLikes(raw) || needsWatched || needsSubs || needsChannelInclude || needsLibrary);
    if (!active || followingEmptyReason) {
        cards.forEach(card => {
            card.removeAttribute(SEARCH_FILTER_PENDING_ATTR);
            if (card.hasAttribute(SEARCH_FILTER_HIDDEN_ATTR)) {
                card.removeAttribute(SEARCH_FILTER_HIDDEN_ATTR);
                reconcileFilterTubeCardVisibility(card, false, 'search-filter');
            }
        });
        const visibleDomCards = Array.from(cards).filter(c => c.style.display !== 'none' && !c.hidden).length;
        updateSearchFiltersStatusBanner({
            active: !!engine && path === '/results' && engine.isActive(raw),
            hasAdvanced,
            pendingCount: 0,
            totalCards: cards.length,
            visibleCards: visibleDomCards,
            moreHiddenCount: scanStats.hidden,
            jsonHiddenCount: scanStats.hidden,
            checkedCount: Math.max(scanStats.checked, cards.length),
            matchedCount: scanStats.checked > 0 ? Math.min(scanStats.matched, visibleDomCards || scanStats.matched) : visibleDomCards,
            pagesScanned: scanStats.pages,
            followingEmptyReason,
            followingLoading,
            libraryNote,
            settings
        });
        return;
    }
    // Only the rules that need fetched/DOM data are judged here; the JSON pass handles the rest.
    const exactRules = {};
    SEARCH_FILTER_EXACT_KEYS.forEach(key => { if (raw && key in raw) exactRules[key] = raw[key]; });
    const subsSet = (window.__filtertubeSubscribedChannelIds instanceof Set && window.__filtertubeSubscribedChannelIds.size > 0)
        ? window.__filtertubeSubscribedChannelIds
        : null;
    const margin = (window.innerHeight || 800) * 1.5;
    const now = Date.now();
    let pendingCount = 0;
    let totalCards = 0;
    let visibleCards = 0;
    let domHiddenCount = 0;
    const fallbackMetaMap = window.__filtertubeVideoMetaMap || null;
    cards.forEach(card => {
        const link = card.querySelector('a#thumbnail[href], a#video-title[href]');
        const match = (link?.getAttribute('href') || '').match(/[?&]v=([a-zA-Z0-9_-]{11})/);
        const videoId = match ? match[1] : '';
        if (!videoId) return;
        totalCards += 1;
        const meta = settings?.videoMetaMap?.[videoId] || fallbackMetaMap?.[videoId] || null;
        let exactPublished = null;
        if (meta) {
            const numericMs = Number(meta.publishDateMs ?? meta.publishedAtMs);
            if (Number.isFinite(numericMs) && numericMs > 0) {
                exactPublished = numericMs;
            } else {
                exactPublished = engine.parseDate(String(meta.publishDate || meta.uploadDate || ''));
            }
        }
        const viewCount = meta && /^\d+$/.test(String(meta.viewCount || '')) ? Number(meta.viewCount) : null;
        const domWatchedPct = needsWatched ? extractDomWatchedPercent(card) : null;
        const cardIdentity = (needsSubs || needsChannelInclude) ? extractDomCardChannelIdentity(card, settings, videoId) : null;
        let isSubscribed = null;
        if (needsSubs && subsSet) {
            const chId = cardIdentity?.channelId || '';
            if (chId) isSubscribed = subsSet.has(chId.toLowerCase());
        }
        const record = {
            publishedAtMs: exactPublished,
            publishedExact: exactPublished !== null,
            viewCount,
            likeCount: meta && meta.likeCount !== undefined ? engine.parseCount(meta.likeCount) : null,
            percentDurationWatched: domWatchedPct,
            watched: domWatchedPct !== null ? domWatchedPct > 0 : null,
            isSubscribed,
            inLibrary: libraryIds ? libraryIds.has(videoId) : null,
            channelName: cardIdentity?.channelName || '',
            channelHandle: cardIdentity?.channelHandle || '',
            channelId: cardIdentity?.channelId || ''
        };
        if (engine.isPending(record, raw)) {
            pendingCount += 1;
            card.setAttribute(SEARCH_FILTER_PENDING_ATTR, 'true');
            const rect = card.getBoundingClientRect();
            const near = rect.bottom > -margin && rect.top < (window.innerHeight || 800) + margin;
            // Dates come from the player response; likes need a source this queue doesn't fetch yet.
            if (near && exactPublished === null && engine.needsExactDate(raw) && typeof scheduleVideoMetaFetch === 'function') {
                scheduleVideoMetaFetch(videoId, { needDuration: false, needDates: true });
            }
        } else {
            card.removeAttribute(SEARCH_FILTER_PENDING_ATTR);
        }
        const hide = !engine.matches(record, exactRules, now);
        if (hide) {
            domHiddenCount += 1;
            card.setAttribute(SEARCH_FILTER_HIDDEN_ATTR, 'true');
            toggleVisibility(card, true, 'search-filter');
        } else {
            if (card.hasAttribute(SEARCH_FILTER_HIDDEN_ATTR)) {
                card.removeAttribute(SEARCH_FILTER_HIDDEN_ATTR);
                reconcileFilterTubeCardVisibility(card, false, 'search-filter');
            }
            if (card.style.display !== 'none' && !card.hidden) visibleCards += 1;
        }
    });
    const checkedCount = Math.max(scanStats.checked, totalCards + scanStats.hidden);
    const matchedCount = visibleCards;
    updateSearchFiltersStatusBanner({
        active: engine.isActive(raw),
        hasAdvanced,
        pendingCount,
        totalCards,
        visibleCards,
        moreHiddenCount: domHiddenCount + scanStats.hidden,
        jsonHiddenCount: scanStats.hidden,
        checkedCount,
        matchedCount,
        pagesScanned: Math.max(scanStats.pages, totalCards > 0 ? 1 : 0),
        followingEmptyReason,
        followingLoading,
        libraryNote,
        settings
    });
}

const FT_SEARCH_FILTERS_BANNER_ID = 'ft-search-filters-status-banner';

function clearSearchFiltersAdvancedAction(settings, jsonHiddenCount) {
    const engine = window.FilterTubeSearchFilters;
    const liveSettings = settings || window.currentSettings || null;
    const liveHideShorts = Boolean(liveSettings?.hideAllShorts || liveSettings?.hideShorts);
    const nextFilters = typeof engine?.clearMoreFilters === 'function'
        ? engine.clearMoreFilters(liveSettings?.searchFilters, { hideShorts: liveHideShorts })
        : null;
    try {
        const rootEl = document.documentElement;
        ['data-ft-search-more-hidden', 'data-ft-search-more-hidden-url', 'data-ft-search-checked', 'data-ft-search-matched', 'data-ft-search-pages']
            .forEach(attr => rootEl?.removeAttribute(attr));
    } catch (_) { }
    const nextSp = nextFilters && typeof engine?.effectiveRequestSp === 'function'
        ? engine.effectiveRequestSp(nextFilters, { hideShorts: liveHideShorts })
        : (nextFilters?.sp || null);
    commitSearchFilterChipRemoval({
        merged: nextFilters,
        reqSp: nextSp,
        nextQuery: null,
        reloadIfUnchanged: jsonHiddenCount > 0
    });
}

function updateSearchFiltersStatusBanner({
    active,
    hasAdvanced = false,
    pendingCount = 0,
    totalCards = 0,
    visibleCards = 0,
    moreHiddenCount = 0,
    jsonHiddenCount = 0,
    checkedCount = 0,
    matchedCount = 0,
    pagesScanned = 0,
    followingEmptyReason = null,
    followingLoading = false,
    libraryNote = '',
    settings = null
}) {
    const existing = document.getElementById(FT_SEARCH_FILTERS_BANNER_ID);
    const showNoResults = (totalCards > 0 || checkedCount > 0) && visibleCards === 0;
    if (!active || (!libraryNote && !followingEmptyReason && !followingLoading && pendingCount === 0 && !showNoResults && moreHiddenCount === 0)) {
        if (existing) existing.remove();
        return;
    }
    const host = document.querySelector('ytd-search #contents, ytd-section-list-renderer #contents');
    if (!host) return;
    const banner = existing || document.createElement('div');
    banner.id = FT_SEARCH_FILTERS_BANNER_ID;
    banner.className = 'ft-sf-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    const docDir = document.documentElement?.getAttribute('dir') || document.dir || 'ltr';
    banner.setAttribute('dir', docDir);
    banner.replaceChildren();

    const msg = document.createElement('span');
    const btnGroup = document.createElement('div');
    btnGroup.className = 'ft-sf-banner-actions';

    const hasContinuation = Boolean(document.querySelector('ytd-search ytd-continuation-item-renderer, ytd-section-list-renderer ytd-continuation-item-renderer'));
    const canKeepLooking = !followingEmptyReason && !followingLoading && hasAdvanced && showNoResults && hasContinuation;
    const atPageCap = pagesScanned >= ftSearchScanPageLimit;

    if (canKeepLooking && !atPageCap && pendingCount === 0 && !ftSearchScanAutoTimer) {
        ftSearchScanAutoTimer = setTimeout(() => {
            ftSearchScanAutoTimer = null;
            triggerNextSearchScanPage();
        }, 450);
    }

    if (followingEmptyReason === 'signed_out' || followingEmptyReason === 'no_followed_channels') {
        msg.textContent = followingEmptyReason === 'signed_out'
            ? sfText('searchFilters.followingSignedOut', 'Sign in to filter by channels you follow.')
            : sfText('searchFilters.followingEmpty', 'You are not following any channels yet.');
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'ft-sf-btn ft-sf-btn--primary';
        clearBtn.textContent = sfText('searchFilters.clearMoreFilters', 'Clear advanced filters');
        clearBtn.addEventListener('click', () => clearSearchFiltersAdvancedAction(settings, jsonHiddenCount));
        btnGroup.appendChild(clearBtn);
        banner.append(msg, btnGroup);
    } else if (followingLoading) {
        msg.textContent = sfText('searchFilters.scanChecking', 'Checking results…');
        banner.appendChild(msg);
    } else if (libraryNote && pendingCount === 0 && !showNoResults && moreHiddenCount === 0) {
        // Only the "Search in" note below.
    } else if (pendingCount > 0) {
        msg.textContent = sfText('searchFilters.stateLoading', 'Loading exact dates… ({count} left)', { count: pendingCount });
        banner.appendChild(msg);
    } else if (hasAdvanced && showNoResults) {
        msg.textContent = sfText('searchFilters.scanProgress', 'Checked {checked} results · {matched} match', {
            checked: checkedCount,
            matched: matchedCount
        });
        if (canKeepLooking && atPageCap) {
            const keepBtn = document.createElement('button');
            keepBtn.type = 'button';
            keepBtn.className = 'ft-sf-btn ft-sf-btn--primary';
            keepBtn.textContent = sfText('searchFilters.keepLooking', 'Keep looking');
            keepBtn.addEventListener('click', () => {
                ftSearchScanPageLimit += FT_SEARCH_SCAN_DEFAULT_LIMIT;
                triggerNextSearchScanPage();
            });
            btnGroup.appendChild(keepBtn);
        }
        if (settings?.searchFilters?.subscriptionsOnly === true) {
            const subsFeedBtn = document.createElement('button');
            subsFeedBtn.type = 'button';
            subsFeedBtn.className = 'ft-sf-btn';
            subsFeedBtn.textContent = sfText('searchFilters.searchFollowingFeed', 'Search your Following feed');
            subsFeedBtn.addEventListener('click', () => {
                window.location.href = '/feed/subscriptions';
            });
            btnGroup.appendChild(subsFeedBtn);
        }
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'ft-sf-btn';
        clearBtn.textContent = sfText('searchFilters.clearMoreFilters', 'Clear advanced filters');
        clearBtn.addEventListener('click', () => clearSearchFiltersAdvancedAction(settings, jsonHiddenCount));
        btnGroup.appendChild(clearBtn);
        banner.append(msg, btnGroup);
    } else if (moreHiddenCount > 0) {
        msg.textContent = moreHiddenCount === 1
            ? sfText('searchFilters.moreHiddenOne', 'Advanced filters hid {count} result.', { count: moreHiddenCount })
            : sfText('searchFilters.moreHiddenOther', 'Advanced filters hid {count} results.', { count: moreHiddenCount });
        if (settings?.searchFilters?.subscriptionsOnly === true) {
            const subsFeedBtn = document.createElement('button');
            subsFeedBtn.type = 'button';
            subsFeedBtn.className = 'ft-sf-btn';
            subsFeedBtn.textContent = sfText('searchFilters.searchFollowingFeed', 'Search your Following feed');
            subsFeedBtn.addEventListener('click', () => {
                window.location.href = '/feed/subscriptions';
            });
            btnGroup.appendChild(subsFeedBtn);
        }
        const clearMoreBtn = document.createElement('button');
        clearMoreBtn.type = 'button';
        clearMoreBtn.className = 'ft-sf-btn';
        clearMoreBtn.textContent = sfText('searchFilters.clearMoreFilters', 'Clear advanced filters');
        clearMoreBtn.addEventListener('click', () => clearSearchFiltersAdvancedAction(settings, jsonHiddenCount));
        btnGroup.appendChild(clearMoreBtn);
        banner.append(msg, btnGroup);
    } else {
        msg.textContent = sfText('searchFilters.stateNoResults', 'No search results match your filters.');
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'ft-sf-btn';
        resetBtn.textContent = sfText('searchFilters.reset', 'Reset');
        resetBtn.addEventListener('click', () => {
            const api = (typeof browser !== 'undefined' && browser.runtime) ? browser : (typeof chrome !== 'undefined' ? chrome : null);
            api?.runtime?.sendMessage?.({ action: 'FilterTube_UpdateSearchFilters', searchFilters: null });
        });
        btnGroup.appendChild(resetBtn);
        banner.append(msg, btnGroup);
    }
    if (libraryNote) {
        const note = document.createElement('span');
        note.className = 'ft-sf-banner-note';
        note.textContent = libraryNote;
        banner.prepend(note);
    }
    if (!existing) host.prepend(banner);
}

const FT_SEARCH_FILTERS_WRAP_ID = 'ft-search-filters-ui';
const FT_SEARCH_FILTERS_STYLE_ID = 'ft-search-filters-style';

function formatDateInputMs(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    try {
        const d = new Date(ms);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    } catch (_) {
        return '';
    }
}

function parseDateInputStartMs(val) {
    if (!val || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return null;
    const ms = Date.parse(`${val}T00:00:00`);
    return Number.isFinite(ms) ? ms : null;
}

function parseDateInputEndMs(val) {
    if (!val || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return null;
    const ms = Date.parse(`${val}T23:59:59.999`);
    return Number.isFinite(ms) ? ms : null;
}

function injectSearchFiltersUiStyles() {
    if (document.getElementById(FT_SEARCH_FILTERS_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = FT_SEARCH_FILTERS_STYLE_ID;
    style.textContent = `
        #${FT_SEARCH_FILTERS_WRAP_ID},
        #${FT_SEARCH_FILTERS_BANNER_ID} {
            --ft-sf-paper: #fffdfa;
            --ft-sf-wash: #f7f5f1;
            --ft-sf-line: #ddd5ca;
            --ft-sf-ink: #2b2622;
            --ft-sf-muted: #625f58;
            --ft-sf-brick: #a93e31;
            --ft-sf-brick-soft: rgba(169, 62, 49, 0.12);
            --ft-sf-error: #b91c1c;
            font-family: Outfit, Roboto, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            text-align: start;
        }
        html[dark] #${FT_SEARCH_FILTERS_WRAP_ID},
        ytd-app[dark] #${FT_SEARCH_FILTERS_WRAP_ID},
        html[dark] #${FT_SEARCH_FILTERS_BANNER_ID},
        ytd-app[dark] #${FT_SEARCH_FILTERS_BANNER_ID} {
            --ft-sf-paper: #151c24;
            --ft-sf-wash: #1b232c;
            --ft-sf-line: #2a3440;
            --ft-sf-ink: #eef2f5;
            --ft-sf-muted: #b8c3ce;
            --ft-sf-brick: #e0796b;
            --ft-sf-brick-soft: rgba(224, 121, 107, 0.16);
            --ft-sf-error: #f87171;
        }
        #${FT_SEARCH_FILTERS_WRAP_ID} {
            position: relative;
            display: inline-flex;
            align-items: center;
            margin-inline-start: 8px;
            z-index: 2050;
        }
        .ft-sf-trigger {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            height: 36px;
            padding: 0 14px;
            border-radius: 999px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-paper);
            color: var(--ft-sf-ink);
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
            white-space: nowrap;
        }
        .ft-sf-trigger:hover { border-color: var(--ft-sf-brick); }
        .ft-sf-trigger.is-active {
            border-color: var(--ft-sf-brick);
            background: var(--ft-sf-brick);
            color: #ffffff;
        }
        .ft-sf-panel {
            position: absolute;
            top: 44px;
            inset-inline-end: 0;
            width: min(440px, calc(100vw - 24px));
            max-height: min(82vh, 720px);
            overflow-y: auto;
            padding: 16px;
            border-radius: 18px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-paper);
            color: var(--ft-sf-ink);
            box-shadow: 0 16px 40px rgba(0, 0, 0, 0.24);
            display: flex;
            flex-direction: column;
            gap: 12px;
            font-size: 13px;
            z-index: 2100;
        }
        .ft-sf-panel[hidden] { display: none; }
        .ft-sf-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            font-weight: 700;
            font-size: 15px;
        }
        .ft-sf-empty-hint {
            margin: 0;
            font-size: 12px;
            color: var(--ft-sf-muted);
        }
        .ft-sf-empty-hint[hidden] { display: none; }
        .ft-sf-chips {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
        }
        .ft-sf-chips[hidden] { display: none; }
        .ft-sf-chip {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 4px 10px;
            border-radius: 999px;
            border: 1px solid var(--ft-sf-brick);
            background: var(--ft-sf-brick-soft);
            color: var(--ft-sf-ink);
            font-size: 11.5px;
            font-weight: 600;
            cursor: pointer;
        }
        .ft-sf-chip:hover {
            background: var(--ft-sf-brick);
            color: #ffffff;
        }
        .ft-sf-pill-row, .ft-sf-features {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
        }
        .ft-sf-pill {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 5px 10px;
            border-radius: 999px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-wash);
            color: var(--ft-sf-ink);
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
        }
        .ft-sf-pill.is-selected {
            border-color: var(--ft-sf-brick);
            background: var(--ft-sf-brick);
            color: #ffffff;
        }
        .ft-sf-pill:disabled, .ft-sf-pill.is-disabled {
            opacity: 0.45;
            cursor: not-allowed;
        }
        .ft-sf-feature-pill {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 4px 9px;
            border-radius: 999px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-wash);
            color: var(--ft-sf-ink);
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            user-select: none;
        }
        .ft-sf-feature-pill input {
            margin: 0;
            accent-color: var(--ft-sf-brick);
        }
        .ft-sf-feature-pill.is-disabled {
            opacity: 0.45;
            pointer-events: none;
        }
        .ft-sf-section-card {
            border-radius: 14px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-wash);
            padding: 12px;
            display: flex;
            flex-direction: column;
            gap: 10px;
        }
        .ft-sf-section-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            font-size: 13px;
            font-weight: 700;
        }
        .ft-sf-tabs {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 4px;
            padding: 3px;
            border-radius: 999px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-paper);
        }
        .ft-sf-tab {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            padding: 6px 10px;
            border-radius: 999px;
            border: none;
            background: transparent;
            color: var(--ft-sf-muted);
            font-size: 12.5px;
            font-weight: 600;
            cursor: pointer;
        }
        .ft-sf-tab.is-active {
            background: var(--ft-sf-brick);
            color: #ffffff;
        }
        .ft-sf-tab-badge {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 18px;
            height: 18px;
            padding: 0 5px;
            border-radius: 999px;
            background: rgba(0, 0, 0, 0.14);
            font-size: 11px;
            font-weight: 700;
        }
        .ft-sf-tab.is-active .ft-sf-tab-badge {
            background: rgba(255, 255, 255, 0.24);
            color: #ffffff;
        }
        .ft-sf-tab-panel {
            display: flex;
            flex-direction: column;
            gap: 10px;
        }
        .ft-sf-tab-panel[hidden] { display: none; }
        .ft-sf-segmented {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 4px;
            padding: 3px;
            border-radius: 999px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-paper);
        }
        .ft-sf-seg-btn {
            padding: 5px 8px;
            border-radius: 999px;
            border: none;
            background: transparent;
            color: var(--ft-sf-ink);
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
        }
        .ft-sf-seg-btn.is-selected {
            background: var(--ft-sf-brick);
            color: #ffffff;
        }
        .ft-sf-seg-btn:disabled {
            opacity: 0.4;
            cursor: not-allowed;
        }
        .ft-sf-wordbox {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 5px;
            padding: 5px 8px;
            border-radius: 10px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-paper);
        }
        .ft-sf-wordbox input {
            flex: 1 1 110px;
            min-width: 90px;
            border: none;
            background: transparent;
            color: var(--ft-sf-ink);
            font-size: 12.5px;
            padding: 3px 2px;
            outline: none;
        }
        .ft-sf-word-chip {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 3px 8px;
            border-radius: 999px;
            border: 1px solid var(--ft-sf-line);
            background: var(--ft-sf-wash);
            color: var(--ft-sf-ink);
            font-size: 11.5px;
            font-weight: 600;
            cursor: pointer;
        }
        .ft-sf-word-chip:hover { border-color: var(--ft-sf-brick); }
        .ft-sf-error {
            margin: 0;
            font-size: 11.5px;
            font-weight: 600;
            color: var(--ft-sf-error);
        }
        .ft-sf-error[hidden] { display: none; }
        .ft-sf-banner {
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 10px;
            margin: 8px 0 14px;
            padding: 11px 16px;
            border-radius: 14px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-paper);
            color: var(--ft-sf-ink);
            font-size: 13px;
            font-weight: 500;
        }
        .ft-sf-banner-note {
            flex-basis: 100%;
            color: var(--ft-sf-muted, inherit);
        }
        .ft-sf-banner-actions {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
        }
        .ft-sf-row {
            display: flex;
            flex-direction: column;
            gap: 5px;
        }
        .ft-sf-grid2 {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
        }
        .ft-sf-label {
            font-size: 12px;
            color: var(--ft-sf-muted);
            font-weight: 600;
        }
        .ft-sf-input, .ft-sf-select {
            width: 100%;
            box-sizing: border-box;
            padding: 7px 10px;
            border-radius: 10px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-paper);
            color: var(--ft-sf-ink);
            font-size: 13px;
        }
        .ft-sf-input:disabled, .ft-sf-select:disabled {
            opacity: 0.45;
            cursor: not-allowed;
        }
        .ft-sf-actions {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
            margin-top: 2px;
        }
        .ft-sf-btn {
            padding: 7px 14px;
            border-radius: 999px;
            border: 1.5px solid var(--ft-sf-line);
            background: transparent;
            color: var(--ft-sf-ink);
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
        }
        .ft-sf-btn:hover { border-color: var(--ft-sf-brick); }
        .ft-sf-btn--primary {
            background: var(--ft-sf-brick);
            border-color: var(--ft-sf-brick);
            color: #ffffff;
        }
        .ft-sf-inline-chips {
            display: inline-flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 6px;
            margin-inline-start: 6px;
            max-width: min(360px, 34vw);
        }
        .ft-sf-transfer {
            border-top: 1px solid var(--ft-sf-line);
            padding-top: 8px;
            display: flex;
            flex-direction: column;
            gap: 6px;
        }
        .ft-sf-transfer-row {
            display: flex;
            align-items: center;
            gap: 6px;
            flex-wrap: wrap;
        }
        .ft-sf-transfer-box {
            display: flex;
            flex-direction: column;
            gap: 6px;
        }
        .ft-sf-textarea {
            width: 100%;
            min-height: 76px;
            padding: 7px 9px;
            border-radius: 10px;
            border: 1.5px solid var(--ft-sf-line);
            background: var(--ft-sf-wash);
            color: var(--ft-sf-ink);
            font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
            box-sizing: border-box;
            resize: vertical;
        }
        .ft-sf-transfer-status {
            font-size: 11.5px;
            color: var(--ft-sf-muted);
            min-height: 14px;
        }
        .ft-sf-trigger:focus-visible,
        .ft-sf-btn:focus-visible,
        .ft-sf-chip:focus-visible,
        .ft-sf-pill:focus-visible,
        .ft-sf-tab:focus-visible,
        .ft-sf-seg-btn:focus-visible,
        .ft-sf-word-chip:focus-visible,
        .ft-sf-select:focus-visible,
        .ft-sf-input:focus-visible,
        .ft-sf-textarea:focus-visible {
            outline: 2px solid var(--ft-sf-brick);
            outline-offset: 2px;
        }
        .ft-sf-feature-pill:has(input:focus-visible),
        .ft-sf-wordbox:has(input:focus-visible) {
            outline: 2px solid var(--ft-sf-brick);
            outline-offset: 2px;
        }
    `;
    (document.head || document.documentElement).appendChild(style);
}

function sfText(key, fallback, values) {
    let out = fallback;
    try {
        const loc = window.FilterTubeUiLocalization?.text?.(key, values);
        if (typeof loc === 'string' && loc.trim()) {
            out = loc;
        } else {
            const adm = window.FilterTubeAdmissionOverlay?.text?.(key, fallback);
            if (typeof adm === 'string' && adm.trim() && adm !== fallback) {
                out = adm;
            } else {
                const api = (typeof browser !== 'undefined' && browser.i18n) ? browser : (typeof chrome !== 'undefined' ? chrome : null);
                const msg = api?.i18n?.getMessage?.(key.replace(/[^a-zA-Z0-9_]/g, '_'));
                if (typeof msg === 'string' && msg.trim()) out = msg;
            }
        }
    } catch (e) { }
    if (values && typeof values === 'object') {
        return String(out).replace(/\{(\w+)\}/g, (_, k) => (values[k] !== undefined && values[k] !== null ? String(values[k]) : ''));
    }
    return String(out);
}

function getSearchFiltersFeatureSpecs() {
    return [
        ['hd', sfText('searchFilters.featureHd', 'HD')],
        ['captions', sfText('searchFilters.featureCaptions', 'Subtitles/CC')],
        ['creative_commons', sfText('searchFilters.featureCreativeCommons', 'Creative Commons')],
        ['3d', sfText('searchFilters.feature3d', '3D')],
        ['purchased', sfText('searchFilters.featurePurchased', 'Purchased')],
        ['4k', sfText('searchFilters.feature4k', '4K')],
        ['360', sfText('searchFilters.feature360', '360°')],
        ['location', sfText('searchFilters.featureLocation', 'Location')],
        ['hdr', sfText('searchFilters.featureHdr', 'HDR')],
        ['vr180', sfText('searchFilters.featureVr180', 'VR180')]
    ];
}

function applySearchFilterSpToResultsUrl(sp) {
    try {
        const loc = document.location;
        if (!loc || loc.pathname !== '/results') return;
        const url = new URL(loc.href);
        const currentRawSp = url.searchParams.get('sp');
        const nextDecodedSp = (typeof sp === 'string' && sp.trim()) ? decodeURIComponent(sp.trim()) : null;
        if (nextDecodedSp) {
            if (currentRawSp === nextDecodedSp) return;
            url.searchParams.set('sp', nextDecodedSp);
        } else {
            if (!url.searchParams.has('sp')) return;
            url.searchParams.delete('sp');
        }
        window.location.assign(url.toString());
    } catch (_) { }
}

let ftSearchFiltersRetryTimer = null;
let ftSearchFiltersRetryCount = 0;
let ftSearchFiltersNavHooked = false;

function hookSearchFiltersNavigation() {
    if (ftSearchFiltersNavHooked) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    ftSearchFiltersNavHooked = true;
    const onNavStart = () => {
        cancelChannelVideosSearchScan();
    };
    const onNav = () => {
        ftSearchFiltersRetryCount = 0;
        ftSearchNavInFlight = false;
        cancelChannelVideosSearchScan();
        const onResults = (document.location?.pathname || '') === '/results';
        if (onResults) {
            syncSearchQueryShortcuts(window.currentSettings || {});
        }
        ensureSearchFiltersUi(window.currentSettings || {}, onResults);
        ensureChannelVideosSearchUi(window.currentSettings || {});
        installSearchShortcutFormHook();
    };
    window.addEventListener('yt-navigate-start', onNavStart);
    window.addEventListener('yt-navigate-finish', onNav);
    window.addEventListener('popstate', onNav);
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', onNav, { once: true });
    } else {
        setTimeout(onNav, 120);
    }
}

function ensureSearchFiltersUi(settings, onResultsPage) {
    hookSearchFiltersNavigation();
    const existing = document.getElementById(FT_SEARCH_FILTERS_WRAP_ID);
    if (!onResultsPage) {
        if (ftSearchFiltersRetryTimer) {
            clearTimeout(ftSearchFiltersRetryTimer);
            ftSearchFiltersRetryTimer = null;
        }
        ftSearchFiltersRetryCount = 0;
        if (existing) existing.remove();
        return;
    }
    const engine = window.FilterTubeSearchFilters;
    if (!engine) return;
    const centerAnchor = document.querySelector('ytd-masthead #center, #masthead #center, #center.ytd-masthead');
    const fallbackAnchor = centerAnchor ? null : document.querySelector('yt-searchbox, ytd-searchbox, #search-form, ytd-search-header-renderer #filter-button');
    if (!centerAnchor && (!fallbackAnchor || !fallbackAnchor.parentElement)) {
        if (ftSearchFiltersRetryCount < 10 && !ftSearchFiltersRetryTimer) {
            ftSearchFiltersRetryCount += 1;
            ftSearchFiltersRetryTimer = setTimeout(() => {
                ftSearchFiltersRetryTimer = null;
                ensureSearchFiltersUi(window.currentSettings || settings, (document.location?.pathname || '') === '/results');
            }, 350);
        }
        return;
    }
    ftSearchFiltersRetryCount = 0;
    injectSearchFiltersUiStyles();

    const hideShorts = Boolean(settings?.hideAllShorts || settings?.hideShorts);
    const urlSp = (() => {
        try {
            const raw = new URL(document.location.href).searchParams.get('sp');
            return raw ? encodeURIComponent(raw) : null;
        } catch (_) {
            return null;
        }
    })();
    const storedRaw = settings?.searchFilters || {};
    const current = engine.normalize(storedRaw, { hideShorts });
    const hasStoredAdv = 'resultType' in storedRaw || 'uploaded' in storedRaw || 'length' in storedRaw || 'order' in storedRaw || 'features' in storedRaw || 'sp' in storedRaw;
    const advancedState = typeof engine.normalizeAdvanced === 'function'
        ? (
            hasStoredAdv
                ? engine.normalizeAdvanced(storedRaw, { hideShorts })
                : (urlSp && typeof engine.decodeSearchParams === 'function'
                    ? engine.decodeSearchParams(urlSp, { hideShorts }).options
                    : engine.normalizeAdvanced({}, { hideShorts }))
        )
        : { resultType: 'all', uploaded: 'any', length: 'any', order: 'relevance', features: [] };

    // Never leak a synthetic covering upload-date chip (e.g. "This week") when a custom range is active.
    if (current.datePreset === 'custom' && (!hasStoredAdv || !storedRaw.uploaded || storedRaw.uploaded === 'any')) {
        advancedState.uploaded = 'any';
    }

    const active = engine.isActive(current, { hideShorts })
        || (typeof engine.isAdvancedActive === 'function' && engine.isAdvancedActive(advancedState, { hideShorts }));

    let wrap = existing;
    if (!wrap) {
        wrap = document.createElement('div');
        wrap.id = FT_SEARCH_FILTERS_WRAP_ID;

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'ft-sf-trigger';
        trigger.setAttribute('aria-expanded', 'false');
        trigger.setAttribute('aria-controls', 'ft-sf-panel');

        const inlineChips = document.createElement('div');
        inlineChips.id = 'ft-sf-inline-chips';
        inlineChips.className = 'ft-sf-inline-chips';
        inlineChips.hidden = true;

        const panel = document.createElement('form');
        panel.id = 'ft-sf-panel';
        panel.className = 'ft-sf-panel';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-modal', 'false');
        panel.setAttribute('aria-label', sfText('searchFilters.title', 'Search filters'));
        panel.hidden = true;

        const head = document.createElement('div');
        head.className = 'ft-sf-head';
        const headTitle = document.createElement('span');
        headTitle.textContent = sfText('searchFilters.title', 'Search filters');
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'ft-sf-btn';
        closeBtn.textContent = sfText('searchFilters.close', 'Close');
        head.append(headTitle, closeBtn);

        const chipsBar = document.createElement('div');
        chipsBar.id = 'ft-sf-chips';
        chipsBar.className = 'ft-sf-chips';

        const makeSelect = (id, labelText, options) => {
            const box = document.createElement('label');
            box.className = 'ft-sf-row';
            const lbl = document.createElement('span');
            lbl.className = 'ft-sf-label';
            lbl.textContent = labelText;
            const sel = document.createElement('select');
            sel.id = id;
            sel.className = 'ft-sf-select';
            options.forEach(([val, text]) => {
                const opt = document.createElement('option');
                opt.value = val;
                opt.textContent = text;
                sel.appendChild(opt);
            });
            box.append(lbl, sel);
            return { box, sel };
        };

        const makeInput = (id, labelText, type, placeholder) => {
            const box = document.createElement('label');
            box.className = 'ft-sf-row';
            const lbl = document.createElement('span');
            lbl.className = 'ft-sf-label';
            lbl.textContent = labelText;
            const inp = document.createElement('input');
            inp.id = id;
            inp.className = 'ft-sf-input';
            inp.type = type;
            if (placeholder) inp.placeholder = placeholder;
            box.append(lbl, inp);
            return { box, inp };
        };

        const makeSegmented = (id, labelText, options) => {
            const box = document.createElement('div');
            box.className = 'ft-sf-row';
            const lbl = document.createElement('span');
            lbl.className = 'ft-sf-label';
            lbl.textContent = labelText;
            const group = document.createElement('div');
            group.id = id;
            group.className = 'ft-sf-segmented';
            group.setAttribute('role', 'radiogroup');
            group.setAttribute('aria-label', labelText);
            let value = options[0][0];
            const buttons = new Map();
            const setValue = nextVal => {
                value = nextVal;
                buttons.forEach((btn, key) => {
                    const selected = key === value;
                    btn.classList.toggle('is-selected', selected);
                    btn.setAttribute('aria-checked', selected ? 'true' : 'false');
                });
            };
            options.forEach(([val, text]) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'ft-sf-seg-btn';
                btn.dataset.ftSegVal = val;
                btn.setAttribute('role', 'radio');
                btn.textContent = text;
                btn.addEventListener('click', () => {
                    if (btn.disabled) return;
                    setValue(val);
                    updateLiveTabBadges();
                });
                buttons.set(val, btn);
                group.appendChild(btn);
            });
            setValue(value);
            box.append(lbl, group);
            return { box, group, buttons, getValue: () => value, setValue };
        };

        const makeWordChipInput = (id, labelText, placeholder) => {
            const box = document.createElement('div');
            box.className = 'ft-sf-row';
            const lbl = document.createElement('label');
            lbl.className = 'ft-sf-label';
            lbl.htmlFor = id;
            lbl.textContent = labelText;
            const host = document.createElement('div');
            host.className = 'ft-sf-wordbox';
            const inp = document.createElement('input');
            inp.id = id;
            inp.type = 'text';
            inp.placeholder = placeholder;
            let words = [];

            const renderWords = () => {
                host.querySelectorAll('.ft-sf-word-chip').forEach(el => el.remove());
                words.forEach(word => {
                    const chip = document.createElement('button');
                    chip.type = 'button';
                    chip.className = 'ft-sf-word-chip';
                    chip.textContent = `${word} ×`;
                    chip.setAttribute('aria-label', `${word} ×`);
                    chip.addEventListener('click', () => {
                        words = words.filter(w => w !== word);
                        renderWords();
                        updateLiveTabBadges();
                    });
                    host.insertBefore(chip, inp);
                });
            };

            const addWord = rawText => {
                const parts = String(rawText || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
                let changed = false;
                parts.forEach(term => {
                    if (!words.includes(term)) {
                        words.push(term);
                        changed = true;
                    }
                });
                if (changed) {
                    renderWords();
                    updateLiveTabBadges();
                }
            };

            inp.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ',') {
                    const val = inp.value.trim();
                    if (val) {
                        event.preventDefault();
                        addWord(val);
                        inp.value = '';
                    } else if (event.key === ',') {
                        event.preventDefault();
                    }
                } else if (event.key === 'Backspace' && !inp.value && words.length > 0) {
                    words.pop();
                    renderWords();
                    updateLiveTabBadges();
                }
            });
            inp.addEventListener('blur', () => {
                if (inp.value.trim()) {
                    addWord(inp.value);
                    inp.value = '';
                }
            });
            host.addEventListener('click', event => {
                if (event.target === host) inp.focus();
            });
            host.appendChild(inp);
            box.append(lbl, host);
            return {
                box,
                inp,
                getWords: () => {
                    if (inp.value.trim()) {
                        addWord(inp.value);
                        inp.value = '';
                    }
                    return words.slice();
                },
                setWords: nextWords => {
                    words = Array.isArray(nextWords) ? nextWords.map(w => String(w).trim().toLowerCase()).filter(Boolean) : [];
                    inp.value = '';
                    renderWords();
                }
            };
        };

        // 1 & 2: Type and Duration (matching Android sheet order)
        const typeDurRow = document.createElement('div');
        typeDurRow.className = 'ft-sf-grid2';
        const resultType = makeSelect('ft-sf-result-type', sfText('searchFilters.typeLabel', 'Type'), [
            ['all', sfText('searchFilters.typeAll', 'All')],
            ['videos', sfText('searchFilters.typeVideos', 'Videos')],
            ['shorts', sfText('searchFilters.typeClips', 'Clips')],
            ['live', sfText('searchFilters.typeLive', 'Live')],
            ['channels', sfText('searchFilters.typeChannels', 'Channels')],
            ['playlists', sfText('searchFilters.typePlaylists', 'Playlists')],
            ['movies', sfText('searchFilters.typeMovies', 'Movies')]
        ]);
        const advLength = makeSelect('ft-sf-length', sfText('searchFilters.durationLabel', 'Duration'), [
            ['any', sfText('searchFilters.lengthAny', 'Any length')],
            ['short', sfText('searchFilters.lengthShort', 'Under 3 minutes')],
            ['medium', sfText('searchFilters.lengthMedium', '3–20 minutes')],
            ['long', sfText('searchFilters.lengthLong', 'Over 20 minutes')]
        ]);
        typeDurRow.append(resultType.box, advLength.box);

        // 3: Upload date preset chips (Today .. Last 10 years, Custom…) + From/To range picker
        const dateWrap = document.createElement('div');
        dateWrap.className = 'ft-sf-row';
        const dateLbl = document.createElement('span');
        dateLbl.className = 'ft-sf-label';
        dateLbl.textContent = sfText('searchFilters.uploadDate', 'Upload date');
        const dateChipsRow = document.createElement('div');
        dateChipsRow.id = 'ft-sf-date-chips';
        dateChipsRow.className = 'ft-sf-pill-row';
        const datePresetOptions = [
            ['any', sfText('searchFilters.dateAny', 'Any time')],
            ['hour', sfText('searchFilters.dateHour', 'Last hour')],
            ['day', sfText('searchFilters.dateToday', 'Today')],
            ['week', sfText('searchFilters.dateWeek', 'This week')],
            ['month', sfText('searchFilters.dateMonth', 'This month')],
            ['year', sfText('searchFilters.dateYear', 'This year')],
            ['5years', sfText('searchFilters.date5Years', 'Last 5 years')],
            ['10years', sfText('searchFilters.date10Years', 'Last 10 years')],
            ['custom', sfText('searchFilters.dateCustom', 'Custom…')]
        ];
        let selectedDatePreset = 'any';
        const datePresetButtons = new Map();

        const customDateRow = document.createElement('div');
        customDateRow.className = 'ft-sf-grid2';
        customDateRow.id = 'ft-sf-custom-dates';
        customDateRow.hidden = true;
        const dateFrom = makeInput('ft-sf-date-from', sfText('searchFilters.fromDate', 'From date'), 'date');
        const dateTo = makeInput('ft-sf-date-to', sfText('searchFilters.toDate', 'To date'), 'date');
        customDateRow.append(dateFrom.box, dateTo.box);

        const dateError = document.createElement('p');
        dateError.id = 'ft-sf-date-error';
        dateError.className = 'ft-sf-error';
        dateError.hidden = true;

        const setSelectedDatePreset = nextVal => {
            selectedDatePreset = nextVal || 'any';
            datePresetButtons.forEach((btn, key) => {
                const selected = key === selectedDatePreset;
                btn.classList.toggle('is-selected', selected);
                btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
            });
            const isNonVideo = resultType.sel.value === 'channels' || resultType.sel.value === 'playlists';
            customDateRow.hidden = isNonVideo || selectedDatePreset !== 'custom';
            if (selectedDatePreset !== 'custom') dateError.hidden = true;
            updateLiveTabBadges();
        };

        datePresetOptions.forEach(([val, label]) => {
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'ft-sf-pill';
            pill.dataset.ftDatePreset = val;
            pill.textContent = label;
            pill.addEventListener('click', () => {
                if (pill.disabled) return;
                setSelectedDatePreset(val);
            });
            datePresetButtons.set(val, pill);
            dateChipsRow.appendChild(pill);
        });
        dateWrap.append(dateLbl, dateChipsRow, customDateRow, dateError);

        // 4: Prioritize
        const advOrder = makeSelect('ft-sf-adv-order', sfText('searchFilters.prioritize', 'Prioritize'), [
            ['relevance', sfText('searchFilters.sortRelevance', 'Relevance')],
            ['rating', sfText('searchFilters.sortRating', 'Rating')],
            ['upload_date', sfText('searchFilters.sortDate', 'Upload date')],
            ['views', sfText('searchFilters.sortViews', 'View count')]
        ]);

        // 5: Features
        const featuresWrap = document.createElement('div');
        featuresWrap.className = 'ft-sf-row';
        const featuresLbl = document.createElement('span');
        featuresLbl.className = 'ft-sf-label';
        featuresLbl.textContent = sfText('searchFilters.featuresLabel', 'Features');
        const featuresGrid = document.createElement('div');
        featuresGrid.id = 'ft-sf-features';
        featuresGrid.className = 'ft-sf-features';
        getSearchFiltersFeatureSpecs().forEach(([featKey, featLabel]) => {
            const pill = document.createElement('label');
            pill.className = 'ft-sf-feature-pill';
            pill.dataset.ftFeature = featKey;
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.value = featKey;
            cb.dataset.ftFeatureCb = featKey;
            const txt = document.createElement('span');
            txt.textContent = featLabel;
            pill.append(cb, txt);
            featuresGrid.appendChild(pill);
        });
        featuresWrap.append(featuresLbl, featuresGrid);

        // 6: Advanced filters section — Videos & Channels tabs with active-filter counts
        const advSection = document.createElement('div');
        advSection.className = 'ft-sf-section-card';
        const advHead = document.createElement('div');
        advHead.className = 'ft-sf-section-head';
        const advTitle = document.createElement('span');
        advTitle.textContent = sfText('searchFilters.moreFilters', 'Advanced filters');
        advHead.appendChild(advTitle);

        const tabBar = document.createElement('div');
        tabBar.className = 'ft-sf-tabs';
        tabBar.setAttribute('role', 'tablist');
        const videosTabBtn = document.createElement('button');
        videosTabBtn.type = 'button';
        videosTabBtn.id = 'ft-sf-tab-videos';
        videosTabBtn.className = 'ft-sf-tab is-active';
        videosTabBtn.setAttribute('role', 'tab');
        videosTabBtn.setAttribute('aria-selected', 'true');
        videosTabBtn.setAttribute('aria-controls', 'ft-sf-panel-videos');
        const videosTabLabel = document.createElement('span');
        videosTabLabel.textContent = sfText('searchFilters.tabVideos', 'Videos');
        const videosTabBadge = document.createElement('span');
        videosTabBadge.id = 'ft-sf-badge-videos';
        videosTabBadge.className = 'ft-sf-tab-badge';
        videosTabBadge.hidden = true;
        videosTabBtn.append(videosTabLabel, videosTabBadge);

        const channelsTabBtn = document.createElement('button');
        channelsTabBtn.type = 'button';
        channelsTabBtn.id = 'ft-sf-tab-channels';
        channelsTabBtn.className = 'ft-sf-tab';
        channelsTabBtn.setAttribute('role', 'tab');
        channelsTabBtn.setAttribute('aria-selected', 'false');
        channelsTabBtn.setAttribute('aria-controls', 'ft-sf-panel-channels');
        const channelsTabLabel = document.createElement('span');
        channelsTabLabel.textContent = sfText('searchFilters.tabChannels', 'Channels');
        const channelsTabBadge = document.createElement('span');
        channelsTabBadge.id = 'ft-sf-badge-channels';
        channelsTabBadge.className = 'ft-sf-tab-badge';
        channelsTabBadge.hidden = true;
        channelsTabBtn.append(channelsTabLabel, channelsTabBadge);
        tabBar.append(videosTabBtn, channelsTabBtn);

        const videosPanel = document.createElement('div');
        videosPanel.id = 'ft-sf-panel-videos';
        videosPanel.className = 'ft-sf-tab-panel';
        videosPanel.setAttribute('role', 'tabpanel');
        videosPanel.setAttribute('aria-labelledby', 'ft-sf-tab-videos');

        const channelsPanel = document.createElement('div');
        channelsPanel.id = 'ft-sf-panel-channels';
        channelsPanel.className = 'ft-sf-tab-panel';
        channelsPanel.setAttribute('role', 'tabpanel');
        channelsPanel.setAttribute('aria-labelledby', 'ft-sf-tab-channels');
        channelsPanel.hidden = true;

        const selectTab = tabName => {
            const isVideos = tabName !== 'channels';
            videosTabBtn.classList.toggle('is-active', isVideos);
            videosTabBtn.setAttribute('aria-selected', isVideos ? 'true' : 'false');
            channelsTabBtn.classList.toggle('is-active', !isVideos);
            channelsTabBtn.setAttribute('aria-selected', !isVideos ? 'true' : 'false');
            videosPanel.hidden = !isVideos;
            channelsPanel.hidden = isVideos;
        };
        videosTabBtn.addEventListener('click', () => selectTab('videos'));
        channelsTabBtn.addEventListener('click', () => selectTab('channels'));

        // Videos tab controls
        const sortRow = document.createElement('div');
        sortRow.className = 'ft-sf-grid2';
        const sortBy = makeSelect('ft-sf-sort', sfText('searchFilters.sortTheseResults', 'Sort these results'), [
            ['relevance', sfText('searchFilters.sortRelevance', 'Relevance')],
            ['date', sfText('searchFilters.sortDate', 'Upload date')],
            ['views', sfText('searchFilters.sortViews', 'Views')],
            ['viewsPerDay', sfText('searchFilters.sortViewsPerDay', 'Views per day')],
            ['likes', sfText('searchFilters.sortLikes', 'Likes')],
            ['subscribers', sfText('searchFilters.sortSubscribers', 'Followers')],
            ['duration', sfText('searchFilters.sortDuration', 'Duration')]
        ]);
        const sortDir = makeSelect('ft-sf-dir', sfText('searchFilters.order', 'Order'), [
            ['desc', sfText('searchFilters.orderDesc', 'High to low')],
            ['asc', sfText('searchFilters.orderAsc', 'Low to high')]
        ]);
        sortRow.append(sortBy.box, sortDir.box);

        const shortsSeg = makeSegmented('ft-sf-shorts', sfText('searchFilters.shortVideos', 'Short videos'), [
            ['all', sfText('searchFilters.segAll', 'All')],
            ['hide', sfText('searchFilters.segHide', 'Hide')],
            ['only', sfText('searchFilters.segOnly', 'Only')]
        ]);

        // Duration Min/Max with h:m:s / 90m support + quick chips + inline error
        const durWrap = document.createElement('div');
        durWrap.className = 'ft-sf-row';
        const durRow = document.createElement('div');
        durRow.className = 'ft-sf-grid2';
        const durMin = makeInput('ft-sf-dur-min', sfText('searchFilters.durationMin', 'Min duration'), 'text', '4m / 1:30:00');
        const durMax = makeInput('ft-sf-dur-max', sfText('searchFilters.durationMax', 'Max duration'), 'text', '20m / 1:30:00');
        durRow.append(durMin.box, durMax.box);
        const durQuickRow = document.createElement('div');
        durQuickRow.className = 'ft-sf-pill-row';
        [
            [sfText('searchFilters.durQuickUnder4', 'Under 4m'), '', '4m'],
            [sfText('searchFilters.durQuick4to20', '4–20m'), '4m', '20m'],
            [sfText('searchFilters.durQuickOver20', 'Over 20m'), '20m', '']
        ].forEach(([label, lo, hi]) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ft-sf-pill';
            btn.textContent = label;
            btn.addEventListener('click', () => {
                durMin.inp.value = lo;
                durMax.inp.value = hi;
                durError.hidden = true;
                updateLiveTabBadges();
            });
            durQuickRow.appendChild(btn);
        });
        const durError = document.createElement('p');
        durError.id = 'ft-sf-dur-error';
        durError.className = 'ft-sf-error';
        durError.hidden = true;
        durWrap.append(durRow, durQuickRow, durError);

        // Views Min/Max with 1.2K / 3M support + quick chips + inline error
        const viewsWrap = document.createElement('div');
        viewsWrap.className = 'ft-sf-row';
        const viewsRow = document.createElement('div');
        viewsRow.className = 'ft-sf-grid2';
        const viewsMin = makeInput('ft-sf-views-min', sfText('searchFilters.minViews', 'Min views'), 'text', '1K');
        const viewsMax = makeInput('ft-sf-views-max', sfText('searchFilters.maxViews', 'Max views'), 'text', '1M');
        viewsRow.append(viewsMin.box, viewsMax.box);
        const viewsQuickRow = document.createElement('div');
        viewsQuickRow.className = 'ft-sf-pill-row';
        [
            [sfText('searchFilters.viewsQuickUnder1k', 'Under 1K'), '', '1K'],
            [sfText('searchFilters.viewsQuick1kTo100k', '1K–100K'), '1K', '100K'],
            [sfText('searchFilters.viewsQuickOver1m', 'Over 1M'), '1M', '']
        ].forEach(([label, lo, hi]) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ft-sf-pill';
            btn.textContent = label;
            btn.addEventListener('click', () => {
                viewsMin.inp.value = lo;
                viewsMax.inp.value = hi;
                viewsError.hidden = true;
                updateLiveTabBadges();
            });
            viewsQuickRow.appendChild(btn);
        });
        const viewsError = document.createElement('p');
        viewsError.id = 'ft-sf-views-error';
        viewsError.className = 'ft-sf-error';
        viewsError.hidden = true;
        viewsWrap.append(viewsRow, viewsQuickRow, viewsError);

        // Views per day Min/Max + inline error
        const vpdWrap = document.createElement('div');
        vpdWrap.className = 'ft-sf-row';
        const vpdRow = document.createElement('div');
        vpdRow.className = 'ft-sf-grid2';
        const vpdMin = makeInput('ft-sf-vpd-min', sfText('searchFilters.minViewsPerDay', 'Min views/day'), 'text', '500');
        const vpdMax = makeInput('ft-sf-vpd-max', sfText('searchFilters.maxViewsPerDay', 'Max views/day'), 'text', '10K');
        vpdRow.append(vpdMin.box, vpdMax.box);
        const vpdError = document.createElement('p');
        vpdError.id = 'ft-sf-vpd-error';
        vpdError.className = 'ft-sf-error';
        vpdError.hidden = true;
        vpdWrap.append(vpdRow, vpdError);

        // Watched status (read directly from card progress bars — zero extra network calls)
        const watchedSeg = makeSegmented('ft-sf-watched', sfText('searchFilters.watched', 'Watched'), [
            ['all', sfText('searchFilters.segAll', 'All')],
            ['unwatched', sfText('searchFilters.watchedUnwatched', 'Unwatched only')],
            ['hide_watched', sfText('searchFilters.watchedHide', 'Hide watched')]
        ]);

        // Search in: keep only videos already in one of your lists. Likes needs sign-in.
        const librarySeg = makeSegmented('ft-sf-library', sfText('searchFilters.searchIn', 'Search in'), [
            ['any', sfText('searchFilters.searchInAny', 'Anywhere')],
            ['history', sfText('searchFilters.searchInHistory', 'History')],
            ['likes', sfText('searchFilters.searchInLikes', 'Likes')],
            ['later', sfText('searchFilters.searchInLater', 'Saved for later')]
        ]);

        // Chip-based word lists
        const titleInclude = makeWordChipInput('ft-sf-title-inc', sfText('searchFilters.titleInclude', 'Title must include'), sfText('searchFilters.wordChipPlaceholder', 'Type word and press Enter'));
        const titleExclude = makeWordChipInput('ft-sf-title-exc', sfText('searchFilters.titleExclude', 'Title must exclude'), sfText('searchFilters.wordChipPlaceholder', 'Type word and press Enter'));

        videosPanel.append(sortRow, shortsSeg.box, watchedSeg.box, librarySeg.box, durWrap, viewsWrap, vpdWrap, titleInclude.box, titleExclude.box);

        // Channels tab controls
        const subsSeg = makeSegmented('ft-sf-subs', sfText('searchFilters.following', 'Following'), [
            ['all', sfText('searchFilters.segAll', 'All')],
            ['only', sfText('searchFilters.onlyFollowing', 'Only channels you follow')]
        ]);
        const channelIncludeInput = makeInput(
            'ft-sf-channel-inc',
            sfText('searchFilters.channelInclude', 'Only this channel'),
            'text',
            sfText('searchFilters.channelIncludePlaceholder', '@handle or channel name')
        );
        const verifiedSeg = makeSegmented('ft-sf-verified', sfText('searchFilters.verified', 'Verified'), [
            ['either', sfText('searchFilters.segAll', 'All')],
            ['hide', sfText('searchFilters.segHide', 'Hide')],
            ['only', sfText('searchFilters.segOnly', 'Only')]
        ]);
        const excludeChannels = makeWordChipInput('ft-sf-channel-exc', sfText('searchFilters.excludeChannels', 'Exclude channels by name'), sfText('searchFilters.wordChipPlaceholder', 'Type word and press Enter'));
        channelsPanel.append(subsSeg.box, channelIncludeInput.box, verifiedSeg.box, excludeChannels.box);

        advSection.append(advHead, tabBar, videosPanel, channelsPanel);

        function updateLiveTabBadges() {
            let vCount = 0;
            if (selectedDatePreset === '5years' || selectedDatePreset === '10years' || (selectedDatePreset === 'custom' && (dateFrom.inp.value || dateTo.inp.value))) vCount += 1;
            if (durMin.inp.value.trim() || durMax.inp.value.trim()) vCount += 1;
            if (viewsMin.inp.value.trim() || viewsMax.inp.value.trim()) vCount += 1;
            if (vpdMin.inp.value.trim() || vpdMax.inp.value.trim()) vCount += 1;
            if (titleInclude.box.querySelectorAll('.ft-sf-word-chip').length > 0) vCount += 1;
            if (titleExclude.box.querySelectorAll('.ft-sf-word-chip').length > 0) vCount += 1;
            if (shortsSeg.getValue() !== 'all') vCount += 1;
            if (watchedSeg.getValue() !== 'all') vCount += 1;
            if (librarySeg.getValue() !== 'any') vCount += 1;
            if (sortBy.sel.value !== 'relevance') vCount += 1;

            let cCount = 0;
            if (subsSeg.getValue() === 'only') cCount += 1;
            if (channelIncludeInput.inp.value.trim()) cCount += 1;
            if (verifiedSeg.getValue() !== 'either') cCount += 1;
            if (excludeChannels.box.querySelectorAll('.ft-sf-word-chip').length > 0) cCount += 1;

            videosTabBadge.textContent = String(vCount);
            videosTabBadge.hidden = vCount === 0;
            channelsTabBadge.textContent = String(cCount);
            channelsTabBadge.hidden = cCount === 0;
        }

        [sortBy.sel, durMin.inp, durMax.inp, viewsMin.inp, viewsMax.inp, vpdMin.inp, vpdMax.inp, dateFrom.inp, dateTo.inp, channelIncludeInput.inp].forEach(el => {
            el.addEventListener('input', updateLiveTabBadges);
            el.addEventListener('change', updateLiveTabBadges);
        });

        const syncVideoOnlyControls = () => {
            const isNonVideo = resultType.sel.value === 'channels' || resultType.sel.value === 'playlists';
            advLength.sel.disabled = isNonVideo;
            datePresetButtons.forEach(btn => {
                btn.disabled = isNonVideo;
                btn.classList.toggle('is-disabled', isNonVideo);
            });
            if (isNonVideo) {
                advLength.sel.value = 'any';
                setSelectedDatePreset('any');
                customDateRow.hidden = true;
            } else {
                customDateRow.hidden = selectedDatePreset !== 'custom';
            }
            featuresGrid.querySelectorAll('label[data-ft-feature]').forEach(pill => {
                pill.classList.toggle('is-disabled', isNonVideo);
                const cb = pill.querySelector('input[type="checkbox"]');
                if (cb) {
                    cb.disabled = isNonVideo;
                    if (isNonVideo) cb.checked = false;
                }
            });
        };
        resultType.sel.addEventListener('change', syncVideoOnlyControls);

        // Saved search Export / Import
        const transferWrap = document.createElement('div');
        transferWrap.className = 'ft-sf-transfer';
        const transferRow = document.createElement('div');
        transferRow.className = 'ft-sf-transfer-row';
        const exportBtn = document.createElement('button');
        exportBtn.type = 'button';
        exportBtn.id = 'ft-sf-export-btn';
        exportBtn.className = 'ft-sf-btn';
        exportBtn.textContent = sfText('searchFilters.exportSaved', 'Export');
        const importToggleBtn = document.createElement('button');
        importToggleBtn.type = 'button';
        importToggleBtn.id = 'ft-sf-import-toggle-btn';
        importToggleBtn.className = 'ft-sf-btn';
        importToggleBtn.textContent = sfText('searchFilters.importSaved', 'Import');
        const transferStatus = document.createElement('span');
        transferStatus.id = 'ft-sf-transfer-status';
        transferStatus.className = 'ft-sf-transfer-status';
        transferStatus.setAttribute('role', 'status');
        transferStatus.setAttribute('aria-live', 'polite');
        transferRow.append(exportBtn, importToggleBtn, transferStatus);

        const transferBox = document.createElement('div');
        transferBox.id = 'ft-sf-transfer-box';
        transferBox.className = 'ft-sf-transfer-box';
        transferBox.hidden = true;
        const transferArea = document.createElement('textarea');
        transferArea.id = 'ft-sf-transfer-json';
        transferArea.className = 'ft-sf-textarea';
        transferArea.rows = 4;
        transferArea.placeholder = sfText('searchFilters.importPlaceholder', 'Paste saved search JSON');
        const importLoadBtn = document.createElement('button');
        importLoadBtn.type = 'button';
        importLoadBtn.id = 'ft-sf-import-load-btn';
        importLoadBtn.className = 'ft-sf-btn';
        importLoadBtn.textContent = sfText('searchFilters.importLoad', 'Load saved search');
        transferBox.append(transferArea, importLoadBtn);
        transferWrap.append(transferRow, transferBox);

        // Footer actions
        const actions = document.createElement('div');
        actions.className = 'ft-sf-actions';
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'ft-sf-btn';
        resetBtn.textContent = sfText('searchFilters.reset', 'Reset');
        const applyBtn = document.createElement('button');
        applyBtn.type = 'submit';
        applyBtn.className = 'ft-sf-btn ft-sf-btn--primary';
        applyBtn.textContent = sfText('searchFilters.showResults', 'Show results');
        actions.append(resetBtn, applyBtn);

        const sendUpdate = (nextFilters, nextSp) => {
            const api = (typeof browser !== 'undefined' && browser.runtime) ? browser : (typeof chrome !== 'undefined' ? chrome : null);
            const finish = () => {
                panel.hidden = true;
                trigger.setAttribute('aria-expanded', 'false');
                applySearchFilterSpToResultsUrl(nextSp);
            };
            if (!api?.runtime?.sendMessage) {
                finish();
                return;
            }
            api.runtime.sendMessage({ action: 'FilterTube_UpdateSearchFilters', searchFilters: nextFilters }, finish);
        };

        exportBtn.addEventListener('click', () => {
            const liveHideShorts = Boolean(window.currentSettings?.hideAllShorts || window.currentSettings?.hideShorts);
            const selectedFeatures = Array.from(featuresGrid.querySelectorAll('input[type="checkbox"]:checked'))
                .map(cb => cb.value);
            const advUploaded = ['hour', 'day', 'week', 'month', 'year'].includes(selectedDatePreset) ? selectedDatePreset : 'any';
            const exported = typeof engine.exportSavedSearch === 'function'
                ? engine.exportSavedSearch({
                    resultType: resultType.sel.value,
                    uploaded: advUploaded,
                    length: advLength.sel.value,
                    order: advOrder.sel.value,
                    features: selectedFeatures
                }, { hideShorts: liveHideShorts })
                : {};
            const jsonText = JSON.stringify(exported, null, 2);
            transferArea.value = jsonText;
            transferBox.hidden = false;
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                navigator.clipboard.writeText(jsonText).then(() => {
                    transferStatus.textContent = sfText('searchFilters.exportCopied', 'Saved search copied.');
                }).catch(() => {
                    transferStatus.textContent = sfText('searchFilters.exportReady', 'Saved search ready to copy.');
                });
            } else {
                transferStatus.textContent = sfText('searchFilters.exportReady', 'Saved search ready to copy.');
            }
        });

        importToggleBtn.addEventListener('click', () => {
            transferBox.hidden = !transferBox.hidden;
            transferStatus.textContent = '';
            if (!transferBox.hidden) transferArea.focus();
        });

        importLoadBtn.addEventListener('click', () => {
            const liveHideShorts = Boolean(window.currentSettings?.hideAllShorts || window.currentSettings?.hideShorts);
            const parsed = typeof engine.importSavedSearch === 'function'
                ? engine.importSavedSearch(transferArea.value, { hideShorts: liveHideShorts })
                : { ok: false };
            if (!parsed || !parsed.ok) {
                transferStatus.textContent = sfText('searchFilters.importInvalid', 'Enter valid saved search JSON.');
                return;
            }
            transferStatus.textContent = '';
            transferBox.hidden = true;
            const reqSp = typeof engine.effectiveRequestSp === 'function'
                ? engine.effectiveRequestSp(parsed.searchFilters, { hideShorts: liveHideShorts })
                : (parsed.canonical?.sp || null);
            sendUpdate(parsed.searchFilters, reqSp);
        });

        resetBtn.addEventListener('click', () => {
            sendUpdate(null, null);
        });

        panel.addEventListener('submit', event => {
            event.preventDefault();
            const liveHideShorts = Boolean(window.currentSettings?.hideAllShorts || window.currentSettings?.hideShorts);

            // Clear prior inline errors
            [dateError, durError, viewsError, vpdError].forEach(el => {
                el.hidden = true;
                el.textContent = '';
            });

            const parseDur = val => typeof engine.parseDurationInput === 'function' ? engine.parseDurationInput(val) : null;
            const parseNum = val => typeof engine.parseNumberInput === 'function' ? engine.parseNumberInput(val) : null;

            const dMin = parseDur(durMin.inp.value);
            const dMax = parseDur(durMax.inp.value);
            const vMin = parseNum(viewsMin.inp.value);
            const vMax = parseNum(viewsMax.inp.value);
            const pMin = parseNum(vpdMin.inp.value);
            const pMax = parseNum(vpdMax.inp.value);
            const afterMs = selectedDatePreset === 'custom' ? parseDateInputStartMs(dateFrom.inp.value) : null;
            const beforeMs = selectedDatePreset === 'custom' ? parseDateInputEndMs(dateTo.inp.value) : null;

            let firstInvalid = null;
            if (selectedDatePreset === 'custom' && afterMs !== null && beforeMs !== null && beforeMs < afterMs) {
                dateError.textContent = sfText('searchFilters.rangeErrorDate', 'End date must be on or after start date.');
                dateError.hidden = false;
                firstInvalid = firstInvalid || dateTo.inp;
            }
            if (Number.isNaN(dMin) || Number.isNaN(dMax)) {
                durError.textContent = sfText('searchFilters.rangeErrorDurationFormat', 'Use formats like 1:30:00, 90m, or 45s.');
                durError.hidden = false;
                firstInvalid = firstInvalid || (Number.isNaN(dMin) ? durMin.inp : durMax.inp);
            } else if (dMin !== null && dMax !== null && dMax < dMin) {
                durError.textContent = sfText('searchFilters.rangeErrorMaxBelowMin', 'Max must be greater than or equal to Min.');
                durError.hidden = false;
                firstInvalid = firstInvalid || durMax.inp;
            }
            if (Number.isNaN(vMin) || Number.isNaN(vMax)) {
                viewsError.textContent = sfText('searchFilters.rangeErrorNumberFormat', 'Use numbers like 500, 1.2K, or 3M.');
                viewsError.hidden = false;
                firstInvalid = firstInvalid || (Number.isNaN(vMin) ? viewsMin.inp : viewsMax.inp);
            } else if (vMin !== null && vMax !== null && vMax < vMin) {
                viewsError.textContent = sfText('searchFilters.rangeErrorMaxBelowMin', 'Max must be greater than or equal to Min.');
                viewsError.hidden = false;
                firstInvalid = firstInvalid || viewsMax.inp;
            }
            if (Number.isNaN(pMin) || Number.isNaN(pMax)) {
                vpdError.textContent = sfText('searchFilters.rangeErrorNumberFormat', 'Use numbers like 500, 1.2K, or 3M.');
                vpdError.hidden = false;
                firstInvalid = firstInvalid || (Number.isNaN(pMin) ? vpdMin.inp : vpdMax.inp);
            } else if (pMin !== null && pMax !== null && pMax < pMin) {
                vpdError.textContent = sfText('searchFilters.rangeErrorMaxBelowMin', 'Max must be greater than or equal to Min.');
                vpdError.hidden = false;
                firstInvalid = firstInvalid || vpdMax.inp;
            }
            if (firstInvalid) {
                if (firstInvalid !== dateTo.inp) selectTab('videos');
                firstInvalid.focus();
                return;
            }

            const selectedFeatures = Array.from(featuresGrid.querySelectorAll('input[type="checkbox"]:checked'))
                .map(cb => cb.value);
            const isProviderUploadPreset = ['hour', 'day', 'week', 'month', 'year'].includes(selectedDatePreset);
            const advUploaded = isProviderUploadPreset ? selectedDatePreset : 'any';
            const canonical = typeof engine.toCanonicalJson === 'function'
                ? engine.toCanonicalJson({
                    resultType: resultType.sel.value,
                    uploaded: advUploaded,
                    length: advLength.sel.value,
                    order: advOrder.sel.value,
                    features: selectedFeatures
                }, { hideShorts: liveHideShorts })
                : { resultType: 'all', uploaded: 'any', length: 'any', order: 'relevance', features: [] };

            const legacyDatePreset = selectedDatePreset === 'day' ? 'today' : selectedDatePreset;
            const chosenShorts = shortsSeg.getValue();
            const next = Object.assign({
                enabled: true,
                sortBy: sortBy.sel.value,
                sortAscending: sortDir.sel.value === 'asc',
                datePreset: legacyDatePreset,
                publishedAfterMs: afterMs,
                publishedBeforeMs: beforeMs,
                shortsMode: liveHideShorts && chosenShorts === 'only' ? 'all' : chosenShorts,
                watchedMode: watchedSeg.getValue(),
                librarySource: librarySeg.getValue() !== 'any' ? librarySeg.getValue() : null,
                subscriptionsOnly: subsSeg.getValue() === 'only',
                channelInclude: channelIncludeInput.inp.value.trim(),
                verifiedMode: verifiedSeg.getValue(),
                durationMinSeconds: dMin,
                durationMaxSeconds: dMax,
                viewsMin: vMin,
                viewsMax: vMax,
                viewsPerDayMin: pMin,
                viewsPerDayMax: pMax,
                titleInclude: titleInclude.getWords(),
                titleExclude: titleExclude.getWords(),
                excludeChannelKeywords: excludeChannels.getWords()
            }, canonical);

            const normalized = engine.normalize(next, { hideShorts: liveHideShorts });
            const requestSp = typeof engine.effectiveRequestSp === 'function'
                ? engine.effectiveRequestSp(normalized, { hideShorts: liveHideShorts })
                : (canonical.sp || null);
            sendUpdate(normalized, requestSp);
        });

        const getPanelFocusables = () => Array.from(
            panel.querySelectorAll('button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
        ).filter(el => !el.hidden && el.offsetParent !== null);

        const closePanel = (returnFocus = false) => {
            panel.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
            if (returnFocus) trigger.focus();
        };

        closeBtn.addEventListener('click', () => closePanel(true));

        panel.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closePanel(true);
                return;
            }
            if (event.key === 'Tab') {
                const focusables = getPanelFocusables();
                if (focusables.length < 2) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first.focus();
                }
            }
        });

        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && !panel.hidden) {
                event.preventDefault();
                closePanel(true);
            }
        });

        document.addEventListener('click', event => {
            if (!panel.hidden && !wrap.contains(event.target)) {
                closePanel(false);
            }
        });

        trigger.addEventListener('click', () => {
            const willOpen = panel.hidden;
            panel.hidden = !willOpen;
            trigger.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
            if (willOpen) resultType.sel.focus();
        });

        const emptyHint = document.createElement('p');
        emptyHint.id = 'ft-sf-empty-hint';
        emptyHint.className = 'ft-sf-empty-hint';
        emptyHint.textContent = sfText('searchFilters.stateEmpty', 'Set any filter below and select Show results.');

        panel._ftRefs = {
            resultType, advLength, advOrder, featuresGrid,
            setSelectedDatePreset, dateFrom, dateTo, dateError,
            sortBy, sortDir, shortsSeg, watchedSeg, librarySeg, subsSeg, channelIncludeInput, verifiedSeg,
            durMin, durMax, durError, viewsMin, viewsMax, viewsError, vpdMin, vpdMax, vpdError,
            titleInclude, titleExclude, excludeChannels,
            syncVideoOnlyControls, updateLiveTabBadges
        };

        panel.append(head, chipsBar, emptyHint, typeDurRow, dateWrap, advOrder.box, featuresWrap, advSection, transferWrap, actions);
        wrap.append(trigger, inlineChips, panel);
        if (centerAnchor) {
            centerAnchor.appendChild(wrap);
        } else {
            fallbackAnchor.insertAdjacentElement('afterend', wrap);
        }
    }

    const docDir = document.documentElement?.getAttribute('dir') || document.dir || 'ltr';
    wrap.setAttribute('dir', docDir);
    const emptyHintEl = wrap.querySelector('#ft-sf-empty-hint');
    if (emptyHintEl) emptyHintEl.hidden = active;

    const trigger = wrap.querySelector('.ft-sf-trigger');
    if (trigger) {
        trigger.classList.toggle('is-active', active);
        trigger.textContent = active
            ? sfText('searchFilters.triggerActive', 'Search filters · On')
            : sfText('searchFilters.trigger', 'Search filters');
    }

    const panel = wrap.querySelector('#ft-sf-panel');
    if (panel && panel._ftRefs) {
        const refs = panel._ftRefs;
        // Content filters always win: withhold Clips ("shorts") when hideAllShorts/hideShorts is active
        const clipsOption = refs.resultType.sel.querySelector('option[value="shorts"]');
        if (clipsOption) {
            clipsOption.hidden = hideShorts;
            clipsOption.disabled = hideShorts;
        }
        const shortsOnlyBtn = refs.shortsSeg.buttons.get('only');
        if (shortsOnlyBtn) {
            shortsOnlyBtn.disabled = hideShorts;
        }
        // Likes reads the signed-in account, so it is off when signed out and on child profiles.
        const likesSignedIn = !isChildSearchProfile(settings || window.currentSettings) && detectSearchSignInState() !== false;
        const likesBtn = refs.librarySeg ? refs.librarySeg.buttons.get('likes') : null;
        if (likesBtn) {
            likesBtn.disabled = !likesSignedIn;
            if (likesSignedIn) {
                likesBtn.removeAttribute('title');
            } else {
                likesBtn.title = sfText('searchFilters.searchInLikesNeedsSignIn', 'Sign in to search your likes.');
                if (refs.librarySeg.getValue() === 'likes') refs.librarySeg.setValue('any');
            }
        }

        // Render localized removable active chips (never leaking synthetic covering upload windows)
        const typeLabels = {
            videos: sfText('searchFilters.typeVideos', 'Videos'),
            shorts: sfText('searchFilters.typeClips', 'Clips'),
            live: sfText('searchFilters.typeLive', 'Live'),
            channels: sfText('searchFilters.typeChannels', 'Channels'),
            playlists: sfText('searchFilters.typePlaylists', 'Playlists'),
            movies: sfText('searchFilters.typeMovies', 'Movies')
        };
        const uploadedLabels = {
            hour: sfText('searchFilters.dateHour', 'Last hour'),
            day: sfText('searchFilters.dateToday', 'Today'),
            week: sfText('searchFilters.dateWeek', 'This week'),
            month: sfText('searchFilters.dateMonth', 'This month'),
            year: sfText('searchFilters.dateYear', 'This year')
        };
        const lengthLabels = {
            short: sfText('searchFilters.lengthShort', 'Under 3 minutes'),
            medium: sfText('searchFilters.lengthMedium', '3–20 minutes'),
            long: sfText('searchFilters.lengthLong', 'Over 20 minutes')
        };
        const orderLabels = {
            rating: sfText('searchFilters.sortRating', 'Rating'),
            upload_date: sfText('searchFilters.sortDate', 'Upload date'),
            views: sfText('searchFilters.sortViews', 'View count')
        };
        const featureLabelMap = Object.fromEntries(getSearchFiltersFeatureSpecs());
        const fmtDurChip = typeof engine.formatDurationInput === 'function' ? engine.formatDurationInput : (s => `${Math.round(s / 60)}m`);
        const fmtNumChip = typeof engine.formatCompactNumber === 'function' ? engine.formatCompactNumber : (n => String(n));
        const chips = [];
        if (advancedState.resultType !== 'all') {
            chips.push({ label: typeLabels[advancedState.resultType] || advancedState.resultType, advPatch: { resultType: 'all' } });
        }
        if (current.datePreset === 'custom' && (current.publishedAfterMs !== null || current.publishedBeforeMs !== null)) {
            const fromTxt = formatDateInputMs(current.publishedAfterMs);
            const toTxt = formatDateInputMs(current.publishedBeforeMs);
            const rangeLbl = fromTxt && toTxt ? `${fromTxt} – ${toTxt}` : (fromTxt ? `≥ ${fromTxt}` : `≤ ${toTxt}`);
            chips.push({ label: rangeLbl, advPatch: { uploaded: 'any' }, localPatch: { datePreset: 'any', publishedAfterMs: null, publishedBeforeMs: null }, shortcutKinds: ['DATE_PRESET'] });
        } else if (current.datePreset === '5years') {
            chips.push({ label: sfText('searchFilters.date5Years', 'Last 5 years'), localPatch: { datePreset: 'any' }, shortcutKinds: ['DATE_PRESET'] });
        } else if (current.datePreset === '10years') {
            chips.push({ label: sfText('searchFilters.date10Years', 'Last 10 years'), localPatch: { datePreset: 'any' }, shortcutKinds: ['DATE_PRESET'] });
        } else if (advancedState.uploaded !== 'any') {
            chips.push({ label: uploadedLabels[advancedState.uploaded] || advancedState.uploaded, advPatch: { uploaded: 'any' }, localPatch: { datePreset: 'any' }, shortcutKinds: ['DATE_PRESET'] });
        } else if (current.datePreset && current.datePreset !== 'any' && current.datePreset !== 'custom') {
            const mappedKey = current.datePreset === 'today' ? 'day' : current.datePreset;
            chips.push({ label: uploadedLabels[mappedKey] || current.datePreset, advPatch: { uploaded: 'any' }, localPatch: { datePreset: 'any' }, shortcutKinds: ['DATE_PRESET'] });
        }
        if (advancedState.length !== 'any') {
            chips.push({ label: lengthLabels[advancedState.length] || advancedState.length, advPatch: { length: 'any' } });
        }
        if (advancedState.order !== 'relevance') {
            chips.push({ label: orderLabels[advancedState.order] || advancedState.order, advPatch: { order: 'relevance' } });
        }
        (advancedState.features || []).forEach(feat => {
            chips.push({
                label: featureLabelMap[feat] || feat.toUpperCase(),
                advPatch: { features: advancedState.features.filter(f => f !== feat) }
            });
        });
        if (current.durationMinSeconds !== null || current.durationMaxSeconds !== null) {
            const minTxt = current.durationMinSeconds !== null ? fmtDurChip(current.durationMinSeconds) : '';
            const maxTxt = current.durationMaxSeconds !== null ? fmtDurChip(current.durationMaxSeconds) : '';
            const durLabel = minTxt && maxTxt ? `${minTxt}–${maxTxt}` : (minTxt ? `≥ ${minTxt}` : `≤ ${maxTxt}`);
            chips.push({
                label: durLabel,
                localPatch: { durationMinSeconds: null, durationMaxSeconds: null },
                shortcutKinds: ['MIN_DURATION', 'MAX_DURATION']
            });
        }
        if (current.viewsMin !== null || current.viewsMax !== null) {
            const minTxt = current.viewsMin !== null ? fmtNumChip(current.viewsMin) : '';
            const maxTxt = current.viewsMax !== null ? fmtNumChip(current.viewsMax) : '';
            const viewsUnit = sfText('searchFilters.viewsUnit', 'views');
            const viewsLabel = minTxt && maxTxt ? `${minTxt}–${maxTxt} ${viewsUnit}` : (minTxt ? `≥ ${minTxt} ${viewsUnit}` : `≤ ${maxTxt} ${viewsUnit}`);
            chips.push({
                label: viewsLabel,
                localPatch: { viewsMin: null, viewsMax: null },
                shortcutKinds: ['MIN_VIEWS', 'MAX_VIEWS']
            });
        }
        if (current.viewsPerDayMin !== null || current.viewsPerDayMax !== null) {
            const minTxt = current.viewsPerDayMin !== null ? fmtNumChip(current.viewsPerDayMin) : '';
            const maxTxt = current.viewsPerDayMax !== null ? fmtNumChip(current.viewsPerDayMax) : '';
            const vpdUnit = sfText('searchFilters.viewsPerDayUnit', 'views/day');
            const vpdLabel = minTxt && maxTxt ? `${minTxt}–${maxTxt} ${vpdUnit}` : (minTxt ? `≥ ${minTxt} ${vpdUnit}` : `≤ ${maxTxt} ${vpdUnit}`);
            chips.push({
                label: vpdLabel,
                localPatch: { viewsPerDayMin: null, viewsPerDayMax: null }
            });
        }
        if (current.channelInclude) {
            chips.push({
                label: sfText('searchFilters.chipChannel', 'Channel: {channel}', { channel: current.channelInclude }),
                localPatch: { channelInclude: '' },
                shortcutKinds: ['CHANNEL']
            });
        }
        if (current.subscriptionsOnly) {
            chips.push({
                label: sfText('searchFilters.onlyFollowing', 'Only channels you follow'),
                localPatch: { subscriptionsOnly: false },
                shortcutKinds: ['ONLY_FOLLOWING']
            });
        }
        if (current.watchedMode === 'unwatched') {
            chips.push({
                label: sfText('searchFilters.watchedUnwatched', 'Unwatched only'),
                localPatch: { watchedMode: 'all' },
                shortcutKinds: ['UNWATCHED']
            });
        } else if (current.watchedMode === 'hide_watched') {
            chips.push({
                label: sfText('searchFilters.watchedHide', 'Hide watched'),
                localPatch: { watchedMode: 'all' }
            });
        }
        if (current.librarySource) {
            const sourceLabels = {
                history: sfText('searchFilters.searchInHistory', 'History'),
                likes: sfText('searchFilters.searchInLikes', 'Likes'),
                later: sfText('searchFilters.searchInLater', 'Saved for later')
            };
            chips.push({
                label: sfText('searchFilters.chipSearchIn', 'In: {source}', { source: sourceLabels[current.librarySource] || current.librarySource }),
                localPatch: { librarySource: null },
                shortcutKinds: ['LIBRARY_SOURCE']
            });
        }
        if (current.verifiedMode === 'only') {
            chips.push({ label: sfText('searchFilters.verifiedOnly', 'Verified only'), localPatch: { verifiedMode: 'either' } });
        } else if (current.verifiedMode === 'hide') {
            chips.push({ label: sfText('searchFilters.verifiedHide', 'Hide verified'), localPatch: { verifiedMode: 'either' } });
        }
        if (current.titleInclude && current.titleInclude.length > 0) {
            chips.push({
                label: sfText('searchFilters.chipTitleInclude', 'Title: +{words}', { words: current.titleInclude.join(', ') }),
                localPatch: { titleInclude: [] }
            });
        }
        if (current.titleExclude && current.titleExclude.length > 0) {
            chips.push({
                label: sfText('searchFilters.chipTitleExclude', 'Title: -{words}', { words: current.titleExclude.join(', ') }),
                localPatch: { titleExclude: [] }
            });
        }
        if (current.excludeChannelKeywords && current.excludeChannelKeywords.length > 0) {
            chips.push({
                label: sfText('searchFilters.chipChannelExclude', 'Channel: -{words}', { words: current.excludeChannelKeywords.join(', ') }),
                localPatch: { excludeChannelKeywords: [] }
            });
        }

        const populateChips = container => {
            if (!container) return;
            container.replaceChildren();
            container.hidden = chips.length === 0;
            chips.forEach(({ label, advPatch, localPatch, shortcutKinds }) => {
                const chipBtn = document.createElement('button');
                chipBtn.type = 'button';
                chipBtn.className = 'ft-sf-chip';
                chipBtn.textContent = `${label} ×`;
                chipBtn.setAttribute('aria-label', `${label} ×`);
                chipBtn.addEventListener('click', () => {
                    const nextAdv = Object.assign({}, advancedState, advPatch || {});
                    const canonical = engine.toCanonicalJson(nextAdv, { hideShorts });
                    const merged = engine.normalize(Object.assign({}, current, localPatch || {}, canonical), { hideShorts });
                    const reqSp = typeof engine.effectiveRequestSp === 'function'
                        ? engine.effectiveRequestSp(merged, { hideShorts })
                        : (canonical.sp || null);
                    let nextQuery = null;
                    if (Array.isArray(shortcutKinds) && shortcutKinds.length > 0 && typeof engine.stripSearchShortcut === 'function') {
                        try {
                            const urlObj = new URL(document.location.href);
                            let q = urlObj.searchParams.get('search_query') || '';
                            const originalQ = q;
                            shortcutKinds.forEach(kind => {
                                q = engine.stripSearchShortcut(q, kind);
                            });
                            if (q !== originalQ) {
                                nextQuery = q;
                            }
                        } catch (_) { }
                    }
                    commitSearchFilterChipRemoval({ merged, reqSp, nextQuery });
                });
                container.appendChild(chipBtn);
            });
        };
        populateChips(panel.querySelector('#ft-sf-chips'));
        populateChips(wrap.querySelector('#ft-sf-inline-chips'));

        if (panel.hidden) {
            refs.resultType.sel.value = advancedState.resultType || 'all';
            refs.advLength.sel.value = advancedState.length || 'any';
            refs.advOrder.sel.value = advancedState.order || 'relevance';
            const effectiveDatePreset = (current.datePreset === 'custom' || current.datePreset === '5years' || current.datePreset === '10years')
                ? current.datePreset
                : (advancedState.uploaded !== 'any' ? advancedState.uploaded : (current.datePreset === 'today' ? 'day' : (current.datePreset || 'any')));
            refs.dateFrom.inp.value = formatDateInputMs(current.publishedAfterMs);
            refs.dateTo.inp.value = formatDateInputMs(current.publishedBeforeMs);
            refs.setSelectedDatePreset(effectiveDatePreset);
            refs.syncVideoOnlyControls();
            const isNonVideo = advancedState.resultType === 'channels' || advancedState.resultType === 'playlists';
            const selectedFeats = new Set(advancedState.features || []);
            refs.featuresGrid.querySelectorAll('label[data-ft-feature]').forEach(pill => {
                const cb = pill.querySelector('input[type="checkbox"]');
                if (cb) cb.checked = !isNonVideo && selectedFeats.has(cb.value);
            });
            refs.sortBy.sel.value = current.sortBy || 'relevance';
            refs.sortDir.sel.value = current.sortAscending ? 'asc' : 'desc';
            refs.shortsSeg.setValue(hideShorts && current.shortsMode === 'only' ? 'all' : (current.shortsMode || 'all'));
            refs.watchedSeg.setValue(current.watchedMode || 'all');
            if (refs.librarySeg) {
                const lib = current.librarySource || 'any';
                const libBtn = refs.librarySeg.buttons.get(lib);
                refs.librarySeg.setValue(libBtn && libBtn.disabled ? 'any' : lib);
            }
            refs.subsSeg.setValue(current.subscriptionsOnly ? 'only' : 'all');
            if (refs.channelIncludeInput) refs.channelIncludeInput.inp.value = current.channelInclude || '';
            refs.verifiedSeg.setValue(current.verifiedMode || 'either');
            const fmtDur = typeof engine.formatDurationInput === 'function' ? engine.formatDurationInput : (s => (s !== null ? String(Math.round(s / 60)) : ''));
            const fmtNum = typeof engine.formatCompactNumber === 'function' ? engine.formatCompactNumber : (n => (n !== null ? String(n) : ''));
            refs.durMin.inp.value = current.durationMinSeconds !== null ? fmtDur(current.durationMinSeconds) : '';
            refs.durMax.inp.value = current.durationMaxSeconds !== null ? fmtDur(current.durationMaxSeconds) : '';
            refs.viewsMin.inp.value = current.viewsMin !== null ? fmtNum(current.viewsMin) : '';
            refs.viewsMax.inp.value = current.viewsMax !== null ? fmtNum(current.viewsMax) : '';
            refs.vpdMin.inp.value = current.viewsPerDayMin !== null ? fmtNum(current.viewsPerDayMin) : '';
            refs.vpdMax.inp.value = current.viewsPerDayMax !== null ? fmtNum(current.viewsPerDayMax) : '';
            refs.titleInclude.setWords(current.titleInclude || []);
            refs.titleExclude.setWords(current.titleExclude || []);
            refs.excludeChannels.setWords(current.excludeChannelKeywords || []);
            [refs.dateError, refs.durError, refs.viewsError, refs.vpdError].forEach(el => { el.hidden = true; });
            refs.updateLiveTabBadges();
        }
    }
}

var ftSearchLastSyncedShortcutQuery = '';
var ftSearchShortcutFormHooked = false;
var ftSearchNavInFlight = false;
var FT_CHANNEL_SEARCH_BAR_ID = 'ft-channel-videos-search-bar';
var FT_CHANNEL_SEARCH_RESULTS_ID = 'ft-channel-videos-search-results';
var FT_CHANNEL_SEARCH_STYLE_ID = 'ft-channel-videos-search-style';
var FT_CHANNEL_SEARCH_DEFAULT_PAGE_LIMIT = 10;
var ftChannelSearchActiveToken = 0;
var ftChannelSearchState = null;
var ftChannelSearchAbortController = null;

var FT_AD_BROWSE_KEYS = new Set([
    'adSlotRenderer',
    'inFeedAdLayoutRenderer',
    'promotedSparklesWebRenderer',
    'promotedVideoRenderer',
    'displayAdRenderer',
    'actionCompanionAdRenderer',
    'bannerPromoRenderer',
    'statementBannerRenderer',
    'mealbarPromoRenderer',
    'brandVideoSingletonRenderer',
    'adInfoRenderer',
    'adsEngagementPanelContentRenderer'
]);

function isChildSearchProfile(settings) {
    const src = settings || (typeof window !== 'undefined' ? window.currentSettings : null);
    return Boolean(src && (src.activeProfileKind === 'child' || src.askParentChild === true));
}

function detectSearchSignInState() {
    try {
        if (document.querySelector('ytd-masthead #avatar-btn, button#avatar-btn')) return true;
        if (document.querySelector('ytd-masthead a[href*="accounts.google.com/ServiceLogin"], ytd-masthead a[href*="/signin"]')) return false;
    } catch (_) { }
    return null;
}

function extractDomCardChannelIdentity(card, settings, videoId) {
    const channelId = extractDomCardChannelId(card, settings) || (videoId ? (settings?.videoChannelMap?.[videoId] || '') : '');
    let channelName = '';
    let channelHandle = '';
    try {
        const nameEl = card?.querySelector?.('ytd-channel-name #text, ytd-channel-name a, #channel-info #text, #channel-info a');
        channelName = (nameEl?.textContent || '').trim();
        const chLink = card?.querySelector?.('ytd-channel-name a[href], #channel-info a[href], a[href*="/@"]');
        const href = chLink?.getAttribute?.('href') || '';
        const hMatch = href.match(/\/(@[^/?#]+)/);
        if (hMatch) channelHandle = hMatch[1];
    } catch (_) { }
    return { channelId, channelName, channelHandle };
}

function buildUpdatedResultsUrl(nextSp, nextQuery) {
    try {
        const url = new URL(document.location.href);
        if (url.pathname !== '/results') return { changed: false, href: url.toString() };
        let changed = false;
        if (typeof nextQuery === 'string') {
            const currentQ = url.searchParams.get('search_query') || '';
            if (nextQuery !== currentQ) {
                url.searchParams.set('search_query', nextQuery);
                changed = true;
            }
        }
        if (nextSp) {
            const decodedSp = decodeURIComponent(nextSp);
            if (url.searchParams.get('sp') !== decodedSp) {
                url.searchParams.set('sp', decodedSp);
                changed = true;
            }
        } else if (url.searchParams.has('sp')) {
            url.searchParams.delete('sp');
            changed = true;
        }
        return { changed, href: url.toString() };
    } catch (_) {
        return { changed: false, href: '' };
    }
}

function applySearchFilterSpAndQueryToResultsUrl(nextSp, nextQuery) {
    if (ftSearchNavInFlight) return false;
    const target = buildUpdatedResultsUrl(nextSp, nextQuery);
    if (!target.changed || !target.href) return false;
    ftSearchNavInFlight = true;
    window.location.assign(target.href);
    return true;
}

function commitSearchFilterChipRemoval({ merged, reqSp, nextQuery = null, reloadIfUnchanged = false }) {
    if (ftSearchNavInFlight) return;
    if (window.currentSettings && typeof window.currentSettings === 'object') {
        window.currentSettings.searchFilters = merged;
    }
    if (typeof nextQuery === 'string') {
        ftSearchLastSyncedShortcutQuery = `/results?${nextQuery}`;
        try {
            const inputs = document.querySelectorAll('ytd-searchbox input#search, yt-searchbox input.ytSearchboxComponentInput, input[name="search_query"]');
            inputs.forEach(inp => { inp.value = nextQuery; });
        } catch (_) { }
    }
    const target = buildUpdatedResultsUrl(reqSp, nextQuery);
    const willNavigate = target.changed && Boolean(target.href);
    const willReload = !willNavigate && reloadIfUnchanged;
    if (willNavigate || willReload) {
        ftSearchNavInFlight = true;
    }

    let settled = false;
    const finishOnce = () => {
        if (settled) return;
        settled = true;
        if (willNavigate) {
            window.location.assign(target.href);
            return;
        }
        if (willReload) {
            window.location.reload();
            return;
        }
        applySearchFilterExactData(window.currentSettings || { searchFilters: merged });
    };

    const api = (typeof browser !== 'undefined' && browser.runtime) ? browser : (typeof chrome !== 'undefined' ? chrome : null);
    if (api?.runtime?.sendMessage) {
        const fallbackTimer = (willNavigate || willReload) ? setTimeout(finishOnce, 350) : null;
        try {
            api.runtime.sendMessage({ action: 'FilterTube_UpdateSearchFilters', searchFilters: merged }, () => {
                if (fallbackTimer) clearTimeout(fallbackTimer);
                finishOnce();
            });
        } catch (_) {
            if (fallbackTimer) clearTimeout(fallbackTimer);
            finishOnce();
        }
    } else {
        finishOnce();
    }
}

function syncSearchQueryShortcuts(settings) {
    if (ftSearchNavInFlight) return;
    const engine = window.FilterTubeSearchFilters;
    if (!engine || typeof engine.parseSearchShortcuts !== 'function' || typeof engine.mergeSearchShortcuts !== 'function') return;
    try {
        const url = new URL(document.location.href);
        if (url.pathname !== '/results') return;
        const rawQuery = url.searchParams.get('search_query') || '';
        const syncKey = `${url.pathname}?${rawQuery}`;
        if (!rawQuery || syncKey === ftSearchLastSyncedShortcutQuery) return;
        const parsed = engine.parseSearchShortcuts(rawQuery);
        if (!parsed.hasShortcuts) {
            ftSearchLastSyncedShortcutQuery = syncKey;
            return;
        }
        ftSearchLastSyncedShortcutQuery = syncKey;
        const liveSettings = settings || window.currentSettings || {};
        const hideShorts = Boolean(liveSettings.hideAllShorts || liveSettings.hideShorts);
        const signedIn = !isChildSearchProfile(liveSettings) && detectSearchSignInState() !== false;
        const merged = engine.mergeSearchShortcuts(liveSettings.searchFilters, parsed, { hideShorts, signedIn, childProfile: isChildSearchProfile(liveSettings) });
        if (window.currentSettings && typeof window.currentSettings === 'object') {
            window.currentSettings.searchFilters = merged.searchFilters;
        }
        const api = (typeof browser !== 'undefined' && browser.runtime) ? browser : (typeof chrome !== 'undefined' ? chrome : null);
        if (api?.runtime?.sendMessage) {
            api.runtime.sendMessage({ action: 'FilterTube_UpdateSearchFilters', searchFilters: merged.searchFilters });
        }
    } catch (_) { }
}

function installSearchShortcutFormHook() {
    if (ftSearchShortcutFormHooked || typeof document === 'undefined') return;
    ftSearchShortcutFormHooked = true;
    document.addEventListener('submit', event => {
        const form = event.target;
        if (!form || typeof form.querySelector !== 'function') return;
        const input = form.querySelector('input#search, input.ytSearchboxComponentInput, input[name="search_query"]');
        if (!input) return;
        const engine = window.FilterTubeSearchFilters;
        if (!engine || typeof engine.parseSearchShortcuts !== 'function' || typeof engine.mergeSearchShortcuts !== 'function') return;
        const rawQuery = String(input.value || '').trim();
        if (!rawQuery) return;
        const parsed = engine.parseSearchShortcuts(rawQuery);
        if (!parsed.hasShortcuts) return;
        const liveSettings = window.currentSettings || {};
        const hideShorts = Boolean(liveSettings.hideAllShorts || liveSettings.hideShorts);
        const signedIn = !isChildSearchProfile(liveSettings) && detectSearchSignInState() !== false;
        const merged = engine.mergeSearchShortcuts(liveSettings.searchFilters, parsed, { hideShorts, signedIn, childProfile: isChildSearchProfile(liveSettings) });
        if (window.currentSettings && typeof window.currentSettings === 'object') {
            window.currentSettings.searchFilters = merged.searchFilters;
        }
        const api = (typeof browser !== 'undefined' && browser.runtime) ? browser : (typeof chrome !== 'undefined' ? chrome : null);
        if (api?.runtime?.sendMessage) {
            api.runtime.sendMessage({ action: 'FilterTube_UpdateSearchFilters', searchFilters: merged.searchFilters });
        }
    }, true);
}

function isChannelVideosPath(pathname) {
    if (typeof pathname !== 'string') return false;
    return /^\/(?:@[^/]+|channel\/UC[a-zA-Z0-9_-]{22}|c\/[^/]+|user\/[^/]+)\/videos\/?$/i.test(pathname);
}

function cancelChannelVideosSearchScan() {
    ftChannelSearchActiveToken += 1;
    if (ftChannelSearchAbortController) {
        try { ftChannelSearchAbortController.abort(); } catch (_) { }
        ftChannelSearchAbortController = null;
    }
    if (ftChannelSearchState) {
        ftChannelSearchState.running = false;
    }
}

function isAdBrowseNode(node) {
    if (!node || typeof node !== 'object') return false;
    if (node.isAd === true || node.adBadge || node.adSlotRenderer) return true;
    for (const k of Object.keys(node)) {
        if (FT_AD_BROWSE_KEYS.has(k)) return true;
    }
    const url = node.navigationEndpoint?.urlEndpoint?.url || '';
    if (typeof url === 'string' && (/\/pagead\//i.test(url) || /googleadservices\.com/i.test(url))) return true;
    const badgeLists = [node.badges, node.ownerBadges];
    for (const list of badgeLists) {
        if (!Array.isArray(list)) continue;
        for (const badge of list) {
            const style = String(badge?.metadataBadgeRenderer?.style || '');
            const label = String(badge?.metadataBadgeRenderer?.label || '');
            if (/BADGE_STYLE_TYPE_AD|SPONSORED/i.test(style) || /^ad$|^sponsored$/i.test(label.trim())) {
                return true;
            }
        }
    }
    return false;
}

function isAdDomVideoCard(card) {
    if (!card || typeof card.closest !== 'function') return false;
    if (card.hasAttribute?.('is-ad') || card.hasAttribute?.('data-filtertube-ad')) return true;
    if (card.closest('ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-video-renderer, ytd-promoted-sparkles-web-renderer, ytd-display-ad-renderer')) {
        return true;
    }
    if (card.querySelector?.('ytd-ad-badge-renderer, .badge-style-type-ad, [aria-label="Sponsored"], [aria-label="Ad"]')) {
        return true;
    }
    return false;
}

function injectChannelVideosSearchStyles() {
    if (document.getElementById(FT_CHANNEL_SEARCH_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = FT_CHANNEL_SEARCH_STYLE_ID;
    style.textContent = `
        #${FT_CHANNEL_SEARCH_BAR_ID}, #${FT_CHANNEL_SEARCH_RESULTS_ID} {
            --ft-cs-paper: #fffdfa;
            --ft-cs-wash: #f7f5f1;
            --ft-cs-line: #ddd5ca;
            --ft-cs-ink: #2b2622;
            --ft-cs-muted: #625f58;
            --ft-cs-brick: #a93e31;
            font-family: Outfit, Roboto, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            text-align: start;
        }
        html[dark] #${FT_CHANNEL_SEARCH_BAR_ID}, ytd-app[dark] #${FT_CHANNEL_SEARCH_BAR_ID},
        html[dark] #${FT_CHANNEL_SEARCH_RESULTS_ID}, ytd-app[dark] #${FT_CHANNEL_SEARCH_RESULTS_ID} {
            --ft-cs-paper: #151c24;
            --ft-cs-wash: #1b232c;
            --ft-cs-line: #2a3440;
            --ft-cs-ink: #eef2f5;
            --ft-cs-muted: #b8c3ce;
            --ft-cs-brick: #e0796b;
        }
        #${FT_CHANNEL_SEARCH_BAR_ID} {
            display: flex;
            flex-direction: column;
            gap: 6px;
            margin: 12px 0;
            padding: 10px 12px;
            border-radius: 14px;
            border: 1px solid var(--ft-cs-line);
            background: var(--ft-cs-paper);
            color: var(--ft-cs-ink);
            box-sizing: border-box;
        }
        #${FT_CHANNEL_SEARCH_BAR_ID} .ft-cs-controls {
            display: flex;
            flex-wrap: nowrap;
            align-items: center;
            gap: 8px;
            min-height: 36px;
        }
        #${FT_CHANNEL_SEARCH_BAR_ID} .ft-cs-input {
            flex: 1 1 auto;
            min-width: 140px;
            height: 36px;
            padding: 6px 12px;
            border-radius: 999px;
            border: 1px solid var(--ft-cs-line);
            background: var(--ft-cs-wash);
            color: var(--ft-cs-ink);
            font-size: 13px;
            box-sizing: border-box;
        }
        #${FT_CHANNEL_SEARCH_BAR_ID} .ft-cs-btn {
            flex: 0 0 auto;
            height: 36px;
            padding: 0 14px;
            border-radius: 999px;
            border: 1px solid var(--ft-cs-line);
            background: var(--ft-cs-wash);
            color: var(--ft-cs-ink);
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
            box-sizing: border-box;
        }
        #${FT_CHANNEL_SEARCH_BAR_ID} .ft-cs-btn--primary {
            background: var(--ft-cs-brick);
            border-color: var(--ft-cs-brick);
            color: #fff;
        }
        #${FT_CHANNEL_SEARCH_BAR_ID} .ft-cs-status {
            width: 100%;
            height: 36px;
            min-height: 36px;
            font-size: 12.5px;
            color: var(--ft-cs-muted);
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            box-sizing: border-box;
            overflow: hidden;
        }
        #${FT_CHANNEL_SEARCH_BAR_ID} .ft-cs-status.is-idle {
            visibility: hidden;
            opacity: 0;
            pointer-events: none;
        }
        #${FT_CHANNEL_SEARCH_BAR_ID} .ft-cs-status-actions {
            display: flex;
            align-items: center;
            gap: 6px;
            flex: 0 0 auto;
        }
        #${FT_CHANNEL_SEARCH_RESULTS_ID} {
            margin: 8px 0 20px;
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
            gap: 14px;
        }
        #${FT_CHANNEL_SEARCH_RESULTS_ID} .ft-cs-empty {
            grid-column: 1 / -1;
            padding: 16px;
            border-radius: 12px;
            border: 1px solid var(--ft-cs-line);
            background: var(--ft-cs-paper);
            color: var(--ft-cs-muted);
            font-size: 13.5px;
        }
        #${FT_CHANNEL_SEARCH_RESULTS_ID} .ft-cs-card {
            display: flex;
            flex-direction: column;
            gap: 6px;
            padding: 10px;
            border-radius: 12px;
            border: 1px solid var(--ft-cs-line);
            background: var(--ft-cs-paper);
            color: var(--ft-cs-ink);
            text-decoration: none;
        }
        #${FT_CHANNEL_SEARCH_RESULTS_ID} .ft-cs-thumb {
            width: 100%;
            aspect-ratio: 16 / 9;
            object-fit: cover;
            border-radius: 8px;
            background: var(--ft-cs-wash);
        }
        #${FT_CHANNEL_SEARCH_RESULTS_ID} .ft-cs-title {
            font-size: 14px;
            font-weight: 600;
            line-height: 1.3;
            color: var(--ft-cs-ink);
        }
        #${FT_CHANNEL_SEARCH_RESULTS_ID} .ft-cs-meta {
            font-size: 12px;
            color: var(--ft-cs-muted);
        }
    `;
    (document.head || document.documentElement).appendChild(style);
}

function readChannelUploadsFromDom(engine, nowMs) {
    const items = [];
    const seen = new Set();
    const cards = document.querySelectorAll('ytd-browse ytd-rich-item-renderer ytd-rich-grid-media, ytd-browse ytd-grid-video-renderer');
    cards.forEach(card => {
        if (isAdDomVideoCard(card)) return;
        const link = card.querySelector('a#video-title-link[href], a#video-title[href], a#thumbnail[href]');
        const href = link?.getAttribute('href') || '';
        const vMatch = href.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
        const videoId = vMatch ? vMatch[1] : '';
        if (!videoId || seen.has(videoId)) return;
        seen.add(videoId);
        const title = (card.querySelector('#video-title')?.textContent || link?.getAttribute('title') || '').trim();
        const durTxt = (card.querySelector('ytd-thumbnail-overlay-time-status-renderer #text, badge-shape .badge-shape-wiz__text')?.textContent || '').trim();
        const metaSpans = Array.from(card.querySelectorAll('#metadata-line span')).map(s => (s.textContent || '').trim()).filter(Boolean);
        const viewsTxt = metaSpans.find(t => /view/i.test(t)) || '';
        const ageTxt = metaSpans.find(t => /ago|streamed/i.test(t)) || '';
        const thumb = card.querySelector('img')?.getAttribute('src') || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        const watchedPct = extractDomWatchedPercent(card);
        items.push({
            videoId,
            title,
            description: '',
            channelName: (document.querySelector('ytd-channel-name #text, yt-page-header-view-model h1')?.textContent || '').trim(),
            durationSeconds: engine?.parseClock ? engine.parseClock(durTxt) : null,
            durationText: durTxt,
            viewCount: engine?.parseCount ? engine.parseCount(viewsTxt) : null,
            viewsText: viewsTxt,
            publishedAtMs: engine?.parseAge ? engine.parseAge(ageTxt, nowMs) : null,
            publishedExact: false,
            ageText: ageTxt,
            isShort: /\/shorts\//.test(href),
            percentDurationWatched: watchedPct,
            watched: watchedPct !== null ? watchedPct > 0 : null,
            thumb
        });
    });
    return items;
}

function extractBrowseVideoItemsFromJson(json, engine, nowMs, channelNameFallback) {
    const results = [];
    let continuationToken = null;
    const seen = new Set();
    const walk = (node, depth) => {
        if (!node || typeof node !== 'object' || depth > 28) return;
        if (Array.isArray(node)) {
            node.forEach(item => walk(item, depth + 1));
            return;
        }
        if (isAdBrowseNode(node)) return;
        const cont = node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
        if (cont && !continuationToken) continuationToken = cont;
        const vr = node.videoRenderer || node.gridVideoRenderer || node.richItemRenderer?.content?.videoRenderer;
        if (vr && typeof vr.videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(vr.videoId) && !isAdBrowseNode(vr) && !seen.has(vr.videoId)) {
            seen.add(vr.videoId);
            const title = vr.title?.runs?.map(r => r.text).join('') || vr.title?.simpleText || '';
            const durTxt = vr.lengthText?.simpleText || vr.lengthText?.runs?.map(r => r.text).join('') || '';
            const viewsTxt = vr.viewCountText?.simpleText || vr.viewCountText?.runs?.map(r => r.text).join('') || '';
            const ageTxt = vr.publishedTimeText?.simpleText || vr.publishedTimeText?.runs?.map(r => r.text).join('') || '';
            const thumbs = vr.thumbnail?.thumbnails;
            const thumb = Array.isArray(thumbs) && thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${vr.videoId}/hqdefault.jpg`;
            let watchedPct = null;
            if (Array.isArray(vr.thumbnailOverlays)) {
                for (const ov of vr.thumbnailOverlays) {
                    const pct = ov?.thumbnailOverlayResumePlaybackRenderer?.percentDurationWatched;
                    if (typeof pct === 'number' && Number.isFinite(pct) && pct >= 0) {
                        watchedPct = pct;
                        break;
                    }
                }
            }
            results.push({
                videoId: vr.videoId,
                title,
                description: vr.descriptionSnippet?.runs?.map(r => r.text).join('') || '',
                channelName: channelNameFallback || '',
                durationSeconds: engine?.parseClock ? engine.parseClock(durTxt) : null,
                durationText: durTxt,
                viewCount: engine?.parseCount ? engine.parseCount(viewsTxt) : null,
                viewsText: viewsTxt,
                publishedAtMs: engine?.parseAge ? engine.parseAge(ageTxt, nowMs) : null,
                publishedExact: false,
                ageText: ageTxt,
                isShort: Boolean(vr.navigationEndpoint?.reelWatchEndpoint),
                percentDurationWatched: watchedPct,
                watched: watchedPct !== null ? watchedPct > 0 : null,
                thumb
            });
            return;
        }
        for (const k of Object.keys(node)) {
            if (FT_AD_BROWSE_KEYS.has(k)) continue;
            const child = node[k];
            if (child && typeof child === 'object') walk(child, depth + 1);
        }
    };
    walk(json, 0);
    return { items: results, continuationToken };
}

function getChannelVideosInitialBrowseInfo() {
    let browseId = '';
    try {
        const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '';
        const ucCanonical = canonical.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})/);
        if (ucCanonical) browseId = ucCanonical[1];
        if (!browseId) {
            const pathMatch = (document.location?.pathname || '').match(/\/channel\/(UC[a-zA-Z0-9_-]{22})/);
            if (pathMatch) browseId = pathMatch[1];
        }
        if (!browseId) {
            const metaId = document.querySelector('meta[itemprop="identifier"], meta[itemprop="channelId"]')?.getAttribute('content') || '';
            if (/^UC[a-zA-Z0-9_-]{22}$/.test(metaId)) browseId = metaId;
        }
    } catch (_) { }
    return { browseId };
}

async function fetchChannelUploadsBrowsePage({ browseId, continuation, signal }) {
    const cfg = typeof window.ytcfg?.get === 'function' ? window.ytcfg : null;
    const context = cfg?.get?.('INNERTUBE_CONTEXT') || {
        client: { clientName: 'WEB', clientVersion: '2.20250101.00.00', hl: document.documentElement?.lang || 'en' }
    };
    const body = continuation
        ? { context, continuation }
        : { context, browseId, params: 'EgZ2aWRlb3PyBgQKAjoA' };
    const apiKey = cfg?.get?.('INNERTUBE_API_KEY') || '';
    const url = apiKey
        ? `/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}&prettyPrint=false`
        : '/youtubei/v1/browse?prettyPrint=false';
    const resp = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal
    });
    if (!resp.ok) return null;
    return resp.json();
}

function matchesChannelSearchProfileRules(item, settings) {
    if (!item || !settings) return true;
    const hideShorts = Boolean(settings.hideAllShorts || settings.hideShorts);
    if (hideShorts && item.isShort) return false;
    const keywords = Array.isArray(settings.filterKeywords) ? settings.filterKeywords : [];
    const titleLower = String(item.title || '').toLowerCase();
    for (const kw of keywords) {
        const word = typeof kw === 'string' ? kw.trim().toLowerCase() : (typeof kw?.word === 'string' ? kw.word.trim().toLowerCase() : '');
        if (word && titleLower.includes(word)) return false;
    }
    return true;
}

function renderChannelVideosSearchResults(state) {
    const resultsEl = document.getElementById(FT_CHANNEL_SEARCH_RESULTS_ID);
    const bar = document.getElementById(FT_CHANNEL_SEARCH_BAR_ID);
    if (!resultsEl || !bar) return;
    const statusRow = bar.querySelector('.ft-cs-status');
    const statusText = bar.querySelector('.ft-cs-status-text');
    const keepBtn = bar.querySelector('.ft-cs-keep-btn');
    const stopBtn = bar.querySelector('.ft-cs-stop-btn');
    const clearBtn = bar.querySelector('.ft-cs-clear-btn');

    if (statusRow) statusRow.classList.remove('is-idle');
    if (statusText) {
        statusText.textContent = sfText('searchFilters.channelSearchProgress', 'Checked {checked} uploads · {matched} match', {
            checked: state.checkedCount,
            matched: state.matches.length
        });
    }
    if (stopBtn) stopBtn.hidden = !state.running;
    if (clearBtn) clearBtn.hidden = false;
    if (keepBtn) keepBtn.hidden = state.running || !state.continuationToken;

    resultsEl.hidden = false;
    resultsEl.replaceChildren();

    if (state.matches.length === 0 && !state.running) {
        const empty = document.createElement('div');
        empty.className = 'ft-cs-empty';
        empty.textContent = sfText('searchFilters.channelSearchEmpty', 'No matching videos in this channel. Try another search.');
        resultsEl.appendChild(empty);
        return;
    }

    state.matches.forEach(item => {
        const card = document.createElement('a');
        card.className = 'ft-cs-card';
        card.href = `/watch?v=${encodeURIComponent(item.videoId)}`;
        const img = document.createElement('img');
        img.className = 'ft-cs-thumb';
        img.src = item.thumb || '';
        img.alt = '';
        img.loading = 'lazy';
        const titleEl = document.createElement('div');
        titleEl.className = 'ft-cs-title';
        titleEl.textContent = item.title || item.videoId;
        const metaEl = document.createElement('div');
        metaEl.className = 'ft-cs-meta';
        metaEl.textContent = [item.durationText, item.viewsText, item.ageText].filter(Boolean).join(' · ');
        card.append(img, titleEl, metaEl);
        resultsEl.appendChild(card);
    });
}

function clearChannelVideosSearch() {
    cancelChannelVideosSearchScan();
    ftChannelSearchState = null;
    const resultsEl = document.getElementById(FT_CHANNEL_SEARCH_RESULTS_ID);
    if (resultsEl) {
        resultsEl.replaceChildren();
        resultsEl.hidden = true;
    }
    const bar = document.getElementById(FT_CHANNEL_SEARCH_BAR_ID);
    if (bar) {
        const input = bar.querySelector('.ft-cs-input');
        const statusRow = bar.querySelector('.ft-cs-status');
        const statusText = bar.querySelector('.ft-cs-status-text');
        const clearBtn = bar.querySelector('.ft-cs-clear-btn');
        const stopBtn = bar.querySelector('.ft-cs-stop-btn');
        const keepBtn = bar.querySelector('.ft-cs-keep-btn');
        if (input) input.value = '';
        if (statusText) statusText.textContent = '';
        if (statusRow) statusRow.classList.add('is-idle');
        if (clearBtn) clearBtn.hidden = true;
        if (stopBtn) stopBtn.hidden = true;
        if (keepBtn) keepBtn.hidden = true;
    }
    const grid = document.querySelector('ytd-browse ytd-rich-grid-renderer #contents');
    if (grid) grid.style.display = '';
}

async function runChannelVideosSearch(rawQuery, settings, { continueExisting = false } = {}) {
    const engine = window.FilterTubeSearchFilters;
    const bar = document.getElementById(FT_CHANNEL_SEARCH_BAR_ID);
    if (!bar) return;
    const trimmed = String(rawQuery || '').trim();
    const liveSettings = settings || window.currentSettings || {};
    const hideShorts = Boolean(liveSettings.hideAllShorts || liveSettings.hideShorts);
    const signedIn = !isChildSearchProfile(liveSettings) && detectSearchSignInState() !== false;
    const parsed = engine?.parseSearchShortcuts ? engine.parseSearchShortcuts(trimmed) : { cleanQuery: trimmed, hasShortcuts: false, shortcuts: [] };
    const merged = engine?.mergeSearchShortcuts
        ? engine.mergeSearchShortcuts(liveSettings.searchFilters, parsed, { hideShorts, signedIn, childProfile: isChildSearchProfile(liveSettings) })
        : { searchFilters: liveSettings.searchFilters || null };
    const activeFilters = merged.searchFilters;
    const queryTerms = (parsed.cleanQuery || '').toLowerCase().split(/\s+/).filter(Boolean);

    if (!trimmed && !(engine?.isActive && engine.isActive(activeFilters, { hideShorts }))) {
        clearChannelVideosSearch();
        return;
    }

    cancelChannelVideosSearchScan();
    const token = ftChannelSearchActiveToken;
    const abortController = typeof AbortController === 'function' ? new AbortController() : null;
    ftChannelSearchAbortController = abortController;
    const nowMs = Date.now();
    const channelName = (document.querySelector('ytd-channel-name #text, yt-page-header-view-model h1')?.textContent || '').trim();
    const { browseId } = getChannelVideosInitialBrowseInfo();

    let state;
    if (continueExisting && ftChannelSearchState) {
        state = ftChannelSearchState;
        state.pageLimit += FT_CHANNEL_SEARCH_DEFAULT_PAGE_LIMIT;
        state.running = true;
    } else {
        state = {
            query: trimmed,
            checkedCount: 0,
            pagesScanned: 0,
            pageLimit: FT_CHANNEL_SEARCH_DEFAULT_PAGE_LIMIT,
            seenIds: new Set(),
            matches: [],
            continuationToken: null,
            running: true
        };
        ftChannelSearchState = state;
    }

    const statusRow = bar.querySelector('.ft-cs-status');
    if (statusRow) statusRow.classList.remove('is-idle');
    const grid = document.querySelector('ytd-browse ytd-rich-grid-renderer #contents');
    if (grid) grid.style.display = 'none';

    const ingestItems = items => {
        for (const item of items) {
            if (!item || !item.videoId || state.seenIds.has(item.videoId)) continue;
            state.seenIds.add(item.videoId);
            state.checkedCount += 1;
            if (!matchesChannelSearchProfileRules(item, liveSettings)) continue;
            if (queryTerms.length > 0) {
                const hay = `${item.title || ''} ${item.description || ''}`.toLowerCase();
                if (!queryTerms.every(term => hay.includes(term))) continue;
            }
            if (engine && activeFilters && engine.isActive(activeFilters, { hideShorts })) {
                const localOnly = Object.assign({}, activeFilters, { channelInclude: '', subscriptionsOnly: false });
                if (!engine.matches(item, localOnly, nowMs)) continue;
            }
            state.matches.push(item);
        }
        if (engine && activeFilters && activeFilters.sortBy && activeFilters.sortBy !== 'relevance' && state.matches.length > 1) {
            const ord = engine.order(state.matches, activeFilters, nowMs);
            state.matches = ord.map(idx => state.matches[idx]);
        }
    };

    renderChannelVideosSearchResults(state);

    if (!continueExisting && !browseId) {
        ingestItems(readChannelUploadsFromDom(engine, nowMs));
        state.running = false;
        renderChannelVideosSearchResults(state);
        return;
    }

    try {
        while (state.running && state.pagesScanned < state.pageLimit) {
            if (token !== ftChannelSearchActiveToken) return;
            const json = await fetchChannelUploadsBrowsePage({
                browseId,
                continuation: state.pagesScanned === 0 && !continueExisting ? null : state.continuationToken,
                signal: abortController ? abortController.signal : undefined
            });
            if (token !== ftChannelSearchActiveToken) return;
            if (!json) {
                if (state.pagesScanned === 0) ingestItems(readChannelUploadsFromDom(engine, nowMs));
                state.continuationToken = null;
                break;
            }
            const extracted = extractBrowseVideoItemsFromJson(json, engine, nowMs, channelName);
            state.pagesScanned += 1;
            state.continuationToken = extracted.continuationToken;
            ingestItems(extracted.items);
            renderChannelVideosSearchResults(state);
            if (!state.continuationToken) break;
        }
    } catch (err) {
        if (err && err.name === 'AbortError') return;
        if (token !== ftChannelSearchActiveToken) return;
        if (state.pagesScanned === 0) ingestItems(readChannelUploadsFromDom(engine, nowMs));
        state.continuationToken = null;
    } finally {
        if (token === ftChannelSearchActiveToken) {
            if (ftChannelSearchAbortController === abortController) {
                ftChannelSearchAbortController = null;
            }
            state.running = false;
            renderChannelVideosSearchResults(state);
        }
    }
}

function ensureChannelVideosSearchUi(settings) {
    const path = document.location?.pathname || '';
    const existingBar = document.getElementById(FT_CHANNEL_SEARCH_BAR_ID);
    const existingResults = document.getElementById(FT_CHANNEL_SEARCH_RESULTS_ID);
    if (!isChannelVideosPath(path)) {
        if (ftChannelSearchState || ftChannelSearchAbortController) clearChannelVideosSearch();
        if (existingBar) existingBar.remove();
        if (existingResults) existingResults.remove();
        return;
    }
    if (existingBar) {
        if (existingBar.dataset.ftChannelPath !== path) {
            clearChannelVideosSearch();
            existingBar.dataset.ftChannelPath = path;
        }
        return;
    }
    const anchor = document.querySelector('ytd-browse ytd-rich-grid-renderer #header, ytd-browse ytd-rich-grid-renderer #contents');
    if (!anchor || !anchor.parentElement) return;
    injectChannelVideosSearchStyles();

    const bar = document.createElement('form');
    bar.id = FT_CHANNEL_SEARCH_BAR_ID;
    bar.dataset.ftChannelPath = path;
    bar.setAttribute('role', 'search');
    const docDir = document.documentElement?.getAttribute('dir') || document.dir || 'ltr';
    bar.setAttribute('dir', docDir);

    const controlsRow = document.createElement('div');
    controlsRow.className = 'ft-cs-controls';

    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'ft-cs-input';
    input.placeholder = sfText('searchFilters.channelSearchPlaceholder', 'Search this channel');
    input.setAttribute('aria-label', sfText('searchFilters.channelSearchPlaceholder', 'Search this channel'));

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'ft-cs-btn ft-cs-btn--primary';
    submitBtn.textContent = sfText('searchFilters.channelSearchButton', 'Search');

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'ft-cs-btn ft-cs-clear-btn';
    clearBtn.textContent = sfText('searchFilters.channelSearchClear', 'Clear channel search');
    clearBtn.hidden = true;
    clearBtn.addEventListener('click', () => clearChannelVideosSearch());

    controlsRow.append(input, submitBtn, clearBtn);

    const statusRow = document.createElement('div');
    statusRow.className = 'ft-cs-status is-idle';
    statusRow.setAttribute('role', 'status');
    statusRow.setAttribute('aria-live', 'polite');

    const statusText = document.createElement('span');
    statusText.className = 'ft-cs-status-text';

    const statusActions = document.createElement('div');
    statusActions.className = 'ft-cs-status-actions';
    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'ft-cs-btn ft-cs-stop-btn';
    stopBtn.textContent = sfText('searchFilters.channelSearchStop', 'Stop');
    stopBtn.hidden = true;
    stopBtn.addEventListener('click', () => {
        if (ftChannelSearchState) {
            cancelChannelVideosSearchScan();
            renderChannelVideosSearchResults(ftChannelSearchState);
        }
    });

    const keepBtn = document.createElement('button');
    keepBtn.type = 'button';
    keepBtn.className = 'ft-cs-btn ft-cs-keep-btn';
    keepBtn.textContent = sfText('searchFilters.keepLooking', 'Keep looking');
    keepBtn.hidden = true;
    keepBtn.addEventListener('click', () => {
        if (ftChannelSearchState) {
            runChannelVideosSearch(ftChannelSearchState.query, window.currentSettings || settings, { continueExisting: true });
        }
    });

    statusActions.append(stopBtn, keepBtn);
    statusRow.append(statusText, statusActions);
    bar.append(controlsRow, statusRow);

    bar.addEventListener('submit', event => {
        event.preventDefault();
        runChannelVideosSearch(input.value, window.currentSettings || settings);
    });

    const resultsEl = document.createElement('div');
    resultsEl.id = FT_CHANNEL_SEARCH_RESULTS_ID;
    resultsEl.setAttribute('dir', docDir);
    resultsEl.hidden = true;

    anchor.parentElement.insertBefore(bar, anchor);
    anchor.parentElement.insertBefore(resultsEl, anchor);
}

hookSearchFiltersNavigation();
