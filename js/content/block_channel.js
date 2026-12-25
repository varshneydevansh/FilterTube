// Content-script menus use this packaged catalog lookup because the dashboard
// localization runtime is not loaded on YouTube pages.
(function installFilterTubeContentUiCopy(root) {
    if (!root || root.__filterTubeContentUiCopy) return;

    const api = root.browser || root.chrome || globalThis.browser || globalThis.chrome;
    let catalog = null;

    function interpolate(value, values) {
        return String(value).replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (match, name) =>
            Object.prototype.hasOwnProperty.call(values || {}, name) ? String(values[name]) : match);
    }

    async function loadCatalog() {
        if (!api?.storage?.local?.get || !api?.runtime?.getURL) return null;

        let stored = {};
        try {
            stored = await new Promise(resolve => {
                let settled = false;
                const finish = value => {
                    if (settled) return;
                    settled = true;
                    resolve(value || {});
                };
                const result = api.storage.local.get('ftUiLocalePreference', finish);
                if (result?.then) result.then(finish, () => finish({}));
            });
        } catch (_) {
            stored = {};
        }

        let requested = typeof stored?.ftUiLocalePreference === 'string'
            ? stored.ftUiLocalePreference : 'auto';
        // Resolve browser language against locally bundled catalogs.
        if (requested === 'auto') requested = root.navigator?.language || 'en';
        requested = requested.trim().replace(/_/g, '-');
        if (!/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(requested)) return null;

        const candidates = [];
        const addLocaleAndPrefixes = value => {
            const parts = value.split('-');
            while (parts.length) {
                const candidate = parts.join('-');
                if (!candidates.some(existing => existing.toLowerCase() === candidate.toLowerCase())) {
                    candidates.push(candidate);
                }
                parts.pop();
            }
        };
        addLocaleAndPrefixes(requested);
        try {
            addLocaleAndPrefixes(new Intl.Locale(requested).maximize().toString());
        } catch (_) {
        }

        for (const locale of candidates) {
            if (locale.toLowerCase() === 'en') return null;
            try {
                const response = await fetch(api.runtime.getURL(`data/ui_locales/${locale}.json`));
                if (!response.ok) continue;
                const value = await response.json();
                if (value && typeof value === 'object' && !Array.isArray(value)) return value;
            } catch (_) {
            }
        }
        return null;
    }

    const ready = loadCatalog().then(value => {
        catalog = value;
        return catalog;
    }).catch(() => null);

    root.__filterTubeContentUiCopy = Object.freeze({
        ready,
        text(key, fallback, values = {}) {
            try {
                const inline = root.FilterTubeUiLocalization?.text?.(key, values);
                if (typeof inline === 'string' && inline.trim()) return inline;
            } catch (_) {
            }
            const localized = catalog?.[key];
            return interpolate(typeof localized === 'string' && localized.trim() ? localized : fallback, values);
        }
    });
})(window);

function quickBlockLocalizedText(key, fallback, values = {}) {
    try {
        const value = window.__filterTubeContentUiCopy?.text?.(key, fallback, values);
        return typeof value === 'string' && value.trim() ? value : fallback;
    } catch (_) {
        return fallback;
    }
}

/**
 * Track the last clicked 3-dot button to find associated video card
 */
let lastClickedMenuButton = null;
const isKidsSite = typeof location !== 'undefined' && location.hostname.includes('youtubekids.com');

const blockChannelDebugLog = (...args) => {
    try {
        if (window.__filtertubeDebug) {
            console.log(...args);
        }
    } catch (e) {
    }
};

let lastKidsMenuContext = null;
const KIDS_MENU_CONTEXT_TTL_MS = 15000;
let lastKidsBlockActionTs = 0;
let lastKidsBlockClickTs = 0; // Track when user clicked block to suppress toast double-fire
const handledKidsBlockActions = new Set(); // Set of "videoId" or "channelId" recently handled

/**
 * Track which dropdowns we've already injected into (prevent flashing)
 * Map: dropdown -> {videoCardId, isProcessing}
 */
const injectedDropdowns = new WeakMap();
const scheduledDropdownInjections = new WeakSet();

const isWhitelistModeActive = () => {
    try {
        return !!currentSettings && typeof currentSettings === 'object' && currentSettings.listMode === 'whitelist';
    } catch (e) {
        return false;
    }
};

const cleanupInjectedMenuItems = (dropdown) => {
    try {
        if (!dropdown || typeof dropdown.querySelectorAll !== 'function') return;
        dropdown.querySelectorAll('.filtertube-block-channel-item').forEach(item => {
            try {
                item.remove();
            } catch (e) {
            }
        });
        if (injectedDropdowns.has(dropdown)) {
            injectedDropdowns.delete(dropdown);
        }
    } catch (e) {
    }
};

// Menu helpers (`escapeHtml`, `ensureFilterTubeMenuStyles`) are defined in
// `js/content/menu.js` (loaded before this file via manifest ordering).

/**
 * Synchronous lock to prevent race conditions when multiple mutation events fire
 * Set: dropdown elements currently being processed
 */
const processingDropdowns = new WeakSet();

/**
 * Track pending async channel fetches for shorts (prevents duplicates)
 * Map: videoId -> Promise
 */
const pendingShortsFetches = new Map();

/**
 * Track pending async channel fetches from /watch?v=ID pages (prevents duplicates)
 * Map: videoId -> Promise
 */
const pendingWatchFetches = new Map();

/**
 * Track pending channel info fetches per dropdown (for instant UI + background fetch)
 * WeakMap: dropdown -> {channelInfoPromise, cancelled, initialChannelInfo}
 */
const pendingDropdownFetches = new WeakMap();

const dropdownVisibilityObservers = new WeakMap();
let quickBlockStylesInjected = false;
let quickBlockObserverStarted = false;
let quickBlockSweepTimer = 0;
const quickBlockSweepRoots = new Set();
let quickBlockViewportUpdateScheduled = false;
let quickBlockHostVisibilityObserver = null;
const quickBlockViewportHosts = new Set();
let quickBlockSurfaceStateCache = { ts: 0, path: '', searchOpen: false, overlayOpen: false };
let quickBlockOcclusionCache = { ts: 0, key: '', top: 0, bottomTop: Number.POSITIVE_INFINITY };
const QUICK_BLOCK_SURFACE_STATE_CACHE_MS = 120;
const QUICK_BLOCK_OCCLUSION_CACHE_MS = 250;
const QUICK_BLOCK_HOVER_STICKY_MS = 1200;
const QUICK_BLOCK_LEAVE_STICKY_MS = 700;
const QUICK_BLOCK_POINTER_RECOVERY_ARM_MS = 1800;
const QUICK_BLOCK_VIEWPORT_HOST_LIMIT = 80;
const QUICK_BLOCK_VIEWPORT_REFRESH_HOST_LIMIT = 32;
const QUICK_BLOCK_DESKTOP_HOVER_INTENT_MS = 180;
let quickBlockPointerRecoveryArmedUntil = 0;
let quickBlockPointerRecoveryArmer = null;
let quickBlockHoverIntentTimer = 0;
let quickBlockHoverIntentCard = null;
const FT_DROPDOWN_SELECTORS = 'tp-yt-iron-dropdown, ytm-menu-popup-renderer, bottom-sheet-container, div.menu-content[role="dialog"]';
const FT_YOUTUBE_OVERLAY_SELECTORS = [
    FT_DROPDOWN_SELECTORS,
    'ytd-menu-popup-renderer',
    'ytd-popup-container tp-yt-paper-dialog',
    'tp-yt-paper-dialog[role="dialog"]',
    'tp-yt-paper-dialog[aria-modal="true"]',
    'ytd-multi-page-menu-renderer',
    'ytm-bottom-sheet-renderer',
    'ytm-dialog',
    'ytm-app-dialog',
    'ytm-account-menu-renderer',
    'ytm-account-menu-item-renderer',
    'ytm-account-section-list-renderer',
    'ytm-profile-card-renderer',
    'ytm-sign-in-promo-renderer',
    '[role="dialog"][aria-modal="true"]',
    '[aria-modal="true"]'
].join(', ');
const isMobileYouTubeSurface = () => {
    try {
        const host = String(location?.hostname || '').toLowerCase();
        if (host.includes('m.youtube.com')) return true;

        // Prefer capability detection over DOM tag heuristics. Some desktop surfaces render `ytm-*`
        // components even on youtube.com, but we still want hover-only behavior when a fine pointer
        // exists.
        try {
            if (typeof window.matchMedia === 'function') {
                const coarse = window.matchMedia('(hover: none), (pointer: coarse)').matches;
                if (coarse) return true;
            }
        } catch (e) {
        }

        return false;
    } catch (e) {
        return false;
    }
};

const isHoverCapableDesktopSurface = () => {
    try {
        if (typeof window.matchMedia !== 'function') return true;
        return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    } catch (e) {
        return true;
    }
};

const isElementVisibleForQuickBlock = (element) => {
    if (!element || !(element instanceof Element)) return false;
    try {
        const style = window.getComputedStyle(element);
        if (!style) return true;
        if (style.display === 'none' || style.visibility === 'hidden') return false;
    } catch (e) {
    }
    try {
        const rect = element.getBoundingClientRect();
        return !!rect && rect.width > 0 && rect.height > 0;
    } catch (e) {
        return true;
    }
};

const isMobileSearchSurfaceOpen = () => {
    if (!isMobileYouTubeSurface()) return false;

    const suggestionSelectors = [
        'ytm-searchbox-suggestions-container',
        'ytm-searchbox-dropdown',
        'ytm-search-suggestions-section-renderer',
        'ytm-search-suggestion-renderer',
        'searchbox-dropdown',
        '.searchbox-dropdown',
        '.searchbox-dropdown-content'
    ];

    try {
        const hasVisibleSuggestions = suggestionSelectors.some((selector) => {
            return Array.from(document.querySelectorAll(selector)).some((el) => isElementVisibleForQuickBlock(el));
        });
        if (hasVisibleSuggestions) return true;
    } catch (e) {
    }

    try {
        const active = document.activeElement;
        if (active instanceof Element) {
            const searchRoot = active.closest('ytm-searchbox, yt-searchbox, form[role="search"], .searchbox-input, .searchbox-input-container');
            if (searchRoot) {
                const expanded = searchRoot.getAttribute?.('aria-expanded') === 'true'
                    || active.getAttribute?.('aria-expanded') === 'true';
                const explicitlyOpen = searchRoot.matches?.('[open], [opened], [data-open="true"], [data-opened="true"]');
                return !!expanded || !!explicitlyOpen;
            }
        }
    } catch (e) {
        return false;
    }
    return false;
};

const isYouTubeOverlaySurfaceOpen = () => {
    try {
        const path = String(location?.pathname || '').toLowerCase();
        if (
            path.startsWith('/account') ||
            path.startsWith('/signin') ||
            path.startsWith('/logout') ||
            path.includes('/account_switcher')
        ) {
            return true;
        }
    } catch (e) {
    }

    try {
        return Array.from(document.querySelectorAll(FT_YOUTUBE_OVERLAY_SELECTORS)).some((el) => {
            if (!(el instanceof Element) || !isElementVisibleForQuickBlock(el)) return false;
            if (el.closest?.('.filtertube-quick-block-wrap')) return false;
            const rect = el.getBoundingClientRect();
            const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 0;
            const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
            if (!rect || rect.width <= 0 || rect.height <= 0) return false;
            if (viewportWidth > 0 && (rect.right <= 0 || rect.left >= viewportWidth)) return false;
            if (viewportHeight > 0 && (rect.bottom <= 0 || rect.top >= viewportHeight)) return false;
            return true;
        });
    } catch (e) {
        return false;
    }
};

function invalidateQuickBlockSurfaceStateCache() {
    quickBlockSurfaceStateCache.ts = 0;
}

function invalidateQuickBlockOcclusionCache() {
    quickBlockOcclusionCache.ts = 0;
    quickBlockOcclusionCache.key = '';
}

function getQuickBlockSurfaceState(options = {}) {
    try {
        const now = Date.now();
        const path = `${location?.hostname || ''}${location?.pathname || ''}${location?.search || ''}`;
        if (
            options?.force !== true
            && quickBlockSurfaceStateCache.path === path
            && now - quickBlockSurfaceStateCache.ts < QUICK_BLOCK_SURFACE_STATE_CACHE_MS
        ) {
            return quickBlockSurfaceStateCache;
        }
        quickBlockSurfaceStateCache = {
            ts: now,
            path,
            searchOpen: isMobileSearchSurfaceOpen(),
            overlayOpen: isYouTubeOverlaySurfaceOpen()
        };
        return quickBlockSurfaceStateCache;
    } catch (e) {
        return {
            ts: 0,
            path: '',
            searchOpen: isMobileSearchSurfaceOpen(),
            overlayOpen: isYouTubeOverlaySurfaceOpen()
        };
    }
}

const syncQuickBlockSurfaceState = (options = {}) => {
    try {
        const state = getQuickBlockSurfaceState(options);
        document.documentElement.toggleAttribute('data-filtertube-search-surface-open', state.searchOpen);
        document.documentElement.toggleAttribute('data-filtertube-youtube-overlay-open', state.overlayOpen);
    } catch (e) {
    }
};

function getQuickBlockViewportOcclusionBounds(options = {}) {
    try {
        const now = Date.now();
        const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 0;
        const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
        const key = `${location?.hostname || ''}${location?.pathname || ''}:${viewportWidth}x${viewportHeight}`;
        if (
            options?.force !== true
            && quickBlockOcclusionCache.key === key
            && now - quickBlockOcclusionCache.ts < QUICK_BLOCK_OCCLUSION_CACHE_MS
        ) {
            return quickBlockOcclusionCache;
        }
        quickBlockOcclusionCache = {
            ts: now,
            key,
            top: getQuickBlockTopOcclusionPx(),
            bottomTop: getQuickBlockBottomOcclusionTopPx()
        };
        return quickBlockOcclusionCache;
    } catch (e) {
        return quickBlockOcclusionCache?.ts
            ? quickBlockOcclusionCache
            : { ts: 0, key: '', top: 0, bottomTop: Number.POSITIVE_INFINITY };
    }
}

function untrackQuickBlockViewportHost(hostCard) {
    try {
        quickBlockViewportHosts.delete(hostCard);
        if (quickBlockHostVisibilityObserver && hostCard instanceof Element) {
            try {
                quickBlockHostVisibilityObserver.unobserve(hostCard);
            } catch (e) {
            }
            try {
                hostCard.removeAttribute('data-filtertube-quick-viewport-observed');
            } catch (e) {
            }
        }
    } catch (e) {
    }
}

function pruneQuickBlockViewportHosts() {
    try {
        for (const host of Array.from(quickBlockViewportHosts)) {
            if (!(host instanceof Element) || host.isConnected === false) {
                untrackQuickBlockViewportHost(host);
            }
        }

        if (quickBlockViewportHosts.size <= QUICK_BLOCK_VIEWPORT_HOST_LIMIT) return;

        for (const host of Array.from(quickBlockViewportHosts)) {
            if (quickBlockViewportHosts.size <= QUICK_BLOCK_VIEWPORT_HOST_LIMIT) break;
            if (!(host instanceof Element)) {
                untrackQuickBlockViewportHost(host);
                continue;
            }
            const active = host.getAttribute?.('data-filtertube-quick-hover') === 'true'
                || host.hasAttribute?.('data-filtertube-quick-sticky');
            if (!active && !isQuickBlockHostNearViewport(host, 1400)) {
                untrackQuickBlockViewportHost(host);
            }
        }
    } catch (e) {
    }
}

function shouldRefreshQuickBlockRuntimeState() {
    pruneQuickBlockViewportHosts();
    return shouldEagerQuickBlockSweep() || quickBlockViewportHosts.size > 0;
}

function refreshQuickBlockRuntimeState(options = {}) {
    if (!isQuickBlockEnabled()) return;
    if (!quickBlockObserverStarted) {
        setupQuickBlockObserver();
        return;
    }
    if (!shouldRefreshQuickBlockRuntimeState()) return;
    syncQuickBlockSurfaceState(options);
    scheduleQuickBlockViewportRefresh();
}

function refreshQuickBlockAvailability(options = {}) {
    if (!isQuickBlockEnabled()) {
        cancelQuickBlockHoverIntent();
        removeQuickBlockButtons();
        return false;
    }
    if (!quickBlockObserverStarted) {
        return setupQuickBlockObserver();
    }
    refreshQuickBlockRuntimeState(options);
    if (shouldEagerQuickBlockSweep()) {
        scheduleQuickBlockSweep(document);
    }
    return true;
}

try {
    window.FilterTube_refreshQuickBlockAvailability = refreshQuickBlockAvailability;
} catch (e) {
}

function armQuickBlockPointerRecovery() {
    quickBlockPointerRecoveryArmedUntil = Date.now() + QUICK_BLOCK_POINTER_RECOVERY_ARM_MS;
    try {
        if (typeof quickBlockPointerRecoveryArmer === 'function') {
            quickBlockPointerRecoveryArmer();
        }
    } catch (e) {
    }
}

function cancelQuickBlockHoverIntent() {
    try {
        if (quickBlockHoverIntentTimer) {
            clearTimeout(quickBlockHoverIntentTimer);
            quickBlockHoverIntentTimer = 0;
        }
        quickBlockHoverIntentCard = null;
    } catch (e) {
    }
}

function scheduleQuickBlockHoverIntent(card, event) {
    try {
        if (!card || !(card instanceof Element)) return;
        if (quickBlockHoverIntentCard === card && quickBlockHoverIntentTimer) return;
        cancelQuickBlockHoverIntent();

        const isMobile = isMobileYouTubeSurface();
        const delayMs = isMobile ? 0 : QUICK_BLOCK_DESKTOP_HOVER_INTENT_MS;
        const pointerX = Number(event?.clientX);
        const pointerY = Number(event?.clientY);
        quickBlockHoverIntentCard = card;

        quickBlockHoverIntentTimer = setTimeout(() => {
            const targetCard = quickBlockHoverIntentCard;
            quickBlockHoverIntentTimer = 0;
            quickBlockHoverIntentCard = null;

            if (!targetCard || !(targetCard instanceof Element) || targetCard.isConnected === false) return;
            if (!isQuickBlockEnabled()) return;
            if (!isMobile) {
                let stillTargeted = false;
                try {
                    stillTargeted = targetCard.matches(':hover')
                        || targetCard.contains(document.activeElement)
                        || (
                            Number.isFinite(pointerX)
                            && Number.isFinite(pointerY)
                            && pointInsideQuickBlockHost(targetCard, pointerX, pointerY, 8)
                        );
                } catch (e) {
                    stillTargeted = false;
                }
                if (!stillTargeted) return;
            }

            armQuickBlockPointerRecovery();
            ensureQuickBlockButton(targetCard);
            try {
                window.FilterTube_prefetchCollaboratorsForCard?.(targetCard, {
                    timeoutMs: 900,
                    reason: 'quick-block-hover'
                });
            } catch (e) {
            }
        }, delayMs);
    } catch (e) {
    }
}

const isMobileWatchNextQuickBlockHost = (hostCard) => {
    if (!hostCard || !(hostCard instanceof Element)) return false;

    try {
        const host = String(location?.hostname || '').toLowerCase();
        const path = String(location?.pathname || '');
        if (!host.includes('m.youtube.com') || !path.startsWith('/watch')) return false;

        if (hostCard.closest?.(`${FT_DROPDOWN_SELECTORS}, ytm-bottom-sheet-renderer`)) return false;

        if (
            hostCard.matches?.(
                'ytm-media-item, ' +
                'ytm-video-with-context-renderer, ' +
                'ytm-video-card-renderer, ' +
                'ytm-compact-video-renderer, ' +
                'ytm-watch-card-hero-video-renderer, ' +
                'ytm-watch-card-rich-header-renderer, ' +
                'ytm-playlist-panel-video-renderer, ' +
                'ytm-playlist-video-renderer, ' +
                'ytm-radio-renderer, ' +
                'ytm-compact-radio-renderer, ' +
                '.YtmCompactMediaItemHost, ' +
                '.YtmCompactVideoRendererHost, ' +
                '.YtmCompactRadioRendererHost, ' +
                '.ytmPlaylistPanelVideoRendererV2Host, ' +
                'ytm-shorts-lockup-view-model, ' +
                'ytm-shorts-lockup-view-model-v2'
            )
        ) {
            return true;
        }

        return !!hostCard.closest?.(
            'ytm-item-section-renderer[section-identifier="related-items"], ' +
            '.single-column-watch-next-modern-panels, ' +
            'ytm-reel-shelf-renderer'
        );
    } catch (e) {
        return false;
    }
};

function isPostLikeQuickBlockCard(card) {
    if (!card || !(card instanceof Element)) return false;
    try {
        const tag = String(card.tagName || '').toLowerCase();
        if (tag.includes('post')) return true;
        if (card.getAttribute?.('is-post') === '' || card.getAttribute?.('is-post') === 'true') return true;
        if (card.classList?.contains('ytmBackstagePostRendererHost') || card.classList?.contains('ytmBackstagePostThreadRendererHost')) return true;
        if (card.querySelector?.('ytd-post-renderer, ytm-post-renderer, ytm-backstage-post-renderer, ytm-backstage-post-thread-renderer, .ytmBackstagePostRendererHost, .ytmBackstagePostThreadRendererHost')) return true;
    } catch (e) {
    }
    return false;
}

function isShortsQuickBlockCard(card) {
    if (!card || !(card instanceof Element)) return false;
    try {
        const tag = String(card.tagName || '').toLowerCase();
        if (tag.includes('shorts-lockup-view-model') || tag.includes('reel')) return true;
        return !!card.querySelector?.(
            'ytd-shorts-lockup-view-model, ytd-reel-item-renderer, ytd-reel-video-renderer, ' +
            'ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ' +
            '.shortsLockupViewModelHost, .reel-item-endpoint, a[href*="/shorts/"]'
        );
    } catch (e) {
        return false;
    }
}

function resolveQuickBlockHost(node) {
    if (!node || !(node instanceof Element)) return null;
    const tag = String(node.tagName || '').toLowerCase();
    const shortsNode = tag.includes('shorts-lockup-view-model') || tag.includes('reel')
        ? node
        : node.querySelector?.(
            'ytd-shorts-lockup-view-model, ytd-reel-item-renderer, ytd-reel-video-renderer, ' +
            'ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ' +
            '.shortsLockupViewModelHost, .reel-item-endpoint, a[href*="/shorts/"]'
        );
    if (shortsNode instanceof Element) {
        return shortsNode.closest?.('ytd-rich-item-renderer')
            || shortsNode.closest?.('ytd-reel-item-renderer, ytd-reel-video-renderer, ytm-reel-item-renderer')
            || shortsNode.closest?.('.ytGridShelfViewModelGridShelfItem')
            || shortsNode.closest?.('yt-lockup-view-model, ytm-lockup-view-model')
            || shortsNode.closest?.('.shortsLockupViewModelHost, ytd-shorts-lockup-view-model, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2')
            || node;
    }
    if (
        tag === 'yt-lockup-view-model' ||
        tag === 'yt-lockup-metadata-view-model' ||
        tag === 'ytm-channel-renderer' ||
        tag === 'ytm-compact-channel-renderer' ||
        tag === 'ytm-universal-watch-card-renderer' ||
        tag === 'ytm-watch-card-hero-video-renderer' ||
        tag === 'ytm-watch-card-rich-header-renderer'
    ) {
        return node.closest(
            'ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, ytd-playlist-panel-video-renderer, ytd-playlist-panel-video-wrapper-renderer, ytm-rich-item-renderer, ytm-media-item, ytm-video-with-context-renderer, ytm-video-card-renderer, ytm-watch-card-hero-video-renderer, ytm-watch-card-rich-header-renderer, .YtmCompactMediaItemHost, .YtmCompactVideoRendererHost, .YtmCompactRadioRendererHost, .YtmCompactChannelRendererHost, .ytmPlaylistPanelVideoRendererV2Host, .ytLockupViewModelWrapper, .ytLockupViewModelHost, .ytGridShelfViewModelGridShelfItem'
        ) || node;
    }
    if (tag === 'ytd-rich-grid-media') {
        return node.closest('ytd-rich-item-renderer') || node;
    }
    return node;
}

function resolveOutermostShortsQuickBlockHost(hostCard) {
    if (!hostCard || !(hostCard instanceof Element) || !isShortsQuickBlockCard(hostCard)) return hostCard;
    let current = hostCard;
    let depth = 0;
    try {
        while (depth < 8) {
            const parentCard = current.parentElement?.closest?.(QUICK_BLOCK_CARD_SELECTORS);
            if (!(parentCard instanceof Element) || parentCard === current) break;
            if (!isShortsQuickBlockCard(parentCard)) break;
            current = parentCard;
            depth += 1;
        }
    } catch (e) {
    }
    return current;
}

function resolveQuickBlockHideTarget(videoCard) {
    if (!videoCard || !(videoCard instanceof Element)) return videoCard;
    const tag = String(videoCard.tagName || '').toLowerCase();
    const shortsNode = tag.includes('shorts-lockup-view-model') || tag.includes('reel')
        ? videoCard
        : videoCard.querySelector?.(
            'ytd-shorts-lockup-view-model, ytd-reel-item-renderer, ytd-reel-video-renderer, ' +
            'ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ' +
            '.shortsLockupViewModelHost, .reel-item-endpoint, a[href*="/shorts/"]'
        );

    if (shortsNode instanceof Element) {
        return shortsNode.closest(
            'ytd-rich-item-renderer, ytd-reel-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ' +
            'yt-lockup-view-model, ytm-rich-item-renderer, ytm-reel-item-renderer, ' +
            '.ytGridShelfViewModelGridShelfItem, .shortsLockupViewModelHost'
        ) || shortsNode;
    }

    if (tag.includes('lockup-view-model')) {
        return videoCard.closest('ytd-rich-item-renderer, ytm-rich-item-renderer, .ytGridShelfViewModelGridShelfItem') || videoCard;
    }

    return videoCard;
}

function isRenderableQuickBlockAnchor(node) {
    if (!node || !(node instanceof Element)) return false;
    try {
        const style = window.getComputedStyle(node);
        if (!style) return true;
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        if (style.display === 'contents') return false;
    } catch (e) {
    }
    try {
        const rect = node.getBoundingClientRect();
        if (rect && (rect.width < 12 || rect.height < 12)) return false;
    } catch (e) {
    }
    return true;
}

function resolveQuickBlockAnchor(hostCard) {
    if (!hostCard || !(hostCard instanceof Element)) return hostCard;

    const candidates = [hostCard];
    if (isShortsQuickBlockCard(hostCard)) {
        try {
            const stableShortsHost = hostCard.matches?.(
                'ytd-shorts-lockup-view-model, ytd-reel-item-renderer, ytd-reel-video-renderer, ' +
                'ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ' +
                '.shortsLockupViewModelHost, .ytGridShelfViewModelGridShelfItem'
            )
                ? hostCard
                : hostCard.querySelector?.(
                    '.shortsLockupViewModelHost, .ytGridShelfViewModelGridShelfItem, ' +
                    'ytd-shorts-lockup-view-model, ytd-reel-item-renderer, ytd-reel-video-renderer, ' +
                    'ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2'
                );
            if (stableShortsHost && !candidates.includes(stableShortsHost)) {
                candidates.push(stableShortsHost);
            }
        } catch (e) {
        }
    }
    const preferred = [
        '#dismissible',
        'ytd-rich-grid-media',
        '.shortsLockupViewModelHost',
        '.ytGridShelfViewModelGridShelfItem',
        '.ytLockupViewModelWrapper',
        '.ytLockupViewModelHost',
        '.YtmCompactMediaItemHost',
        '.YtmCompactVideoRendererHost',
        '.YtmCompactRadioRendererHost',
        '.YtmCompactChannelRendererHost',
        'ytm-post-renderer',
        'ytm-backstage-post-renderer',
        'ytm-backstage-post-thread-renderer',
        '.ytmBackstagePostRendererHost',
        '.ytmBackstagePostThreadRendererHost',
        'ytd-shorts-lockup-view-model',
        'ytm-shorts-lockup-view-model',
        'ytm-shorts-lockup-view-model-v2',
        'yt-lockup-view-model',
        'yt-lockup-metadata-view-model',
        'ytm-media-item',
        'ytm-channel-renderer',
        'ytm-compact-channel-renderer',
        'ytm-universal-watch-card-renderer',
        'ytm-watch-card-hero-video-renderer',
        'ytm-watch-card-rich-header-renderer',
        'ytm-channel-thumbnail-with-link-renderer',
        'ytd-playlist-panel-video-wrapper-renderer',
        'ytd-playlist-panel-video-renderer',
        'ytd-video-renderer',
        'ytd-grid-video-renderer',
        'ytd-compact-video-renderer',
        'ytm-video-with-context-renderer',
        'ytm-compact-video-renderer',
        'ytd-thumbnail'
    ];

    preferred.forEach((selector) => {
        try {
            const hit = hostCard.querySelector(selector);
            if (hit && !candidates.includes(hit)) {
                candidates.push(hit);
            }
        } catch (e) {
        }
    });

    const firstChild = hostCard.firstElementChild;
    if (firstChild && !candidates.includes(firstChild)) {
        candidates.push(firstChild);
    }

    for (const candidate of candidates) {
        if (isRenderableQuickBlockAnchor(candidate)) {
            return candidate;
        }
    }

    return hostCard;
}

function getQuickBlockBoundsElement(hostCard) {
    if (!hostCard || !(hostCard instanceof Element)) return null;
    try {
        const anchor = hostCard.__filtertubeQuickAnchor;
        if (anchor instanceof Element) {
            const anchorRect = anchor.getBoundingClientRect();
            if (anchorRect && anchorRect.width >= 12 && anchorRect.height >= 12) {
                return anchor;
            }
        }
    } catch (e) {
    }
    try {
        const hostRect = hostCard.getBoundingClientRect();
        if (hostRect && hostRect.width >= 12 && hostRect.height >= 12) {
            return hostCard;
        }
    } catch (e) {
    }
    return hostCard;
}

function getQuickBlockTopOcclusionPx() {
    let top = 0;
    const selectors = [
        'ytd-masthead',
        '#masthead',
        '#masthead-container',
        'ytm-mobile-topbar-renderer',
        'ytm-app-header',
        'ytm-chip-cloud-renderer',
        'ytm-feed-filter-chip-bar-renderer',
        'yt-chip-cloud-renderer',
        'yt-chip-cloud-chip-renderer',
        'ytm-chip-cloud-chip-renderer',
        'ytd-feed-filter-chip-bar-renderer',
        'ytd-feed-filter-chip-bar-renderer tp-yt-paper-tabs',
        '#chips',
        '#chips-wrapper',
        'tp-yt-app-header',
        'app-header',
        '#header-bar',
        '.mobile-topbar-header',
        'header[role="banner"]'
    ];
    try {
        selectors.forEach((selector) => {
            document.querySelectorAll(selector).forEach((el) => {
                if (!(el instanceof Element) || !isElementVisibleForQuickBlock(el)) return;
                const rect = el.getBoundingClientRect();
                if (!rect || rect.height <= 0 || rect.bottom <= 0) return;
                if (rect.top > 180) return;
                let pinned = true;
                try {
                    const position = window.getComputedStyle(el).position;
                    pinned = position === 'fixed' || position === 'sticky' || rect.top <= 180;
                } catch (e) {
                }
                if (!pinned) return;
                top = Math.max(top, Math.min(rect.bottom, Math.max(0, window.innerHeight || 0) * 0.45 || rect.bottom));
            });
        });
    } catch (e) {
    }
    return Math.max(0, top, getQuickBlockSampledTopOcclusionPx());
}

function getQuickBlockSampledTopOcclusionPx() {
    let top = 0;
    try {
        const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 0;
        if (!viewportWidth) return 0;
        const sampleXs = [
            16,
            Math.round(viewportWidth * 0.18),
            Math.round(viewportWidth * 0.34),
            Math.round(viewportWidth * 0.5),
            Math.round(viewportWidth * 0.66),
            Math.round(viewportWidth * 0.82),
            Math.max(0, viewportWidth - 16)
        ];
        const sampleYs = [12, 36, 60, 84, 108, 132];
        const cardSelector = QUICK_BLOCK_CARD_SELECTORS.join(',');
        for (const y of sampleYs) {
            for (const x of sampleXs) {
                const stack = document.elementsFromPoint(x, y) || [];
                for (const el of stack) {
                    if (!(el instanceof Element)) continue;
                    if (el === document.body || el === document.documentElement) continue;
                    if (el.closest?.('.filtertube-quick-block-wrap')) continue;
                    if (el.closest?.(cardSelector)) continue;
                    if (!isElementVisibleForQuickBlock(el)) continue;
                    const rect = el.getBoundingClientRect();
                    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
                    if (rect.bottom <= 0 || rect.top < -4 || rect.top > 150 || rect.bottom > 180) continue;
                    if (rect.height > 120 && rect.width < viewportWidth * 0.75) continue;
                    if (rect.width < 18 && rect.height < 18) continue;
                    top = Math.max(top, rect.bottom);
                }
            }
        }
    } catch (e) {
    }
    return Math.max(0, top);
}

function getQuickBlockBottomOcclusionTopPx() {
    const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
    if (!viewportHeight) return Number.POSITIVE_INFINITY;

    let bottomTop = viewportHeight;
    const selectors = [
        'ytm-pivot-bar-renderer',
        'ytm-tab-bar-renderer',
        'ytm-bottom-tab-bar-renderer',
        'ytm-bottom-navigation-renderer',
        'ytm-app [slot="bottom"]',
        'nav[aria-label*="bottom" i]',
        'nav[aria-label*="primary" i]',
        '#footer',
        '.pivot-bar',
        '.mobile-pivot-bar'
    ];

    try {
        selectors.forEach((selector) => {
            document.querySelectorAll(selector).forEach((el) => {
                if (!(el instanceof Element) || !isElementVisibleForQuickBlock(el)) return;
                const rect = el.getBoundingClientRect();
                if (!rect || rect.width <= 0 || rect.height <= 0) return;
                if (rect.bottom < viewportHeight * 0.55) return;
                let pinned = rect.bottom >= viewportHeight - 4;
                try {
                    const position = window.getComputedStyle(el).position;
                    pinned = pinned || position === 'fixed' || position === 'sticky';
                } catch (e) {
                }
                if (!pinned) return;
                bottomTop = Math.min(bottomTop, Math.max(0, rect.top));
            });
        });
    } catch (e) {
    }

    return Math.min(bottomTop, getQuickBlockSampledBottomOcclusionTopPx());
}

function getQuickBlockSampledBottomOcclusionTopPx() {
    const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
    if (!viewportHeight) return Number.POSITIVE_INFINITY;
    let bottomTop = viewportHeight;
    try {
        const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 0;
        if (!viewportWidth) return bottomTop;
        const sampleXs = [
            16,
            Math.round(viewportWidth * 0.18),
            Math.round(viewportWidth * 0.34),
            Math.round(viewportWidth * 0.5),
            Math.round(viewportWidth * 0.66),
            Math.round(viewportWidth * 0.82),
            Math.max(0, viewportWidth - 16)
        ];
        const sampleYs = [
            Math.max(0, viewportHeight - 12),
            Math.max(0, viewportHeight - 36),
            Math.max(0, viewportHeight - 60),
            Math.max(0, viewportHeight - 84),
            Math.max(0, viewportHeight - 108)
        ];
        const cardSelector = QUICK_BLOCK_CARD_SELECTORS.join(',');
        for (const y of sampleYs) {
            for (const x of sampleXs) {
                const stack = document.elementsFromPoint(x, y) || [];
                for (const el of stack) {
                    if (!(el instanceof Element)) continue;
                    if (el === document.body || el === document.documentElement) continue;
                    if (el.closest?.('.filtertube-quick-block-wrap')) continue;
                    if (el.closest?.(cardSelector)) continue;
                    if (!isElementVisibleForQuickBlock(el)) continue;
                    const rect = el.getBoundingClientRect();
                    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
                    if (rect.top < viewportHeight * 0.55 || rect.bottom < viewportHeight - 140) continue;
                    if (rect.height > 180 && rect.width < viewportWidth * 0.75) continue;
                    if (rect.width < 18 && rect.height < 18) continue;
                    bottomTop = Math.min(bottomTop, Math.max(0, rect.top));
                }
            }
        }
    } catch (e) {
    }
    return bottomTop;
}

function pointInsideQuickBlockElementRect(el, x, y, pad = 2) {
    if (!el || !(el instanceof Element)) return false;
    try {
        const rect = el.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return false;
        return (
            x >= (rect.left - pad) &&
            x <= (rect.right + pad) &&
            y >= (rect.top - pad) &&
            y <= (rect.bottom + pad)
        );
    } catch (e) {
        return false;
    }
}

function pointInsideQuickBlockHost(hostCard, x, y, pad = 2) {
    const boundsEl = getQuickBlockBoundsElement(hostCard);
    return pointInsideQuickBlockElementRect(boundsEl, x, y, pad);
}

function updateQuickBlockViewportStateForHost(hostCard) {
    if (!hostCard || !(hostCard instanceof Element)) return false;
    let hidden = false;
    try {
        const boundsEl = getQuickBlockBoundsElement(hostCard);
        const rect = boundsEl?.getBoundingClientRect?.();
        const wrapRect = hostCard.querySelector?.('.filtertube-quick-block-wrap')?.getBoundingClientRect?.();
        const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
        const occlusion = getQuickBlockViewportOcclusionBounds();
        const topOcclusion = occlusion.top;
        const bottomOcclusionTop = occlusion.bottomTop;
        hidden = !rect
            || rect.width <= 0
            || rect.height <= 0
            || rect.bottom <= topOcclusion + 8
            || rect.top < topOcclusion + 4
            || (wrapRect && wrapRect.width > 0 && wrapRect.height > 0 && wrapRect.top < topOcclusion + 4)
            || (wrapRect && wrapRect.width > 0 && wrapRect.height > 0 && wrapRect.bottom > bottomOcclusionTop - 4)
            || (viewportHeight > 0 && rect.top >= viewportHeight - 1);
    } catch (e) {
        hidden = false;
    }
    try {
        hostCard.toggleAttribute('data-filtertube-quick-viewport-hidden', hidden);
    } catch (e) {
    }
    return !hidden;
}

function isQuickBlockHostNearViewport(hostCard, margin = 900) {
    try {
        const boundsEl = getQuickBlockBoundsElement(hostCard);
        const rect = boundsEl?.getBoundingClientRect?.();
        if (!rect) return false;
        const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
        const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 0;
        return rect.bottom >= -margin
            && rect.top <= viewportHeight + margin
            && rect.right >= -200
            && rect.left <= viewportWidth + 200;
    } catch (e) {
        return true;
    }
}

function ensureQuickBlockHostVisibilityObserver() {
    if (quickBlockHostVisibilityObserver) return quickBlockHostVisibilityObserver;
    if (typeof IntersectionObserver !== 'function') return null;
    quickBlockHostVisibilityObserver = new IntersectionObserver((entries) => {
        for (const entry of entries || []) {
            const target = entry?.target;
            if (!(target instanceof Element)) continue;
            if (!target.isConnected) {
                quickBlockViewportHosts.delete(target);
                continue;
            }
            if (entry.isIntersecting) {
                quickBlockViewportHosts.add(target);
            } else {
                quickBlockViewportHosts.delete(target);
            }
            updateQuickBlockViewportStateForHost(target);
        }
    }, {
        root: null,
        rootMargin: '900px 200px 900px 200px',
        threshold: 0
    });
    return quickBlockHostVisibilityObserver;
}

function trackQuickBlockViewportHost(hostCard) {
    if (!hostCard || !(hostCard instanceof Element)) return;
    const observer = ensureQuickBlockHostVisibilityObserver();
    if (isQuickBlockHostNearViewport(hostCard)) {
        quickBlockViewportHosts.add(hostCard);
    }
    if (observer && !hostCard.hasAttribute('data-filtertube-quick-viewport-observed')) {
        try {
            observer.observe(hostCard);
            hostCard.setAttribute('data-filtertube-quick-viewport-observed', 'true');
        } catch (e) {
        }
    }
}

function scheduleQuickBlockViewportRefresh() {
    if (!isQuickBlockEnabled()) return;
    pruneQuickBlockViewportHosts();
    if (quickBlockViewportHosts.size === 0 && typeof IntersectionObserver === 'function') return;
    if (quickBlockViewportUpdateScheduled) return;
    quickBlockViewportUpdateScheduled = true;
    requestAnimationFrame(() => {
        quickBlockViewportUpdateScheduled = false;
        if (!isQuickBlockEnabled()) return;
        syncQuickBlockSurfaceState();
        try {
            const observer = typeof ensureQuickBlockHostVisibilityObserver === 'function'
                ? ensureQuickBlockHostVisibilityObserver()
                : null;
            let hosts = observer
                ? Array.from(quickBlockViewportHosts)
                : [];
            if (!observer || hosts.length === 0) {
                hosts = Array.from(document.querySelectorAll('.filtertube-quick-block-host'));
            }
            let updatedHostCount = 0;
            for (const host of hosts) {
                if (!(host instanceof Element) || host.isConnected === false) {
                    quickBlockViewportHosts.delete(host);
                    continue;
                }
                const nearViewport = typeof isQuickBlockHostNearViewport === 'function'
                    ? isQuickBlockHostNearViewport(host, 1200)
                    : true;
                if (!observer || nearViewport || host.hasAttribute('data-filtertube-quick-hover') || host.hasAttribute('data-filtertube-quick-sticky')) {
                    updateQuickBlockViewportStateForHost(host);
                    updatedHostCount += 1;
                    if (updatedHostCount >= QUICK_BLOCK_VIEWPORT_REFRESH_HOST_LIMIT) break;
                }
            }
        } catch (e) {
        }
    });
}

function setQuickBlockHoverStateForHost(hostCard, active, stickyMs = 0) {
    if (!hostCard || !(hostCard instanceof Element)) return;

    const surfaceState = typeof getQuickBlockSurfaceState === 'function'
        ? getQuickBlockSurfaceState()
        : { searchOpen: isMobileSearchSurfaceOpen(), overlayOpen: isYouTubeOverlaySurfaceOpen() };
    if (surfaceState.searchOpen || surfaceState.overlayOpen || !updateQuickBlockViewportStateForHost(hostCard)) {
        try {
            hostCard.removeAttribute('data-filtertube-quick-hover');
            hostCard.removeAttribute('data-filtertube-quick-sticky');
        } catch (e) {
        }
        syncQuickBlockSurfaceState();
        return;
    }

    try {
        if (hostCard.__filtertubeQuickHoverTimer) {
            clearTimeout(hostCard.__filtertubeQuickHoverTimer);
            hostCard.__filtertubeQuickHoverTimer = 0;
        }
    } catch (e) {
    }

    if (active) {
        try {
            hostCard.setAttribute('data-filtertube-quick-hover', 'true');
            hostCard.setAttribute('data-filtertube-quick-sticky', 'true');
        } catch (e) {
        }
        if (stickyMs > 0) {
            hostCard.__filtertubeQuickHoverTimer = setTimeout(() => {
                try {
                    hostCard.removeAttribute('data-filtertube-quick-sticky');
                    hostCard.__filtertubeQuickHoverTimer = 0;
                } catch (e) {
                }
            }, stickyMs);
        }
        return;
    }

    try {
        hostCard.removeAttribute('data-filtertube-quick-hover');
    } catch (e) {
    }

    if (stickyMs > 0) {
        try {
            hostCard.setAttribute('data-filtertube-quick-sticky', 'true');
        } catch (e) {
        }
        hostCard.__filtertubeQuickHoverTimer = setTimeout(() => {
            try {
                hostCard.removeAttribute('data-filtertube-quick-sticky');
                hostCard.__filtertubeQuickHoverTimer = 0;
            } catch (e) {
            }
        }, stickyMs);
    } else {
        try {
            hostCard.removeAttribute('data-filtertube-quick-sticky');
        } catch (e) {
        }
    }
}

const QUICK_BLOCK_CARD_SELECTORS = [
    'yt-official-card-view-model',
    'ytd-rich-item-renderer',
    'ytd-rich-grid-media',
    'ytd-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-watch-card-compact-video-renderer',
    'ytd-watch-card-hero-video-renderer',
    'ytd-watch-card-rhs-panel-video-renderer',
    'ytd-playlist-video-renderer',
    'ytd-playlist-renderer',
    'ytd-grid-playlist-renderer',
    'ytd-compact-playlist-renderer',
    'ytd-playlist-panel-video-renderer',
    'ytd-playlist-panel-video-wrapper-renderer',
    'ytd-radio-renderer',
    'ytd-compact-radio-renderer',
    'ytd-reel-item-renderer',
    'ytd-reel-video-renderer',
    'ytd-shorts-lockup-view-model',
    '.shortsLockupViewModelHost',
    '.ytGridShelfViewModelGridShelfItem',
    'yt-lockup-view-model',
    'yt-lockup-metadata-view-model',
    '.ytLockupViewModelWrapper',
    '.ytLockupViewModelHost',
    'ytm-post-renderer',
    'ytm-backstage-post-renderer',
    'ytm-backstage-post-thread-renderer',
    '.ytmBackstagePostRendererHost',
    '.ytmBackstagePostThreadRendererHost',
    'ytm-rich-item-renderer',
    'ytm-media-item',
    '.YtmCompactMediaItemHost',
    '.YtmCompactVideoRendererHost',
    'ytm-compact-video-renderer',
    'ytm-video-card-renderer',
    'ytm-video-with-context-renderer',
    'ytm-watch-card-hero-video-renderer',
    'ytm-watch-card-rich-header-renderer',
    'ytm-compact-playlist-renderer',
    'ytm-playlist-video-renderer',
    'ytm-playlist-panel-video-renderer',
    '.ytmPlaylistPanelVideoRendererV2Host',
    'ytm-channel-renderer',
    'ytm-compact-channel-renderer',
    '.YtmCompactChannelRendererHost',
    'ytm-universal-watch-card-renderer',
    'ytm-reel-item-renderer',
    'ytm-radio-renderer',
    'ytm-compact-radio-renderer',
    '.YtmCompactRadioRendererHost',
    'ytm-lockup-view-model',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
    'ytk-video-renderer',
    'ytk-grid-video-renderer',
    'ytk-compact-video-renderer',
    'ytk-compact-playlist-renderer'
].join(', ');

const QUICK_BLOCK_CARD_TAGS = new Set([
    'yt-official-card-view-model',
    'ytd-rich-item-renderer',
    'ytd-rich-grid-media',
    'ytd-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-watch-card-compact-video-renderer',
    'ytd-watch-card-hero-video-renderer',
    'ytd-watch-card-rhs-panel-video-renderer',
    'ytd-playlist-video-renderer',
    'ytd-playlist-renderer',
    'ytd-grid-playlist-renderer',
    'ytd-compact-playlist-renderer',
    'ytd-playlist-panel-video-renderer',
    'ytd-playlist-panel-video-wrapper-renderer',
    'ytd-radio-renderer',
    'ytd-compact-radio-renderer',
    'ytd-reel-item-renderer',
    'ytd-reel-video-renderer',
    'ytd-shorts-lockup-view-model',
    'yt-lockup-view-model',
    'yt-lockup-metadata-view-model',
    'ytm-post-renderer',
    'ytm-backstage-post-renderer',
    'ytm-backstage-post-thread-renderer',
    'ytm-rich-item-renderer',
    'ytm-media-item',
    'ytm-compact-video-renderer',
    'ytm-video-with-context-renderer',
    'ytm-watch-card-hero-video-renderer',
    'ytm-watch-card-rich-header-renderer',
    'ytm-compact-playlist-renderer',
    'ytm-playlist-video-renderer',
    'ytm-playlist-panel-video-renderer',
    'ytm-channel-renderer',
    'ytm-compact-channel-renderer',
    'ytm-universal-watch-card-renderer',
    'ytm-reel-item-renderer',
    'ytm-radio-renderer',
    'ytm-compact-radio-renderer',
    'ytm-lockup-view-model',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
    'ytk-video-renderer',
    'ytk-grid-video-renderer',
    'ytk-compact-video-renderer',
    'ytk-compact-playlist-renderer'
]);
const QUICK_BLOCK_CARD_CLASS_NAMES = [
    'shortsLockupViewModelHost',
    'ytGridShelfViewModelGridShelfItem',
    'ytLockupViewModelWrapper',
    'ytLockupViewModelHost',
    'YtmCompactMediaItemHost',
    'YtmCompactVideoRendererHost',
    'YtmCompactRadioRendererHost',
    'YtmCompactChannelRendererHost',
    'ytmPlaylistPanelVideoRendererV2Host',
    'ytmBackstagePostRendererHost',
    'ytmBackstagePostThreadRendererHost'
];

function findQuickBlockCardFromTarget(target, maxDepth = 18) {
    try {
        if (!(target instanceof Element)) return null;
        const closestCard = target.closest?.(QUICK_BLOCK_CARD_SELECTORS);
        if (closestCard instanceof Element) return closestCard;

        let node = target;
        let depth = 0;
        while (node && node instanceof Element && depth < maxDepth) {
            const tagName = (node.tagName || '').toLowerCase();
            if (QUICK_BLOCK_CARD_TAGS.has(tagName)) return node;
            for (const className of QUICK_BLOCK_CARD_CLASS_NAMES) {
                if (node.classList?.contains(className)) return node;
            }
            node = node.parentElement;
            depth += 1;
        }
    } catch (e) {
    }
    return null;
}

const isQuickBlockEnabled = () => {
    try {
        if (
            !currentSettings
            || typeof currentSettings !== 'object'
            || currentSettings.enabled === false
            || currentSettings.showQuickBlockButton !== true
            || currentSettings.listMode === 'whitelist'
        ) {
            return false;
        }
        // Quick-block is the entry point for creating the first channel rule.
        // Keep desktop work hover-lazy instead of disabling the affordance when lists are empty.
        return true;
    } catch (e) {
        return false;
    }
};

function hasActiveQuickBlockRuleContext(settings) {
    try {
        if (!settings || typeof settings !== 'object') return false;
        if (settings.enabled === false) return false;
        if (settings.listMode === 'whitelist') return false;

        const hasList = (value) => Array.isArray(value) && value.length > 0;
        if (
            hasList(settings.filterKeywords) ||
            hasList(settings.filterChannels) ||
            hasList(settings.filterKeywordsComments)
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
            'hideSponsoredCards',
            'hidePlayables',
            'hideWatchPlaylistPanel',
            'hidePlaylistCards',
            'hideMembersOnly',
            'hideAiLabelled',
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
        return false;
    }
}

function shouldEagerQuickBlockSweep() {
    return isMobileYouTubeSurface();
}

function ensureQuickBlockStyles() {
    if (quickBlockStylesInjected) return;
    const mobileSurface = isMobileYouTubeSurface();
    try {
        document.documentElement.toggleAttribute('data-filtertube-mobile-surface', mobileSurface);
        if (mobileSurface) syncQuickBlockSurfaceState();
    } catch (e) {
    }
    const style = document.createElement('style');
    style.id = 'filtertube-quick-block-styles';
    style.textContent = `
	    .filtertube-quick-block-host {
	        position: relative !important;
	    }
	    .filtertube-quick-block-anchor {
	        position: relative !important;
	    }
	    .filtertube-quick-block-wrap {
	        position: absolute;
	        top: 8px;
	        left: 8px;
	        z-index: 30;
	        opacity: 0;
	        pointer-events: none;
	        transition: opacity 0.15s ease;
	        will-change: opacity;
	    }
        html:not([data-filtertube-mobile-surface]) ytd-rich-item-renderer > .filtertube-quick-block-wrap,
        html:not([data-filtertube-mobile-surface]) ytd-video-renderer > .filtertube-quick-block-wrap,
        html:not([data-filtertube-mobile-surface]) ytd-grid-video-renderer > .filtertube-quick-block-wrap,
        html:not([data-filtertube-mobile-surface]) ytd-compact-video-renderer > .filtertube-quick-block-wrap,
        html:not([data-filtertube-mobile-surface]) ytd-radio-renderer > .filtertube-quick-block-wrap,
        html:not([data-filtertube-mobile-surface]) ytd-compact-radio-renderer > .filtertube-quick-block-wrap,
        html:not([data-filtertube-mobile-surface]) ytd-reel-item-renderer > .filtertube-quick-block-wrap,
        html:not([data-filtertube-mobile-surface]) .ytGridShelfViewModelGridShelfItem > .filtertube-quick-block-wrap {
            z-index: 1000;
        }
	    .filtertube-quick-block-host:hover .filtertube-quick-block-wrap,
	    .filtertube-quick-block-anchor:hover .filtertube-quick-block-wrap,
	    .filtertube-quick-block-host[data-filtertube-quick-hover="true"] .filtertube-quick-block-wrap,
	    .filtertube-quick-block-host[data-filtertube-quick-sticky="true"] .filtertube-quick-block-wrap,
	    .filtertube-quick-block-host[data-filtertube-quick-force="true"] .filtertube-quick-block-wrap,
	    .filtertube-quick-block-wrap[data-open="true"] {
	        opacity: 1;
	        pointer-events: auto;
	    }
	    .filtertube-quick-block-host[data-filtertube-quick-viewport-hidden="true"] .filtertube-quick-block-wrap {
	        opacity: 0 !important;
	        pointer-events: none !important;
	    }
	    .filtertube-quick-block-btn {
        width: 28px;
        height: 28px;
        border-radius: 999px;
        border: 1px solid rgba(239, 68, 68, 0.65);
        background: rgba(15, 23, 42, 0.88);
        color: #fecaca;
        font-size: 18px;
        line-height: 1;
        font-weight: 700;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 0;
    }
    .filtertube-quick-block-btn:hover {
        background: rgba(127, 29, 29, 0.96);
        color: #ffffff;
    }
    .filtertube-quick-block-btn[data-busy="true"] {
        opacity: 0.55;
        cursor: progress;
    }
    html[data-filtertube-mobile-surface] .filtertube-quick-block-host[data-filtertube-mobile-watch-next="true"] {
        z-index: 0 !important;
        isolation: isolate;
    }
    html[data-filtertube-mobile-surface] .filtertube-quick-block-host[data-filtertube-mobile-watch-next="true"] .filtertube-quick-block-anchor {
        isolation: isolate;
        overflow: hidden;
    }
    html[data-filtertube-mobile-surface] .filtertube-quick-block-host[data-filtertube-mobile-watch-next="true"] .filtertube-quick-block-wrap {
        top: 6px;
        left: 6px;
        z-index: 1;
    }
    html[data-filtertube-mobile-surface] .filtertube-quick-block-wrap {
        opacity: 1;
        pointer-events: auto;
    }
    html[data-filtertube-search-surface-open] .filtertube-quick-block-wrap {
        opacity: 0 !important;
        pointer-events: none !important;
    }
    html[data-filtertube-native-controls-open] .filtertube-quick-block-wrap {
        opacity: 0 !important;
        pointer-events: none !important;
    }
    html[data-filtertube-youtube-overlay-open] .filtertube-quick-block-wrap {
        opacity: 0 !important;
        pointer-events: none !important;
    }
    @media (hover: none) and (pointer: coarse) {
        .filtertube-quick-block-wrap {
            opacity: 1;
            pointer-events: auto;
        }
    }`;
    (document.head || document.documentElement).appendChild(style);
    quickBlockStylesInjected = true;
}

function removeQuickBlockButtons() {
    quickBlockViewportHosts.clear();
    document.querySelectorAll('.filtertube-quick-block-wrap').forEach((el) => {
        try {
            el.remove();
        } catch (e) {
        }
    });
}

function createSyntheticQuickBlockMenuItem(label = 'Block') {
    const menuItem = document.createElement('div');
    menuItem.className = 'filtertube-block-channel-item filtertube-quick-block-synthetic';
    const title = document.createElement('span');
    title.className = 'filtertube-menu-title';
    title.textContent = label;
    menuItem.appendChild(title);
    return menuItem;
}

function collectQuickBlockCollaborators(base = {}, videoCard = null) {
    const candidates = [];
    const skipAmpersandTopicNameOnlyRoster = (collaborators) => {
        try {
            if (!videoCard || typeof isAmpersandTopicNameOnlyCollaboratorState !== 'function') return false;
            if (!isAmpersandTopicNameOnlyCollaboratorState(videoCard, collaborators)) return false;
            if (typeof clearAmpersandTopicCollaboratorState === 'function') {
                const videoId = (
                    base?.videoId ||
                    videoCard.getAttribute?.('data-filtertube-video-id') ||
                    (typeof extractVideoIdFromCard === 'function' ? extractVideoIdFromCard(videoCard) : '') ||
                    (typeof ensureVideoIdForCard === 'function' ? ensureVideoIdForCard(videoCard) : '') ||
                    ''
                );
                clearAmpersandTopicCollaboratorState(videoCard, videoId);
            }
            return true;
        } catch (e) {
            return false;
        }
    };
    const pushCollaboratorList = (collaborators) => {
        if (!Array.isArray(collaborators) || collaborators.length === 0) return;
        if (skipAmpersandTopicNameOnlyRoster(collaborators)) return;
        candidates.push(...collaborators.filter(Boolean));
    };

    if (Array.isArray(base?.allCollaborators)) {
        pushCollaboratorList(base.allCollaborators);
    }

    if (base?.id && /^UC[\w-]{22}$/i.test(String(base.id).trim())) {
        candidates.push({ ...base, id: String(base.id).trim() });
    }

    if (typeof extractCollaboratorMetadataFromElement === 'function' && videoCard) {
        try {
            const fromDom = extractCollaboratorMetadataFromElement(videoCard);
            if (Array.isArray(fromDom) && fromDom.length > 0) {
                pushCollaboratorList(fromDom);
            }
        } catch (e) {
        }
    }

    if (candidates.length === 0 && (base.handle || base.id || base.customUrl || base.name || base.needsFetch || base.videoId)) {
        candidates.push({ ...base });
    }

    let normalized = candidates;
    if (typeof sanitizeCollaboratorList === 'function') {
        try {
            normalized = sanitizeCollaboratorList(candidates);
        } catch (e) {
        }
    }

    normalized = normalized.map((entry) => {
        if (!entry || typeof entry !== 'object') return entry;
        const match = candidates.find((candidate) => {
            if (!candidate || typeof candidate !== 'object') return false;
            const sameId = entry.id && candidate.id && String(entry.id).toLowerCase() === String(candidate.id).toLowerCase();
            const sameHandle = entry.handle && candidate.handle && String(entry.handle).toLowerCase() === String(candidate.handle).toLowerCase();
            const sameCustom = entry.customUrl && candidate.customUrl && String(entry.customUrl).toLowerCase() === String(candidate.customUrl).toLowerCase();
            const sameName = entry.name && candidate.name && String(entry.name).toLowerCase() === String(candidate.name).toLowerCase();
            return sameId || sameHandle || sameCustom || sameName;
        });
        if (!match) return entry;
        return {
            ...entry,
            logo: entry.logo || match.logo || match.channelLogo || '',
            channelLogo: entry.channelLogo || match.channelLogo || match.logo || '',
            videoId: entry.videoId || match.videoId || '',
            videoTitleHint: entry.videoTitleHint || match.videoTitleHint || '',
            source: entry.source || match.source || ''
        };
    });

    const seen = new Set();
    const deduped = [];
    normalized.forEach((entry) => {
        if (!entry || typeof entry !== 'object') return;
        const key = [
            (entry.id || '').toLowerCase(),
            (entry.handle || '').toLowerCase(),
            (entry.customUrl || '').toLowerCase(),
            (entry.name || '').toLowerCase()
        ].join('|');
        if (!key.replace(/\|/g, '').trim()) return;
        if (seen.has(key)) return;
        seen.add(key);
        deduped.push(entry);
    });

    if (deduped.length === 0 && (base.handle || base.id || base.customUrl || base.name || base.needsFetch || base.videoId)) {
        const fallback = typeof sanitizeCollaboratorList === 'function'
            ? sanitizeCollaboratorList([{ ...base }])
            : [{ ...base }];
        fallback.forEach((entry) => {
            if (!entry || typeof entry !== 'object') return;
            const key = [
                (entry.id || '').toLowerCase(),
                (entry.handle || '').toLowerCase(),
                (entry.customUrl || '').toLowerCase(),
                (entry.name || '').toLowerCase()
            ].join('|');
            if (!key.replace(/\|/g, '').trim()) return;
            if (seen.has(key)) return;
            seen.add(key);
            deduped.push(entry);
        });
    }
    return deduped;
}

function buildQuickBlockContext(videoCard) {
    if (!videoCard || typeof extractChannelFromCard !== 'function') return null;
    const extractedBase = extractChannelFromCard(videoCard) || {};
    let base = (typeof promoteChannelInfoFromCollaboratorSignals === 'function')
        ? (promoteChannelInfoFromCollaboratorSignals(extractedBase, videoCard) || extractedBase)
        : extractedBase;
    const isShortsCard = typeof isShortsContentElement === 'function'
        ? isShortsContentElement(videoCard)
        : Boolean(videoCard.querySelector?.('a[href*="/shorts/"]'));
    const isYtmSurface = /^ytm-/i.test(String(videoCard.tagName || ''));
    if (isYtmSurface && typeof normalizeCollaboratorChannelInfoForCard === 'function') {
        try {
            const normalized = normalizeCollaboratorChannelInfoForCard(base, videoCard, {
                videoId: base.videoId || ensureVideoIdForCard(videoCard) || extractVideoIdFromCard(videoCard) || ''
            });
            if (normalized?.channelInfo) {
                base = normalized.channelInfo;
            }
        } catch (e) {
        }
    }
    const isPostCard = (() => {
        try {
            if (videoCard.getAttribute?.('is-post') === '' || videoCard.getAttribute?.('is-post') === 'true') return true;
            if (videoCard.querySelector?.('ytd-post-renderer')) return true;
        } catch (e) {
        }
        return false;
    })();
    const videoId = isPostCard ? '' : (
        base.videoId ||
        (isShortsCard && typeof extractShortsVideoIdFromElement === 'function' ? extractShortsVideoIdFromElement(videoCard) : '') ||
        ensureVideoIdForCard(videoCard) ||
        extractVideoIdFromCard(videoCard) ||
        ''
    );
    if (isShortsCard && videoId && (!base.id || !/^UC[\w-]{22}$/i.test(String(base.id).trim()))) {
        base = {
            ...base,
            videoId,
            needsFetch: true,
            fetchStrategy: 'shorts',
            source: base.source || 'quickBlockShorts'
        };
    }
    if (videoId && (!base.id || !/^UC[\w-]{22}$/i.test(String(base.id).trim()))) {
        try {
            const mappedId = currentSettings?.videoChannelMap?.[videoId] || '';
            if (typeof mappedId === 'string' && /^UC[\w-]{22}$/i.test(mappedId.trim())) {
                base = { ...base, id: mappedId.trim() };
                blockChannelDebugLog('FilterTube: Quick block using mapped UC ID for video:', videoId, mappedId.trim());
            }
        } catch (e) {
        }
    }
    const collaborators = collectQuickBlockCollaborators({ ...base, videoId }, videoCard);
    if (!videoId && collaborators.length === 0) return null;
    return {
        base: { ...base, videoId },
        videoId,
        collaborators
    };
}

function getQuickBlockActionInfo(context) {
    if (!context) return null;
    const collaborators = Array.isArray(context.collaborators) ? context.collaborators : [];
    const videoId = context.videoId || '';
    const groupId = (typeof generateCollaborationGroupId === 'function') ? generateCollaborationGroupId() : `quick-${Date.now()}`;

    if (collaborators.length >= 2) {
        const targets = collaborators.slice(0, 6);
        return {
            channelInfo: {
                name: targets.length === 2 ? 'Both Channels' : `All ${targets.length} Collaborators`,
                isBlockAllOption: true,
                allCollaborators: targets,
                collaborationGroupId: groupId,
                videoId
            },
            attrs: {
                'data-collaboration-group-id': groupId,
                'data-is-block-all': 'true'
            }
        };
    }

    const primary = collaborators[0] || context.base;
    if (!primary) return null;
    return {
        channelInfo: {
            ...primary,
            videoId: primary.videoId || videoId
        },
        attrs: {}
    };
}

function buildQuickBlockFallbackMetadata(source, context, collaborator) {
    return {
        handleDisplay: collaborator?.handleDisplay || collaborator?.handle || null,
        canonicalHandle: collaborator?.canonicalHandle || collaborator?.handle || null,
        channelName: collaborator?.name || context?.base?.name || null,
        channelLogo: collaborator?.channelLogo || collaborator?.logo || context?.base?.channelLogo || context?.base?.logo || null,
        customUrl: collaborator?.customUrl || null,
        alternateIds: Array.isArray(collaborator?.alternateIds) ? collaborator.alternateIds : [],
        videoId: collaborator?.videoId || context?.videoId || context?.base?.videoId || null,
        source: source || 'quickBlock'
    };
}

function getQuickBlockInput(collaborator, context) {
    const id = (collaborator?.id || '').trim();
    const customUrl = (collaborator?.customUrl || '').trim();
    const handle = (collaborator?.handle || '').trim();
    if (id) return id;
    if (customUrl) return customUrl;
    if (handle) return handle;
    const videoId = (collaborator?.videoId || context?.videoId || context?.base?.videoId || '').trim();
    if (videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
        const isShorts = collaborator?.fetchStrategy === 'shorts' ||
            context?.base?.fetchStrategy === 'shorts' ||
            collaborator?.source === 'quickBlockShorts' ||
            context?.base?.source === 'quickBlockShorts';
        return `${isShorts ? 'shorts' : 'watch'}:${videoId}`;
    }
    return '';
}

async function runQuickBlockFallback(context, info, source = 'quickBlock') {
    const targetGroup = (info?.channelInfo?.collaborationGroupId || (typeof generateCollaborationGroupId === 'function' ? generateCollaborationGroupId() : `quick-${Date.now()}`));
    const collaborators = info?.channelInfo?.isBlockAllOption
        ? (Array.isArray(info?.channelInfo?.allCollaborators) ? info.channelInfo.allCollaborators : [])
        : [info?.channelInfo].filter(Boolean);

    const targetList = collaborators.length > 0 ? collaborators : collectQuickBlockCollaborators(context?.base || {}, null);
    if (!Array.isArray(targetList) || targetList.length === 0) {
        return { success: false, successCount: 0 };
    }

    let successCount = 0;
    for (let index = 0; index < targetList.length; index++) {
        const collaborator = targetList[index] || {};
        const input = getQuickBlockInput(collaborator, context);
        if (!input) continue;

        const otherChannels = targetList
            .filter((_, idx) => idx !== index)
            .map(item => item?.handle || item?.id || item?.customUrl || item?.name)
            .filter(Boolean);
        const metadata = buildQuickBlockFallbackMetadata(source, context, collaborator);
        let result = null;
        try {
            if (typeof addChannelDirectly === 'function') {
                result = await addChannelDirectly(input, false, otherChannels, targetGroup, metadata);
            } else {
                const extApi = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
                const response = await extApi?.runtime?.sendMessage?.({
                    type: 'addFilteredChannel',
                    input,
                    filterAll: false,
                    collaborationWith: otherChannels,
                    collaborationGroupId: targetGroup,
                    displayHandle: metadata.handleDisplay,
                    canonicalHandle: metadata.canonicalHandle,
                    channelName: metadata.channelName,
                    channelLogo: metadata.channelLogo,
                    customUrl: metadata.customUrl,
                    alternateIds: metadata.alternateIds,
                    videoId: metadata.videoId,
                    source: metadata.source,
                    profile: isKidsSite ? 'kids' : 'main'
                });
                result = response || { success: false, error: 'No response from background' };
            }
        } catch (e) {
            result = { success: false, error: e?.message || 'Quick block failed' };
        }
        if (result?.success) successCount++;
    }

    return { success: successCount > 0, successCount };
}

function applyQuickBlockImmediateHide(videoCard, channelInfo) {
    if (!videoCard || !(videoCard instanceof Element)) return;
    try {
        const targetToHide = resolveQuickBlockHideTarget(videoCard);

        if (typeof markElementAsBlocked === 'function') {
            markElementAsBlocked(targetToHide, channelInfo || {}, 'pending');
        }
        targetToHide.style.display = 'none';
        targetToHide.classList.add('filtertube-hidden');
        targetToHide.setAttribute('data-filtertube-hidden', 'true');
    } catch (e) {
    }
}

async function runQuickBlockAction(videoCard, triggerBtn) {
    if (!videoCard) return;
    if (triggerBtn?.getAttribute('data-busy') === 'true') return;
    if (triggerBtn) triggerBtn.setAttribute('data-busy', 'true');

    try {
        try {
            await window.FilterTube_prefetchCollaboratorsForCard?.(videoCard, {
                timeoutMs: 1200,
                reason: 'quick-block-action'
            });
        } catch (e) {
        }
        const context = buildQuickBlockContext(videoCard);
        const info = getQuickBlockActionInfo(context);
        if (!info || !info.channelInfo) return;

        if (typeof handleBlockChannelClick === 'function') {
            const synthetic = createSyntheticQuickBlockMenuItem('Blocking...');
            Object.entries(info.attrs || {}).forEach(([k, v]) => synthetic.setAttribute(k, v));
            await handleBlockChannelClick(info.channelInfo, synthetic, false, videoCard);
            return;
        }

        const fallbackResult = await runQuickBlockFallback(context, info, isKidsSite ? 'quickBlockKids' : 'quickBlock');
        if (fallbackResult?.success) {
            applyQuickBlockImmediateHide(videoCard, info.channelInfo?.allCollaborators?.[0] || info.channelInfo);
            try {
                if (typeof applyDOMFallback === 'function') {
                    setTimeout(() => applyDOMFallback(null, { preserveScroll: true }), 120);
                }
            } catch (e) {
            }
        }
    } catch (e) {
        console.warn('FilterTube: Quick block action failed:', e);
    } finally {
        if (triggerBtn) triggerBtn.setAttribute('data-busy', 'false');
    }
}

function attachQuickBlockWrapHoverEvents(wrap, hostCard) {
    if (!wrap || !(wrap instanceof Element) || !hostCard || !(hostCard instanceof Element)) return;
    if (wrap.hasAttribute('data-filtertube-quick-wrap-events')) return;
    wrap.setAttribute('data-filtertube-quick-wrap-events', 'true');
    const activate = () => setQuickBlockHoverStateForHost(hostCard, true, QUICK_BLOCK_HOVER_STICKY_MS);
    const release = () => setQuickBlockHoverStateForHost(hostCard, false, QUICK_BLOCK_LEAVE_STICKY_MS);
    wrap.addEventListener('mouseenter', activate, { passive: true });
    wrap.addEventListener('mouseleave', release, { passive: true });
    wrap.addEventListener('pointerenter', activate, { passive: true });
    wrap.addEventListener('pointerleave', release, { passive: true });
    wrap.addEventListener('focusin', activate);
    wrap.addEventListener('focusout', release);
}

function ensureQuickBlockButton(card) {
    if (!card || !(card instanceof Element)) return;
    if (isPostLikeQuickBlockCard(card)) return;

    const resolvedHostCard = resolveQuickBlockHost(card);
    const hostCard = resolveOutermostShortsQuickBlockHost(resolvedHostCard);
    if (!hostCard) return;
    const parentCard = hostCard.parentElement?.closest?.(QUICK_BLOCK_CARD_SELECTORS);
    if (parentCard && parentCard !== hostCard) return;

    if (!isQuickBlockEnabled()) {
        const existing = hostCard.querySelector('.filtertube-quick-block-wrap');
        if (existing) {
            try {
                existing.remove();
            } catch (e) {
            }
        }
        return;
    }

    if (hostCard.closest(`${FT_DROPDOWN_SELECTORS}, ytd-menu-popup-renderer`)) return;

    hostCard.classList.add('filtertube-quick-block-host');
    trackQuickBlockViewportHost(hostCard);
    try {
        const shouldForceVisible = isMobileYouTubeSurface();
        if (shouldForceVisible) {
            hostCard.setAttribute('data-filtertube-quick-force', 'true');
        } else {
            hostCard.removeAttribute('data-filtertube-quick-force');
        }
        if (isMobileWatchNextQuickBlockHost(hostCard)) {
            hostCard.setAttribute('data-filtertube-mobile-watch-next', 'true');
        } else {
            hostCard.removeAttribute('data-filtertube-mobile-watch-next');
        }
    } catch (e) {
    }

    // Keep host as the action identity root, but anchor the visual control to a renderable
    // descendant (some hosts are `display: contents`, so absolutely-positioned children are invisible).
    const anchor = resolveQuickBlockAnchor(hostCard) || hostCard;
    anchor.classList.add('filtertube-quick-block-anchor');
    try {
        hostCard.__filtertubeQuickAnchor = anchor;
    } catch (e) {
    }
    if (!hostCard.hasAttribute('data-filtertube-quick-events')) {
        hostCard.setAttribute('data-filtertube-quick-events', 'true');
        hostCard.addEventListener('mouseenter', () => {
            setQuickBlockHoverStateForHost(hostCard, true, QUICK_BLOCK_HOVER_STICKY_MS);
        }, { passive: true });
        hostCard.addEventListener('mouseleave', () => {
            setQuickBlockHoverStateForHost(hostCard, false, QUICK_BLOCK_LEAVE_STICKY_MS);
        }, { passive: true });
        hostCard.addEventListener('pointerenter', () => {
            setQuickBlockHoverStateForHost(hostCard, true, QUICK_BLOCK_HOVER_STICKY_MS);
        }, { passive: true });
        hostCard.addEventListener('pointerleave', () => {
            setQuickBlockHoverStateForHost(hostCard, false, QUICK_BLOCK_LEAVE_STICKY_MS);
        }, { passive: true });
        hostCard.addEventListener('focusin', () => {
            setQuickBlockHoverStateForHost(hostCard, true, QUICK_BLOCK_HOVER_STICKY_MS);
        });
        hostCard.addEventListener('focusout', () => {
            setQuickBlockHoverStateForHost(hostCard, false, QUICK_BLOCK_LEAVE_STICKY_MS);
        });
    }
    if (anchor !== hostCard && !anchor.hasAttribute('data-filtertube-quick-anchor-events')) {
        anchor.setAttribute('data-filtertube-quick-anchor-events', 'true');
        anchor.addEventListener('mouseenter', () => {
            setQuickBlockHoverStateForHost(hostCard, true, QUICK_BLOCK_HOVER_STICKY_MS);
        }, { passive: true });
        anchor.addEventListener('mouseleave', () => {
            setQuickBlockHoverStateForHost(hostCard, false, QUICK_BLOCK_LEAVE_STICKY_MS);
        }, { passive: true });
        anchor.addEventListener('pointerenter', () => {
            setQuickBlockHoverStateForHost(hostCard, true, QUICK_BLOCK_HOVER_STICKY_MS);
        }, { passive: true });
        anchor.addEventListener('pointerleave', () => {
            setQuickBlockHoverStateForHost(hostCard, false, QUICK_BLOCK_LEAVE_STICKY_MS);
        }, { passive: true });
        anchor.addEventListener('focusin', () => {
            setQuickBlockHoverStateForHost(hostCard, true, QUICK_BLOCK_HOVER_STICKY_MS);
        });
        anchor.addEventListener('focusout', () => {
            setQuickBlockHoverStateForHost(hostCard, false, QUICK_BLOCK_LEAVE_STICKY_MS);
        });
    }

    // Reuse any existing control and migrate it to the current anchor when needed.
    let wrap = hostCard.querySelector('.filtertube-quick-block-wrap');
    if (wrap) {
        if (wrap.parentElement !== anchor) {
            try {
                anchor.appendChild(wrap);
                wrap.__filtertubeQuickAnchor = anchor;
            } catch (e) {
            }
        }
        wrap.__filtertubeQuickHost = hostCard;
        wrap.__filtertubeQuickAnchor = anchor;
        attachQuickBlockWrapHoverEvents(wrap, hostCard);
        updateQuickBlockViewportStateForHost(hostCard);
        return;
    }

    wrap = document.createElement('div');
    wrap.className = 'filtertube-quick-block-wrap';
    wrap.setAttribute('data-open', 'false');
    wrap.__filtertubeQuickHost = hostCard;
    wrap.__filtertubeQuickAnchor = anchor;

    const trigger = document.createElement('button');
    trigger.className = 'filtertube-quick-block-btn';
    trigger.type = 'button';
    const triggerLabel = quickBlockLocalizedText(
        'content.quickBlock.ariaLabel',
        'Quick block all channels on this card'
    );
    trigger.setAttribute('aria-label', triggerLabel);
    trigger.title = triggerLabel;
    trigger.textContent = '×';

    trigger.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        // Use the closest matched card for extraction (more accurate than wrapper hosts).
        const actionCard = (card && card.isConnected) ? card : hostCard;
        runQuickBlockAction(actionCard, trigger);
    });
    trigger.addEventListener('mouseenter', () => {
        setQuickBlockHoverStateForHost(hostCard, true, QUICK_BLOCK_HOVER_STICKY_MS);
    }, { passive: true });
    trigger.addEventListener('mouseleave', () => {
        setQuickBlockHoverStateForHost(hostCard, false, QUICK_BLOCK_LEAVE_STICKY_MS);
    }, { passive: true });

    wrap.appendChild(trigger);
    anchor.appendChild(wrap);
    attachQuickBlockWrapHoverEvents(wrap, hostCard);
    updateQuickBlockViewportStateForHost(hostCard);
    requestAnimationFrame(() => {
        updateQuickBlockViewportStateForHost(hostCard);
    });
    try {
        if (!isMobileYouTubeSurface() && (hostCard.matches(':hover') || anchor.matches(':hover') || hostCard.contains(document.activeElement))) {
            setQuickBlockHoverStateForHost(hostCard, true, QUICK_BLOCK_HOVER_STICKY_MS);
        }
    } catch (e) {
    }
}

function sweepQuickBlockButtons(root = document) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    if (!isQuickBlockEnabled()) {
        removeQuickBlockButtons();
        return;
    }
    root.querySelectorAll(QUICK_BLOCK_CARD_SELECTORS).forEach((card) => {
        ensureQuickBlockButton(card);
    });
}

function scheduleQuickBlockSweep(root = document) {
    try {
        if (!root || root === document || root === document.body || root === document.documentElement) {
            quickBlockSweepRoots.clear();
            quickBlockSweepRoots.add(document);
        } else if (root instanceof Element) {
            quickBlockSweepRoots.add(root);
        }
    } catch (e) {
        quickBlockSweepRoots.clear();
        quickBlockSweepRoots.add(document);
    }
    if (quickBlockSweepTimer) return;
    quickBlockSweepTimer = setTimeout(() => {
        quickBlockSweepTimer = 0;
        const roots = quickBlockSweepRoots.size > 0 ? Array.from(quickBlockSweepRoots) : [document];
        quickBlockSweepRoots.clear();
        if (roots.includes(document)) {
            sweepQuickBlockButtons(document);
            return;
        }
        roots.forEach(scanRoot => {
            try {
                sweepQuickBlockButtons(scanRoot);
            } catch (e) {
            }
        });
    }, 80);
}

function setupQuickBlockObserver() {
    if (quickBlockObserverStarted) return true;
    if (!isQuickBlockEnabled()) return false;
    quickBlockObserverStarted = true;
    ensureQuickBlockStyles();

    const boot = () => {
        if (shouldEagerQuickBlockSweep()) {
            syncQuickBlockSurfaceState({ force: true });
            scheduleQuickBlockSweep(document);
        }

        document.addEventListener('focusin', () => {
            refreshQuickBlockRuntimeState({ force: true });
        }, true);
        document.addEventListener('focusout', () => {
            setTimeout(() => {
                refreshQuickBlockRuntimeState({ force: true });
            }, 0);
        }, true);
        document.addEventListener('input', () => {
            refreshQuickBlockRuntimeState({ force: true });
        }, true);
        document.addEventListener('click', () => {
            invalidateQuickBlockSurfaceStateCache();
            setTimeout(() => {
                refreshQuickBlockRuntimeState({ force: true });
            }, 0);
        }, true);
        document.addEventListener('scroll', () => {
            if (shouldRefreshQuickBlockRuntimeState()) scheduleQuickBlockViewportRefresh();
        }, { passive: true, capture: true });
        window.addEventListener('resize', () => {
            invalidateQuickBlockSurfaceStateCache();
            invalidateQuickBlockOcclusionCache();
            refreshQuickBlockRuntimeState({ force: true });
        }, { passive: true });
        window.addEventListener('orientationchange', () => {
            invalidateQuickBlockSurfaceStateCache();
            invalidateQuickBlockOcclusionCache();
            refreshQuickBlockRuntimeState({ force: true });
        }, { passive: true });

        document.addEventListener('pointerenter', (event) => {
            if (!isQuickBlockEnabled()) return;
            const card = findQuickBlockCardFromTarget(event?.target);
            if (card) {
                scheduleQuickBlockHoverIntent(card, event);
            }
        }, true);

        // Home/Search hover-preview overlays can sit above the card, preventing `:hover` and
        // `mouseenter` from firing on the underlying host. Track the pointer position and
        // force the quick-block hover state on the best card under the pointer.
        // This eliminates the "1st hover bad, 2nd better, 3rd stable" pattern.
        if (!isMobileYouTubeSurface() && isHoverCapableDesktopSurface()) {
            let lastHost = null;
            let lastTarget = null;
            let lastTargetHost = null;
            let pending = false;
            let lastX = 0;
            let lastY = 0;
            let pointerMoveListening = false;
            let pointerMoveStopTimer = 0;

            const clearLast = () => {
                if (lastHost) {
                    setQuickBlockHoverStateForHost(lastHost, false, QUICK_BLOCK_LEAVE_STICKY_MS);
                    lastHost = null;
                }
            };

            let onPointerMove = null;
            const stopPointerMoveRecovery = () => {
                if (pointerMoveStopTimer) {
                    clearTimeout(pointerMoveStopTimer);
                    pointerMoveStopTimer = 0;
                }
                if (!pointerMoveListening) return;
                try {
                    document.removeEventListener('pointermove', onPointerMove, { capture: true });
                } catch (e) {
                }
                pointerMoveListening = false;
                pending = false;
                lastTarget = null;
                lastTargetHost = null;
            };

            const schedulePointerMoveRecoveryStop = () => {
                if (pointerMoveStopTimer) clearTimeout(pointerMoveStopTimer);
                pointerMoveStopTimer = setTimeout(() => {
                    pointerMoveStopTimer = 0;
                    if (lastHost || Date.now() <= quickBlockPointerRecoveryArmedUntil) {
                        schedulePointerMoveRecoveryStop();
                        return;
                    }
                    stopPointerMoveRecovery();
                }, QUICK_BLOCK_POINTER_RECOVERY_ARM_MS + 50);
            };

            const pickHostFromTarget = (target) => {
                try {
                    if (!(target instanceof Element)) return null;
                    const quickWrap = target.closest?.('.filtertube-quick-block-wrap');
                    const hostFromWrap = quickWrap?.__filtertubeQuickHost instanceof Element
                        ? quickWrap.__filtertubeQuickHost
                        : null;
                    if (hostFromWrap) return hostFromWrap;
                    if (target.closest?.(FT_DROPDOWN_SELECTORS)) return null;
                    const candidate = findQuickBlockCardFromTarget(target);
                    if (!candidate || isPostLikeQuickBlockCard(candidate)) return null;
                    return resolveQuickBlockHost(candidate);
                } catch (e) {
                    return null;
                }
            };

            const getHostFromCachedTarget = (target) => {
                if (target === lastTarget) return lastTargetHost;
                lastTarget = target;
                lastTargetHost = pickHostFromTarget(target);
                return lastTargetHost;
            };

            const pickHostFromPoint = (x, y) => {
                try {
                    const list = document.elementsFromPoint(x, y) || [];
                    for (const el of list) {
                        if (!(el instanceof Element)) continue;
                        const quickWrap = el.closest?.('.filtertube-quick-block-wrap');
                        const hostFromWrap = quickWrap?.__filtertubeQuickHost instanceof Element
                            ? quickWrap.__filtertubeQuickHost
                            : null;
                        if (hostFromWrap) return hostFromWrap;
                        if (el.closest?.(FT_DROPDOWN_SELECTORS)) continue;
                        const candidate = el.closest?.(QUICK_BLOCK_CARD_SELECTORS);
                        if (!candidate) continue;
                        if (isPostLikeQuickBlockCard(candidate)) continue;
                        const host = resolveQuickBlockHost(candidate);
                        if (host) return host;
                    }
                } catch (e) {
                }
                try {
                    const hosts = quickBlockViewportHosts.size > 0
                        ? Array.from(quickBlockViewportHosts)
                        : Array.from(document.querySelectorAll('.filtertube-quick-block-host'));
                    for (const host of hosts) {
                        if (!(host instanceof Element)) continue;
                        if (typeof isQuickBlockHostNearViewport === 'function' && !isQuickBlockHostNearViewport(host, 1200)) continue;
                        if (isPostLikeQuickBlockCard(host)) continue;
                        if (pointInsideQuickBlockHost(host, x, y, 3)) return host;
                    }
                } catch (e) {
                }
                return null;
            };

            const tick = () => {
                pending = false;
                if (!isQuickBlockEnabled()) {
                    clearLast();
                    return;
                }
                const surfaceState = getQuickBlockSurfaceState();
                if (surfaceState.searchOpen || surfaceState.overlayOpen) {
                    clearLast();
                    return;
                }
                let host = lastTargetHost || getHostFromCachedTarget(lastTarget) || pickHostFromPoint(lastX, lastY);
                if (!host && lastHost) {
                    if (pointInsideQuickBlockHost(lastHost, lastX, lastY, 3)) {
                        host = lastHost;
                    }
                }
                if (!host) {
                    clearLast();
                    return;
                }
                const hostChanged = host !== lastHost;
                if (hostChanged) {
                    clearLast();
                    lastHost = host;
                }
                const needsEnsure = hostChanged || !host.querySelector?.('.filtertube-quick-block-wrap');
                const needsHoverActivation = hostChanged
                    || host.getAttribute?.('data-filtertube-quick-hover') !== 'true';

                if (needsEnsure) {
                    ensureQuickBlockButton(host);
                }
                if (!updateQuickBlockViewportStateForHost(host)) {
                    clearLast();
                    return;
                }
                if (needsHoverActivation) {
                    setQuickBlockHoverStateForHost(host, true, QUICK_BLOCK_HOVER_STICKY_MS);
                }
            };

            onPointerMove = (event) => {
                try {
                    if (!event || (event.pointerType && event.pointerType !== 'mouse')) return;
                    if (!isQuickBlockEnabled()) return;
                    if (!lastHost && Date.now() > quickBlockPointerRecoveryArmedUntil) return;
                    const target = event.target instanceof Element ? event.target : null;
                    const targetHost = getHostFromCachedTarget(target);
                    if (!lastHost && !targetHost) return;
                    lastX = event.clientX;
                    lastY = event.clientY;
                    if (pending) return;
                    pending = true;
                    requestAnimationFrame(tick);
                } catch (e) {
                }
            };

            quickBlockPointerRecoveryArmer = () => {
                if (!isQuickBlockEnabled()) return;
                if (!pointerMoveListening) {
                    try {
                        document.addEventListener('pointermove', onPointerMove, { passive: true, capture: true });
                        pointerMoveListening = true;
                    } catch (e) {
                    }
                }
                schedulePointerMoveRecoveryStop();
            };

            document.addEventListener('mouseleave', () => {
                clearLast();
                if (Date.now() > quickBlockPointerRecoveryArmedUntil) {
                    stopPointerMoveRecovery();
                }
            }, { passive: true, capture: true });
        }

        if (shouldEagerQuickBlockSweep()) {
            const observer = new MutationObserver((mutations) => {
                if (!isQuickBlockEnabled()) {
                    removeQuickBlockButtons();
                    return;
                }
                syncQuickBlockSurfaceState();
                const targetCards = new Set();
                const scanRoots = new Set();
                for (const mutation of mutations) {
                    try {
                        const target = mutation.target;
                        if (target instanceof Element) {
                            const closestCard = target.matches?.(QUICK_BLOCK_CARD_SELECTORS)
                                ? target
                                : target.closest?.(QUICK_BLOCK_CARD_SELECTORS);
                            if (closestCard) {
                                targetCards.add(closestCard);
                            }
                        }
                    } catch (e) {
                    }
                    for (const node of mutation.addedNodes) {
                        if (!(node instanceof Element)) continue;
                        if (node.matches?.(QUICK_BLOCK_CARD_SELECTORS)) {
                            targetCards.add(node);
                        } else {
                            scanRoots.add(node);
                        }
                    }
                    for (const node of mutation.removedNodes) {
                        if (!(node instanceof Element)) continue;
                        if (node.classList?.contains('filtertube-quick-block-wrap')) {
                            const hostFromWrap = node.__filtertubeQuickHost instanceof Element ? node.__filtertubeQuickHost : null;
                            const host = hostFromWrap || (mutation.target instanceof Element
                                ? (mutation.target.matches?.(QUICK_BLOCK_CARD_SELECTORS)
                                    ? mutation.target
                                    : mutation.target.closest?.(QUICK_BLOCK_CARD_SELECTORS))
                                : null);
                            if (host) targetCards.add(host);
                        }
                    }
                }
                targetCards.forEach(card => {
                    try {
                        ensureQuickBlockButton(card);
                    } catch (e) {
                    }
                });
                scanRoots.forEach(root => {
                    try {
                        scheduleQuickBlockSweep(root);
                    } catch (e) {
                    }
                });
            });

            observer.observe(document.body, { childList: true, subtree: true });
        }

        document.addEventListener('yt-navigate-finish', () => {
            invalidateQuickBlockSurfaceStateCache();
            invalidateQuickBlockOcclusionCache();
            cancelQuickBlockHoverIntent();
            if (!isQuickBlockEnabled()) {
                removeQuickBlockButtons();
                return;
            }
            refreshQuickBlockRuntimeState({ force: true });
            if (shouldEagerQuickBlockSweep()) {
                scheduleQuickBlockSweep(document);
            }
        });
    };

    if (document.body) {
        boot();
    } else {
        window.addEventListener('DOMContentLoaded', boot, { once: true });
    }

    return true;
}

/**
 * Observe dropdowns and inject FilterTube menu items
 */
function setupMenuObserver() {
    if (isKidsSite) {
        setupKidsPassiveBlockListener();
        return;
    }

    const menuButtonSelector = [
        'button[aria-label*="More"]',
        'button[aria-label*="Action"]',
        'button[aria-label*="menu"]',
        'yt-icon-button.dropdown-trigger',
        'yt-icon-button#button.dropdown-trigger',
        '.shortsLockupViewModelHostOutsideMetadataMenu button',
        'ytd-menu-renderer button',
        '#menu button[aria-label]',
        'ytd-reel-item-renderer button[aria-label*="More"]',
        'ytd-reel-video-renderer button[aria-label*="More"]',
        'ytm-menu-renderer button',
        'ytm-bottom-sheet-renderer button'
    ].join(', ');

    const repairFilterTubeHiddenDropdownState = (dropdown) => {
        if (!(dropdown instanceof Element)) return;
        try {
            const candidates = [dropdown];
            try {
                dropdown.querySelectorAll?.('ytd-menu-popup-renderer, ytm-menu-popup-renderer, bottom-sheet-container, div.menu-content[role="dialog"]').forEach(el => {
                    candidates.push(el);
                });
            } catch (e) {
            }

            candidates.forEach(el => {
                try {
                    const forceHidden = el.getAttribute('data-filtertube-force-hidden') === 'true';
                    if (!forceHidden) return;
                    if (el.style.display === 'none') {
                        el.style.display = '';
                    }
                    if (el.getAttribute('aria-hidden') === 'true') {
                        el.removeAttribute('aria-hidden');
                    }
                    el.removeAttribute('hidden');
                    el.removeAttribute('data-filtertube-force-hidden');
                } catch (e) {
                }
            });
        } catch (e) {
        }
    };

    // Track clicks on 3-dot buttons (comprehensive selectors for all YouTube contexts)
    document.addEventListener('click', (e) => {
        const target = e?.target instanceof Element ? e.target : null;
        if (!target) return;
        const menuButton = target.closest(
            menuButtonSelector
        );
        if (menuButton) {
            lastClickedMenuButton = menuButton;
            blockChannelDebugLog('FilterTube: 3-dot button clicked, button:', menuButton.getAttribute('aria-label'));
            armDropdownDiscoveryObserver();

            // Also try to find and inject immediately into existing dropdown
            setTimeout(() => {
                tryInjectIntoVisibleDropdown();
            }, 150);
        }
    }, true);

    function ensureDropdownVisibilityObserver(dropdown) {
        if (!dropdown || dropdownVisibilityObservers.has(dropdown)) return;
        const obs = new MutationObserver(() => {
            try {
                const hiddenAttr = dropdown.getAttribute('aria-hidden') === 'true' || dropdown.hasAttribute('hidden');
                let styleVisible = true;
                try {
                    const style = window.getComputedStyle(dropdown);
                    styleVisible = style.display !== 'none' && style.visibility !== 'hidden';
                } catch (e) {
                    styleVisible = dropdown.style.display !== 'none';
                }
                const isVisible = !hiddenAttr && styleVisible;
                if (isVisible) {
                    scheduleDropdownInjection(dropdown);
                } else {
                    if (injectedDropdowns.has(dropdown)) {
                        injectedDropdowns.delete(dropdown);
                    }
                }
            } catch (e) {
            }
        });
        dropdownVisibilityObservers.set(dropdown, obs);
        try {
            obs.observe(dropdown, { attributes: true, attributeFilter: ['style', 'aria-hidden', 'hidden'] });
        } catch (e) {
        }
    }

    const isDropdownVisible = (dropdown) => {
        try {
            const hiddenAttr = dropdown.getAttribute('aria-hidden') === 'true' || dropdown.hasAttribute('hidden');
            let styleVisible = true;
            try {
                const style = window.getComputedStyle(dropdown);
                styleVisible = style.display !== 'none' && style.visibility !== 'hidden';
            } catch (e) {
                styleVisible = dropdown.style.display !== 'none';
            }
            return !hiddenAttr && styleVisible;
        } catch (e) {
            return false;
        }
    };

    const scheduleDropdownInjection = (dropdown) => {
        if (!(dropdown instanceof Element)) return;
        if (scheduledDropdownInjections.has(dropdown) || processingDropdowns.has(dropdown)) return;
        scheduledDropdownInjections.add(dropdown);

        const run = () => {
            scheduledDropdownInjections.delete(dropdown);
            try {
                if (dropdown.isConnected === false || !isDropdownVisible(dropdown)) return;
                blockChannelDebugLog('FilterTube: Dropdown ready for deferred injection');
                handleDropdownAppeared(dropdown).catch(err => {
                    console.error('FilterTube: Error in handleDropdownAppeared:', err);
                });
            } catch (e) {
            }
        };

        try {
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => setTimeout(run, 0));
                return;
            }
        } catch (e) {
        }
        setTimeout(run, 0);
    };

    const handleCandidateDropdown = (dropdown) => {
        if (!(dropdown instanceof Element)) return;
        try {
            ensureDropdownVisibilityObserver(dropdown);
            if (isDropdownVisible(dropdown)) {
                blockChannelDebugLog('FilterTube: Dropdown added to DOM');
                scheduleDropdownInjection(dropdown);
            }
        } catch (e) {
        }
    };

    const scanExistingDropdowns = () => {
        try {
            document.querySelectorAll(FT_DROPDOWN_SELECTORS).forEach(dropdown => {
                repairFilterTubeHiddenDropdownState(dropdown);
                handleCandidateDropdown(dropdown);
            });
        } catch (e) {
        }
    };

    const closeFilterTubeInjectedDropdownsOnOutsidePointer = (event) => {
        try {
            const target = event?.target instanceof Element ? event.target : null;
            if (target?.closest?.(menuButtonSelector)) return;

            let eventPath = [];
            try {
                eventPath = typeof event?.composedPath === 'function' ? event.composedPath() : [];
            } catch (e) {
                eventPath = [];
            }

            document.querySelectorAll(FT_DROPDOWN_SELECTORS).forEach(dropdown => {
                try {
                    if (!(dropdown instanceof Element)) return;
                    if (!dropdown.querySelector?.('.filtertube-block-channel-item')) return;
                    if (!isDropdownVisible(dropdown)) return;
                    if (target && (dropdown.contains(target) || eventPath.includes(dropdown))) return;
                    if (typeof forceCloseDropdown === 'function') {
                        forceCloseDropdown(dropdown);
                    } else {
                        dropdown.dispatchEvent(new KeyboardEvent('keydown', {
                            key: 'Escape',
                            code: 'Escape',
                            keyCode: 27,
                            which: 27,
                            bubbles: true,
                            cancelable: true
                        }));
                    }
                    if (injectedDropdowns.has(dropdown)) {
                        injectedDropdowns.delete(dropdown);
                    }
                } catch (e) {
                }
            });
        } catch (e) {
        }
    };

    document.addEventListener(
        typeof PointerEvent === 'function' ? 'pointerdown' : 'mousedown',
        closeFilterTubeInjectedDropdownsOnOutsidePointer,
        true
    );

    let dropdownDiscoveryObserver = null;
    let dropdownDiscoveryActive = false;
    let dropdownDiscoveryStopTimer = 0;

    const stopDropdownDiscoveryObserver = () => {
        dropdownDiscoveryActive = false;
        if (dropdownDiscoveryStopTimer) {
            clearTimeout(dropdownDiscoveryStopTimer);
            dropdownDiscoveryStopTimer = 0;
        }
        try {
            dropdownDiscoveryObserver?.disconnect?.();
        } catch (e) {
        }
    };

    const armDropdownDiscoveryObserver = () => {
        if (!document.body) return;
        scanExistingDropdowns();
        if (!dropdownDiscoveryObserver) {
            dropdownDiscoveryObserver = new MutationObserver((mutations) => {
                if (!dropdownDiscoveryActive) return;
                for (const mutation of mutations) {
                    // Check for new nodes
                    for (const node of mutation.addedNodes) {
                        if (node.nodeType !== 1) continue;

                        if (node.matches?.(FT_DROPDOWN_SELECTORS)) {
                            handleCandidateDropdown(node);
                        }
                        try {
                            node.querySelectorAll?.(FT_DROPDOWN_SELECTORS).forEach(handleCandidateDropdown);
                        } catch (e) {
                        }
                    }
                }
            });
        }
        if (!dropdownDiscoveryActive) {
            try {
                dropdownDiscoveryObserver.observe(document.body, {
                    childList: true,
                    subtree: true
                });
                dropdownDiscoveryActive = true;
            } catch (e) {
                dropdownDiscoveryActive = false;
            }
        }
        if (dropdownDiscoveryStopTimer) clearTimeout(dropdownDiscoveryStopTimer);
        dropdownDiscoveryStopTimer = setTimeout(stopDropdownDiscoveryObserver, 2500);
    };

    document.addEventListener('keydown', (e) => {
        try {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            const target = e.target instanceof Element ? e.target : null;
            if (!target?.closest?.(menuButtonSelector)) return;
            armDropdownDiscoveryObserver();
        } catch (err) {
        }
    }, true);

    // Wait for document.body to be ready
    const startObserver = () => {
        if (!document.body) {
            setTimeout(startObserver, 100);
            return;
        }

        blockChannelDebugLog('FilterTube: Menu observer started');
    };

    startObserver();
}

/**
 * YouTube Kids: passively listen to native "Block this video" toast and sync to kids profile.
 * We do NOT inject custom menu items on Kids; we only piggyback on the native block action.
 */
function setupKidsPassiveBlockListener() {
    document.addEventListener('click', (e) => {
        const menuButton = e.target.closest('ytk-menu-renderer tp-yt-paper-icon-button, tp-yt-paper-icon-button#menu-button');
        if (menuButton) {
            lastClickedMenuButton = menuButton;
            lastKidsMenuContext = captureKidsMenuContext(menuButton);
        }

        const menuItem = e.target.closest('ytk-menu-service-item-renderer, tp-yt-paper-item#menu-service-item, tp-yt-paper-item');
        if (menuItem) {
            const text = (menuItem.textContent || '').trim().toLowerCase();
            if (text.includes('block this video') || text.includes('block this channel')) {
                const blockType = text.includes('block this channel') ? 'channel' : 'video';
                lastKidsBlockClickTs = Date.now();
                // Trigger immediately on click - toast will be ignored if this succeeds
                handleKidsNativeBlock(blockType, { source: 'click' }).catch(err => console.error('FilterTube: Kids native block handler error', err));
            }
        }
    }, true);

    const waitBody = () => {
        if (!document.body) return void setTimeout(waitBody, 100);
        const observer = new MutationObserver((mutations) => {
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (!(node instanceof Element)) continue;
                    const toast = node.matches?.('tp-yt-paper-toast#toast') ? node : node.querySelector?.('tp-yt-paper-toast#toast');
                    const text = toast?.textContent || '';
                    if (toast && /(video|channel)\s+blocked/i.test(text)) {
                        // Suppress toast if click handler recently did it
                        if (Date.now() - lastKidsBlockClickTs < 2000) {
                            blockChannelDebugLog('FilterTube: Kids block toast suppressed (click recently handled)');
                            return;
                        }
                        const blockType = /channel\s+blocked/i.test(text) ? 'channel' : 'video';
                        // The toast is a fallback if the click listener missed it or if it took a while
                        handleKidsNativeBlock(blockType, { source: 'toast' }).catch(err => console.error('FilterTube: Kids native block handler error', err));
                    }
                }
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
    };
    waitBody();
}

function captureKidsMenuContext(menuButton) {
    const now = Date.now();

    const context = {
        ts: now,
        videoId: '',
        channelId: '',
        channelHandle: '',
        customUrl: '',
        channelName: '',
        source: 'kidsMenu'
    };

    try {
        const card = menuButton?.closest?.('ytk-compact-video-renderer, ytk-grid-video-renderer, ytk-video-renderer, ytk-slim-video-metadata-renderer, ytk-compact-playlist-renderer, ytk-compact-channel-renderer');
        if (card) {
            try {
                const extracted = typeof extractVideoIdFromCard === 'function' ? extractVideoIdFromCard(card) : null;
                if (extracted) context.videoId = extracted;
            } catch (e) {
            }

            const channelAnchor = card.querySelector('a[href*="/channel/UC"], a[href*="/channel/"], a[href^="/channel/"], a[href^="/user/"], a[href^="/c/"], a[href^="/@"]');
            const href = channelAnchor?.getAttribute('href') || channelAnchor?.href || '';
            if (href && window.FilterTubeIdentity?.extractChannelIdFromPath) {
                context.channelId = window.FilterTubeIdentity.extractChannelIdFromPath(href) || '';
            }

            if (href) {
                try {
                    const extractedHandle = window.FilterTubeIdentity?.extractRawHandle?.(href) || '';
                    if (extractedHandle && extractedHandle.startsWith('@')) {
                        context.channelHandle = extractedHandle;
                    }
                } catch (e) {
                }

                try {
                    const decoded = (() => {
                        try { return decodeURIComponent(href); } catch (e) { return href; }
                    })();
                    if (decoded.startsWith('/c/')) {
                        const slug = decoded.split('/')[2] || '';
                        if (slug) context.customUrl = `c/${slug}`;
                    } else if (decoded.startsWith('/user/')) {
                        const slug = decoded.split('/')[2] || '';
                        if (slug) context.customUrl = `user/${slug}`;
                    }
                } catch (e) {
                }
            }
            const channelName = channelAnchor?.textContent?.trim() || '';
            if (channelName) {
                context.channelName = channelName;
            } else {
                // Fallback: extract from aria-label of the card or its main link
                const labelElement = card.querySelector('[aria-label]') || card;
                const label = labelElement?.getAttribute('aria-label') || '';
                if (label) {
                    // Pattern 1: "... by [Channel Name] [Stats/Duration]"
                    const byMatch = label.match(/\s+by\s+(.+?)(?:\s+\d|$)/i);
                    if (byMatch && byMatch[1]) {
                        context.channelName = byMatch[1].trim();
                    }
                    // Pattern 2: "Video [Title] I [Channel Name] I [Duration]"
                    else if (label.includes(' I ')) {
                        const parts = label.split(' I ');
                        if (parts.length >= 2) {
                            // If it starts with "Video ", title is 0, channel is 1.
                            if (parts[0].startsWith('Video ')) {
                                context.channelName = parts[1].trim();
                            } else {
                                // Fallback to last but one or just 1
                                context.channelName = parts[1].trim();
                            }
                        }
                    }
                    // Pattern 3: "Channel [Name]"
                    else if (label.toLowerCase().startsWith('channel ')) {
                        context.channelName = label.substring(8).trim();
                    }
                }
            }
        }
    } catch (e) {
    }

    try {
        const isWatch = (document.location?.pathname || '').startsWith('/watch');
        if (isWatch && !context.videoId) {
            const params = new URLSearchParams(document.location?.search || '');
            const v = params.get('v') || '';
            if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) {
                context.videoId = v;
            }
        }
    } catch (e) {
    }

    try {
        const isChannel = (document.location?.pathname || '').startsWith('/channel/');
        if (isChannel && !context.channelId) {
            context.channelId = window.FilterTubeIdentity?.extractChannelIdFromPath?.(document.location?.pathname || '') || '';
        }
    } catch (e) {
    }

    try {
        const isWatch = (document.location?.pathname || '').startsWith('/watch');
        if (isWatch && !context.channelId) {
            const ownerLink = document.querySelector('#owner-data-container a[href^="/channel/UC"], a[href^="/channel/UC"] #video-owner')?.closest?.('a[href^="/channel/UC"]');
            const href = ownerLink?.getAttribute?.('href') || '';
            const extractedId = window.FilterTubeIdentity?.extractChannelIdFromPath?.(href) || '';
            if (extractedId) context.channelId = extractedId;
            const ownerName = ownerLink?.querySelector?.('#video-owner')?.textContent?.trim?.() || '';
            if (ownerName && !context.channelName) context.channelName = ownerName;
        }
    } catch (e) {
    }

    return context;
}

async function handleKidsNativeBlock(blockType = 'video', options = {}) {
    const now = Date.now();
    if (now - lastKidsBlockActionTs < 1000) {
        return;
    }

    let ctx = (lastKidsMenuContext && (now - (lastKidsMenuContext.ts || 0) < KIDS_MENU_CONTEXT_TTL_MS))
        ? lastKidsMenuContext
        : null;

    try {
        // Best-effort refresh to reduce stale menu context (Kids toast can fire late).
        if (!ctx || (!ctx.channelId && !ctx.channelName)) {
            const fresh = captureKidsMenuContext(lastClickedMenuButton);
            if (fresh) {
                lastKidsMenuContext = fresh;
                ctx = fresh;
            }
        }
    } catch (e) {
    }

    const videoId = ctx?.videoId || '';
    const channelIdHint = ctx?.channelId || '';
    const channelHandleHint = (ctx?.channelHandle || '').trim();
    const customUrlHint = (ctx?.customUrl || '').trim();

    let channelName = (ctx?.channelName || '').trim();
    const channelId = (channelIdHint || '').trim();

    // Some Kids surfaces can yield an ID-like token in our fallback parsing; avoid persisting that as the channel name.
    if (/^[a-zA-Z0-9_-]{11}$/.test(channelName) || /^UC[\w-]{22}$/i.test(channelName)) {
        channelName = '';
    }

    if (!videoId && !channelId && !channelName) return;

    // Deduplication logic: prevents infinite loop from toast detection
    // Build a unique key based on what we know
    let dedupKey = '';
    if (videoId) {
        dedupKey = `v:${videoId}`;
    } else if (channelId && channelId.startsWith('UC')) {
        dedupKey = `c:${channelId.toLowerCase()}`;
    } else if (channelName) {
        dedupKey = `n:${channelName.toLowerCase()}`;
    }

    if (!dedupKey) return;

    if (handledKidsBlockActions.has(dedupKey)) {
        blockChannelDebugLog(`FilterTube: Kids block for "${dedupKey}" already handled (${options.source || 'event'})`);
        return;
    }

    // Mark as handled for 10 seconds to cover late toasts
    handledKidsBlockActions.add(dedupKey);
    lastKidsBlockActionTs = now;
    setTimeout(() => handledKidsBlockActions.delete(dedupKey), 10000);

    blockChannelDebugLog(`FilterTube: Handling Kids native ${blockType} block for:`, dedupKey);

    const safeHandle = (channelHandleHint && channelHandleHint.startsWith('@')) ? channelHandleHint : '';
    const safeCustomUrl = (customUrlHint && (customUrlHint.startsWith('c/') || customUrlHint.startsWith('user/'))) ? customUrlHint : '';

    // Important: only set originalInput when it is a canonical identifier.
    // Otherwise allow background to use watch:<videoId> resolution.
    const originalInput = (channelId && channelId.startsWith('UC'))
        ? channelId
        : (safeHandle || safeCustomUrl || '');

    const extApi = globalThis.FT_EXT ?? globalThis.browser ?? globalThis.chrome;
    if (typeof extApi?.runtime?.sendMessage === 'function') {
        Promise.resolve(extApi.runtime.sendMessage({
            action: 'FilterTube_KidsBlockChannel',
            videoId: videoId || null,
            channel: {
                name: channelName || null,
                id: channelId || '',
                handle: safeHandle || null,
                handleDisplay: safeHandle || null,
                canonicalHandle: safeHandle || null,
                customUrl: safeCustomUrl || null,
                // Prefer stable identifiers (UC id / channel name). If unavailable, let background fall back to watch:<videoId>.
                originalInput: originalInput || null,
                source: blockType === 'channel' ? 'kidsNativeChannel' : 'kidsNativeVideo',
                addedAt: Date.now()
            }
        })).then((response) => {
            if (!response?.success) {
                console.warn('FilterTube: Kids block message rejected:', response);
            }
        }).catch((error) => {
            console.warn('FilterTube: Kids block message failed:', error?.message || error);
        });
    }
}

/**
 * Try to inject into currently visible dropdown
 */
function tryInjectIntoVisibleDropdown() {
    const visibleDropdowns = document.querySelectorAll(FT_DROPDOWN_SELECTORS);

    for (const dropdown of visibleDropdowns) {
        const hiddenAttr = dropdown.getAttribute('aria-hidden') === 'true' || dropdown.hasAttribute('hidden');
        let styleVisible = true;
        try {
            const style = window.getComputedStyle(dropdown);
            styleVisible = style.display !== 'none' && style.visibility !== 'hidden';
        } catch (e) {
            styleVisible = dropdown.style.display !== 'none';
        }
        const isVisible = !hiddenAttr && styleVisible;

        if (isVisible) {
            blockChannelDebugLog('FilterTube: Found visible dropdown');
            try {
                handleDropdownAppeared(dropdown).catch(err => {
                    console.error('FilterTube: Error in handleDropdownAppeared:', err);
                });
            } catch (e) {
            }
            break; // Only inject into first visible one
        }
    }
}

/**
 * Handle when a dropdown appears (either added or made visible)
 */
async function handleDropdownAppeared(dropdown) {
    // Synchronous lock to prevent race conditions from multiple mutation events
    if (processingDropdowns.has(dropdown)) {
        blockChannelDebugLog('FilterTube: Dropdown already being processed (sync lock), skipping');
        return;
    }
    processingDropdowns.add(dropdown);

    try {
        await handleDropdownAppearedInternal(dropdown);
    } finally {
        // Release lock after processing completes
        processingDropdowns.delete(dropdown);
    }
}

/**
 * Internal handler for dropdown appearance (called after sync lock acquired)
 */
async function handleDropdownAppearedInternal(dropdown) {
    if (!lastClickedMenuButton) {
        blockChannelDebugLog('FilterTube: No button reference, skipping injection');
        return;
    }

    if (isWhitelistModeActive()) {
        cleanupInjectedMenuItems(dropdown);
        return;
    }

    blockChannelDebugLog('FilterTube: Dropdown appeared, finding video card...');

    // Prefer comment context first (thread + modern comment view/renderer nodes).
    // This prevents fallback to watch/playlist wrappers when blocking from comment menus.
    const commentContextCard = lastClickedMenuButton.closest(
        'ytd-comment-thread-renderer, ' +
        'ytm-comment-thread-renderer, ' +
        'ytd-comment-view-model, ' +
        'ytm-comment-view-model, ' +
        'ytd-comment-renderer, ' +
        'ytm-comment-renderer'
    );
    const clickInComments = Boolean(lastClickedMenuButton.closest(
        '#comments, ytd-comments, ytd-item-section-renderer[section-identifier="comment-item-section"]'
    ));

    // Find the associated video/short card from the button (comprehensive selectors)
    let videoCard = commentContextCard || lastClickedMenuButton.closest(
        'ytd-rich-item-renderer, ' +
        'ytd-video-renderer, ' +
        'ytd-grid-video-renderer, ' +
        'ytd-compact-video-renderer, ' +
        'ytd-reel-item-renderer, ' +
        'ytd-reel-video-renderer, ' +
        'reel-item-endpoint, ' +
        'ytd-compact-promoted-video-renderer, ' +
        'ytm-media-item, ' +
        'ytm-compact-video-renderer, ' +
        'ytm-video-card-renderer, ' +
        'ytm-video-with-context-renderer, ' +
        'ytm-watch-card-hero-video-renderer, ' +
        'ytm-watch-card-rich-header-renderer, ' +
        'ytm-compact-playlist-renderer, ' +
        'ytm-playlist-video-renderer, ' +
        'ytm-playlist-panel-video-renderer, ' +
        'ytm-channel-renderer, ' +
        'ytm-compact-channel-renderer, ' +
        'ytm-universal-watch-card-renderer, ' +
        'ytm-reel-item-renderer, ' +
        'ytm-radio-renderer, ' +
        'ytm-compact-radio-renderer, ' +
        'ytm-lockup-view-model, ' +
        '.YtmCompactMediaItemHost, ' +
        '.YtmCompactVideoRendererHost, ' +
        '.YtmCompactRadioRendererHost, ' +
        '.YtmCompactChannelRendererHost, ' +
        '.ytmPlaylistPanelVideoRendererV2Host, ' +
        '.ytLockupViewModelWrapper, ' +
        '.ytLockupViewModelHost, ' +
        'ytd-post-renderer, ' +                          // YouTube Posts
        'ytm-post-renderer, ' +                          // Mobile posts
        'ytm-backstage-post-renderer, ' +                // Mobile community post
        'ytm-backstage-post-thread-renderer, ' +         // Mobile community post thread
        'ytd-playlist-panel-video-renderer, ' +         // Playlist videos
        'ytd-playlist-video-renderer, ' +               // Playlist videos (alternate)
        'ytm-shorts-lockup-view-model, ' +              // Shorts in mobile/search
        'ytm-shorts-lockup-view-model-v2, ' +           // Shorts variant
        'yt-lockup-view-model'                          // Modern video lockup (collabs)
    );
    if (!videoCard && !clickInComments) {
        videoCard = lastClickedMenuButton.closest(
            'ytd-watch-metadata, ' +                    // Watch page header
            'ytd-video-primary-info-renderer, ' +       // Watch page primary info
            'ytd-video-secondary-info-renderer, ' +     // Watch page secondary info
            'ytd-video-owner-renderer, ' +              // Watch page channel row
            'ytd-watch-flexy'                           // Watch page root
        );
    }

    if (!videoCard && !clickInComments) {
        try {
            const watchMeta = document.querySelector('ytd-watch-metadata');
            if (watchMeta) {
                videoCard = watchMeta;
            }
        } catch (e) {
        }
    }

    if (videoCard) {
        blockChannelDebugLog('FilterTube: Found video card:', videoCard.tagName);

        // Watch page: if we are using a watch header/owner renderer (which may not contain a watch link),
        // stamp the current videoId from URL so the menu enrichment path can use main-world lookups.
        // IMPORTANT: Do NOT stamp URL videoId onto normal feed cards (e.g., yt-lockup-view-model),
        // otherwise we can overwrite the card's real identity and block the wrong channel.
        try {
            const tag = (videoCard.tagName || '').toLowerCase();
            const isWatchHeaderCard = (
                tag === 'ytd-watch-metadata' ||
                tag === 'ytd-video-primary-info-renderer' ||
                tag === 'ytd-video-secondary-info-renderer' ||
                tag === 'ytd-video-owner-renderer' ||
                tag === 'ytd-watch-flexy'
            );

            if (isWatchHeaderCard && !videoCard.getAttribute('data-filtertube-video-id')) {
                const path = (document.location?.pathname || '');
                let v = '';

                if (path.startsWith('/watch')) {
                    const params = new URLSearchParams(document.location?.search || '');
                    v = params.get('v') || '';
                } else if (path.startsWith('/shorts/')) {
                    const parts = path.split('/').filter(Boolean);
                    v = parts.length >= 2 ? (parts[1] || '') : '';
                } else {
                    const params = new URLSearchParams(document.location?.search || '');
                    v = params.get('v') || '';
                }

                if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) {
                    videoCard.setAttribute('data-filtertube-video-id', v);
                }
            }
        } catch (e) {
        }

        // Get unique ID for this video card
        let videoCardId = videoCard.getAttribute('data-filtertube-unique-id');
        if (!videoCardId) {
            const stampedVideoId = videoCard.getAttribute('data-filtertube-video-id') || '';
            if (stampedVideoId && /^[a-zA-Z0-9_-]{11}$/.test(stampedVideoId)) {
                videoCardId = stampedVideoId;
            } else {
                // Try to extract video ID from links
                const videoLink = videoCard.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
                const videoIdMatch = videoLink?.href.match(/(?:watch\?v=|shorts\/)([a-zA-Z0-9_-]{11})/);

                if (videoIdMatch) {
                    videoCardId = videoIdMatch[1];
                } else {
                    // Fallback: generate random ID
                    videoCardId = `card-${Math.random().toString(36).substr(2, 9)}`;
                }
            }
            videoCard.setAttribute('data-filtertube-unique-id', videoCardId);
        }

        // CRITICAL: Check if this dropdown is already being processed for this video
        const dropdownState = injectedDropdowns.get(dropdown);

        if (dropdownState?.videoCardId === videoCardId) {
            if (dropdownState.isProcessing) {
                blockChannelDebugLog('FilterTube: Dropdown already processing for this video, skipping');
                return;
            }
            if (dropdownState.isComplete) {
                // Verify menu item still exists in DOM before skipping
                const existingMenuItem = dropdown.querySelector('.filtertube-block-channel-item');
                if (existingMenuItem) {
                    // Check if the menu item has stale state (e.g., "✓ Channel Blocked" or "✓ Blocked")
                    const titleSpan = existingMenuItem.querySelector('.filtertube-menu-title');
                    const isStaleState = titleSpan?.textContent?.includes('✓') || titleSpan?.textContent?.includes('Blocking');

                    if (isStaleState) {
                        blockChannelDebugLog('FilterTube: Menu item has stale state, re-injecting fresh');
                        injectedDropdowns.delete(dropdown);
                        // Continue to re-inject
                    } else {
                        blockChannelDebugLog('FilterTube: Dropdown already injected for this video, skipping');
                        return;
                    }
                } else {
                    blockChannelDebugLog('FilterTube: State says complete but menu item missing, re-injecting');
                    // Reset state and continue to re-inject
                    injectedDropdowns.delete(dropdown);
                }
            }
        }

        if (dropdownState && dropdownState.videoCardId !== videoCardId) {
            blockChannelDebugLog('FilterTube: Dropdown reused for different video - will clean and reinject');
            // Old items will be removed by injectFilterTubeMenuItem automatically
        }

        // Mark as being processed IMMEDIATELY (prevents duplicate calls)
        injectedDropdowns.set(dropdown, { videoCardId, isProcessing: true, isComplete: false });

        // Watch for card removal (video hidden) and close dropdown
        const observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                for (const node of mutation.removedNodes) {
                    if (node === videoCard || node.contains(videoCard)) {
                        blockChannelDebugLog('FilterTube: Video card removed, closing dropdown');
                        if (typeof forceCloseDropdown === 'function') {
                            forceCloseDropdown(dropdown);
                        } else {
                            try {
                                dropdown.dispatchEvent(new KeyboardEvent('keydown', {
                                    key: 'Escape',
                                    code: 'Escape',
                                    keyCode: 27,
                                    which: 27,
                                    bubbles: true,
                                    cancelable: true
                                }));
                            } catch (e) {
                            }
                        }
                        observer.disconnect();
                    }
                }
            }
        });

        if (videoCard.parentElement) {
            observer.observe(videoCard.parentElement, { childList: true });
        }

        // Watch for dropdown closing (to cancel pending fetches if user doesn't block)
        const dropdownObserver = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                if (mutation.attributeName === 'aria-hidden') {
                    const isHidden = dropdown.getAttribute('aria-hidden') === 'true';
                    if (isHidden) {
                        // Dropdown closed - mark any pending fetch as cancelled
                        const fetchData = pendingDropdownFetches.get(dropdown);
                        if (fetchData) {
                            fetchData.cancelled = true;
                            blockChannelDebugLog('FilterTube: Dropdown closed, marked fetch as cancelled');
                        }
                        dropdownObserver.disconnect();
                    }
                }
            }
        });
        dropdownObserver.observe(dropdown, { attributes: true, attributeFilter: ['aria-hidden'] });

        // Determine if this is a shorts card
        const isShorts = videoCard.tagName.toLowerCase().includes('shorts') ||
            videoCard.tagName.toLowerCase().includes('reel');

        try {
            // For shorts, we might need to wait for async channel fetch
            // Do the injection WITHOUT setTimeout to avoid race conditions
            await injectFilterTubeMenuItem(dropdown, videoCard);

            // Mark as complete
            injectedDropdowns.set(dropdown, { videoCardId, isProcessing: false, isComplete: true });
        } catch (error) {
            console.error('FilterTube: Error injecting menu item:', error);
            // Reset state on error so it can be retried
            injectedDropdowns.set(dropdown, { videoCardId, isProcessing: false, isComplete: false });
        }
    } else {
        blockChannelDebugLog('FilterTube: Could not find video card from button');

        // CRITICAL: Clean up any stale FilterTube items from dropdown
        // (prevents old "✓ Channel Blocked" showing when we can't identify the video)
        const oldItems = dropdown.querySelectorAll('.filtertube-block-channel-item');
        if (oldItems.length > 0) {
            blockChannelDebugLog('FilterTube: Removing stale FilterTube items from dropdown');
            oldItems.forEach(item => item.remove());
        }
    }
}

// Initialize menu observer after a delay
setTimeout(() => {
    setupMenuObserver();
    setupQuickBlockObserver();
}, 1000);
