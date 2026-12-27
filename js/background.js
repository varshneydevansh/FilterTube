// background.js

/**
 * Background / service worker entrypoint.
 *
 * Responsibilities in this file now include:
 * - Hydrating release notes payloads from data/release_notes.json
 * - Tracking whether the current version’s release notes have been seen
 * - Opening the dashboard tab in response to CTA clicks from the content banner
 * - (Plus the long-standing storage + messaging plumbing below)
 */
installFilterTubeBackgroundConsoleGate();

// Load shared identity helpers in MV3 service worker environments (Chrome/Opera).
// Firefox MV3 can also load `js/shared/identity.js` via manifest ordering.
try {
    if (typeof importScripts === 'function' && !globalThis.FilterTubeIdentity) {
        importScripts('shared/identity.js');
    }
} catch (e) {
    console.warn('FilterTube Background: Failed to load shared identity helpers', e);
}

try {
    if (typeof importScripts === 'function' && !globalThis.FilterTubeSecurity) {
        importScripts('security_manager.js');
    }
} catch (e) {
    console.warn('FilterTube Background: Failed to load security helpers', e);
}

try {
    if (typeof importScripts === 'function' && !globalThis.FilterTubeBackupIntegrity) {
        importScripts('shared/backup_integrity.js');
    }
} catch (e) {
    console.warn('FilterTube Background: Failed to load backup integrity helpers', e);
}

try {
    if (typeof importScripts === 'function' && !globalThis.FilterTubeImportedChannelEnrichment) {
        importScripts('imported_channel_enrichment.js');
    }
} catch (e) {
    console.warn('FilterTube Background: Failed to load imported enrichment scheduler', e);
}

const IMPORTED_CHANNEL_ENRICHMENT_ACTIONS = new Set([
    'FilterTube_StartImportedChannelEnrichment',
    'FilterTube_ResumeImportedChannelEnrichment',
    'FilterTube_GetImportedChannelEnrichmentStatus',
    'FilterTube_PauseImportedChannelEnrichment'
]);

function safeArray(value) {
    return Array.isArray(value) ? value : [];
}

function safeObject(value) {
    return value && typeof value === 'object' ? value : {};
}

function normalizeString(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizeNonNegativeInteger(value) {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(num)) return null;
    return num >= 0 ? num : null;
}

function isValidManagedTimeLimitTimezone(timezone) {
    const value = normalizeString(timezone);
    if (!value) return false;
    try {
        if (typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function') {
            return value === 'UTC' || value === 'Etc/UTC';
        }
        new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
        return true;
    } catch (e) {
        return false;
    }
}

function normalizeManagedTimeLimitPolicy(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = safeObject(value);
    if (normalizeString(raw.schema) !== 'filtertube_managed_time_limit') return null;
    if (raw.version !== 1) return null;
    if (typeof raw.enabled !== 'boolean') return null;

    const timezone = normalizeString(raw.timezone);
    const dailyBudgetSeconds = normalizeNonNegativeInteger(raw.dailyBudgetSeconds);
    const policyRevision = normalizeNonNegativeInteger(raw.policyRevision);
    const policyHash = normalizeString(raw.policyHash);
    const issuedAt = normalizeNonNegativeInteger(raw.issuedAt);
    if (!isValidManagedTimeLimitTimezone(timezone) || dailyBudgetSeconds == null || !policyRevision || !policyHash || issuedAt == null) return null;

    const parentGrantRaw = safeObject(raw.parentGrant);
    const out = {
        schema: 'filtertube_managed_time_limit',
        version: 1,
        enabled: raw.enabled,
        timezone,
        dailyBudgetSeconds,
        countingMode: normalizeString(raw.countingMode) || 'active_youtube_tab',
        activeDeviceBudgetPolicy: normalizeString(raw.activeDeviceBudgetPolicy) || 'single_active_tab_no_double_count',
        resetPolicy: normalizeString(raw.resetPolicy) || 'policy_timezone_midnight',
        graceSeconds: normalizeNonNegativeInteger(raw.graceSeconds) || 0,
        parentGrant: {
            enabled: parentGrantRaw.enabled === true,
            extraSeconds: normalizeNonNegativeInteger(parentGrantRaw.extraSeconds) || 0,
            expiresAt: parentGrantRaw.expiresAt == null ? null : normalizeNonNegativeInteger(parentGrantRaw.expiresAt),
            reason: normalizeString(parentGrantRaw.reason)
        },
        policyRevision,
        policyHash,
        issuedAt,
        validFrom: raw.validFrom == null ? issuedAt : normalizeNonNegativeInteger(raw.validFrom),
        validUntil: raw.validUntil == null ? null : normalizeNonNegativeInteger(raw.validUntil)
    };

    if (
        out.countingMode !== 'active_youtube_tab' ||
        out.activeDeviceBudgetPolicy !== 'single_active_tab_no_double_count' ||
        out.resetPolicy !== 'policy_timezone_midnight'
    ) {
        return null;
    }
    if (out.parentGrant.enabled && out.parentGrant.expiresAt == null) return null;
    if (out.validFrom == null || (raw.validUntil != null && out.validUntil == null)) return null;

    const surfaceBudgets = safeObject(raw.surfaceBudgets);
    const hasSurfaceBudget =
        Object.prototype.hasOwnProperty.call(surfaceBudgets, 'main') ||
        Object.prototype.hasOwnProperty.call(surfaceBudgets, 'kids');
    if (hasSurfaceBudget) {
        const main = normalizeNonNegativeInteger(surfaceBudgets.main);
        const kids = normalizeNonNegativeInteger(surfaceBudgets.kids);
        if (main == null || kids == null) return null;
        out.surfaceBudgets = { main, kids };
    }

    return out;
}

function sendMessageToTabQuietly(tabId, payload) {
    try {
        if (!tabId || !browserAPI?.tabs?.sendMessage) return;
        browserAPI.tabs.sendMessage(tabId, payload, () => {
            const err = browserAPI.runtime?.lastError;
            if (err && !/Receiving end does not exist/i.test(err.message || '')) {
                console.warn('FilterTube Background: sendMessage error', err.message || err);
            }
        });
    } catch (e) {
    }
}

function nowTs() {
    return Date.now();
}

function isValidProfilesV4(value) {
    return !!(
        value
        && typeof value === 'object'
        && !Array.isArray(value)
        && typeof value.activeProfileId === 'string'
        && value.activeProfileId.trim()
        && value.profiles
        && typeof value.profiles === 'object'
        && !Array.isArray(value.profiles)
    );
}

function buildAutoBackupPayload({ settings, profilesV3, theme }) {
    const s = safeObject(settings);
    const p = safeObject(profilesV3);
    const mainProfile = safeObject(p.main);
    const kidsProfile = safeObject(p.kids);

    const profilesV4 = s?.ftProfilesV4;
    const hasProfilesV4 = isValidProfilesV4(profilesV4);
    const activeProfileId = hasProfilesV4 && typeof profilesV4.activeProfileId === 'string'
        ? profilesV4.activeProfileId
        : 'default';
    const activeProfile = hasProfilesV4
        ? safeObject(safeObject(profilesV4.profiles)[activeProfileId])
        : {};
    const activeProfileName = normalizeString(activeProfile?.name) || (activeProfileId === 'default' ? 'Default' : activeProfileId);

    const exportType = (activeProfileId === 'default') ? 'full' : 'profile';
    const effectiveProfilesV4 = hasProfilesV4
        ? (exportType === 'full'
            ? profilesV4
            : {
                schemaVersion: 4,
                activeProfileId,
                profiles: {
                    [activeProfileId]: activeProfile
                }
            })
        : null;

    const activeMainV4 = safeObject(activeProfile?.main);
    const activeKidsV4 = safeObject(activeProfile?.kids);
    const activeSettingsV4 = safeObject(activeProfile?.settings);
    const applyKidsRulesOnMain = hasProfilesV4
        ? !!activeSettingsV4.syncKidsToMain
        : !!mainProfile.applyKidsRulesOnMain;

    const mainMode = hasProfilesV4
        ? (activeMainV4.mode === 'whitelist' ? 'whitelist' : 'blocklist')
        : (typeof mainProfile.mode === 'string' ? mainProfile.mode : 'blocklist');
    const kidsMode = hasProfilesV4
        ? (activeKidsV4.mode === 'whitelist' ? 'whitelist' : 'blocklist')
        : (typeof kidsProfile.mode === 'string' ? kidsProfile.mode : 'blocklist');

    const mainWhitelistChannels = hasProfilesV4
        ? safeArray(activeMainV4.whitelistChannels)
        : safeArray(mainProfile.whitelistedChannels);
    const mainWhitelistKeywords = hasProfilesV4
        ? safeArray(activeMainV4.whitelistKeywords)
        : safeArray(mainProfile.whitelistedKeywords);

    const kidsWhitelistChannels = hasProfilesV4
        ? safeArray(activeKidsV4.whitelistChannels)
        : safeArray(kidsProfile.whitelistedChannels);
    const kidsWhitelistKeywords = hasProfilesV4
        ? safeArray(activeKidsV4.whitelistKeywords)
        : safeArray(kidsProfile.whitelistedKeywords);

    return {
        meta: {
            version: 3,
            timestamp: nowTs(),
            application: 'FilterTube',
            exportType,
            profileId: activeProfileId,
            profileName: activeProfileName
        },
        ...(effectiveProfilesV4 ? { profilesV4: effectiveProfilesV4 } : {}),
        settings: {
            // The stored choice, "system" (Follow system) included.
            theme: (theme === 'dark' || theme === 'light' || theme === 'system') ? theme : 'system',
            sync: {
                enabled: false,
                deviceName: null
            },
            main: {
                mode: mainMode,
                hideShorts: !!s.hideShorts,
                hideComments: !!s.hideComments,
                hideHomeFeed: !!s.hideHomeFeed,
                hideSponsoredCards: !!s.hideSponsoredCards,
                contentOnlyPlayback: s.contentOnlyPlayback !== false,
                hidePlayables: !!s.hidePlayables,
                hideWatchPlaylistPanel: !!s.hideWatchPlaylistPanel,
                hidePlaylistCards: !!s.hidePlaylistCards,
                hideMembersOnly: !!s.hideMembersOnly,
                hideAiLabelled: !!s.hideAiLabelled,
                hideMixPlaylists: !!s.hideMixPlaylists,
                hideVideoSidebar: !!s.hideVideoSidebar,
                hideRecommended: !!s.hideRecommended,
                hideLiveChat: !!s.hideLiveChat,
                hideVideoInfo: !!s.hideVideoInfo,
                hideVideoButtonsBar: !!s.hideVideoButtonsBar,
                hideAskButton: !!s.hideAskButton,
                hideVideoChannelRow: !!s.hideVideoChannelRow,
                hideVideoDescription: !!s.hideVideoDescription,
                hideMerchTicketsOffers: !!s.hideMerchTicketsOffers,
                hideEndscreenVideowall: !!s.hideEndscreenVideowall,
                hideEndscreenCards: !!s.hideEndscreenCards,
                disableAutoplay: !!s.disableAutoplay,
                skipBlockedAutoplay: s.skipBlockedAutoplay !== false,
                quietBlocking: !!s.quietBlocking,
                alwaysUseOriginalAudio: !!s.alwaysUseOriginalAudio,
                disableAnnotations: !!s.disableAnnotations,
                hideTopHeader: !!s.hideTopHeader,
                hideNotificationBell: !!s.hideNotificationBell,
                hideExploreTrending: !!s.hideExploreTrending,
                hideMoreFromYouTube: !!s.hideMoreFromYouTube,
                hideSubscriptions: !!s.hideSubscriptions,
                hideSearchShelves: !!s.hideSearchShelves,
                applyKidsRulesOnMain
            },
            kids: {
                mode: kidsMode,
                strictMode: hasProfilesV4 ? (activeKidsV4.strictMode !== false) : (kidsProfile.strictMode !== false),
                enableSearch: true
            }
        },
        profiles: {
            main: {
                channels: safeArray(s.channels),
                keywords: safeArray(s.keywords),
                videoIds: safeArray(mainProfile.videoIds),
                whitelistChannels: mainWhitelistChannels,
                whitelistKeywords: mainWhitelistKeywords,
                whitelistedChannels: mainWhitelistChannels,
                whitelistedKeywords: mainWhitelistKeywords,
                subscriptions: safeArray(mainProfile.subscriptions)
            },
            kids: {
                blockedChannels: hasProfilesV4 ? safeArray(activeKidsV4.blockedChannels) : safeArray(kidsProfile.blockedChannels),
                blockedKeywords: hasProfilesV4 ? safeArray(activeKidsV4.blockedKeywords) : safeArray(kidsProfile.blockedKeywords),
                whitelistChannels: kidsWhitelistChannels,
                whitelistKeywords: kidsWhitelistKeywords,
                whitelistedChannels: kidsWhitelistChannels,
                whitelistedKeywords: kidsWhitelistKeywords,
                videoIds: safeArray(kidsProfile.videoIds),
                subscriptions: safeArray(kidsProfile.subscriptions)
            }
        },
        intelligence: {
            thumbnail: {
                blurNsfw: false,
                blurClickbait: false
            },
            semantic: {
                enabled: false,
                rules: []
            }
        },
        maps: {
            channelMap: safeObject(s.channelMap)
        }
    };
}

function readAutoBackupState() {
    return new Promise(resolve => {
        browserAPI.storage.local.get([
            'ftAutoBackupEnabled',
            'enabled',
            'uiKeywords',
            'filterChannels',
            'hideAllShorts',
            'hideAllComments',
            'filterComments',
            'hideHomeFeed',
            'hideSponsoredCards',
            'contentOnlyPlayback',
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
            'disableAutoplay',
            'skipBlockedAutoplay',
            'quietBlocking',
            'alwaysUseOriginalAudio',
            'disableAnnotations',
            'hideTopHeader',
            'hideNotificationBell',
            'hideExploreTrending',
            'hideMoreFromYouTube',
            'hideSubscriptions',
            'hideSearchShelves',
            'channelMap',
            'ftProfilesV4',
            'ftProfilesV3',
            'ftThemePreference'
        ], items => {
            const storedTheme = items?.ftThemePreference;
            const theme = (storedTheme === 'dark' || storedTheme === 'light' || storedTheme === 'system') ? storedTheme : 'system';

            const storedProfilesV4 = items?.ftProfilesV4;
            const hasProfilesV4 = isValidProfilesV4(storedProfilesV4);
            const activeProfileId = hasProfilesV4 && typeof storedProfilesV4.activeProfileId === 'string'
                ? storedProfilesV4.activeProfileId
                : DEFAULT_PROFILE_ID;
            const activeProfile = hasProfilesV4
                ? safeObject(safeObject(storedProfilesV4.profiles)?.[activeProfileId])
                : {};
            const activeMain = safeObject(activeProfile.main);
            const activeSettings = safeObject(activeProfile.settings);

            const boolFromV4 = (key, legacyValue) => {
                try {
                    if (Object.prototype.hasOwnProperty.call(activeSettings, key)) {
                        return !!activeSettings[key];
                    }
                } catch (e) {
                }
                return !!legacyValue;
            };

            const enabledFromV4 = (() => {
                try {
                    if (Object.prototype.hasOwnProperty.call(activeSettings, 'enabled')) {
                        return activeSettings.enabled !== false;
                    }
                } catch (e) {
                }
                return items?.enabled !== false;
            })();

            const hideCommentsFromV4 = hasProfilesV4
                ? activeSettings.hideComments === true
                : items?.hideAllComments === true;
            const channelsFromV4 = (hasProfilesV4 && Array.isArray(activeMain.channels))
                ? activeMain.channels
                : safeArray(items?.filterChannels);
            const keywordsFromV4 = (hasProfilesV4 && Array.isArray(activeMain.keywords))
                ? activeMain.keywords
                : safeArray(items?.uiKeywords);

            const settings = {
                enabled: enabledFromV4,
                channels: channelsFromV4,
                keywords: keywordsFromV4,
                autoBackupEnabled: (() => {
                    try {
                        if (Object.prototype.hasOwnProperty.call(activeSettings, 'autoBackupEnabled')) {
                            return activeSettings.autoBackupEnabled === true;
                        }
                    } catch (e) {
                    }
                    return items?.ftAutoBackupEnabled === true;
                })(),
                autoBackupMode: (() => {
                    try {
                        const raw = typeof activeSettings.autoBackupMode === 'string' ? activeSettings.autoBackupMode.trim().toLowerCase() : '';
                        if (raw === 'history' || raw === 'latest') return raw;
                    } catch (e) {
                    }
                    return 'latest';
                })(),
                autoBackupFormat: (() => {
                    try {
                        const raw = typeof activeSettings.autoBackupFormat === 'string' ? activeSettings.autoBackupFormat.trim().toLowerCase() : '';
                        if (raw === 'plain' || raw === 'encrypted' || raw === 'auto') return raw;
                    } catch (e) {
                    }
                    return 'auto';
                })(),
                hideShorts: boolFromV4('hideShorts', !!items?.hideAllShorts),
                hideComments: hideCommentsFromV4,
                hideHomeFeed: boolFromV4('hideHomeFeed', !!items?.hideHomeFeed),
                hideSponsoredCards: boolFromV4('hideSponsoredCards', items?.hideSponsoredCards !== false),
                contentOnlyPlayback: hasProfilesV4 ? activeSettings.contentOnlyPlayback !== false : items?.contentOnlyPlayback !== false,
                hidePlayables: boolFromV4('hidePlayables', !!items?.hidePlayables),
                hideWatchPlaylistPanel: boolFromV4('hideWatchPlaylistPanel', !!items?.hideWatchPlaylistPanel),
                hidePlaylistCards: boolFromV4('hidePlaylistCards', !!items?.hidePlaylistCards),
                hideMembersOnly: boolFromV4('hideMembersOnly', !!items?.hideMembersOnly),
                hideAiLabelled: boolFromV4('hideAiLabelled', !!items?.hideAiLabelled),
                hideMixPlaylists: boolFromV4('hideMixPlaylists', !!items?.hideMixPlaylists),
                hideVideoSidebar: boolFromV4('hideVideoSidebar', !!items?.hideVideoSidebar),
                hideRecommended: boolFromV4('hideRecommended', !!items?.hideRecommended),
                hideLiveChat: boolFromV4('hideLiveChat', !!items?.hideLiveChat),
                hideVideoInfo: boolFromV4('hideVideoInfo', !!items?.hideVideoInfo),
                hideVideoButtonsBar: boolFromV4('hideVideoButtonsBar', !!items?.hideVideoButtonsBar),
                hideAskButton: boolFromV4('hideAskButton', !!items?.hideAskButton),
                hideVideoChannelRow: boolFromV4('hideVideoChannelRow', !!items?.hideVideoChannelRow),
                hideVideoDescription: boolFromV4('hideVideoDescription', !!items?.hideVideoDescription),
                hideMerchTicketsOffers: boolFromV4('hideMerchTicketsOffers', !!items?.hideMerchTicketsOffers),
                hideEndscreenVideowall: boolFromV4('hideEndscreenVideowall', !!items?.hideEndscreenVideowall),
                hideEndscreenCards: boolFromV4('hideEndscreenCards', !!items?.hideEndscreenCards),
                disableAutoplay: boolFromV4('disableAutoplay', !!items?.disableAutoplay),
                // Unset reads as on (the default), never as off.
                skipBlockedAutoplay: boolFromV4('skipBlockedAutoplay', items?.skipBlockedAutoplay !== false),
                quietBlocking: boolFromV4('quietBlocking', !!items?.quietBlocking),
                alwaysUseOriginalAudio: boolFromV4('alwaysUseOriginalAudio', !!items?.alwaysUseOriginalAudio),
                disableAnnotations: boolFromV4('disableAnnotations', !!items?.disableAnnotations),
                hideTopHeader: boolFromV4('hideTopHeader', !!items?.hideTopHeader),
                hideNotificationBell: boolFromV4('hideNotificationBell', !!items?.hideNotificationBell),
                hideExploreTrending: boolFromV4('hideExploreTrending', !!items?.hideExploreTrending),
                hideMoreFromYouTube: boolFromV4('hideMoreFromYouTube', !!items?.hideMoreFromYouTube),
                hideSubscriptions: boolFromV4('hideSubscriptions', !!items?.hideSubscriptions),
                hideSearchShelves: boolFromV4('hideSearchShelves', !!items?.hideSearchShelves),
                channelMap: safeObject(items?.channelMap),
                ftProfilesV4: items?.ftProfilesV4 || null,
                theme
            };
            const profilesV3 = safeObject(items?.ftProfilesV3);
            resolve({ settings, profilesV3, theme });
        });
    });
}

function isTrustedUiSender(sender) {
    try {
        if (!sender) return false;
        const url = typeof sender.url === 'string' ? sender.url : '';
        if (!url) return false;
        const base = typeof browserAPI?.runtime?.getURL === 'function' ? browserAPI.runtime.getURL('') : '';
        return !!(base && url.startsWith(base));
    } catch (e) {
        return false;
    }
}

function isYouTubeContentSender(sender) {
    try {
        const rawUrl = typeof sender?.url === 'string' ? sender.url : '';
        const parsed = new URL(rawUrl);
        const host = String(parsed.hostname || '').toLowerCase();
        const trustedHost = host === 'youtube.com'
            || host.endsWith('.youtube.com')
            || host === 'youtube-nocookie.com'
            || host.endsWith('.youtube-nocookie.com')
            || host === 'youtubekids.com'
            || host.endsWith('.youtubekids.com');
        return trustedHost && Number.isInteger(Number(sender?.tab?.id));
    } catch (e) {
        return false;
    }
}

function buildSubscriptionsImportLogSample(entries = [], limit = 8) {
    return (Array.isArray(entries) ? entries : [])
        .slice(0, Math.max(0, limit))
        .map((entry) => ({
            name: entry?.name || '',
            id: entry?.id || '',
            handle: entry?.handle || entry?.canonicalHandle || entry?.handleDisplay || '',
            customUrl: entry?.customUrl || ''
        }));
}

function getSubscriptionsImportTrackedMatches(entries = []) {
    const trackedGroups = [
        { key: 'demi', terms: ['demi lovato', '@demilovato', 'uczkurf9tdolfoeuw_4rd7xq'] },
        { key: 'pitbull', terms: ['pitbull', '@pitbull'] },
        { key: 'nyusha', terms: ['nyusha', '@nyushamusic', 'ucm9vwkafz0axpuehphmae7w'] }
    ];

    const normalizedEntries = Array.isArray(entries) ? entries : [];
    const matches = {};

    trackedGroups.forEach((group) => {
        matches[group.key] = normalizedEntries
            .filter((entry) => {
                const haystack = [
                    entry?.name,
                    entry?.handle,
                    entry?.canonicalHandle,
                    entry?.handleDisplay,
                    entry?.customUrl,
                    entry?.id,
                    entry?.originalInput
                ]
                    .filter(Boolean)
                    .join(' | ')
                    .toLowerCase();
                return group.terms.some((term) => haystack.includes(term));
            })
            .slice(0, 5)
            .map((entry) => ({
                name: entry?.name || '',
                id: entry?.id || '',
                handle: entry?.handle || entry?.canonicalHandle || entry?.handleDisplay || '',
                customUrl: entry?.customUrl || ''
            }));
    });

    return matches;
}

function isHandleLike(value) {
    return typeof value === 'string' && value.trim().startsWith('@');
}

function normalizeHandleForStorage(value) {
    const normalized = typeof FilterTubeIdentity?.normalizeHandleValue === 'function'
        ? FilterTubeIdentity.normalizeHandleValue(value)
        : normalizeString(value);
    return isHandleLike(normalized) ? normalized : '';
}

function isProbablyNotChannelName(value) {
    if (!value || typeof value !== 'string') return true;
    const trimmed = value.trim();
    if (!trimmed) return true;
    if (isHandleLike(trimmed)) return true;
    if (/^UC[\w-]{22}$/i.test(trimmed)) return true;
    if (trimmed.includes('•')) return true;
    if (/\bviews?\b/i.test(trimmed)) return true;
    if (/\bago\b/i.test(trimmed)) return true;
    if (/\bwatching\b/i.test(trimmed)) return true;
    const lower = trimmed.toLowerCase();
    if (lower === 'channel') return true;
    if (lower.startsWith('mix')) return true;
    if (lower.startsWith('my mix')) return true;
    return false;
}

function sanitizeImportedWhitelistChannelName(value) {
    if (!value || typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (isProbablyNotChannelName(trimmed)) return '';
    return trimmed;
}

function normalizeImportedWhitelistChannelEntry(entry, source = 'subscriptions_import') {
    if (typeof entry === 'string') {
        entry = { originalInput: entry };
    }
    if (!entry || typeof entry !== 'object') return null;

    let id = normalizeString(entry.id);
    let handle = normalizeHandleForStorage(entry.handle || entry.canonicalHandle || entry.handleDisplay || '');
    let customUrl = normalizeString(entry.customUrl);
    const originalInput = normalizeString(entry.originalInput) || id || handle || customUrl || normalizeString(entry.name);

    if (typeof FilterTubeIdentity?.canonicalizeChannelInput === 'function') {
        const canonical = FilterTubeIdentity.canonicalizeChannelInput(originalInput);
        if (!id && canonical?.type === 'ucid') {
            id = normalizeString(canonical.value);
        }
        if (!handle && canonical?.type === 'handle') {
            handle = normalizeHandleForStorage(canonical.value);
        }
    }

    if (!id && typeof FilterTubeIdentity?.extractChannelIdFromPath === 'function') {
        id = normalizeString(FilterTubeIdentity.extractChannelIdFromPath(originalInput));
    }
    if (!customUrl && typeof FilterTubeIdentity?.extractCustomUrlFromPath === 'function') {
        customUrl = normalizeString(FilterTubeIdentity.extractCustomUrlFromPath(originalInput));
    }

    if (!id && !handle && !customUrl) {
        return null;
    }

    const name = sanitizeImportedWhitelistChannelName(entry.name)
        || handle
        || id
        || customUrl
        || '';
    const handleDisplay = normalizeHandleForStorage(entry.handleDisplay) || handle;
    const canonicalHandle = normalizeHandleForStorage(entry.canonicalHandle) || handle;
    const addedAt = Number.isFinite(entry.addedAt) ? entry.addedAt : nowTs();
    const logo = normalizeString(entry.logo) || null;

    return {
        id: id || '',
        handle: handle ? handle.toLowerCase() : null,
        handleDisplay: handleDisplay || null,
        canonicalHandle: canonicalHandle || null,
        customUrl: customUrl || null,
        name,
        logo,
        filterAll: entry.filterAll === true,
        filterAllComments: typeof entry.filterAllComments === 'boolean' ? entry.filterAllComments : true,
        source: normalizeString(entry.source) || source,
        originalInput: originalInput || id || handle || customUrl || name || null,
        addedAt
    };
}

function importedWhitelistEntriesMatch(existing, incoming) {
    if (!existing || !incoming) return false;

    const existingId = normalizeString(existing.id).toLowerCase();
    const incomingId = normalizeString(incoming.id).toLowerCase();
    if (existingId && incomingId && existingId === incomingId) {
        return true;
    }

    const existingHandle = normalizeHandleForStorage(existing.handle || existing.canonicalHandle || existing.handleDisplay || '').toLowerCase();
    const incomingHandle = normalizeHandleForStorage(incoming.handle || incoming.canonicalHandle || incoming.handleDisplay || '').toLowerCase();
    if (existingHandle && incomingHandle && existingHandle === incomingHandle) {
        if (existingId && incomingId && existingId !== incomingId) {
            return false;
        }
        return true;
    }

    const existingCustom = normalizeString(existing.customUrl).toLowerCase();
    const incomingCustom = normalizeString(incoming.customUrl).toLowerCase();
    if (existingCustom && incomingCustom && existingCustom === incomingCustom) {
        if (existingId && incomingId && existingId !== incomingId) {
            return false;
        }
        return true;
    }

    return false;
}

function mergeImportedWhitelistChannelEntry(existing, incoming) {
    if (!existing) return incoming;
    if (!incoming) return existing;

    const existingName = sanitizeImportedWhitelistChannelName(existing.name);
    const incomingName = sanitizeImportedWhitelistChannelName(incoming.name);
    const existingNameWeak = !existingName
        || existingName === existing.id
        || existingName === existing.handle
        || existingName === existing.customUrl;

    return {
        ...existing,
        id: normalizeString(existing.id) || normalizeString(incoming.id) || '',
        handle: normalizeHandleForStorage(existing.handle || existing.canonicalHandle || existing.handleDisplay || '').toLowerCase()
            || (normalizeHandleForStorage(incoming.handle || incoming.canonicalHandle || incoming.handleDisplay || '').toLowerCase() || null),
        handleDisplay: normalizeHandleForStorage(existing.handleDisplay) || normalizeHandleForStorage(existing.handle) || normalizeHandleForStorage(incoming.handleDisplay) || normalizeHandleForStorage(incoming.handle) || null,
        canonicalHandle: normalizeHandleForStorage(existing.canonicalHandle) || normalizeHandleForStorage(existing.handle) || normalizeHandleForStorage(incoming.canonicalHandle) || normalizeHandleForStorage(incoming.handle) || null,
        customUrl: normalizeString(existing.customUrl) || normalizeString(incoming.customUrl) || null,
        name: (existingNameWeak && incomingName) ? incomingName : (existingName || incomingName || normalizeString(existing.name) || normalizeString(incoming.name) || ''),
        logo: normalizeString(existing.logo) || normalizeString(incoming.logo) || null,
        filterAll: existing.filterAll === true || incoming.filterAll === true,
        filterAllComments: typeof existing.filterAllComments === 'boolean'
            ? existing.filterAllComments
            : (typeof incoming.filterAllComments === 'boolean' ? incoming.filterAllComments : true),
        source: normalizeString(existing.source) || normalizeString(incoming.source) || 'subscriptions_import',
        originalInput: normalizeString(existing.originalInput) || normalizeString(incoming.originalInput) || normalizeString(incoming.id) || normalizeString(incoming.handle) || normalizeString(incoming.customUrl) || normalizeString(incoming.name) || null,
        addedAt: Math.min(
            Number.isFinite(existing.addedAt) ? existing.addedAt : nowTs(),
            Number.isFinite(incoming.addedAt) ? incoming.addedAt : nowTs()
        )
    };
}

function mergeImportedWhitelistChannels(existingList, incomingList) {
    const merged = safeArray(existingList).map((entry) => ({ ...entry }));
    const counts = {
        imported: 0,
        updated: 0,
        duplicates: 0,
        skipped: 0
    };

    const didEntryChange = (before, after) => {
        if (!before) return true;
        const keys = ['id', 'handle', 'handleDisplay', 'canonicalHandle', 'customUrl', 'name', 'logo', 'filterAll', 'filterAllComments', 'source', 'originalInput'];
        return keys.some((key) => (before?.[key] || null) !== (after?.[key] || null));
    };

    safeArray(incomingList).forEach((entry) => {
        const normalized = normalizeImportedWhitelistChannelEntry(entry, 'subscriptions_import');
        if (!normalized) {
            counts.skipped += 1;
            return;
        }

        const matchIndex = merged.findIndex((existing) => importedWhitelistEntriesMatch(existing, normalized));
        if (matchIndex === -1) {
            merged.unshift(normalized);
            counts.imported += 1;
            return;
        }

        const existing = merged[matchIndex];
        const next = mergeImportedWhitelistChannelEntry(existing, normalized);
        if (didEntryChange(existing, next)) {
            merged[matchIndex] = next;
            counts.updated += 1;
        } else {
            counts.duplicates += 1;
        }
    });

    return {
        channels: merged,
        counts
    };
}

function extractPinVerifierFromProfilesV4(profilesV4, profileId) {
    const root = safeObject(profilesV4);
    const profiles = safeObject(root.profiles);
    const profile = safeObject(profiles[profileId]);
    const security = safeObject(profile.security);
    if (profileId === DEFAULT_PROFILE_ID) {
        const verifier = security.masterPinVerifier || security.masterPin || null;
        return verifier && typeof verifier === 'object' ? verifier : null;
    }
    const verifier = security.profilePinVerifier || security.pinVerifier || null;
    return verifier && typeof verifier === 'object' ? verifier : null;
}

// Ask a parent's device-local state (js/ask_parent_background.js): never synced, never backed up.
const ASK_PARENT_STORE_KEY = 'ftAskParentV1';
const SESSION_PIN_CACHE_TTL_MS = 15 * 60 * 1000;
const SESSION_PIN_FAILED_ATTEMPT_SCHEMA = 'filtertube_managed_admin_failed_unlock_rate_limit';
const SESSION_PIN_FAILED_ATTEMPT_LIMIT = 5;
const SESSION_PIN_FAILED_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const sessionPinCache = new Map();
const sessionPinFailedAttempts = new Map();

function getTrustedUiSenderTabId(sender) {
    const tabId = Number(sender?.tab?.id);
    return Number.isInteger(tabId) && tabId >= 0 ? tabId : null;
}

function clearSessionPinCacheForTab(tabId) {
    const normalizedTabId = Number(tabId);
    if (!Number.isInteger(normalizedTabId) || normalizedTabId < 0) return 0;
    let cleared = 0;
    sessionPinCache.forEach((entry, profileId) => {
        const entryTabId = safeObject(entry).tabId;
        if (Number.isInteger(entryTabId) && entryTabId === normalizedTabId) {
            sessionPinCache.delete(profileId);
            cleared += 1;
        }
    });
    return cleared;
}

function isSessionPinCacheEntryFresh(entry) {
    return !!entry.pin && Number.isFinite(entry.expiresAt) && Date.now() < entry.expiresAt;
}

function isProfileSessionAuthorized(profilesV4, profileId) {
    const verifier = extractPinVerifierFromProfilesV4(profilesV4, profileId);
    if (!verifier) return true;
    const id = normalizeString(profileId) || DEFAULT_PROFILE_ID;
    const entry = safeObject(sessionPinCache.get(id));
    if (!isSessionPinCacheEntryFresh(entry)) {
        sessionPinCache.delete(id);
        return false;
    }
    return true;
}

// Imported metadata may be written to a child profile while its parent/account
// profile is the active, already-authorized profile. This is narrower than a
// general profile mutation: the actor must be the active account/parent and
// the target must be that actor's child (or the active profile itself).
function canActiveProfileManageEnrichmentTarget(profilesV4, targetProfileId) {
    const activeId = normalizeString(profilesV4?.activeProfileId) || DEFAULT_PROFILE_ID;
    const targetId = normalizeString(targetProfileId);
    if (!targetId || targetId === activeId) return true;
    const profiles = safeObject(profilesV4?.profiles);
    const activeProfile = safeObject(profiles[activeId]);
    const targetProfile = safeObject(profiles[targetId]);
    if (!profiles[activeId] || !profiles[targetId]) return false;
    if (activeProfile.type === 'child') return false;
    return activeId === DEFAULT_PROFILE_ID
        || normalizeString(targetProfile.parentProfileId) === activeId;
}

function getSessionPinFailedAttemptState(profileId, now = Date.now(), profilesV4 = null) {
    const id = normalizeString(profileId) || DEFAULT_PROFILE_ID;
    const existing = safeObject(sessionPinFailedAttempts.get(id));
    const resetAt = Number(existing.resetAt);
    const profile = safeObject(safeObject(safeObject(profilesV4).profiles)[id]);
    const persisted = safeObject(safeObject(profile.managedPolicyState).adminFailedUnlockRateLimit);
    const persistedResetAt = Number(persisted.resetAt);
    const persistedFailedAttempts = Number(persisted.failedAttempts);
    const hasMemoryState = Number.isFinite(resetAt) && now < resetAt;
    const hasPersistedState = persisted.schema === SESSION_PIN_FAILED_ATTEMPT_SCHEMA
        && Number.isFinite(persistedResetAt)
        && now < persistedResetAt;

    if (!hasMemoryState && !hasPersistedState) {
        sessionPinFailedAttempts.delete(id);
        return { failedAttempts: 0, resetAt: now + SESSION_PIN_FAILED_ATTEMPT_WINDOW_MS };
    }
    const next = {
        schema: SESSION_PIN_FAILED_ATTEMPT_SCHEMA,
        version: 1,
        failedAttempts: Math.max(
            hasMemoryState && Number.isFinite(Number(existing.failedAttempts)) ? Number(existing.failedAttempts) : 0,
            hasPersistedState && Number.isFinite(persistedFailedAttempts) ? Math.max(0, Math.floor(persistedFailedAttempts)) : 0
        ),
        resetAt: Math.max(hasMemoryState ? resetAt : 0, hasPersistedState ? persistedResetAt : 0),
        updatedAt: Number.isFinite(Number(existing.updatedAt))
            ? Number(existing.updatedAt)
            : (Number.isFinite(Number(persisted.updatedAt)) ? Number(persisted.updatedAt) : now)
    };
    if (next.failedAttempts > 0) sessionPinFailedAttempts.set(id, next);
    return next;
}

function recordSessionPinFailedAttempt(profileId, profilesV4 = null) {
    const id = normalizeString(profileId) || DEFAULT_PROFILE_ID;
    const now = Date.now();
    const state = getSessionPinFailedAttemptState(id, now, profilesV4);
    const next = {
        schema: SESSION_PIN_FAILED_ATTEMPT_SCHEMA,
        version: 1,
        failedAttempts: state.failedAttempts + 1,
        resetAt: state.resetAt || (now + SESSION_PIN_FAILED_ATTEMPT_WINDOW_MS),
        updatedAt: now
    };
    sessionPinFailedAttempts.set(id, next);
    return {
        ...next,
        rateLimited: next.failedAttempts >= SESSION_PIN_FAILED_ATTEMPT_LIMIT
    };
}

function isSessionPinRateLimited(profileId, profilesV4 = null) {
    return getSessionPinFailedAttemptState(profileId, Date.now(), profilesV4).failedAttempts >= SESSION_PIN_FAILED_ATTEMPT_LIMIT;
}

function clearSessionPinFailedAttempts(profileId) {
    sessionPinFailedAttempts.delete(normalizeString(profileId) || DEFAULT_PROFILE_ID);
}

async function persistSessionPinFailedAttemptState(profileId, state, profilesV4 = null) {
    const id = normalizeString(profileId) || DEFAULT_PROFILE_ID;
    const root = isValidProfilesV4(profilesV4)
        ? profilesV4
        : await new Promise(resolve => {
            browserAPI.storage.local.get([FT_PROFILES_V4_KEY], items => resolve(items?.[FT_PROFILES_V4_KEY] || null));
        });
    if (!isValidProfilesV4(root)) return false;
    const profiles = { ...safeObject(root.profiles) };
    const profile = safeObject(profiles[id]);
    if (!profile || Object.keys(profile).length === 0) return false;
    const managedPolicyState = { ...safeObject(profile.managedPolicyState) };
    const normalized = safeObject(state);
    if (normalized.schema === SESSION_PIN_FAILED_ATTEMPT_SCHEMA && Number(normalized.failedAttempts) > 0) {
        managedPolicyState.adminFailedUnlockRateLimit = {
            schema: SESSION_PIN_FAILED_ATTEMPT_SCHEMA,
            version: 1,
            failedAttempts: Math.floor(Number(normalized.failedAttempts)),
            resetAt: Number(normalized.resetAt) || (Date.now() + SESSION_PIN_FAILED_ATTEMPT_WINDOW_MS),
            updatedAt: Number(normalized.updatedAt) || Date.now()
        };
    } else {
        delete managedPolicyState.adminFailedUnlockRateLimit;
    }
    profiles[id] = { ...profile, managedPolicyState };
    await new Promise(resolve => {
        browserAPI.storage.local.set({
            [FT_PROFILES_V4_KEY]: {
                ...root,
                schemaVersion: 4,
                profiles
            }
        }, resolve);
    });
    return true;
}

async function verifyAndCacheSessionPin(profileId, pin, sender = null) {
    const Security = globalThis.FilterTubeSecurity || null;
    if (!Security || typeof Security.verifyPin !== 'function') {
        throw new Error('Security manager unavailable');
    }
    const id = normalizeString(profileId) || DEFAULT_PROFILE_ID;
    const stored = await new Promise(resolve => {
        browserAPI.storage.local.get([FT_PROFILES_V4_KEY], items => resolve(items?.[FT_PROFILES_V4_KEY] || null));
    });
    if (!isValidProfilesV4(stored)) {
        throw new Error('Profiles unavailable');
    }
    if (isSessionPinRateLimited(id, stored)) {
        const state = getSessionPinFailedAttemptState(id, Date.now(), stored);
        return { ok: false, error: 'rate_limited', reason: 'rate_limited', failedAttempts: state.failedAttempts, retryAt: state.resetAt };
    }
    const verifier = extractPinVerifierFromProfilesV4(stored, id);
    if (!verifier) {
        sessionPinCache.delete(id);
        clearSessionPinFailedAttempts(id);
        await persistSessionPinFailedAttemptState(id, null, stored);
        return { ok: true, stored: false, reason: 'no_pin' };
    }
    const ok = await Security.verifyPin(pin, verifier);
    if (!ok) {
        const failedAttempt = recordSessionPinFailedAttempt(id, stored);
        await persistSessionPinFailedAttemptState(id, failedAttempt, stored);
        return {
            ok: false,
            error: failedAttempt.rateLimited ? 'rate_limited' : 'Incorrect PIN',
            reason: failedAttempt.rateLimited ? 'rate_limited' : 'incorrect_pin',
            failedAttempts: failedAttempt.failedAttempts,
            retryAt: failedAttempt.resetAt
        };
    }
    clearSessionPinFailedAttempts(id);
    await persistSessionPinFailedAttemptState(id, null, stored);
    sessionPinCache.set(id, {
        pin,
        tabId: getTrustedUiSenderTabId(sender),
        verifiedAt: Date.now(),
        expiresAt: Date.now() + SESSION_PIN_CACHE_TTL_MS
    });
    return { ok: true, stored: true };
}

function rotateAutoBackups(keepCount = 10, label = '') {
    return new Promise(resolve => {
        if (!browserAPI.downloads || typeof browserAPI.downloads.search !== 'function') {
            resolve();
            return;
        }

        browserAPI.downloads.search({
            query: 'FilterTube-Backup-',
            limit: 100
        }, results => {
            const items = Array.isArray(results) ? results : [];
            const safeLabel = typeof label === 'string' ? label.trim() : '';
            const folderNeedle = safeLabel ? `FilterTube Backup/${safeLabel}/` : '';
            const backups = items
                .filter(d => (d?.filename || '').includes('FilterTube-Backup-'))
                .filter(d => !folderNeedle || (d?.filename || '').includes(folderNeedle))
                .sort((a, b) => {
                    const at = (a?.endTime ? new Date(a.endTime).getTime() : 0);
                    const bt = (b?.endTime ? new Date(b.endTime).getTime() : 0);
                    return bt - at;
                });

            const toDelete = backups.slice(keepCount);
            if (toDelete.length === 0) {
                resolve();
                return;
            }

            let remaining = toDelete.length;
            toDelete.forEach(file => {
                try {
                    browserAPI.downloads.erase({ id: file.id }, () => {
                        remaining -= 1;
                        if (remaining <= 0) resolve();
                    });
                } catch (e) {
                    remaining -= 1;
                    if (remaining <= 0) resolve();
                }
            });
        });
    });
}

function revokeBackgroundBlobUrlLater(blobUrl, delayMs = 60000) {
    if (!blobUrl || typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
    setTimeout(() => {
        try {
            URL.revokeObjectURL(blobUrl);
        } catch (e) {
        }
    }, delayMs);
}

function downloadWithBrowserApi(downloadOptions) {
    return new Promise(resolve => {
        if (!browserAPI.downloads || typeof browserAPI.downloads.download !== 'function') {
            resolve({ ok: false, reason: 'downloads_unavailable' });
            return;
        }

        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            resolve(result);
        };

        try {
            if (IS_FIREFOX) {
                const promise = browserAPI.downloads.download(downloadOptions);
                if (promise && typeof promise.then === 'function') {
                    promise
                        .then(downloadId => finish({ ok: true, downloadId }))
                        .catch(error => finish({ ok: false, reason: error?.message || 'download_failed' }));
                } else {
                    finish({ ok: true, downloadId: promise });
                }
                return;
            }

            const maybePromise = browserAPI.downloads.download(downloadOptions, downloadId => {
                const err = browserAPI.runtime?.lastError;
                if (err) {
                    finish({ ok: false, reason: err.message || 'download_failed' });
                    return;
                }
                finish({ ok: true, downloadId });
            });

            if (maybePromise && typeof maybePromise.then === 'function') {
                maybePromise
                    .then(downloadId => finish({ ok: true, downloadId }))
                    .catch(error => finish({ ok: false, reason: error?.message || 'download_failed' }));
            }
        } catch (error) {
            finish({ ok: false, reason: error?.message || 'download_failed' });
        }
    });
}

async function createAutoBackupInBackground(triggerType, options = {}) {
    if (!browserAPI.downloads || typeof browserAPI.downloads.download !== 'function') {
        return { ok: false, reason: 'downloads_unavailable' };
    }

    const { settings, profilesV3, theme } = await readAutoBackupState();
    if (!settings || settings.autoBackupEnabled !== true) {
        return { ok: true, skipped: true, reason: 'disabled' };
    }
    const payload = buildAutoBackupPayload({ settings, profilesV3, theme });

    payload.meta.backupType = 'auto';
    payload.meta.trigger = triggerType || 'unknown';
    payload.meta.backupLocation = 'FilterTube Backup';
    // Lossless backup contract: this device's preferences (allowlist) and the integrity block.
    const backupIntegrity = globalThis.FilterTubeBackupIntegrity || null;
    if (backupIntegrity && payload.profilesV4) {
        const preferenceValues = await storageGet([...backupIntegrity.EXTENSION_PREFERENCE_KEYS]);
        payload.profilesV4 = {
            ...payload.profilesV4,
            appPreferences: backupIntegrity.withExtensionPreferences(
                safeObject(settings?.ftProfilesV4)?.appPreferences, safeObject(preferenceValues))
        };
    }
    // Same private sections as a manual backup: saved notes, playlists and lecture notes.
    // Unreadable notes must not stop the settings backup, nor replace the last complete file.
    let complete = true;
    try {
        await globalThis.FilterTubeIO?.attachBackupPrivateData?.(payload, Object.keys(safeObject(payload.profilesV4?.profiles)));
    } catch (error) {
        complete = false;
        console.warn('FilterTube Background: automatic backup without notes and playlists', error);
    }
    if (backupIntegrity && backupIntegrity.available()) await backupIntegrity.attach(payload);

    const safePart = (value) => {
        const raw = typeof value === 'string' ? value.trim() : '';
        if (!raw) return '';
        return raw
            .replace(/\s+/g, '-')
            .replace(/[^a-zA-Z0-9._-]/g, '')
            .replace(/-+/g, '-')
            .replace(/^[-_.]+|[-_.]+$/g, '')
            .slice(0, 48);
    };

    const label = safePart(typeof payload?.meta?.profileName === 'string' ? payload.meta.profileName : '')
        || safePart(typeof payload?.meta?.profileId === 'string' ? payload.meta.profileId : '')
        || 'Default';
    const profilesV4 = safeObject(settings?.ftProfilesV4);
    const activeId = normalizeString(profilesV4?.activeProfileId) || DEFAULT_PROFILE_ID;
    const hasPin = !!extractPinVerifierFromProfilesV4(profilesV4, activeId);
    const format = typeof settings?.autoBackupFormat === 'string' ? settings.autoBackupFormat : 'auto';
    const shouldEncrypt = (format === 'encrypted') || (format !== 'plain' && hasPin);

    let exportObject = payload;
    let ext = 'json';
    if (shouldEncrypt) {
        const pinEntry = safeObject(sessionPinCache.get(activeId));
        if (!isSessionPinCacheEntryFresh(pinEntry)) {
            sessionPinCache.delete(activeId);
            return { ok: true, skipped: true, reason: 'missing_session_pin' };
        }
        const pin = pinEntry.pin;
        const Security = globalThis.FilterTubeSecurity || null;
        if (!Security || typeof Security.encryptJson !== 'function') {
            return { ok: false, reason: 'security_unavailable' };
        }
        const encrypted = await Security.encryptJson(payload, pin);
        exportObject = {
            meta: {
                ...safeObject(payload?.meta),
                encrypted: true
            },
            encrypted
        };
        ext = 'encrypted.json';
    }
    if (!complete) ext = `Settings-Only.${ext}`;

    const mode = typeof settings?.autoBackupMode === 'string' ? settings.autoBackupMode : 'latest';
    const useHistory = mode === 'history';
    const now = new Date();
    const timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fileName = useHistory
        ? `FilterTube-Backup-${timestamp}.${ext}`
        : `FilterTube-Backup-Latest.${ext}`;
    const fullPath = `FilterTube Backup/${label}/${fileName}`;

    const jsonData = JSON.stringify(exportObject, null, 2);
    const hasObjectUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
    const downloadUrl = hasObjectUrl
        ? URL.createObjectURL(new Blob([jsonData], { type: 'application/json' }))
        : `data:application/json;charset=utf-8,${encodeURIComponent(jsonData)}`;

    const result = await downloadWithBrowserApi({
        url: downloadUrl,
        filename: fullPath,
        saveAs: false,
        conflictAction: useHistory ? 'uniquify' : 'overwrite'
    });

    if (hasObjectUrl) {
        revokeBackgroundBlobUrlLater(downloadUrl);
    }

    if (!result.ok) {
        return { ok: false, reason: result.reason || 'download_failed' };
    }

    if (useHistory) {
        try {
            rotateAutoBackups(10, label);
        } catch (e) {
        }
    }

    return { ok: true, filename: fullPath, downloadId: result.downloadId };
}

function scheduleAutoBackupInBackground(triggerType, options = {}, delay = 1000) {
    pendingAutoBackupTrigger = triggerType;
    pendingAutoBackupOptions = options;

    if (autoBackupTimer) {
        clearTimeout(autoBackupTimer);
    }

    autoBackupTimer = setTimeout(async () => {
        const trigger = pendingAutoBackupTrigger;
        const opts = pendingAutoBackupOptions;
        pendingAutoBackupTrigger = null;
        pendingAutoBackupOptions = null;
        autoBackupTimer = null;
        try {
            if (shouldWaitForPostBlockEnrichmentBeforeBackup(trigger, opts)) {
                await waitForPostBlockEnrichmentBeforeBackup();
            }
            await createAutoBackupInBackground(trigger, opts || {});
        } catch (e) {
            console.warn('FilterTube Background: Auto-backup failed', e);
        }
    }, delay);
}

function shouldWaitForPostBlockEnrichmentBeforeBackup(triggerType, options = {}) {
    if (options?.waitForPostBlockEnrichment === false) return false;
    const trigger = typeof triggerType === 'string' ? triggerType : '';
    return trigger.includes('channel_added') ||
        trigger === 'whitelist_channel_added' ||
        trigger === 'kids_whitelist_channel_added';
}

async function waitForPostBlockEnrichmentBeforeBackup(timeoutMs = 9000) {
    const pending = Array.from(pendingPostBlockEnrichments.values()).filter(Boolean);
    if (pending.length === 0) return;

    await Promise.race([
        Promise.allSettled(pending),
        new Promise(resolve => setTimeout(resolve, timeoutMs))
    ]);
}


// Browser detection for compatibility
const IS_FIREFOX = typeof browser !== 'undefined' && !!browser.runtime;
const browserAPI = IS_FIREFOX ? browser : chrome;
// Private Notes modules are browser-only; never forwarded to MAIN or native assets.
try {
    if (typeof importScripts === 'function' && !globalThis.FilterTubeVideoNotesBackground) {
        importScripts('shared/saved_video_notes.js', 'shared/lecture_notes.js', 'shared/lecture_pictures.js', 'lecture_notes_background.js', 'shared/local_playlists.js', 'shared/study_timetable.js', 'shared/study_model.js', 'shared/app_controls_web.js', 'shared/study_packs.js', 'shared/study_engine.js', 'shared/study_clock_guard.js', 'study_background.js', 'shared/kids_youtube_profiles.js', 'video_notes_store.js', 'video_notes_background.js', 'local_playlists_store.js', 'kids_youtube_profiles_background.js', 'personal_sync.js', 'device_auto_sync.js', 'auto_sync_wakeup.js', 'shared/ask_parent.js', 'ask_parent_background.js', 'shared/web_short_counter.js', 'shared/web_day_clock.js', 'app_controls_web_background.js', 'shared/ai_labelled_videos.js');
    }
    globalThis.FilterTubeVideoNotesBackground?.install({
        api: browserAPI,
        getSettings: sender => getCompiledSettings(sender, 'main'),
        profileAuthorized: async profileId => {
            const data = await new Promise(resolve => browserAPI.storage.local.get(['ftProfilesV4'], resolve));
            const profiles = data?.ftProfilesV4;
            // Existing PIN/session helpers normalize IDs. Never alias an exact notes key.
            if (profileId !== profileId.trim() || profiles?.activeProfileId !== profileId
                || !Object.prototype.hasOwnProperty.call(profiles.profiles || {}, profileId)) return false;
            return isProfileSessionAuthorized(profiles, profileId);
        },
        syncAuthorize: authorizePersonalNotesSync,
        storeFactory: options => globalThis.FilterTubeVideoNotesStore.create(options)
    });
} catch (_) { /* Optional Notes failure must not stop filtering startup. */ }
// Sync privileges are private to the top-level extension dashboard. Web pages
// cannot request note exports, profile authorization or auto-sync administration.
function isAutoSyncDashboardSender(sender) {
    return sender?.id === browserAPI.runtime.id
        && (sender.frameId === 0 || (sender.frameId === undefined && sender.tab === undefined))
        && String(sender.url || '').split('#')[0] === browserAPI.runtime.getURL('html/tab-view.html');
}
async function authorizePersonalNotesSync(profileId, scope) {
    return authorizePersonalAreaSync('notes', profileId, scope);
}
async function authorizePersonalPlaylistsSync(profileId, scope) {
    return authorizePersonalAreaSync('playlists', profileId, scope);
}
async function authorizePersonalAreaSync(area, profileId, scope) {
    const stored = await storageGet(['ftProfilesV4', 'ftDeviceAutoSyncV1', 'ftNanahDeviceId', 'ftNanahTrustedLinks']);
    const root = stored.ftProfilesV4;
    const rows = stored.ftDeviceAutoSyncV1?.personal;
    const row = Array.isArray(rows) ? rows.find(item => item.grant?.localGrantId === scope?.grantId) : null;
    try {
        const grant = globalThis.FilterTubePersonalSync.normalizeGrant(row?.grant);
        const peers = Array.isArray(stored.ftNanahTrustedLinks) ? stored.ftNanahTrustedLinks.filter(link =>
            link.linkType === 'peer_link' && link.localRole === 'peer' && link.remoteRole === 'peer'
            && link.remoteDeviceId === grant.remoteDeviceId
            && !['revoked', 'keyRevoked', 'stalePairing', 'quarantined'].some(key => link[key] === true || link.policy?.[key] === true)) : [];
        return grant.enabled && row.confirmed === true && row.invalidated !== true && peers.length === 1
            && row.peerBinding === globalThis.FilterTubePersonalSync.peerBinding(stored.ftNanahTrustedLinks, grant.remoteDeviceId)
            && grant.localDeviceId === stored.ftNanahDeviceId
            && grant.areas.includes(area) && grant.localProfileId === profileId
            && row.securityFingerprint === globalThis.FilterTubeDeviceAutoSync.security(root, profileId)
            && isProfileSessionAuthorized(root, profileId);
    } catch (_) { return false; }
}
// Local playlists sync shares the Notes guards: dashboard-only sender, exact grant and profile.
let personalPlaylistsStore = null;
try {
    personalPlaylistsStore = globalThis.FilterTubeLocalPlaylistsStore?.create({
        get: keys => new Promise(resolve => browserAPI.storage.local.get(keys, resolve)),
        set: values => new Promise(resolve => browserAPI.storage.local.set(values, resolve)),
        authorizeSync: authorizePersonalPlaylistsSync
    }) || null;
} catch (_) { personalPlaylistsStore = null; }
// YouTube Kids profiles: extension pages only, active profile unlocked, links read from ftProfilesV4.
let kidsYouTubeProfiles = null;
try {
    kidsYouTubeProfiles = globalThis.FilterTubeKidsYouTubeProfilesBackground?.install({
        api: browserAPI,
        readProfilesV4: async () => (await new Promise(resolve => browserAPI.storage.local.get(['ftProfilesV4'], resolve)))?.ftProfilesV4 || null,
        isTrustedSender: sender => isTrustedUiSender(sender),
        isProfileAuthorized: async (profilesV4, profileId) => isProfileSessionAuthorized(profilesV4, profileId)
    }) || null;
} catch (_) { kidsYouTubeProfiles = null; }
function handleKidsYouTubeProfiles(request, sender, respond) {
    if (!kidsYouTubeProfiles) { respond({ ok: false, error: 'unavailable' }); return false; }
    kidsYouTubeProfiles.handle(request, sender).then(respond).catch(() => respond({ ok: false, error: 'failed' }));
    return true;
}
function handlePersonalPlaylistsSync(request, sender, respond) {
    const action = request?.action;
    if (action !== 'FilterTube_PersonalPlaylistsRead' && action !== 'FilterTube_PersonalPlaylistsMerge') return false;
    if (!personalPlaylistsStore || !isAutoSyncDashboardSender(sender) || typeof request.profileId !== 'string'
        || typeof request.grantId !== 'string' || !request.grantId.length || request.grantId.length > 1024) {
        respond({ ok: false, error: 'access_changed' });
        return false;
    }
    const scope = Object.freeze({ grantId: request.grantId });
    (action === 'FilterTube_PersonalPlaylistsRead'
        ? personalPlaylistsStore.syncRead(request.profileId, scope)
        : personalPlaylistsStore.syncMerge(request.profileId, request.envelope, scope))
        .then(envelope => respond({ ok: true, envelope }))
        .catch(error => respond({ ok: false, error: error?.message === 'access_changed' ? 'access_changed' : 'playlists_unavailable' }));
    return true;
}
function handleAutoSyncAuthorization(request, sender, respond) {
    if (request?.action !== 'FilterTube_AutoSyncAuthorize') return false;
    if (!isAutoSyncDashboardSender(sender)) { respond({ ok: false }); return false; }
    storageGet(['ftProfilesV4']).then(data => {
        const root = data.ftProfilesV4, id = request.profileId;
        respond({ ok: !!root && typeof id === 'string' && root.activeProfileId === id
            && Object.prototype.hasOwnProperty.call(root.profiles || {}, id)
            && isProfileSessionAuthorized(root, id) });
    }).catch(() => respond({ ok: false }));
    return true;
}
try { globalThis.FilterTubeAutoSyncWakeup?.install({ api: browserAPI, promiseApi: IS_FIREFOX }); }
catch (_) { /* Wakeup failure cannot interfere with filtering. */ }

// Seamless parent->child sync (docs/sync/SEAMLESS_SYNC_SPEC.md): doorbell, outbox and pickup run
// here, not in the dashboard. Firefox loads these files from the manifest's background scripts.
try {
    if (typeof importScripts === 'function' && !globalThis.FilterTubeManagedSyncBackground) {
        importScripts('io_manager.js', 'nanah_sync_adapter.js', 'nanah_managed_open_sync.js', 'nanah_managed_mailbox_client.js',
            'managed_action_history.js', 'managed_seamless_auth.js', 'managed_update_receiver.js', 'managed_doorbell.js', 'managed_courier.js', 'managed_sync_background.js');
    }
    globalThis.FilterTubeManagedSyncBackground?.install({
        api: browserAPI,
        promiseApi: IS_FIREFOX,
        isTrustedUiSender,
        getSelfControlSession: () => getActiveSelfControlSession()
    });
} catch (_) { /* Sync failure cannot interfere with filtering. */ }

const SHORTS_PARTIAL_STREAM_LIMIT = 51200;
const WATCH_PARTIAL_STREAM_LIMIT = 2000000;
const SHORTS_FETCH_TIMEOUT_MS = 8000;
const pendingShortsIdentityFetches = new Map();
const shortsIdentitySessionCache = new Map();
const pendingWatchIdentityFetches = new Map();
const watchIdentitySessionCache = new Map();
const pendingKidsWatchIdentityFetches = new Map();
const kidsWatchIdentitySessionCache = new Map();
const pendingPostBlockEnrichments = new Map();
const postBlockEnrichmentAttempted = new Map();
const queuedPostBlockEnrichmentKeys = new Set();
let postBlockEnrichmentWorker = Promise.resolve();
const CURRENT_VERSION = (browserAPI.runtime.getManifest()?.version || '').trim();
const FT_PROFILES_V4_KEY = 'ftProfilesV4';
const SELF_CONTROL_SESSION_KEY = 'ftSelfControlSessionV1';
const SELF_CONTROL_SESSION_SCHEMA = 'filtertube_self_control_session';
const SELF_CONTROL_SESSION_KIND_GENERAL = 'self_control';
const SELF_CONTROL_SESSION_KIND_HARD_WHITELIST = 'hard_whitelist';
const SELF_CONTROL_SESSION_ALARM = 'ftSelfControlSessionExpiry';
const SELF_CONTROL_MIN_MINUTES = 1;
const SELF_CONTROL_MAX_MINUTES = 10080;
const DEFAULT_PROFILE_ID = 'default';
let restoringExpiredHardWhitelistSession = false;
const QUICK_BLOCK_DEFAULT_MIGRATION_KEY = 'quickBlockDefaultV327Applied';
const QUICK_BLOCK_DEFAULT_TARGET_VERSION = '3.2.9';
const KEYWORD_COMMENTS_SCOPE_MIGRATION_KEY = 'keywordCommentsScopeMigrationV332Applied';
const ADVERT_VOID_DEFAULT_MIGRATION_KEY = 'advertVoidDefaultV336Applied';

function cloneJsonValue(value) {
    try {
        return JSON.parse(JSON.stringify(value));
    } catch (e) {
        return null;
    }
}

const METADATA_ONLY_CHANNEL_REFRESH_FIELDS = [
    'name',
    'handle',
    'handleDisplay',
    'canonicalHandle',
    'logo',
    'customUrl',
    'topicChannel',
    'managedListId',
    'managedListName',
    'managedListSourceLabel',
    'managedListSourceUrl',
    'managedListSourceFormat',
    'managedListImportedAt',
    'managedListLastCheckedAt',
    'managedListContentHash',
    'managedListSourceTitle',
    'managedListSourceVersion',
    'managedListSourceUpdatedLabel',
    'managedListSourceHomepage'
];

function stripMetadataOnlyChannelFields(value) {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(stripMetadataOnlyChannelFields);

    const output = { ...value };
    const id = normalizeString(output.id);
    if (/^UC[a-zA-Z0-9_-]{22}$/.test(id)) {
        METADATA_ONLY_CHANNEL_REFRESH_FIELDS.forEach((field) => {
            // A Filter All channel derives a keyword from its name. Keep that
            // name in the comparison so this semantic change still refreshes
            // YouTube instead of being mistaken for avatar metadata.
            if (field === 'name' && output.filterAll === true) return;
            delete output[field];
        });
    }
    return output;
}

function stripMetadataOnlyChannelLists(value) {
    const cloned = cloneJsonValue(value);
    if (cloned == null && value != null) return value;
    if (Array.isArray(cloned)) return cloned.map(stripMetadataOnlyChannelFields);
    if (!cloned || typeof cloned !== 'object') return cloned;

    if (Array.isArray(cloned.filterChannels)) {
        cloned.filterChannels = cloned.filterChannels.map(stripMetadataOnlyChannelFields);
    }
    const profiles = cloned.profiles && typeof cloned.profiles === 'object' && !Array.isArray(cloned.profiles)
        ? cloned.profiles
        : {};
    Object.values(profiles).forEach((profile) => {
        if (!profile || typeof profile !== 'object') return;
        // Study minutes are bookkeeping, not rules: a progress-only write must not repaint YouTube.
        if (profile.study && typeof profile.study === 'object') delete profile.study.progress;
        [profile, profile.main, profile.kids].forEach((surface) => {
            if (!surface || typeof surface !== 'object') return;
            ['channels', 'blockedChannels', 'whitelistChannels', 'allowedChannels'].forEach((key) => {
                if (Array.isArray(surface[key])) {
                    surface[key] = surface[key].map(stripMetadataOnlyChannelFields);
                }
            });
        });
    });
    return cloned;
}

function isMetadataOnlyChannelListChange(change) {
    if (!change
        || !Object.prototype.hasOwnProperty.call(change, 'oldValue')
        || !Object.prototype.hasOwnProperty.call(change, 'newValue')) {
        return false;
    }
    try {
        return JSON.stringify(stripMetadataOnlyChannelLists(change.oldValue))
            === JSON.stringify(stripMetadataOnlyChannelLists(change.newValue));
    } catch (e) {
        return false;
    }
}

function isMetadataOnlySettingsChange(changes) {
    const keys = Object.keys(changes || {});
    if (!keys.length) return false;
    if (changes.ftImportedChannelMetadataRevision && keys.every(key => [
        'ftProfilesV4',
        'ftImportedChannelMetadataRevision',
        'ftBlockTubeEnrichmentJobV1'
    ].includes(key))) return true;
    const allowedKeys = new Set(['ftProfilesV4', 'filterChannels', 'uiChannels', 'channelMap']);
    if (keys.some(key => !allowedKeys.has(key))) return false;
    if (!changes.ftProfilesV4 && !changes.filterChannels) return false;
    if (changes.ftProfilesV4 && !isMetadataOnlyChannelListChange(changes.ftProfilesV4)) return false;
    if (changes.filterChannels && !isMetadataOnlyChannelListChange(changes.filterChannels)) return false;
    return true;
}

function normalizeSelfControlSession(value, now = Date.now()) {
    const raw = safeObject(value);
    if (normalizeString(raw.schema) !== SELF_CONTROL_SESSION_SCHEMA || raw.version !== 1) return null;
    const sessionKind = normalizeString(raw.sessionKind) === SELF_CONTROL_SESSION_KIND_HARD_WHITELIST
        ? SELF_CONTROL_SESSION_KIND_HARD_WHITELIST
        : SELF_CONTROL_SESSION_KIND_GENERAL;
    const sessionId = normalizeString(raw.sessionId);
    const profileId = normalizeString(raw.profileId);
    const profileName = normalizeString(raw.profileName) || 'Profile';
    const startedAt = normalizeNonNegativeInteger(raw.startedAt);
    const lockedUntil = normalizeNonNegativeInteger(raw.lockedUntil);
    const profileSnapshot = cloneJsonValue(raw.profileSnapshot);
    const restoreProfileSnapshot = raw.restoreProfileSnapshot
        ? cloneJsonValue(raw.restoreProfileSnapshot)
        : null;
    if (!sessionId || !profileId || startedAt == null || lockedUntil == null || lockedUntil <= startedAt || !profileSnapshot) return null;
    return {
        schema: SELF_CONTROL_SESSION_SCHEMA,
        version: 1,
        sessionKind,
        sessionId,
        profileId,
        profileName,
        startedAt,
        lockedUntil,
        profileSnapshot,
        restoreProfileSnapshot,
        active: now < lockedUntil,
        remainingSeconds: Math.max(0, Math.ceil((lockedUntil - now) / 1000))
    };
}

async function scheduleSelfControlSessionExpiry(session, when = session?.lockedUntil) {
    if (!session || !Number.isFinite(Number(when)) || !browserAPI.alarms?.create) return false;
    try {
        await Promise.resolve(browserAPI.alarms.create(SELF_CONTROL_SESSION_ALARM, { when: Number(when) }));
        return true;
    } catch (e) {
        console.warn('FilterTube: failed to schedule Self-Control expiry alarm', e);
        return false;
    }
}

async function clearSelfControlSessionExpiryAlarm() {
    if (!browserAPI.alarms?.clear) return false;
    try {
        await Promise.resolve(browserAPI.alarms.clear(SELF_CONTROL_SESSION_ALARM));
        return true;
    } catch (e) {
        return false;
    }
}

/**
 * Android 2280f4ee3: Self-Control expiry reads the guarded clock (StudyRuntime.lockClockNow), the
 * earlier of the wall clock and the study clock guard's trusted time, so moving the device clock
 * forward can't end a session early.
 */
async function selfControlClockNow() {
    try {
        if (studyBackground?.lockClockNow) return await studyBackground.lockClockNow();
    } catch (e) {
    }
    return Date.now();
}

async function getActiveSelfControlSession({ clearExpired = true } = {}) {
    const data = await storageGet([SELF_CONTROL_SESSION_KEY]);
    const session = data?.[SELF_CONTROL_SESSION_KEY]
        ? normalizeSelfControlSession(data[SELF_CONTROL_SESSION_KEY], await selfControlClockNow())
        : null;
    if (!session || session.active !== true) {
        let hardWhitelistRestored = false;
        if (clearExpired && session?.sessionKind === SELF_CONTROL_SESSION_KIND_HARD_WHITELIST && !restoringExpiredHardWhitelistSession) {
            restoringExpiredHardWhitelistSession = true;
            try {
                hardWhitelistRestored = await restoreExpiredHardWhitelistProfile(session);
            } finally {
                restoringExpiredHardWhitelistSession = false;
            }
            if (!hardWhitelistRestored) {
                // The one-shot alarm has already fired, so retain a retry
                // while preserving the original snapshot as recovery data.
                await scheduleSelfControlSessionExpiry(session, Date.now() + 60_000);
            }
        }
        // Keep the hard-session record as the recovery authority until the
        // original profile has been written successfully. This lets a later
        // read retry after a transient storage/decode failure.
        const canClearExpiredSession = !session
            || session.sessionKind !== SELF_CONTROL_SESSION_KIND_HARD_WHITELIST
            || hardWhitelistRestored;
        if (clearExpired && data?.[SELF_CONTROL_SESSION_KEY] && canClearExpiredSession) {
            await browserAPI.storage.local.remove(SELF_CONTROL_SESSION_KEY);
            await clearSelfControlSessionExpiryAlarm();
        }
        return null;
    }
    return session;
}

async function restoreExpiredHardWhitelistProfile(session) {
    const restoreProfileSnapshot = session?.restoreProfileSnapshot;
    if (!restoreProfileSnapshot || typeof restoreProfileSnapshot !== 'object' || Array.isArray(restoreProfileSnapshot)) return false;
    try {
        const stored = await storageGet([FT_PROFILES_V4_KEY]);
        const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
        if (!isValidProfilesV4(profilesV4)) return false;
        const profiles = {
            ...safeObject(profilesV4.profiles),
            [session.profileId]: cloneJsonValue(restoreProfileSnapshot)
        };
        await browserAPI.storage.local.set({
            [FT_PROFILES_V4_KEY]: {
                ...profilesV4,
                schemaVersion: 4,
                activeProfileId: session.profileId,
                profiles
            }
        });
        compiledSettingsCache.main = null;
        compiledSettingsCache.kids = null;
        return true;
    } catch (e) {
        return false;
    }
}

function publicSelfControlSessionState(session) {
    if (!session) return { ok: true, active: false, remainingSeconds: 0 };
    const isHardWhitelist = session.sessionKind === SELF_CONTROL_SESSION_KIND_HARD_WHITELIST;
    const main = safeObject(session.profileSnapshot?.main);
    return {
        ok: true,
        active: true,
        sessionId: session.sessionId,
        sessionKind: session.sessionKind,
        hardWhitelist: isHardWhitelist,
        allowedChannelCount: isHardWhitelist ? safeArray(main.whitelistChannels).length : 0,
        profileId: session.profileId,
        profileName: session.profileName,
        startedAt: session.startedAt,
        lockedUntil: session.lockedUntil,
        remainingSeconds: session.remainingSeconds,
        profileSwitchingLocked: true,
        settingsLocked: true
    };
}

async function startSelfControlSession(
    request,
    sender,
    sendResponse,
    sessionKind = SELF_CONTROL_SESSION_KIND_GENERAL
) {
    try {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ ok: false, error: 'untrusted_sender' });
            return;
        }
        const existing = await getActiveSelfControlSession();
        if (existing) {
            sendResponse?.({ ...publicSelfControlSessionState(existing), ok: false, error: 'session_already_active' });
            return;
        }
        const minutes = normalizeNonNegativeInteger(request?.minutes);
        if (minutes == null || minutes < SELF_CONTROL_MIN_MINUTES || minutes > SELF_CONTROL_MAX_MINUTES) {
            sendResponse?.({ ok: false, error: 'invalid_duration' });
            return;
        }
        const stored = await storageGet([FT_PROFILES_V4_KEY]);
        const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
        if (!isValidProfilesV4(profilesV4)) {
            sendResponse?.({ ok: false, error: 'profiles_unavailable' });
            return;
        }
        const profileId = normalizeString(profilesV4.activeProfileId) || DEFAULT_PROFILE_ID;
        const profile = safeObject(safeObject(profilesV4.profiles)[profileId]);
        const profileSnapshot = cloneJsonValue(profile);
        if (!profileSnapshot || Object.keys(profileSnapshot).length === 0) {
            sendResponse?.({ ok: false, error: 'active_profile_unavailable' });
            return;
        }
        const normalizedSessionKind = sessionKind === SELF_CONTROL_SESSION_KIND_HARD_WHITELIST
            ? SELF_CONTROL_SESSION_KIND_HARD_WHITELIST
            : SELF_CONTROL_SESSION_KIND_GENERAL;
        const sourceMain = safeObject(profileSnapshot.main);
        const selectedAllowedChannels = safeArray(sourceMain.whitelistChannels);
        if (normalizedSessionKind === SELF_CONTROL_SESSION_KIND_HARD_WHITELIST && selectedAllowedChannels.length === 0) {
            sendResponse?.({ ok: false, error: 'hard_whitelist_requires_allowed_channels' });
            return;
        }
        profileSnapshot.settings = {
            ...safeObject(profileSnapshot.settings),
            enabled: true
        };
        if (normalizedSessionKind === SELF_CONTROL_SESSION_KIND_HARD_WHITELIST) {
            // Hard Whitelist is deliberately channel-only: retaining existing
            // keyword/video allow rules would widen the user's selected
            // channel set while the timer is active. The original profile is
            // still retained by the session snapshot for expiry restoration.
            profileSnapshot.main = {
                ...sourceMain,
                mode: 'whitelist',
                whitelistChannels: selectedAllowedChannels,
                whitelistKeywords: [],
                allowedVideoIds: []
            };
        }
        const startedAt = Date.now();
        const session = normalizeSelfControlSession({
            schema: SELF_CONTROL_SESSION_SCHEMA,
            version: 1,
            sessionKind: normalizedSessionKind,
            sessionId: `self-${startedAt}-${Math.random().toString(36).slice(2, 10)}`,
            profileId,
            profileName: normalizeString(profile.name) || (profileId === DEFAULT_PROFILE_ID ? 'Default' : 'Profile'),
            startedAt,
            lockedUntil: startedAt + (minutes * 60 * 1000),
            profileSnapshot,
            restoreProfileSnapshot: normalizedSessionKind === SELF_CONTROL_SESSION_KIND_HARD_WHITELIST
                ? cloneJsonValue(profile)
                : null
        }, startedAt);
        await browserAPI.storage.local.set({
            [SELF_CONTROL_SESSION_KEY]: session,
            [FT_PROFILES_V4_KEY]: {
                ...profilesV4,
                schemaVersion: 4,
                activeProfileId: profileId,
                profiles: {
                    ...safeObject(profilesV4.profiles),
                    [profileId]: cloneJsonValue(profileSnapshot)
                }
            }
        });
        await scheduleSelfControlSessionExpiry(session);
        compiledSettingsCache.main = null;
        compiledSettingsCache.kids = null;
        sendResponse?.(publicSelfControlSessionState(session));
    } catch (e) {
        sendResponse?.({ ok: false, error: e?.message || 'self_control_start_failed' });
    }
}

async function enforceSelfControlProfileSnapshot(changedProfilesV4) {
    const session = await getActiveSelfControlSession();
    if (!session || !isValidProfilesV4(changedProfilesV4)) return false;
    const profiles = { ...safeObject(changedProfilesV4.profiles) };
    const currentSnapshot = profiles[session.profileId];
    const profileChanged = JSON.stringify(currentSnapshot) !== JSON.stringify(session.profileSnapshot);
    const profileSwitched = normalizeString(changedProfilesV4.activeProfileId) !== session.profileId;
    if (!profileChanged && !profileSwitched) return false;
    profiles[session.profileId] = cloneJsonValue(session.profileSnapshot);
    await browserAPI.storage.local.set({
        [FT_PROFILES_V4_KEY]: {
            ...changedProfilesV4,
            schemaVersion: 4,
            activeProfileId: session.profileId,
            profiles
        }
    });
    return true;
}

// Switching profile during study (Android StudyProfileSwitch / StudySwitchPass). A switch away from a
// profile a parent's lock or plan holds needs that parent's PIN typed now; a Locked session or a clock
// hold refuses it; a Gentle session ends first. Every writer of the active profile is checked here, so a
// screen that forgets the gate is reverted rather than trusted.
const STUDY_SWITCH_PASS_TTL_MS = 60 * 1000;
let studySwitchPass = null;

async function studySwitchDecisionFor(profilesV4, targetProfileId) {
    if (!studyBackground?.switchDecision || !isValidProfilesV4(profilesV4)) return { kind: 'allowed' };
    const fromId = normalizeString(profilesV4.activeProfileId) || DEFAULT_PROFILE_ID;
    const fromProfile = safeObject(safeObject(profilesV4.profiles)[fromId]);
    const decision = await studyBackground.switchDecision(fromId, fromProfile, normalizeString(targetProfileId));
    if (decision?.kind === 'needs_parent_pin') {
        const parent = safeObject(safeObject(profilesV4.profiles)[decision.parentProfileId]);
        return {
            ...decision,
            parentName: normalizeString(parent.name) || '',
            parentHasPin: !!extractPinVerifierFromProfilesV4(profilesV4, decision.parentProfileId)
        };
    }
    return decision || { kind: 'allowed' };
}

function takeStudySwitchPass(targetProfileId) {
    const pass = studySwitchPass;
    studySwitchPass = null;
    return !!pass && pass.targetId === targetProfileId && Date.now() - pass.issuedAt <= STUDY_SWITCH_PASS_TTL_MS;
}

async function handleStudySwitchMessage(request, sender, sendResponse) {
    try {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ ok: false, error: 'untrusted_sender' });
            return;
        }
        const stored = await storageGet([FT_PROFILES_V4_KEY]);
        const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
        const targetId = normalizeString(request?.targetProfileId);
        const decision = await studySwitchDecisionFor(profilesV4, targetId);
        if (request?.action === 'FilterTube_StudySwitchDecision') {
            sendResponse?.({ ok: true, decision });
            return;
        }
        // FilterTube_StudySwitchAuthorize: the parent's PIN, typed now, buys one switch to one target.
        if (decision.kind === 'allowed') {
            studySwitchPass = { targetId, issuedAt: Date.now() };
            sendResponse?.({ ok: true, decision });
            return;
        }
        if (decision.kind !== 'needs_parent_pin' || !decision.parentHasPin) {
            sendResponse?.({ ok: false, error: 'study_switch_refused', decision });
            return;
        }
        const auth = await verifyAndCacheSessionPin(decision.parentProfileId, normalizeString(request?.pin), sender);
        if (auth?.ok !== true || auth?.stored !== true) {
            sendResponse?.({ ok: false, error: auth?.error || 'incorrect_pin', reason: auth?.reason || 'incorrect_pin', retryAt: auth?.retryAt || null, decision });
            return;
        }
        studySwitchPass = { targetId, issuedAt: Date.now() };
        sendResponse?.({ ok: true, decision });
    } catch (e) {
        sendResponse?.({ ok: false, error: e?.message || 'study_switch_failed' });
    }
}

// An uninstall leaves a page that tells the family (review 4.4): FilterTube can't outlive its own removal.
try {
    const uninstallPage = browserAPI.runtime?.setUninstallURL?.('https://filtertube.in/uninstalled');
    uninstallPage?.catch?.(() => {});
} catch (e) {
}

async function enforceStudyProfileSwitch(change) {
    const oldValue = change?.oldValue;
    const newValue = change?.newValue;
    if (!isValidProfilesV4(oldValue) || !isValidProfilesV4(newValue)) return false;
    const fromId = normalizeString(oldValue.activeProfileId) || DEFAULT_PROFILE_ID;
    const toId = normalizeString(newValue.activeProfileId) || DEFAULT_PROFILE_ID;
    if (fromId === toId) return false;
    if (!safeObject(newValue.profiles)[fromId]) return false; // the old profile was removed: nothing to hold
    if (takeStudySwitchPass(toId)) return false;
    const decision = await studySwitchDecisionFor(oldValue, toId);
    if (decision.kind === 'allowed') return false;
    studySwitchPass = { targetId: fromId, issuedAt: Date.now() }; // the revert itself is not a switch to check
    await browserAPI.storage.local.set({
        [FT_PROFILES_V4_KEY]: { ...newValue, schemaVersion: 4, activeProfileId: fromId }
    });
    console.warn('FilterTube Background: profile switch during study reverted', decision.kind);
    return true;
}

/**
 * Study holds the rules (Android AppPreferences.saveProfilesV4 + StudyLooseningSheet): a write that
 * loosens a profile study holds (a self Gentle or Locked session, or a parent's plan or lock) gets its
 * settings, Main and Kids put back, and the open pages are told so they show the loosening sheet.
 * Stricter changes (more blocks, fewer allowed) go through.
 */
async function enforceStudyRuleLoosening(change) {
    const oldValue = change?.oldValue;
    const newValue = change?.newValue;
    if (!isValidProfilesV4(oldValue) || !isValidProfilesV4(newValue) || !studyBackground?.looseningNotice) return false;
    const notice = await studyBackground.looseningNotice(oldValue, newValue);
    if (!notice) return false;
    const before = safeObject(safeObject(oldValue.profiles)[notice.profileId]);
    const stored = (await storageGet([FT_PROFILES_V4_KEY]))?.[FT_PROFILES_V4_KEY];
    const latest = isValidProfilesV4(stored) ? stored : newValue;
    const profile = safeObject(safeObject(latest.profiles)[notice.profileId]);
    if (!Object.keys(profile).length) return false;
    const Model = globalThis.FilterTubeStudyModel;
    if (Model?.ruleLoosens && !Model.ruleLoosens(before, profile)) return false; // already put back
    await browserAPI.storage.local.set({
        [FT_PROFILES_V4_KEY]: {
            ...latest,
            schemaVersion: 4,
            profiles: {
                ...safeObject(latest.profiles),
                [notice.profileId]: { ...profile, settings: cloneJsonValue(safeObject(before.settings)), main: cloneJsonValue(safeObject(before.main)), kids: cloneJsonValue(safeObject(before.kids)) }
            }
        }
    });
    try {
        browserAPI.runtime.sendMessage({ action: 'FilterTube_StudyLooseningRefused', notice }, () => void browserAPI.runtime.lastError);
    } catch (e) {
    }
    console.warn('FilterTube Background: a change that loosens study was put back', notice.sheet);
    return true;
}

/** For handlers that can only loosen (allow-list imports, a mode switch): the refusal, or null. */
async function studyLooseningRefusal() {
    try {
        const notice = studyBackground?.activeHold ? await studyBackground.activeHold() : null;
        return notice ? { ok: false, success: false, error: 'study_loosening', errorCode: 'study_loosening', notice } : null;
    } catch (e) {
        return null;
    }
}

// Study mode (3.6.2): applied at compile time from the plan and the clock; see js/study_background.js.
async function writeStudyProfile(profileId, profile) {
    if (await getActiveSelfControlSession()) return { ok: false, error: 'self_control_settings_locked' };
    const stored = await storageGet([FT_PROFILES_V4_KEY]);
    const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
    if (!isValidProfilesV4(profilesV4) || !safeObject(profilesV4.profiles)[profileId]) return { ok: false, error: 'profiles_unavailable' };
    await browserAPI.storage.local.set({
        [FT_PROFILES_V4_KEY]: { ...profilesV4, profiles: { ...safeObject(profilesV4.profiles), [profileId]: cloneJsonValue(profile) } }
    });
    return { ok: true };
}

// Locked study is today's Self-Control Session record: the hard_whitelist kind (a pack is active), the
// profile held as it is with study.lock pointing at the session, restored without the lock on expiry.
async function startStudyLockedSession({ profileId, sessionId, startedAt, lockedUntil }) {
    const existing = await getActiveSelfControlSession();
    if (existing) return { ok: false, error: 'session_already_active' };
    const stored = await storageGet([FT_PROFILES_V4_KEY]);
    const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
    if (!isValidProfilesV4(profilesV4)) return { ok: false, error: 'profiles_unavailable' };
    const profile = safeObject(safeObject(profilesV4.profiles)[profileId]);
    const StudyModel = globalThis.FilterTubeStudyModel;
    const study = StudyModel?.profileStudy(profile);
    if (!study) return { ok: false, error: 'no_study' };
    const lock = { sessionId, sessionKind: SELF_CONTROL_SESSION_KIND_HARD_WHITELIST, mode: 'locked', setByParentId: null };
    const profileSnapshot = cloneJsonValue({ ...profile, study: { ...study, lock }, settings: { ...safeObject(profile.settings), enabled: true } });
    const session = normalizeSelfControlSession({
        schema: SELF_CONTROL_SESSION_SCHEMA,
        version: 1,
        sessionKind: SELF_CONTROL_SESSION_KIND_HARD_WHITELIST,
        sessionId,
        profileId,
        profileName: normalizeString(profile.name) || (profileId === DEFAULT_PROFILE_ID ? 'Default' : 'Profile'),
        startedAt,
        lockedUntil,
        profileSnapshot,
        restoreProfileSnapshot: cloneJsonValue({ ...profile, study: { ...study, lock: null } })
    }, startedAt);
    if (!session) return { ok: false, error: 'invalid_duration' };
    await browserAPI.storage.local.set({
        [SELF_CONTROL_SESSION_KEY]: session,
        [FT_PROFILES_V4_KEY]: {
            ...profilesV4,
            schemaVersion: 4,
            activeProfileId: profileId,
            profiles: { ...safeObject(profilesV4.profiles), [profileId]: cloneJsonValue(profileSnapshot) }
        }
    });
    await scheduleSelfControlSessionExpiry(session);
    return { ok: true, sessionId, lockedUntil };
}

async function broadcastStudyTransition() {
    compiledSettingsCache.main = null;
    compiledSettingsCache.kids = null;
    const targets = [
        { profile: 'main', url: 'https://www.youtube.com/', patterns: ['*://*.youtube.com/*'] },
        { profile: 'kids', url: 'https://www.youtubekids.com/', patterns: ['*://*.youtubekids.com/*'] }
    ];
    for (const target of targets) {
        try {
            const settings = await getCompiledSettings({ tab: { url: target.url } }, target.profile, true);
            // Main rules also reach players embedded in other sites' pages (every frame of every tab),
            // so an embedded video that was playing when study started is re-checked too.
            const query = target.profile === 'main' ? {} : { url: target.patterns };
            browserAPI.tabs?.query?.(query, (tabs) => {
                (tabs || []).forEach((tab) => {
                    if (!tab?.id) return;
                    if (target.profile === 'main' && /^https?:\/\/([^/]+\.)?youtubekids\.com\//.test(String(tab.url || ''))) return;
                    sendMessageToTabQuietly(tab.id, { action: 'FilterTube_ApplySettings', settings });
                    sendMessageToTabQuietly(tab.id, { action: 'FilterTube_StudyState', state: settings?.study || null });
                });
            });
        } catch (e) {
            console.warn('FilterTube Study: transition broadcast failed', e);
        }
    }
    void webControls?.recheck?.()?.catch?.(() => {});
}

const studyBackground = globalThis.FilterTubeStudyBackground?.createStudyBackground
    ? globalThis.FilterTubeStudyBackground.createStudyBackground({
        browserAPI,
        getSelfControlSession: () => getActiveSelfControlSession(),
        startLockedSession: startStudyLockedSession,
        writeProfile: writeStudyProfile,
        onTransition: () => broadcastStudyTransition(),
        parentUnlockFresh: profileId => isParentUnlockFresh(profileId),
        switchProfile: (fromProfileId, targetProfileId) => switchProfileAfterStudy(fromProfileId, targetProfileId),
        // The clock guard's network time: the Date header of a tiny request to the video site, read
        // only when a jump is suspected (or the worker restarted) during a lock or a parent's plan.
        networkTime: () => readStudyNetworkTime(),
        appControlsNow: () => appControlsNow()
    })
    : null;

// Slides saved from a study lecture (js/lecture_notes_background.js).
const lectureNotes = globalThis.FilterTubeLectureNotesBackground && globalThis.FilterTubeLecturePictures && studyBackground
    ? globalThis.FilterTubeLectureNotesBackground.create({
        api: browserAPI,
        notes: globalThis.FilterTubeLectureNotes,
        pictures: globalThis.FilterTubeLecturePictures,
        getStudyState: () => studyBackground.getState(),
        getSettings: () => getCompiledSettings({ url: 'https://www.youtube.com/' }, 'main'),
        profileAuthorized: async profileId => isProfileSessionAuthorized((await storageGet([FT_PROFILES_V4_KEY]))?.[FT_PROFILES_V4_KEY], profileId)
    })
    : null;

// Android ProfileUnlockSession.SENSITIVE_REAUTH_TTL_MILLIS: a parent's edit needs a PIN typed in
// the last 5 minutes; a profile with no PIN has nothing to type.
const PARENT_SENSITIVE_UNLOCK_TTL_MS = 5 * 60 * 1000;

async function isParentUnlockFresh(profileId) {
    const id = normalizeString(profileId) || DEFAULT_PROFILE_ID;
    const stored = await storageGet([FT_PROFILES_V4_KEY]);
    const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
    if (!isValidProfilesV4(profilesV4) || !extractPinVerifierFromProfilesV4(profilesV4, id)) return true;
    const entry = safeObject(sessionPinCache.get(id));
    const now = Date.now();
    return Number(entry.expiresAt) > now && now - Number(entry.verifiedAt || 0) < PARENT_SENSITIVE_UNLOCK_TTL_MS;
}

// "End and switch": once a Gentle session's pause is over, the profile the person picked becomes
// active. Its own PIN was typed before the request; the study gate has nothing left to hold.
async function switchProfileAfterStudy(fromProfileId, targetProfileId) {
    const stored = await storageGet([FT_PROFILES_V4_KEY]);
    const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
    const from = normalizeString(fromProfileId);
    const target = normalizeString(targetProfileId);
    if (!isValidProfilesV4(profilesV4) || !target || !safeObject(profilesV4.profiles)[target]) return false;
    if ((normalizeString(profilesV4.activeProfileId) || DEFAULT_PROFILE_ID) !== from) return false;
    studySwitchPass = { targetId: target, issuedAt: Date.now() };
    await browserAPI.storage.local.set({ [FT_PROFILES_V4_KEY]: { ...profilesV4, schemaVersion: 4, activeProfileId: target } });
    return true;
}

async function readStudyNetworkTime() {
    try {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
        const response = await fetch('https://www.youtube.com/generate_204', {
            method: 'HEAD', cache: 'no-store', credentials: 'omit', signal: controller?.signal
        });
        if (timer) clearTimeout(timer);
        const value = Date.parse(response.headers.get('date') || '');
        return Number.isFinite(value) ? value : null;
    } catch (e) {
        return null;
    }
}

const aiLabelledVideos = globalThis.FilterTubeAiLabelledVideos?.create({
    read: async key => (await storageGet([key]))?.[key],
    write: (key, value) => new Promise(resolve => browserAPI.storage.local.set({ [key]: value }, resolve))
}) || null;

/** A page showed the platform's AI label on `videoId`: remember it, and hide it now if the profile asks. */
async function rememberAiLabelledVideo(videoId) {
    if (!aiLabelledVideos) return;
    const profilesV4 = (await storageGet([FT_PROFILES_V4_KEY]))?.[FT_PROFILES_V4_KEY];
    const profileId = normalizeString(profilesV4?.activeProfileId) || 'default';
    if (!await aiLabelledVideos.remember(profileId, videoId)) return;
    if (safeObject(safeObject(profilesV4?.profiles)[profileId]?.settings).hideAiLabelled === true) await broadcastStudyTransition();
}

async function prepareStudyForCompile() {
    try {
        return studyBackground ? await studyBackground.prepare() : null;
    } catch (e) {
        return null;
    }
}

/** A cached compile is reused only until the next study transition. */
function compiledSettingsStillFresh(compiled) {
    const until = Number(compiled?.study?.validUntil);
    return !Number.isFinite(until) || Date.now() < until;
}

try {
    if (browserAPI.tabs?.onRemoved && typeof browserAPI.tabs.onRemoved.addListener === 'function') {
        browserAPI.tabs.onRemoved.addListener((tabId) => {
            clearSessionPinCacheForTab(tabId);
            void wakeImportedChannelEnrichment();
        });
    }
} catch (e) {
}

function compareSemver(a = '', b = '') {
    const toParts = (value) => String(value || '')
        .trim()
        .split('.')
        .map(part => parseInt(part, 10))
        .map(num => (Number.isFinite(num) ? num : 0));
    const ap = toParts(a);
    const bp = toParts(b);
    const len = Math.max(ap.length, bp.length, 3);
    for (let i = 0; i < len; i++) {
        const av = ap[i] || 0;
        const bv = bp[i] || 0;
        if (av > bv) return 1;
        if (av < bv) return -1;
    }
    return 0;
}

function isVersionAtLeast(version, minimum) {
    return compareSemver(version, minimum) >= 0;
}

function applyQuickBlockDefaultMigrationOnce({ previousVersion = '', isInstall = false } = {}) {
    return new Promise((resolve) => {
        browserAPI.storage.local.get([FT_PROFILES_V4_KEY, QUICK_BLOCK_DEFAULT_MIGRATION_KEY, 'showQuickBlockButton'], (items) => {
            try {
                if (items?.[QUICK_BLOCK_DEFAULT_MIGRATION_KEY]) {
                    resolve(false);
                    return;
                }

                // Apply only on install or when moving from pre-v3.2.7 to v3.2.7+.
                const shouldApplyByVersion = isInstall
                    || !previousVersion
                    || compareSemver(previousVersion, QUICK_BLOCK_DEFAULT_TARGET_VERSION) < 0;
                if (!shouldApplyByVersion || !isVersionAtLeast(CURRENT_VERSION, QUICK_BLOCK_DEFAULT_TARGET_VERSION)) {
                    resolve(false);
                    return;
                }

                const updates = {
                    [QUICK_BLOCK_DEFAULT_MIGRATION_KEY]: true,
                    showQuickBlockButton: true
                };

                const profilesV4 = items?.[FT_PROFILES_V4_KEY];
                if (profilesV4 && typeof profilesV4 === 'object' && profilesV4.profiles && typeof profilesV4.profiles === 'object') {
                    const nextProfiles = {};
                    for (const [profileId, rawProfile] of Object.entries(profilesV4.profiles)) {
                        const profile = (rawProfile && typeof rawProfile === 'object') ? rawProfile : {};
                        const settings = (profile.settings && typeof profile.settings === 'object' && !Array.isArray(profile.settings))
                            ? profile.settings
                            : {};
                        nextProfiles[profileId] = {
                            ...profile,
                            settings: {
                                ...settings,
                                showQuickBlockButton: true
                            }
                        };
                    }
                    updates[FT_PROFILES_V4_KEY] = {
                        ...profilesV4,
                        profiles: nextProfiles
                    };
                }

                browserAPI.storage.local.set(updates, () => resolve(true));
            } catch (e) {
                browserAPI.storage.local.set({ [QUICK_BLOCK_DEFAULT_MIGRATION_KEY]: true }, () => resolve(false));
            }
        });
    });
}

function applyKeywordCommentsScopeMigrationOnce() {
    return new Promise((resolve) => {
        browserAPI.storage.local.get([
            KEYWORD_COMMENTS_SCOPE_MIGRATION_KEY,
            FT_PROFILES_V4_KEY,
            'uiKeywords',
            'filterChannels',
            'filterComments',
            'hideAllComments'
        ], (items) => {
            try {
                if (items?.[KEYWORD_COMMENTS_SCOPE_MIGRATION_KEY]) {
                    resolve(false);
                    return;
                }

                const updates = { [KEYWORD_COMMENTS_SCOPE_MIGRATION_KEY]: true };
                const migrateKeywordList = (list, commentsEnabled) => {
                    if (!Array.isArray(list)) return list;
                    if (commentsEnabled) return list;
                    return list.map(entry => {
                        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
                        return { ...entry, comments: false };
                    });
                };
                const migrateChannelList = (list, commentsEnabled) => {
                    if (!Array.isArray(list)) return list;
                    if (commentsEnabled) return list;
                    return list.map(entry => {
                        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
                        return { ...entry, filterAllComments: false };
                    });
                };
                const sanitizeSettings = (settings = {}) => {
                    const next = { ...settings };
                    delete next.filterComments;
                    return next;
                };

                const legacyRootCommentsEnabled = items?.hideAllComments ? false : items?.filterComments === true;
                if (Array.isArray(items?.uiKeywords)) {
                    updates.uiKeywords = migrateKeywordList(items.uiKeywords, legacyRootCommentsEnabled);
                }
                if (Array.isArray(items?.filterChannels)) {
                    updates.filterChannels = migrateChannelList(items.filterChannels, legacyRootCommentsEnabled);
                }
                updates.filterComments = false;

                const profilesV4 = items?.[FT_PROFILES_V4_KEY];
                if (profilesV4 && typeof profilesV4 === 'object' && profilesV4.profiles && typeof profilesV4.profiles === 'object') {
                    const nextProfiles = {};
                    for (const [profileId, rawProfile] of Object.entries(profilesV4.profiles)) {
                        const profile = rawProfile && typeof rawProfile === 'object' ? rawProfile : {};
                        const settings = profile.settings && typeof profile.settings === 'object' && !Array.isArray(profile.settings)
                            ? profile.settings
                            : {};
                        const main = profile.main && typeof profile.main === 'object' && !Array.isArray(profile.main)
                            ? profile.main
                            : {};
                        const commentsEnabled = settings.hideComments ? false : settings.filterComments === true;

                        nextProfiles[profileId] = {
                            ...profile,
                            settings: sanitizeSettings(settings),
                            main: {
                                ...main,
                                channels: migrateChannelList(main.channels, commentsEnabled),
                                keywords: migrateKeywordList(main.keywords, commentsEnabled),
                                whitelistChannels: migrateChannelList(main.whitelistChannels, commentsEnabled),
                                whitelistKeywords: migrateKeywordList(main.whitelistKeywords, commentsEnabled)
                            }
                        };
                    }
                    updates[FT_PROFILES_V4_KEY] = {
                        ...profilesV4,
                        profiles: nextProfiles
                    };
                }

                browserAPI.storage.local.set(updates, () => resolve(true));
            } catch (e) {
                browserAPI.storage.local.set({ [KEYWORD_COMMENTS_SCOPE_MIGRATION_KEY]: true, filterComments: false }, () => resolve(false));
            }
        });
    });
}

function applyAdvertVoidDefaultMigrationOnce() {
    return new Promise((resolve) => {
        browserAPI.storage.local.get([
            ADVERT_VOID_DEFAULT_MIGRATION_KEY,
            FT_PROFILES_V4_KEY
        ], (items) => {
            try {
                if (items?.[ADVERT_VOID_DEFAULT_MIGRATION_KEY]) {
                    resolve(false);
                    return;
                }

                const updates = {
                    [ADVERT_VOID_DEFAULT_MIGRATION_KEY]: true,
                    hideSponsoredCards: true
                };
                const profilesV4 = items?.[FT_PROFILES_V4_KEY];
                if (profilesV4 && typeof profilesV4 === 'object' && profilesV4.profiles && typeof profilesV4.profiles === 'object') {
                    const nextProfiles = {};
                    for (const [profileId, rawProfile] of Object.entries(profilesV4.profiles)) {
                        const profile = safeObject(rawProfile);
                        nextProfiles[profileId] = {
                            ...profile,
                            settings: {
                                ...safeObject(profile.settings),
                                hideSponsoredCards: true
                            }
                        };
                    }
                    updates[FT_PROFILES_V4_KEY] = {
                        ...profilesV4,
                        profiles: nextProfiles
                    };
                }

                browserAPI.storage.local.set(updates, () => resolve(true));
            } catch (e) {
                browserAPI.storage.local.set({
                    [ADVERT_VOID_DEFAULT_MIGRATION_KEY]: true,
                    hideSponsoredCards: true
                }, () => resolve(false));
            }
        });
    });
}

function schedulePostBlockEnrichment(channel, profile = 'main', metadata = {}) {
    const source = typeof metadata?.source === 'string' ? metadata.source.trim() : '';
    const normalizedSource = source.toLowerCase();
    const importedSource = normalizedSource === 'import'
        || normalizedSource === 'managed_channel_list'
        || normalizedSource === 'blocktube'
        || normalizedSource === 'blocktube-channel-name';
    // Imported-list work is explicitly paced by StateManager's persisted
    // queue. Do not let an import task also enter the ordinary post-block
    // queue, otherwise one imported ID would schedule a second lookup at the
    // normal 3.5s cadence.
    if (source === 'postBlockEnrichment' || metadata?.enrichmentFromImport === true || importedSource || normalizedSource === 'postblockenrichment') return;

    const topicFlag = channel?.topicChannel === true || metadata?.topicChannel === true;
    if (topicFlag) return;

    const id = typeof channel?.id === 'string' ? channel.id.trim() : '';
    if (!id || !id.toUpperCase().startsWith('UC')) return;

    const key = `${profile === 'kids' ? 'kids' : 'main'}:${id.toLowerCase()}`;
    const now = Date.now();
    const lastAttempt = postBlockEnrichmentAttempted.get(key) || 0;
    const forceEnrichment = metadata?.forceEnrichment === true;
    if (!forceEnrichment && now - lastAttempt < 6 * 60 * 60 * 1000) return;

    const name = typeof channel?.name === 'string' ? channel.name.trim() : '';
    const handle = typeof channel?.handle === 'string' ? channel.handle.trim() : '';
    const customUrl = typeof channel?.customUrl === 'string' ? channel.customUrl.trim() : '';
    const logo = typeof channel?.logo === 'string' ? channel.logo.trim() : '';

    const needsEnrichment = ((!handle && !customUrl) || !logo || !name);
    if (!needsEnrichment) return;

    if (pendingPostBlockEnrichments.has(key) || queuedPostBlockEnrichmentKeys.has(key)) return;
    postBlockEnrichmentAttempted.set(key, now);
    queuedPostBlockEnrichmentKeys.add(key);

    const delayMs = 3500 + Math.floor(Math.random() * 750);

    const enrichmentMetadata = {
        source: 'postBlockEnrichment'
    };
    const videoId = typeof metadata?.videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(metadata.videoId.trim())
        ? metadata.videoId.trim()
        : (typeof channel?.videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(channel.videoId.trim()) ? channel.videoId.trim() : '');
    if (videoId) enrichmentMetadata.videoId = videoId;
    if (metadata?.videoTitleHint) enrichmentMetadata.videoTitleHint = metadata.videoTitleHint;
    if (channel?.videoTitleHint && !enrichmentMetadata.videoTitleHint) enrichmentMetadata.videoTitleHint = channel.videoTitleHint;
    if (metadata?.expectedChannelName) enrichmentMetadata.expectedChannelName = metadata.expectedChannelName;

    const run = postBlockEnrichmentWorker
        .then(() => new Promise(resolve => setTimeout(resolve, delayMs)))
        .then(() => handleAddFilteredChannel(
            id,
            false,
            null,
            null,
            enrichmentMetadata,
            profile === 'kids' ? 'kids' : 'main',
            ''
        ))
        .catch(() => {
        })
        .finally(() => {
            pendingPostBlockEnrichments.delete(key);
            queuedPostBlockEnrichmentKeys.delete(key);
        });

    postBlockEnrichmentWorker = run.catch(() => {
    });
    pendingPostBlockEnrichments.set(key, run);
}

// "Filter all": the word and key follow Android FilterPayloadCompiler (channelKeywordWord and
// channelKey), shared in js/shared/identity.js so both platforms derive the same word.
function getChannelDerivedKeywordRef(channel) {
    const shared = globalThis.FilterTubeIdentity?.channelFilterAllKey;
    return typeof shared === 'function' ? shared(channel) : '';
}

function getChannelDerivedKeywordWord(channel) {
    const shared = globalThis.FilterTubeIdentity?.channelFilterAllWord;
    return typeof shared === 'function' ? shared(channel) : '';
}

function parsePackedChannelKeywordSource(sourceValue) {
    const raw = typeof sourceValue === 'string' ? sourceValue.trim() : '';
    if (!raw.toLowerCase().startsWith('channel:')) return null;
    const ref = raw.slice(raw.indexOf(':') + 1).split('|')[0].trim().toLowerCase();
    return ref ? { source: 'channel', channelRef: ref } : null;
}

function syncStoredMainKeywordsWithChannels(existingKeywords, channels) {
    const currentKeywords = Array.isArray(existingKeywords) ? existingKeywords : [];
    const currentChannels = Array.isArray(channels) ? channels : [];

    const activeChannelKeys = new Set();
    const channelKeywordMap = new Map();

    currentChannels.forEach(channel => {
        if (!channel || channel.filterAll !== true) return;
        const channelRef = getChannelDerivedKeywordRef(channel);
        const word = getChannelDerivedKeywordWord(channel);
        if (!channelRef || !word) return;

        activeChannelKeys.add(channelRef);
        channelKeywordMap.set(channelRef, {
            word,
            exact: true,
            semantic: false,
            source: 'channel',
            channelRef,
            comments: (typeof channel.filterAllComments === 'boolean') ? channel.filterAllComments : true,
            addedAt: channel.addedAt || Date.now()
        });
    });

    const synced = [];
    currentKeywords.forEach(entry => {
        if (!entry) return;

        if (typeof entry !== 'object' || Array.isArray(entry)) {
            synced.push(entry);
            return;
        }

        const packedSource = parsePackedChannelKeywordSource(entry.source);
        if (packedSource) {
            entry = {
                ...entry,
                source: 'channel',
                channelRef: entry.channelRef || packedSource.channelRef
            };
        }

        if (entry.source !== 'channel') {
            synced.push(entry);
            return;
        }

        const channelRef = typeof entry.channelRef === 'string' ? entry.channelRef : '';
        if (!channelRef || !activeChannelKeys.has(channelRef)) {
            return;
        }

        const nextKeyword = channelKeywordMap.get(channelRef);
        if (nextKeyword) {
            synced.push({
                ...entry,
                word: nextKeyword.word,
                exact: true,
                semantic: false,
                source: 'channel',
                channelRef,
                comments: nextKeyword.comments,
                addedAt: entry.addedAt || nextKeyword.addedAt
            });
            activeChannelKeys.delete(channelRef);
            return;
        }

        synced.push(entry);
    });

    activeChannelKeys.forEach(channelRef => {
        const nextKeyword = channelKeywordMap.get(channelRef);
        if (nextKeyword) {
            synced.push(nextKeyword);
        }
    });

    return synced;
}

// Deep link into the tab-view dashboard; query param avoids hash-only navigation
// so we can reliably parse intent even when hash stripping occurs.
const DASHBOARD_PAGE_URL = browserAPI.runtime.getURL('html/tab-view.html');
const WHATS_NEW_PAGE_URL = browserAPI.runtime.getURL('html/tab-view.html?view=whatsnew');
const RELEASE_NOTES_TEMPLATE = {
    headline: 'FilterTube just updated',
    body: 'Open the dashboard → What’s New tab to see the latest highlights.',
    link: WHATS_NEW_PAGE_URL,
    ctaLabel: 'Open What’s New'
};
let releaseNotesCache = null;
let compiledSettingsCache = { main: null, kids: null };

let channelMapCache = null;
let channelMapLoadPromise = null;
let channelMapFlushPromise = Promise.resolve();
let channelMapFlushTimer = null;
const pendingChannelMapUpdates = new Map();

let videoChannelMapCache = null;
let videoChannelMapLoadPromise = null;
let videoChannelMapFlushPromise = Promise.resolve();
let videoChannelMapFlushTimer = null;
const pendingVideoChannelMapUpdates = new Map();

let videoMetaMapCache = null;
let videoMetaMapLoadPromise = null;
let videoMetaMapFlushPromise = Promise.resolve();
let videoMetaMapFlushTimer = null;
const pendingVideoMetaMapUpdates = new Map();

let autoBackupTimer = null;
let pendingAutoBackupTrigger = null;
let pendingAutoBackupOptions = null;

const MANAGED_TIME_USAGE_STORAGE_KEY = 'ftManagedTimeUsageV1';
const MANAGED_TIME_USAGE_SCHEMA = 'filtertube_managed_time_usage';
const MANAGED_ACTION_HISTORY_SCHEMA = 'filtertube_managed_action_history';
const MANAGED_ACTION_HISTORY_LIMIT = 500;
const MANAGED_ACTION_HISTORY_DAY_MS = 24 * 60 * 60 * 1000;
const MANAGED_ACTION_HISTORY_ACCEPTED_RETENTION_MS = 30 * MANAGED_ACTION_HISTORY_DAY_MS;
const MANAGED_ACTION_HISTORY_PROTECTED_RETENTION_MS = 90 * MANAGED_ACTION_HISTORY_DAY_MS;
const MANAGED_ACTION_HISTORY_PROTECTED_RESULTS = new Set(['rejected', 'conflict', 'failed_auth', 'expired_session', 'cleared_by_admin']);
const MANAGED_ACTION_HISTORY_PROTECTED_ACTIONS = new Set(['trust_link.revoke', 'trust_link.key_revoke', 'managed_signing_key.rotate', 'admin_session.failed_unlock', 'admin_session.lock', 'policy.time_limit.update', 'policy.time_limit.request_extra', 'policy.viewing_space.update', 'policy.channel_list.import', 'policy.channel_list.remove', 'policy.channel_list.check', 'policy.channel_list.refresh', 'policy.channel_list.pause', 'policy.channel_list.resume', 'remote_policy.source_push']);
const MANAGED_ACTION_HISTORY_SUMMARY_PRIVACY_SCHEMA = 'filtertube_managed_action_history_summary_privacy';
const MANAGED_ACTION_HISTORY_ENCRYPTED_SUMMARY_SCHEMA = 'filtertube_managed_action_history_encrypted_summary';
const MANAGED_ACTION_HISTORY_SAFE_LABELS = Object.freeze({
    'policy.time_limit.request_extra': 'Extra time requested',
    'policy.time_limit.update': 'Time limit policy changed',
    'policy.viewing_space.update': 'Viewing space policy changed',
    'admin_session.failed_unlock': 'Admin unlock failed',
    'admin_session.lock': 'Admin session locked',
    'trust_link.revoke': 'Trusted link removed',
    'trust_link.key_revoke': 'Trusted link key revoked',
    'managed_signing_key.rotate': 'Managed signing key rotated',
    'remote_policy.source_push': 'Parent policy push'
});
const MANAGED_ACTION_HISTORY_SUMMARY_SAFE_NUMBER_KEYS = new Set([
    'clearedAcceptedRows',
    'consumedSeconds',
    'dailyBudgetSeconds',
    'deliveredCount',
    'failedCount',
    'changedCount',
    'addedCount',
    'duplicateCount',
    'kidsRuleCount',
    'listEntryCount',
    'linkCount',
    'liveSentCount',
    'localNetworkDeliveredCount',
    'mainRuleCount',
    'mailboxUploadedCount',
    'mailboxPurgedCount',
    'noLinkCount',
    'nextKeyVersion',
    'parentGrantSeconds',
    'providerMissingCount',
    'previousKeyVersion',
    'protectedRows',
    'removedCount',
    'remoteFailedAttemptLimit',
    'remoteFailedAttempts',
    'removedScopeCount',
    'revokedLinkCount',
    'retainedProtectedRows',
    'retryAt',
    'remainingSeconds',
    'ruleCount',
    'selectedProfileCount',
    'sentCount',
    'skippedCount',
    'targetCount',
    'totalCount'
]);
const MANAGED_ACTION_HISTORY_SUMMARY_SAFE_BOOLEAN_KEYS = new Set([
    'hasPolicy',
    'hasTimeLimit',
    'kidsEnabled',
    'localNetworkConfigured',
    'mainEnabled',
    'mailboxConfigured',
    'rateLimited',
    'redacted'
]);
const MANAGED_ACTION_HISTORY_SUMMARY_SAFE_STRING_KEYS = new Set([
    'endpointHost',
    'label',
    'scope',
    'deliveryStatus',
    'dateKey',
    'profileName',
    'surface',
    'timezone',
    'transport'
]);
const MANAGED_ACTION_HISTORY_SUMMARY_SAFE_STRING_ARRAY_KEYS = new Set([
    'removedScopes',
    'transports'
]);
const MANAGED_ACTION_HISTORY_ENCRYPTED_SUMMARY_FORBIDDEN_KEYS = new Set([
    'channels',
    'keywords',
    'label',
    'operations',
    'payload',
    'plaintext',
    'plaintextValue',
    'ruleValue',
    'summary',
    'videoIds'
]);
const MANAGED_TIME_PARENT_REQUEST_COOLDOWN_MS = 5 * 60 * 1000;
const MANAGED_TIME_HEARTBEAT_STALE_MS = 8000;
const MANAGED_TIME_MAX_HEARTBEAT_DELTA_SECONDS = 10;
const managedTimeActiveScopes = new Map();
const managedTimeUnconfirmedScopes = new Map();
let managedTimeAccountingGeneration = 0;
let managedTimeUsageTransaction = Promise.resolve();

// All profile/day rows share one storage value. Keep its complete read/modify/
// write transaction serial, including failures, rather than locking each row.
function managedTimeStorage(method, value) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (result, error) => {
            if (settled) return;
            settled = true;
            if (error) reject(new Error(error.message || String(error)));
            else resolve(result);
        };
        try {
            const pending = IS_FIREFOX
                ? browserAPI.storage.local[method](value)
                : browserAPI.storage.local[method](value, result => finish(result, browserAPI.runtime?.lastError));
            if (pending && typeof pending.then === 'function') pending.then(result => finish(result), error => finish(null, error));
        } catch (error) { finish(null, error); }
    });
}

function managedTimePolicyStillCurrent(data, profileId, policy) {
    const root = data?.[FT_PROFILES_V4_KEY];
    if (!isValidProfilesV4(root) || normalizeString(root.activeProfileId) !== profileId) return false;
    const profile = safeObject(safeObject(root.profiles)[profileId]);
    const current = normalizeManagedTimeLimitPolicy(safeObject(profile.settings).timeLimitPolicy);
    return current?.enabled === true && JSON.stringify(current) === JSON.stringify(policy);
}

function invalidateManagedTimeAccountingForProfileChange(change) {
    if (!change) return;
    const identity = root => {
        const profileId = normalizeString(root?.activeProfileId);
        const profile = safeObject(safeObject(root?.profiles)[profileId]);
        return JSON.stringify([profileId, normalizeManagedTimeLimitPolicy(safeObject(profile.settings).timeLimitPolicy)]);
    };
    if (identity(change.oldValue) === identity(change.newValue)) return;
    managedTimeAccountingGeneration += 1;
    managedTimeActiveScopes.clear();
    managedTimeUnconfirmedScopes.clear();
}

function classifyManagedTimeLimitRoute(rawUrl) {
    try {
        const parsed = new URL(rawUrl || '');
        const host = String(parsed.hostname || '').toLowerCase();
        if (host === 'youtubekids.com' || host.endsWith('.youtubekids.com')) {
            return { surface: 'kids', host };
        }
        if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
            return { surface: 'main', host };
        }
    } catch (e) {
    }
    return { surface: 'external', host: '' };
}

function managedTimeLimitDateKey(timestamp, timezone) {
    const tz = normalizeString(timezone) || 'Etc/UTC';
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(new Date(timestamp));
        const get = type => normalizeString(parts.find(part => part.type === type)?.value);
        const year = get('year');
        const month = get('month');
        const day = get('day');
        if (year && month && day) return `${year}-${month}-${day}`;
    } catch (e) {
    }
    return new Date(timestamp).toISOString().slice(0, 10);
}

function managedTimeLimitUsageKey(profileId, dateKey) {
    return `${normalizeString(profileId) || DEFAULT_PROFILE_ID}:${normalizeString(dateKey) || 'unknown'}`;
}

function managedTimeLimitTotalBudgetSeconds(policy, now) {
    const baseBudget = normalizeNonNegativeInteger(policy?.dailyBudgetSeconds) || 0;
    const graceSeconds = normalizeNonNegativeInteger(policy?.graceSeconds) || 0;
    const grant = safeObject(policy?.parentGrant);
    const grantSeconds = grant.enabled === true
        && normalizeNonNegativeInteger(grant.expiresAt) != null
        && grant.expiresAt > now
        ? (normalizeNonNegativeInteger(grant.extraSeconds) || 0)
        : 0;
    return baseBudget + graceSeconds + grantSeconds;
}

function normalizeManagedTimeUsageStore(value) {
    const raw = safeObject(value);
    const rows = safeObject(raw.rows);
    return {
        schema: MANAGED_TIME_USAGE_SCHEMA,
        version: 1,
        rows
    };
}

function pruneManagedTimeUsageRows(rows, limit = 240) {
    const entries = Object.entries(safeObject(rows));
    if (entries.length <= limit) return rows;
    return Object.fromEntries(
        entries
            .sort((a, b) => (normalizeNonNegativeInteger(safeObject(b[1]).updatedAt) || 0) - (normalizeNonNegativeInteger(safeObject(a[1]).updatedAt) || 0))
            .slice(0, limit)
    );
}

function getManagedActionHistoryRowTimeForBackground(row) {
    const item = safeObject(row);
    for (const key of ['receivedAt', 'issuedAt', 'createdAt']) {
        const value = normalizeNonNegativeInteger(item[key]);
        if (value != null) return value;
    }
    const orderKey = normalizeString(item.orderKey);
    const match = orderKey.match(/(\d{12,})$/);
    if (match) {
        const value = normalizeNonNegativeInteger(match[1]);
        if (value != null) return value;
    }
    return null;
}

function getManagedActionHistoryRetentionMsForBackground(row) {
    const item = safeObject(row);
    const result = normalizeString(item.result);
    const actionType = normalizeString(item.actionType);
    if (
        MANAGED_ACTION_HISTORY_PROTECTED_RESULTS.has(result) ||
        MANAGED_ACTION_HISTORY_PROTECTED_ACTIONS.has(actionType)
    ) {
        return MANAGED_ACTION_HISTORY_PROTECTED_RETENTION_MS;
    }
    return MANAGED_ACTION_HISTORY_ACCEPTED_RETENTION_MS;
}

function sanitizeManagedActionHistorySummaryValueForBackground(key, value) {
    if (MANAGED_ACTION_HISTORY_SUMMARY_SAFE_NUMBER_KEYS.has(key)) {
        const numeric = Number(value);
        return Number.isFinite(numeric) ? Math.max(0, Math.floor(numeric)) : null;
    }
    if (MANAGED_ACTION_HISTORY_SUMMARY_SAFE_BOOLEAN_KEYS.has(key)) {
        return value === true;
    }
    if (MANAGED_ACTION_HISTORY_SUMMARY_SAFE_STRING_KEYS.has(key)) {
        const normalized = normalizeString(value);
        return normalized ? normalized.slice(0, 160) : null;
    }
    if (MANAGED_ACTION_HISTORY_SUMMARY_SAFE_STRING_ARRAY_KEYS.has(key)) {
        const items = safeArray(value)
            .map(item => normalizeString(item))
            .filter(Boolean)
            .map(item => item.replace(/[^a-zA-Z0-9_.:-]+/g, '_').slice(0, 64))
            .filter(Boolean)
            .slice(0, 12);
        return items.length ? items : null;
    }
    return null;
}

function sanitizeManagedEncryptedSummaryTokenForBackground(value, maxLength) {
    const normalized = normalizeString(value);
    if (!normalized || normalized.length > maxLength) return '';
    return /^[a-zA-Z0-9_.:+/=-]+$/.test(normalized) ? normalized : '';
}

function sanitizeManagedActionHistoryEncryptedSummaryForBackground(value) {
    const root = safeObject(value);
    if (root.schema !== MANAGED_ACTION_HISTORY_ENCRYPTED_SUMMARY_SCHEMA) return null;
    for (const key of Object.keys(root)) {
        if (MANAGED_ACTION_HISTORY_ENCRYPTED_SUMMARY_FORBIDDEN_KEYS.has(key)) return null;
    }
    const cipherSuite = sanitizeManagedEncryptedSummaryTokenForBackground(root.cipherSuite || root.algorithm, 80);
    const keyId = sanitizeManagedEncryptedSummaryTokenForBackground(root.keyId || root.wrappingKeyId, 128);
    const nonce = sanitizeManagedEncryptedSummaryTokenForBackground(root.nonce || root.iv, 256);
    const ciphertext = sanitizeManagedEncryptedSummaryTokenForBackground(root.ciphertext, 4096);
    const ciphertextHash = sanitizeManagedEncryptedSummaryTokenForBackground(root.ciphertextHash || root.hash, 160);
    if (!cipherSuite || !keyId || !nonce || !ciphertext || !ciphertextHash) return null;
    const createdAt = normalizeNonNegativeInteger(root.createdAt);
    return {
        schema: MANAGED_ACTION_HISTORY_ENCRYPTED_SUMMARY_SCHEMA,
        version: 1,
        cipherSuite,
        keyId,
        nonce,
        ciphertext,
        ciphertextHash,
        ...(createdAt ? { createdAt } : {})
    };
}

function sanitizeManagedActionHistorySummaryForBackground(summary, actionType, sensitive) {
    const root = safeObject(summary);
    const safeLabel = MANAGED_ACTION_HISTORY_SAFE_LABELS[actionType] || actionType || 'Managed action';
    const next = {
        redacted: true,
        label: sensitive === true ? safeLabel : (normalizeString(root.label) || safeLabel).slice(0, 160)
    };
    Object.entries(root).forEach(([key, value]) => {
        if (key === 'label' || key === 'redacted' || key === 'summaryPrivacy' || key === 'encryptedSummary') return;
        const sanitized = sanitizeManagedActionHistorySummaryValueForBackground(key, value);
        if (sanitized == null) return;
        next[key] = sanitized;
    });
    const encryptedSummary = sanitizeManagedActionHistoryEncryptedSummaryForBackground(root.encryptedSummary);
    if (encryptedSummary) {
        next.encryptedSummary = encryptedSummary;
    }
    next.summaryPrivacy = {
        schema: MANAGED_ACTION_HISTORY_SUMMARY_PRIVACY_SCHEMA,
        version: 1,
        redacted: true,
        encrypted: !!encryptedSummary,
        plaintextPolicy: encryptedSummary
            ? 'safe_counts_status_transport_and_ciphertext_only'
            : 'safe_counts_status_and_transport_only'
    };
    return next;
}

function sanitizeManagedActionHistoryRowForBackground(row) {
    const root = safeObject(row);
    const actionType = normalizeString(root.actionType);
    const sensitive = root.sensitive !== false;
    return {
        ...root,
        schema: MANAGED_ACTION_HISTORY_SCHEMA,
        version: 1,
        actionType,
        scope: normalizeString(root.scope) || 'policy',
        result: normalizeString(root.result) || 'unknown',
        reason: normalizeString(root.reason) || null,
        sensitive,
        summary: sanitizeManagedActionHistorySummaryForBackground(root.summary, actionType, sensitive)
    };
}

function pruneManagedActionHistoryRowsForBackground(rows, now = nowTs()) {
    return safeArray(rows)
        .filter(row => safeObject(row).schema === MANAGED_ACTION_HISTORY_SCHEMA)
        .map(sanitizeManagedActionHistoryRowForBackground)
        .filter((row) => {
            const timestamp = getManagedActionHistoryRowTimeForBackground(row);
            if (timestamp == null) return true;
            return now - timestamp < getManagedActionHistoryRetentionMsForBackground(row);
        })
        .slice(-MANAGED_ACTION_HISTORY_LIMIT);
}

function appendManagedActionHistoryRowsForBackground(profile, rows) {
    return pruneManagedActionHistoryRowsForBackground([
        ...safeArray(profile?.managedActionHistory)
            .filter(row => safeObject(row).schema === MANAGED_ACTION_HISTORY_SCHEMA),
        ...safeArray(rows)
            .filter(row => safeObject(row).schema === MANAGED_ACTION_HISTORY_SCHEMA)
    ]);
}

function shouldSuppressManagedTimeParentRequest(profile, { now, dateKey, policyRevision, policyHash }) {
    const rows = safeArray(profile?.managedActionHistory);
    for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = safeObject(rows[index]);
        if (normalizeString(row.schema) !== MANAGED_ACTION_HISTORY_SCHEMA) continue;
        if (normalizeString(row.actionType) !== 'policy.time_limit.request_extra') continue;
        if (normalizeString(row.scope) !== 'time_limits') continue;
        if (normalizeString(row.result) !== 'requested') continue;
        if ((normalizeNonNegativeInteger(row.revision) || 0) !== policyRevision) continue;
        if (normalizeString(row.policyHash) !== policyHash) continue;
        const summary = safeObject(row.summary);
        if (normalizeString(summary.dateKey) !== dateKey) continue;
        const receivedAt = normalizeNonNegativeInteger(row.receivedAt) || 0;
        return receivedAt > 0 && now - receivedAt < MANAGED_TIME_PARENT_REQUEST_COOLDOWN_MS;
    }
    return false;
}

async function recordManagedTimeLimitParentRequest({ profileId, profileName, policy, route, dateKey, consumedSeconds, totalBudgetSeconds, remainingSeconds }) {
    const targetProfileId = normalizeString(profileId);
    if (!targetProfileId || !policy) return { ok: false, reason: 'missing_request_target' };
    const storage = await storageGet([FT_PROFILES_V4_KEY]);
    let profilesV4 = storage?.[FT_PROFILES_V4_KEY];
    if (!isValidProfilesV4(profilesV4)) {
        try {
            profilesV4 = buildProfilesV4FromLegacyState(storage, {});
        } catch (e) {
            profilesV4 = null;
        }
    }
    if (!isValidProfilesV4(profilesV4)) return { ok: false, reason: 'profiles_unavailable' };
    const profiles = { ...safeObject(profilesV4.profiles) };
    const profile = safeObject(profiles[targetProfileId]);
    if (!profile || Object.keys(profile).length === 0) return { ok: false, reason: 'target_profile_missing' };
    const now = nowTs();
    const revision = normalizeNonNegativeInteger(policy.policyRevision) || 0;
    const policyHash = normalizeString(policy.policyHash);
    if (!revision || !policyHash) return { ok: false, reason: 'missing_policy_identity' };
    if (shouldSuppressManagedTimeParentRequest(profile, { now, dateKey, policyRevision: revision, policyHash })) {
        return { ok: true, recorded: false, reason: 'recent_request_already_recorded' };
    }
    const safeSurface = normalizeString(route?.surface) === 'kids' ? 'kids' : 'main';
    const row = {
        rowId: `managed-time-request-${targetProfileId}-${revision}-${dateKey}-${now}`,
        schema: MANAGED_ACTION_HISTORY_SCHEMA,
        version: 1,
        actorProfileId: targetProfileId,
        actorDeviceId: 'protected-runtime',
        targetProfileId,
        trustedLinkId: null,
        actionType: 'policy.time_limit.request_extra',
        scope: 'time_limits',
        revision,
        policyHash,
        result: 'requested',
        reason: 'protected_user_timeout_request',
        receivedAt: now,
        issuedAt: now,
        orderKey: `request:${String(revision).padStart(6, '0')}:${dateKey}:${now}`,
        summary: {
            redacted: true,
            label: 'Extra time requested',
            dateKey,
            surface: safeSurface,
            profileName: normalizeString(profileName) || 'Protected profile',
            dailyBudgetSeconds: normalizeNonNegativeInteger(totalBudgetSeconds) || 0,
            consumedSeconds: normalizeNonNegativeInteger(consumedSeconds) || 0,
            remainingSeconds: normalizeNonNegativeInteger(remainingSeconds) || 0
        },
        sensitive: true
    };
    profiles[targetProfileId] = {
        ...profile,
        managedActionHistory: appendManagedActionHistoryRowsForBackground(profile, [row])
    };
    await browserAPI.storage.local.set({
        [FT_PROFILES_V4_KEY]: {
            ...profilesV4,
            schemaVersion: 4,
            profiles
        }
    });
    return { ok: true, recorded: true, reason: '' };
}

async function handleManagedTimeLimitHeartbeat(request, sender, sendResponse) {
    const run = async () => {
        try {
            const now = nowTs();
            const accountingGeneration = managedTimeAccountingGeneration;
            const requestPolicy = normalizeManagedTimeLimitPolicy(request?.policy);
            if (!requestPolicy || requestPolicy.enabled !== true) {
                sendResponse?.({ ok: true, enforced: false, reason: 'disabled_policy_no_work' });
                return;
            }

            // Prefer the matched content-script frame URL so a YouTube embed inside
            // an external page is governed as YouTube rather than as its parent tab.
            const route = classifyManagedTimeLimitRoute(sender?.url || request?.href || sender?.tab?.url || '');
            if (route.surface === 'external') {
                sendResponse?.({ ok: true, enforced: false, reason: 'external_route_no_work' });
                return;
            }

            const compiledSettings = await getCompiledSettings(sender, route.surface, false);
            const compiledPolicy = normalizeManagedTimeLimitPolicy(compiledSettings?.managedTimeLimitPolicy);
            if (!compiledPolicy || compiledPolicy.enabled !== true) {
                const data = await managedTimeStorage('get', [FT_PROFILES_V4_KEY]);
                const root = data?.[FT_PROFILES_V4_KEY];
                const activeId = normalizeString(compiledSettings?.activeProfileId);
                const profile = safeObject(safeObject(root?.profiles)[activeId]);
                const currentPolicy = normalizeManagedTimeLimitPolicy(safeObject(profile.settings).timeLimitPolicy);
                if (accountingGeneration === managedTimeAccountingGeneration && isValidProfilesV4(root)
                    && root.activeProfileId === activeId && currentPolicy?.enabled !== true) {
                    managedTimeActiveScopes.clear();
                    managedTimeUnconfirmedScopes.clear();
                }
                sendResponse?.({ ok: true, enforced: false, reason: 'active_profile_policy_absent_no_work' });
                return;
            }

            const profileId = normalizeString(compiledSettings.activeProfileId) || normalizeString(compiledSettings.managedTimeLimitPolicy?.profileId);
            if (!profileId) {
                sendResponse?.({ ok: false, enforced: false, error: 'missing_profile_id' });
                return;
            }

            const requestedProfileId = normalizeString(request?.profileId) || normalizeString(request?.policy?.profileId);
            const requestPolicyMatched = (!requestedProfileId || requestedProfileId === profileId)
                && JSON.stringify(requestPolicy) === JSON.stringify(compiledPolicy);
            const policy = compiledPolicy;
            if (!requestPolicyMatched) {
                sendResponse?.({ ok: false, enforced: false, reason: 'active_profile_policy_changed' });
                return;
            }

            const data = await managedTimeStorage('get', [MANAGED_TIME_USAGE_STORAGE_KEY, FT_PROFILES_V4_KEY]);
            if (accountingGeneration !== managedTimeAccountingGeneration || !managedTimePolicyStillCurrent(data, profileId, policy)) {
                sendResponse?.({ ok: false, enforced: false, reason: 'active_profile_policy_changed' });
                return;
            }

            if (policy.validFrom != null && now < policy.validFrom) {
                sendResponse?.({ ok: true, enforced: false, reason: 'future_policy_not_active' });
                return;
            }
            if (policy.validUntil != null && now > policy.validUntil) {
                sendResponse?.({
                    ok: true,
                    enforced: true,
                    timedOut: true,
                    remainingSeconds: 0,
                    consumedSeconds: 0,
                    totalBudgetSeconds: 0,
                    reason: 'expired_policy_requires_parent_revalidation',
                    profileId,
                    profileName: normalizeString(compiledSettings.managedTimeLimitPolicy?.profileName) || 'Protected profile',
                    surface: route.surface,
                    timezone: policy.timezone,
                    resetPolicy: policy.resetPolicy,
                    policyRevision: policy.policyRevision,
                    policyHash: policy.policyHash,
                    policySource: 'compiled_active_profile',
                    requestPolicyMatched
                });
                return;
            }

            const dateKey = managedTimeLimitDateKey(now, policy.timezone);
            const usageKey = managedTimeLimitUsageKey(profileId, dateKey);
            const totalBudgetSeconds = managedTimeLimitTotalBudgetSeconds(policy, now);
            const tabId = Number(sender?.tab?.id);
            const visible = request?.visible === true;
            const focused = request?.focused === true;
            const playing = request?.playing === true;
            const shouldCount = ((visible && focused) || playing) && Number.isFinite(tabId);

            const usageStore = normalizeManagedTimeUsageStore(data?.[MANAGED_TIME_USAGE_STORAGE_KEY]);
            const rows = safeObject(usageStore.rows);
            const existing = safeObject(rows[usageKey]);
            const row = {
                schema: MANAGED_TIME_USAGE_SCHEMA,
                version: 1,
                profileId,
                dateKey,
                consumedSeconds: normalizeNonNegativeInteger(existing.consumedSeconds) || 0,
                updatedAt: normalizeNonNegativeInteger(existing.updatedAt) || now,
                policyRevision: policy.policyRevision,
                policyHash: policy.policyHash,
                lastSurface: route.surface
            };

            let countedSeconds = 0;
            let countDecision = shouldCount ? 'first_active_heartbeat' : 'inactive_heartbeat_no_count';
            const remainingBeforeCount = Math.max(0, totalBudgetSeconds - row.consumedSeconds);
            const policyKey = JSON.stringify(policy);
            const unconfirmed = managedTimeUnconfirmedScopes.get(usageKey);
            if (unconfirmed) {
                // A successful write followed by a failed verification read is
                // reconciled before charging again. Dropped writes retain the
                // original anchor; persisted writes retain their counted time.
                if (unconfirmed.generation === accountingGeneration && unconfirmed.policyKey === policyKey && JSON.stringify(existing) === JSON.stringify(unconfirmed.row)) {
                    if (unconfirmed.nextActive) managedTimeActiveScopes.set(usageKey, unconfirmed.nextActive);
                    else managedTimeActiveScopes.delete(usageKey);
                }
                managedTimeUnconfirmedScopes.delete(usageKey);
            }
            const previousActive = managedTimeActiveScopes.get(usageKey);
            const active = previousActive?.policyKey === policyKey ? previousActive : null;
            let nextActive = active;

            if (shouldCount && remainingBeforeCount > 0) {
                const heartbeatAge = now - active?.lastHeartbeatAt;
                if (active && active.tabId !== tabId && heartbeatAge >= 0 && heartbeatAge < MANAGED_TIME_HEARTBEAT_STALE_MS) {
                    countDecision = 'another_active_tab_recently_counted';
                } else if (active && active.tabId === tabId) {
                    const anchor = normalizeNonNegativeInteger(active.lastCountedAt) ?? now;
                    const elapsed = Math.max(0, now - anchor);
                    countedSeconds = Math.max(
                        0,
                        Math.min(
                            MANAGED_TIME_MAX_HEARTBEAT_DELTA_SECONDS,
                            Math.floor(elapsed / 1000)
                        )
                    );
                    countedSeconds = Math.min(countedSeconds, remainingBeforeCount);
                    row.consumedSeconds += countedSeconds;
                    row.updatedAt = now;
                    countDecision = countedSeconds > 0 ? 'count_single_active_tab' : 'active_heartbeat_no_elapsed_seconds';
                    nextActive = {
                        tabId,
                        lastHeartbeatAt: now,
                        policyKey,
                        // Carry subsecond elapsed time. Long sleep remains capped,
                        // and a backward clock establishes a new local anchor.
                        lastCountedAt: now < anchor || elapsed > MANAGED_TIME_MAX_HEARTBEAT_DELTA_SECONDS * 1000
                            ? now : anchor + countedSeconds * 1000
                    };
                } else {
                    nextActive = {
                        tabId,
                        lastHeartbeatAt: now,
                        policyKey,
                        lastCountedAt: now
                    };
                }
            } else {
                if (active?.tabId === tabId || remainingBeforeCount <= 0) {
                    nextActive = null;
                }
            }

            const windowStillCurrent = () => {
                const at = nowTs();
                return accountingGeneration === managedTimeAccountingGeneration && Number.isFinite(at) && at >= now && managedTimeLimitDateKey(at, policy.timezone) === dateKey
                    && (policy.validUntil == null || at <= policy.validUntil)
                    && managedTimeLimitTotalBudgetSeconds(policy, at) === totalBudgetSeconds;
            };
            const latest = await managedTimeStorage('get', [FT_PROFILES_V4_KEY]);
            if (!managedTimePolicyStillCurrent(latest, profileId, policy) || !windowStillCurrent()) {
                sendResponse?.({ ok: false, enforced: false, reason: 'active_profile_policy_changed' });
                return;
            }
            rows[usageKey] = row;
            const nextUsageStore = {
                schema: MANAGED_TIME_USAGE_SCHEMA,
                version: 1,
                rows: pruneManagedTimeUsageRows(rows)
            };
            // At most one unconfirmed write belongs to the current serialized session.
            managedTimeUnconfirmedScopes.clear();
            managedTimeUnconfirmedScopes.set(usageKey, { generation: accountingGeneration, policyKey, row: { ...row }, nextActive });
            await managedTimeStorage('set', { [MANAGED_TIME_USAGE_STORAGE_KEY]: nextUsageStore });
            const confirmed = await managedTimeStorage('get', [FT_PROFILES_V4_KEY, MANAGED_TIME_USAGE_STORAGE_KEY]);
            if (JSON.stringify(confirmed?.[MANAGED_TIME_USAGE_STORAGE_KEY]) !== JSON.stringify(nextUsageStore)) {
                sendResponse?.({ ok: false, enforced: false, error: 'managed_time_usage_not_persisted' });
                return;
            }
            const remainingSeconds = Math.max(0, totalBudgetSeconds - row.consumedSeconds);
            // Advance the anchor only after reading back the complete saved ledger.
            // Failed or silently dropped writes leave elapsed time for the retry.
            // An authoritative active-profile transition ends the old scope's
            // counting session, while its persisted consumption remains intact.
            managedTimeActiveScopes.clear();
            managedTimeUnconfirmedScopes.clear();
            if (accountingGeneration === managedTimeAccountingGeneration && nextActive && remainingSeconds > 0) managedTimeActiveScopes.set(usageKey, nextActive);
            if (!managedTimePolicyStillCurrent(confirmed, profileId, policy) || !windowStillCurrent()) {
                sendResponse?.({ ok: false, enforced: false, reason: 'active_profile_policy_changed' });
                return;
            }
            sendResponse?.({
                ok: true,
                enforced: true,
                timedOut: remainingSeconds === 0,
                remainingSeconds,
                consumedSeconds: row.consumedSeconds,
                totalBudgetSeconds,
                countedSeconds,
                countDecision,
                dateKey,
                profileId,
                profileName: normalizeString(compiledSettings.managedTimeLimitPolicy?.profileName) || 'Protected profile',
                surface: route.surface,
                timezone: policy.timezone,
                resetPolicy: policy.resetPolicy,
                policyRevision: policy.policyRevision,
                policyHash: policy.policyHash,
                policySource: 'compiled_active_profile',
                requestPolicyMatched
            });
        } catch (e) {
            sendResponse?.({ ok: false, enforced: false, error: e?.message || 'managed_time_limit_failed' });
        }
    };
    const transaction = managedTimeUsageTransaction.then(run, run);
    managedTimeUsageTransaction = transaction.catch(() => {});
    return transaction;
}

async function handleManagedTimeLimitStateQuery(request, sender, sendResponse) {
    try {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ ok: false, enforced: false, error: 'untrusted_sender' });
            return;
        }

        const surface = request?.profileType === 'kids' ? 'kids' : 'main';
        const compiledSettings = await getCompiledSettings(sender, surface, false);
        const policy = normalizeManagedTimeLimitPolicy(compiledSettings?.managedTimeLimitPolicy);
        if (!policy || policy.enabled !== true) {
            sendResponse?.({ ok: true, enforced: false, reason: 'active_profile_policy_absent_no_work' });
            return;
        }

        const profileId = normalizeString(compiledSettings.activeProfileId) || normalizeString(policy.profileId);
        if (!profileId) {
            sendResponse?.({ ok: false, enforced: false, error: 'missing_profile_id' });
            return;
        }

        const now = nowTs();
        const dateKey = managedTimeLimitDateKey(now, policy.timezone);
        const usageKey = managedTimeLimitUsageKey(profileId, dateKey);
        const totalBudgetSeconds = managedTimeLimitTotalBudgetSeconds(policy, now);
        const data = await storageGet([MANAGED_TIME_USAGE_STORAGE_KEY]);
        const usageStore = normalizeManagedTimeUsageStore(data?.[MANAGED_TIME_USAGE_STORAGE_KEY]);
        const existing = safeObject(safeObject(usageStore.rows)[usageKey]);
        const consumedSeconds = normalizeNonNegativeInteger(existing.consumedSeconds) || 0;
        const expiredPolicy = policy.validUntil != null && now > policy.validUntil;
        const remainingSeconds = expiredPolicy ? 0 : Math.max(0, totalBudgetSeconds - consumedSeconds);

        sendResponse?.({
            ok: true,
            enforced: true,
            timedOut: remainingSeconds === 0,
            remainingSeconds,
            consumedSeconds,
            totalBudgetSeconds,
            dateKey,
            profileId,
            profileName: normalizeString(compiledSettings.managedTimeLimitPolicy?.profileName) || 'Profile',
            timezone: policy.timezone,
            policyRevision: policy.policyRevision,
            policyHash: policy.policyHash
        });
    } catch (e) {
        sendResponse?.({ ok: false, enforced: false, error: e?.message || 'managed_time_limit_state_failed' });
    }
}

async function getTimedOutManagedProfileContext(sender) {
    if (!isYouTubeContentSender(sender)) return null;
    const route = classifyManagedTimeLimitRoute(sender?.url || sender?.tab?.url || '');
    if (route.surface === 'external') return null;
    const compiledSettings = await getCompiledSettings(sender, route.surface, false);
    const policy = normalizeManagedTimeLimitPolicy(compiledSettings?.managedTimeLimitPolicy);
    const profileId = normalizeString(compiledSettings?.activeProfileId) || normalizeString(policy?.profileId);
    if (!policy || policy.enabled !== true || !profileId) return null;
    const now = nowTs();
    const dateKey = managedTimeLimitDateKey(now, policy.timezone);
    const usageKey = managedTimeLimitUsageKey(profileId, dateKey);
    const totalBudgetSeconds = managedTimeLimitTotalBudgetSeconds(policy, now);
    const data = await storageGet([MANAGED_TIME_USAGE_STORAGE_KEY, FT_PROFILES_V4_KEY]);
    const usageStore = normalizeManagedTimeUsageStore(data?.[MANAGED_TIME_USAGE_STORAGE_KEY]);
    const consumedSeconds = normalizeNonNegativeInteger(safeObject(safeObject(usageStore.rows)[usageKey]).consumedSeconds) || 0;
    const expiredPolicy = policy.validUntil != null && now > policy.validUntil;
    if (!expiredPolicy && consumedSeconds < totalBudgetSeconds) return null;
    const profilesV4 = data?.[FT_PROFILES_V4_KEY];
    if (!isValidProfilesV4(profilesV4)) return null;
    return { route, compiledSettings, policy, profileId, profilesV4 };
}

async function handleManagedProfileSwitchOptions(request, sender, sendResponse) {
    try {
        const context = await getTimedOutManagedProfileContext(sender);
        if (!context) {
            sendResponse?.({ ok: false, error: 'timeout_context_required' });
            return;
        }
        const profiles = safeObject(context.profilesV4.profiles);
        const options = Object.entries(profiles)
            .filter(([profileId]) => profileId && profileId !== context.profileId)
            .map(([profileId, rawProfile]) => {
                const profile = safeObject(rawProfile);
                const rawType = normalizeString(profile.type).toLowerCase();
                const type = profileId === DEFAULT_PROFILE_ID
                    ? 'account'
                    : ((rawType === 'account' || rawType === 'child') ? rawType : (normalizeString(profile.parentProfileId) ? 'child' : 'account'));
                return {
                    profileId,
                    profileName: normalizeString(profile.name) || (profileId === DEFAULT_PROFILE_ID ? 'Default' : 'Profile'),
                    type,
                    requiresPin: !!extractPinVerifierFromProfilesV4(context.profilesV4, profileId)
                };
            })
            .sort((a, b) => a.profileName.localeCompare(b.profileName));
        sendResponse?.({ ok: true, activeProfileId: context.profileId, options });
    } catch (e) {
        sendResponse?.({ ok: false, error: e?.message || 'managed_profile_options_failed' });
    }
}

async function handleManagedProfileSwitch(request, sender, sendResponse) {
    try {
        const selfControlSession = await getActiveSelfControlSession();
        if (selfControlSession) {
            sendResponse?.({
                ok: false,
                error: 'self_control_profile_switch_locked',
                lockedUntil: selfControlSession.lockedUntil,
                remainingSeconds: selfControlSession.remainingSeconds
            });
            return;
        }
        const context = await getTimedOutManagedProfileContext(sender);
        if (!context) {
            sendResponse?.({ ok: false, error: 'timeout_context_required' });
            return;
        }
        const targetProfileId = normalizeString(request?.targetProfileId);
        const profiles = safeObject(context.profilesV4.profiles);
        const targetProfile = safeObject(profiles[targetProfileId]);
        if (!targetProfileId || targetProfileId === context.profileId || !profiles[targetProfileId]) {
            sendResponse?.({ ok: false, error: 'profile_not_found' });
            return;
        }

        const studyDecision = await studySwitchDecisionFor(context.profilesV4, targetProfileId);
        if (studyDecision.kind !== 'allowed') {
            sendResponse?.({ ok: false, error: 'study_switch_refused', decision: studyDecision });
            return;
        }

        const auth = await verifyAndCacheSessionPin(targetProfileId, normalizeString(request?.pin), sender);
        if (auth?.ok !== true) {
            sendResponse?.({
                ok: false,
                error: auth?.error || 'incorrect_pin',
                reason: auth?.reason || 'incorrect_pin',
                retryAt: auth?.retryAt || null
            });
            return;
        }

        await browserAPI.storage.local.set({
            [FT_PROFILES_V4_KEY]: {
                ...context.profilesV4,
                schemaVersion: 4,
                activeProfileId: targetProfileId,
                profiles
            }
        });
        compiledSettingsCache.main = null;
        compiledSettingsCache.kids = null;
        sendResponse?.({
            ok: true,
            profileId: targetProfileId,
            profileName: normalizeString(targetProfile.name) || 'Profile'
        });
    } catch (e) {
        sendResponse?.({ ok: false, error: e?.message || 'managed_profile_switch_failed' });
    }
}

async function handleManagedTimeLimitParentRequest(request, sender, sendResponse) {
    try {
        const now = nowTs();
        const requestPolicy = normalizeManagedTimeLimitPolicy(request?.policy);
        const route = classifyManagedTimeLimitRoute(sender?.url || request?.href || sender?.tab?.url || '');
        if (!requestPolicy || route.surface === 'external') {
            sendResponse?.({ ok: false, recorded: false, reason: 'invalid_request_context' });
            return;
        }

        const compiledSettings = await getCompiledSettings(sender, route.surface, false);
        const compiledPolicy = normalizeManagedTimeLimitPolicy(compiledSettings?.managedTimeLimitPolicy);
        if (!compiledPolicy || compiledPolicy.enabled !== true) {
            sendResponse?.({ ok: false, recorded: false, reason: 'active_profile_policy_absent' });
            return;
        }

        const profileId = normalizeString(compiledSettings.activeProfileId) || normalizeString(compiledSettings.managedTimeLimitPolicy?.profileId);
        const requestedProfileId = normalizeString(request?.profileId) || normalizeString(request?.policy?.profileId);
        if (!profileId || (requestedProfileId && requestedProfileId !== profileId)) {
            sendResponse?.({ ok: false, recorded: false, reason: 'profile_mismatch' });
            return;
        }
        if (JSON.stringify(requestPolicy) !== JSON.stringify(compiledPolicy)) {
            sendResponse?.({ ok: false, recorded: false, reason: 'policy_mismatch' });
            return;
        }

        const dateKey = managedTimeLimitDateKey(now, compiledPolicy.timezone);
        const usageKey = managedTimeLimitUsageKey(profileId, dateKey);
        const totalBudgetSeconds = managedTimeLimitTotalBudgetSeconds(compiledPolicy, now);
        const data = await storageGet([MANAGED_TIME_USAGE_STORAGE_KEY]);
        const usageStore = normalizeManagedTimeUsageStore(data?.[MANAGED_TIME_USAGE_STORAGE_KEY]);
        const existing = safeObject(safeObject(usageStore.rows)[usageKey]);
        const consumedSeconds = normalizeNonNegativeInteger(existing.consumedSeconds) || 0;
        const remainingSeconds = Math.max(0, totalBudgetSeconds - consumedSeconds);
        const expiredPolicy = compiledPolicy.validUntil != null && now > compiledPolicy.validUntil;
        if (remainingSeconds > 0 && !expiredPolicy) {
            sendResponse?.({ ok: false, recorded: false, reason: 'time_remaining' });
            return;
        }

        const result = await recordManagedTimeLimitParentRequest({
            profileId,
            profileName: normalizeString(compiledSettings.managedTimeLimitPolicy?.profileName) || 'Protected profile',
            policy: compiledPolicy,
            route,
            dateKey,
            consumedSeconds,
            totalBudgetSeconds,
            remainingSeconds
        });
        sendResponse?.({
            ok: result.ok === true,
            recorded: result.recorded === true,
            reason: result.reason || '',
            profileId,
            dateKey
        });
    } catch (e) {
        sendResponse?.({ ok: false, recorded: false, reason: e?.message || 'managed_time_parent_request_failed' });
    }
}

function isKidsUrl(url) {
    return typeof url === 'string' && url.includes('youtubekids.com');
}

function buildProfilesV4FromLegacyState(items, storageUpdates = {}) {
    const profilesV3 = safeObject(items?.ftProfilesV3);
    const kidsV3 = safeObject(profilesV3.kids);
    const mainV3 = safeObject(profilesV3.main);
    const now = nowTs();

    const enabled = items?.enabled !== false;
    const hideComments = items?.hideAllComments === true;

    const rawChannels = Object.prototype.hasOwnProperty.call(storageUpdates, 'filterChannels')
        ? storageUpdates.filterChannels
        : items?.filterChannels;

    let mainChannels = [];
    if (Array.isArray(rawChannels)) {
        mainChannels = rawChannels;
    } else if (typeof rawChannels === 'string') {
        mainChannels = rawChannels
            .split(',')
            .map(c => c.trim())
            .filter(Boolean)
            .map(c => ({
                name: c,
                id: c,
                handle: null,
                handleDisplay: c,
                canonicalHandle: null,
                logo: null,
                filterAll: false,
                originalInput: c
            }));
    }

    const rawKeywords = Object.prototype.hasOwnProperty.call(storageUpdates, 'uiKeywords')
        ? storageUpdates.uiKeywords
        : items?.uiKeywords;

    let mainKeywords = [];
    if (Array.isArray(rawKeywords)) {
        mainKeywords = rawKeywords;
    } else if (Array.isArray(items?.filterKeywords)) {
        const parseCompiledKeywordPattern = (pattern) => {
            const unicodeExactPrefix = '(^|[^\\p{L}\\p{N}_])';
            const unicodeExactSuffix = '(?=$|[^\\p{L}\\p{N}_])';
            if (pattern.startsWith(unicodeExactPrefix) && pattern.endsWith(unicodeExactSuffix)) {
                return {
                    exact: true,
                    raw: pattern.slice(unicodeExactPrefix.length, pattern.length - unicodeExactSuffix.length)
                };
            }
            if (pattern.startsWith('\\b') && pattern.endsWith('\\b')) {
                return {
                    exact: true,
                    raw: pattern.replace(/^\\b/, '').replace(/\\b$/, '')
                };
            }
            return { exact: false, raw: pattern };
        };
        mainKeywords = items.filterKeywords
            .map(keyword => {
                const pattern = typeof keyword?.pattern === 'string' ? keyword.pattern : '';
                if (!pattern) return null;
                const parsed = parseCompiledKeywordPattern(pattern);
                const raw = parsed.raw.replace(/\\(.)/g, '$1');
                const word = raw.trim();
                if (!word) return null;
                return { word, exact: parsed.exact, comments: items?.filterComments === true && !hideComments, addedAt: now, source: 'user' };
            })
            .filter(Boolean);
    } else if (typeof items?.filterKeywords === 'string') {
        mainKeywords = items.filterKeywords
            .split(',')
            .map(word => word.trim())
            .filter(Boolean)
            .map(word => ({ word, exact: false, comments: items?.filterComments === true && !hideComments, addedAt: now, source: 'user' }));
    }

    return {
        schemaVersion: 4,
        activeProfileId: DEFAULT_PROFILE_ID,
        profiles: {
            [DEFAULT_PROFILE_ID]: {
                type: 'account',
                parentProfileId: null,
                name: 'Default',
                settings: {
                    syncKidsToMain: !!mainV3.applyKidsRulesOnMain,
                    enabled,
                    hideShorts: !!items?.hideAllShorts,
                    hideComments,
                    hideHomeFeed: !!items?.hideHomeFeed,
                    hideSponsoredCards: items?.hideSponsoredCards !== false,
                    contentOnlyPlayback: items?.contentOnlyPlayback !== false,
                    hidePlayables: !!items?.hidePlayables,
                    hideWatchPlaylistPanel: !!items?.hideWatchPlaylistPanel,
                    hidePlaylistCards: !!items?.hidePlaylistCards,
                    hideMembersOnly: !!items?.hideMembersOnly,
                    hideAiLabelled: !!items?.hideAiLabelled,
                    hideMixPlaylists: !!items?.hideMixPlaylists,
                    hideVideoSidebar: !!items?.hideVideoSidebar,
                    hideRecommended: !!items?.hideRecommended,
                    hideLiveChat: !!items?.hideLiveChat,
                    hideVideoInfo: !!items?.hideVideoInfo,
                    hideVideoButtonsBar: !!items?.hideVideoButtonsBar,
                    hideAskButton: !!items?.hideAskButton,
                    hideVideoChannelRow: !!items?.hideVideoChannelRow,
                    hideVideoDescription: !!items?.hideVideoDescription,
                    hideMerchTicketsOffers: !!items?.hideMerchTicketsOffers,
                    hideEndscreenVideowall: !!items?.hideEndscreenVideowall,
                    hideEndscreenCards: !!items?.hideEndscreenCards,
                    disableAutoplay: !!items?.disableAutoplay,
                    skipBlockedAutoplay: items?.skipBlockedAutoplay !== false,
                    quietBlocking: !!items?.quietBlocking,
                    alwaysUseOriginalAudio: !!items?.alwaysUseOriginalAudio,
                    disableAnnotations: !!items?.disableAnnotations,
                    hideTopHeader: !!items?.hideTopHeader,
                    hideNotificationBell: !!items?.hideNotificationBell,
                    hideExploreTrending: !!items?.hideExploreTrending,
                    hideMoreFromYouTube: !!items?.hideMoreFromYouTube,
                    hideSubscriptions: !!items?.hideSubscriptions,
                    hideSearchShelves: !!items?.hideSearchShelves
                },
                main: {
                    mode: 'blocklist',
                    channels: safeArray(mainChannels),
                    keywords: safeArray(mainKeywords),
                    whitelistChannels: [],
                    whitelistKeywords: []
                },
                kids: {
                    mode: 'blocklist',
                    strictMode: kidsV3.strictMode !== false,
                    blockedChannels: safeArray(kidsV3.blockedChannels),
                    blockedKeywords: safeArray(kidsV3.blockedKeywords),
                    whitelistChannels: [],
                    whitelistKeywords: []
                }
            }
        }
    };
}

function ensureChannelMapCache() {
    if (channelMapCache && typeof channelMapCache === 'object') {
        return Promise.resolve(channelMapCache);
    }
    if (channelMapLoadPromise) return channelMapLoadPromise;

    channelMapLoadPromise = storageGet(['channelMap']).then(result => {
        const stored = result?.channelMap;
        channelMapCache = stored && typeof stored === 'object' ? { ...stored } : {};
        channelMapLoadPromise = null;
        return channelMapCache;
    }).catch(() => {
        channelMapCache = {};
        channelMapLoadPromise = null;
        return channelMapCache;
    });

    return channelMapLoadPromise;
}

function flushChannelMapUpdates() {
    channelMapFlushPromise = channelMapFlushPromise.then(async () => {
        if (pendingChannelMapUpdates.size === 0) return;
        const map = await ensureChannelMapCache();
        for (const [key, value] of pendingChannelMapUpdates.entries()) {
            if (!key || !value) continue;
            map[key] = value;
        }
        pendingChannelMapUpdates.clear();
        await browserAPI.storage.local.set({ channelMap: map });
    }).catch(() => {
    });
    return channelMapFlushPromise;
}

function scheduleChannelMapFlush() {
    if (channelMapFlushTimer) return;
    channelMapFlushTimer = setTimeout(() => {
        channelMapFlushTimer = null;
        flushChannelMapUpdates();
    }, 250);
}

function enqueueChannelMapUpdate(key, value) {
    const k = typeof key === 'string' ? key.trim().toLowerCase() : '';
    const v = typeof value === 'string' ? value.trim() : '';
    if (!k || !v) return;
    pendingChannelMapUpdates.set(k, v);

    if (channelMapCache && typeof channelMapCache === 'object') {
        channelMapCache[k] = v;
    }

    if (compiledSettingsCache.main) {
        compiledSettingsCache.main.channelMap = channelMapCache || compiledSettingsCache.main.channelMap;
    }
    if (compiledSettingsCache.kids) {
        compiledSettingsCache.kids.channelMap = channelMapCache || compiledSettingsCache.kids.channelMap;
    }

    scheduleChannelMapFlush();
}

function enqueueChannelMapMappings(mappings = []) {
    const list = Array.isArray(mappings) ? mappings : [];
    if (list.length === 0) return;

    list.forEach(m => {
        if (!m || !m.id || !m.handle) return;
        const keyId = String(m.id).toLowerCase();
        const keyHandle = String(m.handle).toLowerCase();
        enqueueChannelMapUpdate(keyId, m.handle);
        enqueueChannelMapUpdate(keyHandle, m.id);
    });
}

function ensureVideoChannelMapCache() {
    if (videoChannelMapCache && typeof videoChannelMapCache === 'object') {
        return Promise.resolve(videoChannelMapCache);
    }
    if (videoChannelMapLoadPromise) return videoChannelMapLoadPromise;

    videoChannelMapLoadPromise = storageGet(['videoChannelMap']).then(result => {
        const stored = result?.videoChannelMap;
        videoChannelMapCache = stored && typeof stored === 'object' ? { ...stored } : {};
        videoChannelMapLoadPromise = null;
        return videoChannelMapCache;
    }).catch(() => {
        videoChannelMapCache = {};
        videoChannelMapLoadPromise = null;
        return videoChannelMapCache;
    });

    return videoChannelMapLoadPromise;
}

function ensureVideoMetaMapCache() {
    if (videoMetaMapCache && typeof videoMetaMapCache === 'object') {
        return Promise.resolve(videoMetaMapCache);
    }
    if (videoMetaMapLoadPromise) return videoMetaMapLoadPromise;

    videoMetaMapLoadPromise = storageGet(['videoMetaMap']).then(result => {
        const stored = result?.videoMetaMap;
        videoMetaMapCache = stored && typeof stored === 'object' ? { ...stored } : {};
        videoMetaMapLoadPromise = null;
        return videoMetaMapCache;
    }).catch(() => {
        videoMetaMapCache = {};
        videoMetaMapLoadPromise = null;
        return videoMetaMapCache;
    });

    return videoMetaMapLoadPromise;
}

function enforceVideoChannelMapCap(map) {
    if (!map || typeof map !== 'object') return;
    const keys = Object.keys(map);
    if (keys.length <= 1000) return;
    keys.slice(0, 100).forEach(k => {
        try {
            delete map[k];
        } catch (e) {
        }
    });
}

function enforceVideoMetaMapCap(map) {
    if (!map || typeof map !== 'object') return;
    const keys = Object.keys(map);
    const MAX_VIDEO_META_ENTRIES = 2000;
    const EVICT_COUNT = 500;
    if (keys.length <= MAX_VIDEO_META_ENTRIES) return;
    keys.slice(0, EVICT_COUNT).forEach(k => {
        try {
            delete map[k];
        } catch (e) {
        }
    });
}

function flushVideoChannelMapUpdates() {
    videoChannelMapFlushPromise = videoChannelMapFlushPromise.then(async () => {
        if (pendingVideoChannelMapUpdates.size === 0) return;
        const map = await ensureVideoChannelMapCache();
        for (const [videoId, channelId] of pendingVideoChannelMapUpdates.entries()) {
            if (!videoId || !channelId) continue;
            map[videoId] = channelId;
        }
        pendingVideoChannelMapUpdates.clear();
        enforceVideoChannelMapCap(map);
        await browserAPI.storage.local.set({ videoChannelMap: map });
    }).catch(() => {
    });
    return videoChannelMapFlushPromise;
}

function flushVideoMetaMapUpdates() {
    videoMetaMapFlushPromise = videoMetaMapFlushPromise.then(async () => {
        if (pendingVideoMetaMapUpdates.size === 0) return;
        const map = await ensureVideoMetaMapCache();
        for (const [videoId, meta] of pendingVideoMetaMapUpdates.entries()) {
            if (!videoId || !meta) continue;
            const existing = map[videoId] && typeof map[videoId] === 'object' ? map[videoId] : {};
            const merged = {
                lengthSeconds: meta.lengthSeconds ?? existing.lengthSeconds ?? null,
                publishDate: meta.publishDate || existing.publishDate || '',
                uploadDate: meta.uploadDate || existing.uploadDate || '',
                category: meta.category || existing.category || ''
            };
            try {
                if (Object.prototype.hasOwnProperty.call(map, videoId)) {
                    delete map[videoId];
                }
            } catch (e) {
            }
            map[videoId] = merged;
        }
        pendingVideoMetaMapUpdates.clear();
        enforceVideoMetaMapCap(map);
        await browserAPI.storage.local.set({ videoMetaMap: map });
    }).catch(() => {
    });
    return videoMetaMapFlushPromise;
}

function scheduleVideoChannelMapFlush() {
    if (videoChannelMapFlushTimer) return;
    videoChannelMapFlushTimer = setTimeout(() => {
        videoChannelMapFlushTimer = null;
        flushVideoChannelMapUpdates();
    }, 50);
}

function scheduleVideoMetaMapFlush() {
    if (videoMetaMapFlushTimer) return;
    videoMetaMapFlushTimer = setTimeout(() => {
        videoMetaMapFlushTimer = null;
        flushVideoMetaMapUpdates();
    }, 75);
}

function enqueueVideoChannelMapUpdate(videoId, channelId) {
    const v = typeof videoId === 'string' ? videoId.trim() : '';
    const c = typeof channelId === 'string' ? channelId.trim() : '';
    if (!v || !c) return;
    pendingVideoChannelMapUpdates.set(v, c);

    if (videoChannelMapCache && typeof videoChannelMapCache === 'object') {
        videoChannelMapCache[v] = c;
    }

    if (compiledSettingsCache.main) {
        compiledSettingsCache.main.videoChannelMap = {
            ...(compiledSettingsCache.main.videoChannelMap || {}),
            [v]: c
        };
    }
    if (compiledSettingsCache.kids) {
        compiledSettingsCache.kids.videoChannelMap = {
            ...(compiledSettingsCache.kids.videoChannelMap || {}),
            [v]: c
        };
    }
    scheduleVideoChannelMapFlush();
}

function enqueueVideoMetaMapUpdate(videoId, meta) {
    const v = typeof videoId === 'string' ? videoId.trim() : '';
    if (!v) return;
    if (!meta || typeof meta !== 'object') return;

    const lengthSecondsRaw = meta.lengthSeconds;
    const publishDateRaw = meta.publishDate;
    const uploadDateRaw = meta.uploadDate;
    const categoryRaw = meta.category;
    const languageCodeRaw = meta.languageCode;
    const languageSourceRaw = meta.languageSource;
    const languageConfidenceRaw = meta.languageConfidence;
    const existing = pendingVideoMetaMapUpdates.get(v)
        || (videoMetaMapCache && typeof videoMetaMapCache[v] === 'object' ? videoMetaMapCache[v] : {});

    const incomingLengthSeconds = (typeof lengthSecondsRaw === 'number' && Number.isFinite(lengthSecondsRaw))
        ? lengthSecondsRaw
        : (typeof lengthSecondsRaw === 'string' && lengthSecondsRaw.trim() ? lengthSecondsRaw.trim() : null);
    const incomingPublishDate = typeof publishDateRaw === 'string' ? publishDateRaw.trim() : '';
    const incomingUploadDate = typeof uploadDateRaw === 'string' ? uploadDateRaw.trim() : '';
    const incomingCategory = typeof categoryRaw === 'string' ? categoryRaw.trim() : '';
    const incomingLanguageCode = typeof languageCodeRaw === 'string' ? languageCodeRaw.trim() : '';
    const incomingLanguageSource = typeof languageSourceRaw === 'string' ? languageSourceRaw.trim() : '';
    const incomingLanguageConfidence = ['high', 'medium', 'unknown'].includes(languageConfidenceRaw)
        ? languageConfidenceRaw
        : '';

    const clean = {
        lengthSeconds: incomingLengthSeconds !== null ? incomingLengthSeconds : (existing.lengthSeconds ?? null),
        publishDate: incomingPublishDate || existing.publishDate || '',
        uploadDate: incomingUploadDate || existing.uploadDate || '',
        category: incomingCategory || existing.category || '',
        languageCode: incomingLanguageCode || existing.languageCode || '',
        languageSource: incomingLanguageSource || existing.languageSource || '',
        languageConfidence: incomingLanguageConfidence || existing.languageConfidence || ''
    };

    if (!clean.lengthSeconds && !clean.publishDate && !clean.uploadDate && !clean.category && !clean.languageCode) return;
    pendingVideoMetaMapUpdates.set(v, clean);

    if (videoMetaMapCache && typeof videoMetaMapCache === 'object') {
        try {
            if (Object.prototype.hasOwnProperty.call(videoMetaMapCache, v)) {
                delete videoMetaMapCache[v];
            }
        } catch (e) {
        }
        videoMetaMapCache[v] = clean;
    }

    if (compiledSettingsCache.main) {
        compiledSettingsCache.main.videoMetaMap = videoMetaMapCache || compiledSettingsCache.main.videoMetaMap;
    }
    if (compiledSettingsCache.kids) {
        compiledSettingsCache.kids.videoMetaMap = videoMetaMapCache || compiledSettingsCache.kids.videoMetaMap;
    }

    scheduleVideoMetaMapFlush();
}

/**
 * Lazy-loads the curated release_notes.json file and caches it for the lifetime
 * of the service worker (until it’s terminated by MV3).
 */
async function loadReleaseNotesData() {
    if (releaseNotesCache) return releaseNotesCache;
    try {
        const url = browserAPI.runtime.getURL('data/release_notes.json');
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        releaseNotesCache = await response.json();
    } catch (error) {
        console.warn('FilterTube Background: Failed to load release notes data', error);
        releaseNotesCache = [];
    }
    return releaseNotesCache;
}

const localizedReleaseNotesCache = new Map();
async function loadLocalizedReleaseNote(version) {
    try {
        const saved = await storageGet(['ftUiLocalePreference']);
        const locale = saved?.ftUiLocalePreference;
        if (typeof locale !== 'string' || !/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(locale) || locale === 'en') return null;
        if (!localizedReleaseNotesCache.has(locale)) {
            const resource = browserAPI.runtime.getURL(`data/ui_locales/release_notes.${locale}.json`);
            const catalogResource = browserAPI.runtime.getURL(`data/ui_locales/${locale}.json`);
            const read = url => fetch(url).then(response => response.ok ? response.json() : null).catch(() => null);
            const pending = Promise.all([read(resource), read(catalogResource)]).then(([notes, catalog]) => ({ notes, catalog }));
            localizedReleaseNotesCache.set(locale, pending);
        }
        const { notes, catalog } = await localizedReleaseNotesCache.get(locale);
        return {
            ...notes?.[version],
            dismissLabel: catalog?.['dashboard.androidTesting.dismiss'],
            dismissAriaLabel: catalog?.['firstRun.dismiss'],
            direction: /^(ar|arz|apc|apd|fa|ur|pa-Arab)(-|$)/.test(locale) ? 'rtl' : 'ltr'
        };
    } catch (_) {
        return null;
    }
}

/**
 * Looks up the given version in release_notes.json and builds the payload used
 * both in the dashboard cards and the YouTube banner CTA.
 */
async function buildReleaseNotesPayload(version) {
    try {
        const data = await loadReleaseNotesData();
        if (Array.isArray(data)) {
            const entry = data.find(note => note?.version === version);
            if (entry) {
                const localized = await loadLocalizedReleaseNote(version);
                return {
                    version,
                    headline: localized?.headline || entry.headline || RELEASE_NOTES_TEMPLATE.headline,
                    body: localized?.bannerSummary || localized?.summary || entry.bannerSummary || entry.summary || entry.body || RELEASE_NOTES_TEMPLATE.body,
                    link: WHATS_NEW_PAGE_URL,
                    ctaLabel: localized?.ctaLabel || entry.ctaLabel || RELEASE_NOTES_TEMPLATE.ctaLabel,
                    dismissLabel: localized?.dismissLabel || 'Got it',
                    dismissAriaLabel: localized?.dismissAriaLabel || 'Dismiss',
                    direction: localized?.direction || 'ltr'
                };
            }
        }
    } catch (error) {
        console.warn('FilterTube Background: buildReleaseNotesPayload failed', error);
    }
    return Object.assign({ version, link: WHATS_NEW_PAGE_URL }, RELEASE_NOTES_TEMPLATE);
}

function getBackgroundRuntimeLabel() {
    const ua = (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string')
        ? navigator.userAgent
        : '';
    if (/Firefox\//i.test(ua)) return 'Firefox';
    if (/Edg\//i.test(ua)) return 'Edge';
    if (/OPR\//i.test(ua)) return 'Opera';
    if (/Chrome\/|Chromium\//i.test(ua)) return 'Chrome/Chromium';
    return IS_FIREFOX ? 'WebExtensions browser API' : 'Chrome-compatible';
}

// Log when the background script loads with browser info
console.log(`FilterTube background script loaded in ${getBackgroundRuntimeLabel()}`);

// Function to compile settings from storage
// Function to compile settings from storage
async function getCompiledSettings(sender = null, profileType = null, forceRefresh = false) {
    const senderUrl = sender?.tab?.url || sender?.url || '';
    const targetProfile = profileType === 'kids' || isKidsUrl(senderUrl) ? 'kids' : 'main';

    // Return cached settings if available
    if (!forceRefresh && compiledSettingsCache[targetProfile]) {
        // Reused only until the next study transition.
        if (compiledSettingsStillFresh(compiledSettingsCache[targetProfile])) return compiledSettingsCache[targetProfile];
    }
    const studyPrepared = await prepareStudyForCompile();
    await aiLabelledVideos?.load();

    return new Promise((resolve) => {
        browserAPI.storage.local.get([
            'enabled',
            'filterKeywords',
            'uiKeywords',
            'filterChannels',
            'contentFilters',
            'categoryFilters',
            'languageFilters',
            'useExactWordMatching',
            'filterKeywordsComments',
            'filterChannelsAdditionalKeywords',
            'uiChannels',
            'hideAllShorts',
            'hideAllComments',
            'filterComments',
            'hideHomeFeed',
            'hideSponsoredCards',
            'contentOnlyPlayback',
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
            'disableAutoplay',
            'skipBlockedAutoplay',
            'quietBlocking',
            'alwaysUseOriginalAudio',
            'disableAnnotations',
            'hideTopHeader',
            'hideNotificationBell',
            'hideExploreTrending',
            'hideMoreFromYouTube',
            'hideSubscriptions',
            'hideSearchShelves',
            'channelMap',
            'videoChannelMap',
            'videoMetaMap',
            'stats',
            'ftProfilesV3',
            FT_PROFILES_V4_KEY,
            ASK_PARENT_STORE_KEY
        ], (items) => {
            const compiledSettings = {};
            const storageUpdates = {};

            const shouldUseKidsProfile = targetProfile === 'kids';

            const storedCompiled = items.filterKeywords;
            const storedUiKeywords = Array.isArray(items.uiKeywords) ? items.uiKeywords : null;
            const storedUiChannels = Array.isArray(items.uiChannels) ? items.uiChannels : null;
            const useExact = items.useExactWordMatching || false;

            const escapeRegex = (value) => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            // Han/Hangul/Kana text has no spaces between words and Korean
            // attaches particles directly to nouns, so a whole-word boundary
            // would never match there (#79). Such keywords compile as
            // substrings; other scripts keep the Unicode word boundary.
            const cjkKeywordScriptRe = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;
            const exactKeywordPattern = (escaped, word = '') => (cjkKeywordScriptRe.test(String(word || ''))
                ? escaped
                : `(^|[^\\p{L}\\p{N}_])${escaped}(?=$|[^\\p{L}\\p{N}_])`);
            const compileKeywordPattern = (word, exact = false) => {
                const escaped = escapeRegex(word);
                return {
                    pattern: exact ? exactKeywordPattern(escaped, word) : escaped,
                    flags: exact ? 'iu' : 'i'
                };
            };
            const sanitizeKeywordDateFilter = (value) => {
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
                return {
                    enabled,
                    condition,
                    fromDate,
                    toDate
                };
            };
            const parseCompiledKeywordPattern = (pattern) => {
                const unicodeExactPrefix = '(^|[^\\p{L}\\p{N}_])';
                const unicodeExactSuffix = '(?=$|[^\\p{L}\\p{N}_])';
                if (pattern.startsWith(unicodeExactPrefix) && pattern.endsWith(unicodeExactSuffix)) {
                    return {
                        exact: true,
                        raw: pattern.slice(unicodeExactPrefix.length, pattern.length - unicodeExactSuffix.length)
                    };
                }
                if (pattern.startsWith('\\b') && pattern.endsWith('\\b')) {
                    return {
                        exact: true,
                        raw: pattern.replace(/^\\b/, '').replace(/\\b$/, '')
                    };
                }
                return { exact: false, raw: pattern };
            };
            const compileKeywordEntries = (entries, predicate = null) => {
                const list = Array.isArray(entries) ? entries : [];
                const compiled = [];
                const seen = new Set();

                for (const entry of list) {
                    const word = (typeof entry === 'string')
                        ? entry.trim()
                        : (typeof entry?.word === 'string' ? entry.word.trim() : '');
                    if (!word) continue;
                    // A paused managed-list row stays in the list but filters nothing (as on Android).
                    if (typeof entry === 'object' && entry?.managedListPaused === true) continue;
                    if (predicate && !predicate(entry)) continue;

                    const exact = (typeof entry === 'object' && entry) ? entry.exact === true : false;
                    const rawRegex = typeof entry === 'object' && entry?.matchMode === 'regex';
                    const regexFlags = rawRegex && /^[gimsuy]*$/.test(String(entry?.regexFlags || ''))
                        ? String(entry.regexFlags || '') || 'i'
                        : 'i';
                    let compiledEntry = null;
                    if (rawRegex) {
                        try {
                            // Validation happens again here so malformed imported rows never
                            // enter either JSON-first or DOM matching.
                            new RegExp(word, regexFlags);
                            compiledEntry = { pattern: word, flags: regexFlags, matchMode: 'regex' };
                        } catch (e) {
                            continue;
                        }
                    } else {
                        compiledEntry = compileKeywordPattern(word, exact);
                    }
                    const dateFilter = (typeof entry === 'object' && entry)
                        ? sanitizeKeywordDateFilter(entry.dateFilter)
                        : null;
                    if (dateFilter?.enabled) {
                        compiledEntry.dateFilter = dateFilter;
                    }
                    // Study pack topics and blocked words match the video title only (as on Android).
                    if (typeof entry === 'object' && entry?.titleOnly === true) {
                        compiledEntry.titleOnly = true;
                    }
                    const key = `${compiledEntry.pattern.toLowerCase()}::${compiledEntry.flags}${compiledEntry.titleOnly ? '::title' : ''}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    compiled.push(compiledEntry);
                }

                return compiled;
            };

            // Helper to validate compiled keyword entries
            const sanitizeCompiledList = (list = []) => list.filter(entry => {
                return entry && typeof entry.pattern === 'string' && typeof entry.flags === 'string';
            });

            if (Array.isArray(storedCompiled)) {
                compiledSettings.filterKeywords = sanitizeCompiledList(storedCompiled);

                // If we don't yet have uiKeywords, attempt to reconstruct them from the compiled list
                if (!storedUiKeywords && compiledSettings.filterKeywords.length) {
                    storageUpdates.uiKeywords = compiledSettings.filterKeywords.map(keyword => {
                        const parsed = parseCompiledKeywordPattern(keyword.pattern || '');
                        const raw = parsed.raw.replace(/\\(.)/g, '$1');
                        return { word: raw, exact: parsed.exact };
                    });
                }
            } else if (typeof storedCompiled === 'string') {
                // Legacy string storage fallback
                const keywordsString = storedCompiled;
                const parsedKeywords = keywordsString
                    .split(',')
                    .map(k => k.trim())
                    .filter(Boolean);

                compiledSettings.filterKeywords = parsedKeywords.map(keyword => {
                    try {
                        return compileKeywordPattern(keyword, useExact);
                    } catch (error) {
                        console.error(`FilterTube: Invalid regex from legacy keyword: ${keyword}`, error);
                        return null;
                    }
                }).filter(Boolean);

                storageUpdates.filterKeywords = compiledSettings.filterKeywords;
                storageUpdates.uiKeywords = parsedKeywords.map(keyword => ({ word: keyword, exact: useExact }));
            } else {
                compiledSettings.filterKeywords = [];
            }

            // Comments-only keyword list (defaults to the full list if not present)
            const storedCompiledComments = items.filterKeywordsComments;
            if (Array.isArray(storedCompiledComments)) {
                compiledSettings.filterKeywordsComments = sanitizeCompiledList(storedCompiledComments);
            } else if (storedUiKeywords && Array.isArray(compiledSettings.filterKeywords) && compiledSettings.filterKeywords.length) {
                // Best-effort reconstruction from uiKeywords when possible.
                // If a uiKeywords entry has comments:false, exclude it.
                const uiKeywords = storedUiKeywords;
                const includeWords = new Set(
                    uiKeywords
                        .filter(k => k && typeof k.word === 'string' && k.comments === true)
                        .map(k => k.word.trim().toLowerCase())
                        .filter(Boolean)
                );
                if (includeWords.size > 0) {
                    compiledSettings.filterKeywordsComments = compiledSettings.filterKeywords.filter(kw => {
                        try {
                            const raw = typeof kw.pattern === 'string' ? kw.pattern : '';
                            const parsed = parseCompiledKeywordPattern(raw);
                            const unwrapped = parsed.raw
                                .replace(/\\(.)/g, '$1')
                                .trim()
                                .toLowerCase();
                            return includeWords.has(unwrapped);
                        } catch (e) {
                            return true;
                        }
                    });
                } else {
                    compiledSettings.filterKeywordsComments = compiledSettings.filterKeywords;
                }
            } else {
                compiledSettings.filterKeywordsComments = compiledSettings.filterKeywords;
            }

            // Compile channels - preserve objects with name, id, handle, filterAll
            const storedProfilesV4 = items?.[FT_PROFILES_V4_KEY];
            const hasProfilesV4 = isValidProfilesV4(storedProfilesV4);

            if (!hasProfilesV4) {
                try {
                    storageUpdates[FT_PROFILES_V4_KEY] = buildProfilesV4FromLegacyState(items, storageUpdates);
                } catch (e) {
                }
            }

            const effectiveProfilesV4 = hasProfilesV4 ? storedProfilesV4 : storageUpdates?.[FT_PROFILES_V4_KEY];
            const activeProfileId = typeof effectiveProfilesV4?.activeProfileId === 'string'
                ? effectiveProfilesV4.activeProfileId
                : DEFAULT_PROFILE_ID;
            const activeProfile = safeObject(safeObject(effectiveProfilesV4?.profiles)?.[activeProfileId]);
            // During study the active packs become the allow layer of Main and Kids (layered over the
            // block list); the rest of the profile is used as stored.
            const studyApplication = studyBackground && studyPrepared
                ? studyBackground.apply(activeProfileId, activeProfile, studyPrepared)
                : null;
            const studyRuleProfile = safeObject(studyApplication?.profile || activeProfile);
            compiledSettings.study = studyApplication?.state ? { ...studyApplication.state, applied: studyApplication.applied === true } : null;
            const activeMain = safeObject(studyRuleProfile.main);
            const activeKids = safeObject(studyRuleProfile.kids);

            // Study forces the master switch and Hide comments on (fail closed, audit H2).
            const activeSettings = safeObject(studyRuleProfile.settings);
            const activeProfileKind = (() => {
                if (activeProfileId === DEFAULT_PROFILE_ID) return 'account';
                const rawType = normalizeString(activeProfile.type).toLowerCase();
                if (rawType === 'account' || rawType === 'child') return rawType;
                const parent = normalizeString(activeProfile.parentProfileId);
                return parent ? 'child' : 'account';
            })();
            const syncKidsToMain = !!activeSettings.syncKidsToMain;

            const mainModeFromV4 = (typeof activeMain.mode === 'string' && activeMain.mode === 'whitelist')
                ? 'whitelist'
                : 'blocklist';
            const kidsModeFromV4 = (typeof activeKids.mode === 'string' && activeKids.mode === 'whitelist')
                ? 'whitelist'
                : 'blocklist';
            compiledSettings.listMode = shouldUseKidsProfile ? kidsModeFromV4 : mainModeFromV4;
            compiledSettings.profileType = targetProfile;
            compiledSettings.activeProfileId = activeProfileId;
            compiledSettings.activeProfileKind = activeProfileKind;
            const activeRuleSurface = shouldUseKidsProfile ? activeKids : activeMain;
            // Layered rules (3.6.2): "whitelist" plus layered:true keeps the block list subtracting.
            compiledSettings.listLayered = compiledSettings.listMode === 'whitelist' && activeRuleSurface.layered === true;
            // Study round: the plan's topics and every synonym they cover ("cement" for GATE Civil), so a
            // search suggestion about the plan passes (search_suggestions_filter.js, topicsForQuery).
            compiledSettings.studySearchTerms = (() => {
                const engine = globalThis.FilterTubeStudyEngine;
                if (compiledSettings.study?.phase !== 'study' || typeof engine?.planSearchTerms !== 'function') return [];
                const topics = (Array.isArray(activeRuleSurface.whitelistKeywords) ? activeRuleSurface.whitelistKeywords : [])
                    .filter(row => row && typeof row === 'object' && row.source === 'study_topic' && typeof row.word === 'string')
                    .map(row => row.word);
                try { return engine.planSearchTerms(topics); } catch (e) { return []; }
            })();
            // Study round on Main: each pack's channels and topics, so a search also asks the plan's own
            // channels (channel_search.js, Android StudySearchGroup). Channels without a UC id are left out.
            compiledSettings.channelSearchGroups = (() => {
                const engine = globalThis.FilterTubeStudyEngine;
                if (compiledSettings.study?.phase !== 'study' || shouldUseKidsProfile || typeof engine?.channelSearchGroups !== 'function') return [];
                try { return engine.channelSearchGroups(activeRuleSurface); } catch (e) { return []; }
            })();
            // Kids `videoIds` are the parent's allowed videos (Android NativeOwnedFilterDecider),
            // never blocked ones; on Main `videoIds` is the legacy alias of `blockedVideoIds`.
            compiledSettings.blockedVideoIds = Array.from(new Set(
                safeArray(shouldUseKidsProfile
                    ? activeRuleSurface.blockedVideoIds
                    : (activeRuleSurface.blockedVideoIds || activeRuleSurface.videoIds))
                    .map(value => normalizeString(value))
                    .filter(value => /^[a-zA-Z0-9_-]{11}$/.test(value))
                    // "Skip this video" during study: hidden for this profile from then on (Android StudyRuntime).
                    .concat(studyBackground?.skippedVideos ? studyBackground.skippedVideos(activeProfileId, studyPrepared) : [])
            ));
            // Ask a parent: "Allow once" lets the asked video play for 6 hours, read exactly like a
            // parent's allowed video (Android AskParentPasses). A study break or the plan's limit still
            // hides everything first.
            // A blocked channel page offers "Ask for this channel" to a child instead of leaving at once
            // (Android AskParentBlockedTarget on a channel); the page asks the background whether it can.
            compiledSettings.askParentChild = activeProfileKind === 'child';
            compiledSettings.askParentPassVideoIds = (() => {
                const studyState = normalizeString(compiledSettings.study?.state);
                if (studyState === 'BREAK' || studyState === 'LIMIT') return [];
                const Ask = globalThis.FilterTubeAskParent;
                if (!Ask) return [];
                const now = Date.now();
                return Array.from(new Set(Ask.passesFrom(safeObject(items?.[ASK_PARENT_STORE_KEY]).passes)
                    .filter(pass => pass.profileId === activeProfileId && now < pass.until)
                    .map(pass => pass.videoId)));
            })();
            compiledSettings.allowedVideoIds = Array.from(new Set(
                safeArray(activeRuleSurface.allowedVideoIds)
                    .map(value => normalizeString(value))
                    .filter(value => /^[a-zA-Z0-9_-]{11}$/.test(value))
            ));
            // Android lets a Kids allowed video through only when no block or allow rule decided
            // and the Kids list is "Allowed only"; it never outranks a blocked word or channel.
            compiledSettings.kidsFallbackAllowedVideoIds = shouldUseKidsProfile && kidsModeFromV4 === 'whitelist'
                ? Array.from(new Set(
                    safeArray(activeRuleSurface.videoIds)
                        .map(value => normalizeString(value))
                        .filter(value => /^[a-zA-Z0-9_-]{11}$/.test(value))
                ))
                : [];

            if (activeProfileKind === 'child') {
                const allowMainViewing = activeSettings.allowMainViewing !== false;
                const allowKidsViewing = activeSettings.allowKidsViewing !== false;
                compiledSettings.managedViewingRouteGate = {
                    schema: 'filtertube_managed_viewing_space_route_gate',
                    version: 1,
                    profileId: activeProfileId,
                    profileName: normalizeString(activeProfile.name) || 'Protected profile',
                    allowMainViewing,
                    allowKidsViewing,
                    policySource: 'local_profile_settings'
                };

            }

            // Daily time belongs to the active profile, regardless of whether
            // that profile is an account or a protected child profile. The UI
            // permits either profile type to own a limit, so runtime compilation
            // must not silently discard a valid account-owned policy.
            const timeLimitPolicy = normalizeManagedTimeLimitPolicy(activeSettings.timeLimitPolicy);
            if (timeLimitPolicy) {
                compiledSettings.managedTimeLimitPolicy = {
                    ...timeLimitPolicy,
                    profileId: activeProfileId,
                    profileName: normalizeString(activeProfile.name) || 'Profile',
                    policySource: 'local_profile_settings'
                };
            }

            const rawWhitelistKeywords = shouldUseKidsProfile
                ? (Array.isArray(activeKids.whitelistKeywords) ? activeKids.whitelistKeywords : [])
                : (() => {
                    const mainKeywords = Array.isArray(activeMain.whitelistKeywords) ? activeMain.whitelistKeywords : [];
                    if (!syncKidsToMain || mainModeFromV4 !== 'whitelist' || kidsModeFromV4 !== 'whitelist') return mainKeywords;
                    const kidsWhitelistKeywords = Array.isArray(activeKids.whitelistKeywords) ? activeKids.whitelistKeywords : [];
                    if (!kidsWhitelistKeywords.length) return mainKeywords;
                    const seen = new Set(mainKeywords.map(k => (typeof k === 'object' ? k.word : String(k)).toLowerCase()));
                    const merged = [...mainKeywords];
                    kidsWhitelistKeywords.forEach(k => {
                        const word = typeof k === 'object' ? k.word : String(k);
                        if (!seen.has(word.toLowerCase())) {
                            seen.add(word.toLowerCase());
                            merged.push(k);
                        }
                    });
                    return merged;
                })();
            compiledSettings.whitelistKeywords = compileKeywordEntries(rawWhitelistKeywords, entry => {
                if (typeof entry === 'object' && entry?.scope === 'comment') return false;
                return compiledSettings.listMode === 'whitelist' || entry?.modeBootstrapCopy !== true;
            });

            // Kids: channels the child follows are allowed alongside the allow list (Android
            // kidsSubscriptionKeys); they are plain identity strings.
            const rawWhitelistChannels = shouldUseKidsProfile
                ? [
                    ...(Array.isArray(activeKids.whitelistChannels) ? activeKids.whitelistChannels : []),
                    ...(Array.isArray(activeKids.subscriptions)
                        ? activeKids.subscriptions.filter(value => typeof value === 'string' && value.trim())
                        : [])
                ]
                : (() => {
                    const mainChannels = Array.isArray(activeMain.whitelistChannels) ? activeMain.whitelistChannels : [];
                    if (!syncKidsToMain || mainModeFromV4 !== 'whitelist' || kidsModeFromV4 !== 'whitelist') return mainChannels;
                    const kidsWhitelistChannels = Array.isArray(activeKids.whitelistChannels) ? activeKids.whitelistChannels : [];
                    if (!kidsWhitelistChannels.length) return mainChannels;
                    const keyFor = (ch) => {
                        const id = typeof ch?.id === 'string' ? ch.id.trim().toLowerCase() : '';
                        const handle = typeof ch?.handle === 'string' ? ch.handle.trim().toLowerCase() : '';
                        return id || handle || '';
                    };
                    const seen = new Set(mainChannels.map(keyFor).filter(Boolean));
                    const merged = [...mainChannels];
                    kidsWhitelistChannels.forEach(ch => {
                        const key = keyFor(ch);
                        if (!key || seen.has(key)) return;
                        seen.add(key);
                        merged.push({ ...ch, __ftFromKids: true });
                    });
                    return merged;
                })();

            const boolFromV4 = (key, legacyValue) => {
                try {
                    if (Object.prototype.hasOwnProperty.call(activeSettings, key)) {
                        return !!activeSettings[key];
                    }
                } catch (e) {
                }
                return !!legacyValue;
            };

            const enabledFromV4 = (() => {
                try {
                    if (Object.prototype.hasOwnProperty.call(activeSettings, 'enabled')) {
                        return activeSettings.enabled !== false;
                    }
                } catch (e) {
                }
                return items.enabled !== false;
            })();

            // Once V4 exists, only the active profile may enable Hide All Comments.
            // Root hideAllComments remains a legacy migration source, not a
            // perpetual fallback that can override a profile during refresh.
            const hideCommentsFromV4 = hasProfilesV4
                ? activeSettings.hideComments === true
                : items.hideAllComments === true;
            const v4KeywordEntries = shouldUseKidsProfile
                ? (Array.isArray(activeKids.blockedKeywords) ? activeKids.blockedKeywords : null)
                : (() => {
                    // Main profile blocklist keywords are written by the dashboard/popup under
                    // `keywords`; `blockedKeywords` is kept as a migration/schema alias.
                    const mainKeywords = Array.isArray(activeMain.keywords)
                        ? activeMain.keywords
                        : (Array.isArray(activeMain.blockedKeywords) ? activeMain.blockedKeywords : null);
                    if (!syncKidsToMain || mainModeFromV4 !== 'blocklist' || kidsModeFromV4 !== 'blocklist') return mainKeywords;
                    const kidsBlockedKeywords = Array.isArray(activeKids.blockedKeywords) ? activeKids.blockedKeywords : [];
                    if (!mainKeywords && kidsBlockedKeywords.length) return kidsBlockedKeywords;
                    if (!kidsBlockedKeywords.length) return mainKeywords;
                    return [...mainKeywords, ...kidsBlockedKeywords];
                })();

            if (v4KeywordEntries) {
                compiledSettings.filterKeywords = compileKeywordEntries(v4KeywordEntries, entry => {
                    return !(typeof entry === 'object' && entry?.scope === 'comment');
                });
                compiledSettings.filterKeywordsComments = compileKeywordEntries(v4KeywordEntries, entry => {
                    return (typeof entry === 'object' && entry) ? entry.comments === true : false;
                });
            }

            // Persist any migrations we calculated
            if (Object.keys(storageUpdates).length > 0) {
                browserAPI.storage.local.set(storageUpdates);
            }

            const storedProfilesV3 = items.ftProfilesV3 && typeof items.ftProfilesV3 === 'object' ? items.ftProfilesV3 : null;
            const kidsProfile = storedProfilesV3?.kids && typeof storedProfilesV3.kids === 'object' ? storedProfilesV3.kids : null;

            const kidsChannelsV3 = Array.isArray(kidsProfile?.blockedChannels) ? kidsProfile.blockedChannels : [];
            const kidsKeywordsV3 = Array.isArray(kidsProfile?.blockedKeywords) ? kidsProfile.blockedKeywords : [];

            const kidsChannelsV4 = Array.isArray(activeKids.blockedChannels) ? activeKids.blockedChannels : null;
            const kidsKeywordsV4 = Array.isArray(activeKids.blockedKeywords) ? activeKids.blockedKeywords : null;

            const kidsBlockedChannelsV4 = Array.isArray(activeKids.blockedChannels) ? activeKids.blockedChannels : [];
            const kidsWhitelistChannelsV4 = Array.isArray(activeKids.whitelistChannels) ? activeKids.whitelistChannels : [];

            const effectiveKidsChannels = (kidsChannelsV4 != null)
                ? kidsChannelsV4
                : kidsChannelsV3;

            const effectiveKidsChannelsForSync = kidsModeFromV4 === 'whitelist'
                ? kidsWhitelistChannelsV4
                : (kidsBlockedChannelsV4.length > 0 ? kidsBlockedChannelsV4 : effectiveKidsChannels);

            const effectiveKidsKeywords = (kidsKeywordsV4 != null)
                ? kidsKeywordsV4
                : kidsKeywordsV3;

            const dedupeChannels = (channels = []) => {
                const out = [];
                const seen = new Set();
                for (const ch of Array.isArray(channels) ? channels : []) {
                    if (!ch) continue;
                    const normalized = (() => {
                        if (typeof ch === 'string') {
                            const trimmed = ch.trim();
                            if (!trimmed) return null;
                            const looksLikeHandle = trimmed.startsWith('@');
                            return {
                                name: trimmed,
                                id: trimmed,
                                handle: looksLikeHandle ? trimmed.toLowerCase() : null,
                                handleDisplay: looksLikeHandle ? trimmed : null,
                                canonicalHandle: looksLikeHandle ? trimmed : null,
                                customUrl: null,
                                logo: null,
                                filterAll: false,
                                originalInput: trimmed
                            };
                        }
                        if (typeof ch === 'object') {
                            return ch;
                        }
                        return null;
                    })();
                    if (!normalized || typeof normalized !== 'object') continue;
                    const id = typeof normalized.id === 'string' ? normalized.id.trim().toLowerCase() : '';
                    const handle = typeof normalized.handle === 'string' ? normalized.handle.trim().toLowerCase() : '';
                    const customUrl = typeof normalized.customUrl === 'string' ? normalized.customUrl.trim().toLowerCase() : '';
                    const name = typeof normalized.name === 'string' ? normalized.name.trim().toLowerCase() : '';
                    const key = id ? `id:${id}` : (handle ? `handle:${handle}` : (customUrl ? `custom:${customUrl}` : (name ? `name:${name}` : '')));
                    if (!key) continue;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    out.push(normalized);
                }
                return out;
            };

            const compileWhitelistChannels = (channels = []) => {
                const out = [];
                for (const ch of Array.isArray(channels) ? channels : []) {
                    if (!ch) continue;
                    if (typeof ch === 'object' && ch.managedListPaused === true) continue;
                    if (typeof ch === 'string') {
                        const trimmed = ch.trim();
                        if (!trimmed) continue;
                        const looksLikeHandle = trimmed.startsWith('@');
                        const canonicalHandle = looksLikeHandle ? trimmed : null;
                        const normalizedHandle = looksLikeHandle ? trimmed.toLowerCase() : null;
                        out.push({
                            name: trimmed,
                            id: trimmed,
                            handle: normalizedHandle,
                            handleDisplay: looksLikeHandle ? trimmed : null,
                            canonicalHandle: canonicalHandle,
                            logo: null,
                            filterAll: false,
                            originalInput: trimmed,
                            customUrl: null,
                            source: null,
                            addedAt: null,
                            collaborationGroupId: null,
                            collaborationWith: null,
                            allCollaborators: null
                        });
                        continue;
                    }
                    if (ch && typeof ch === 'object') {
                        const candidateCanonical = (ch.canonicalHandle || ch.handle || '').trim();
                        const canonicalHandle = candidateCanonical.startsWith('@') ? candidateCanonical : '';
                        const normalizedHandle = canonicalHandle ? canonicalHandle.toLowerCase() : null;
                        const candidateDisplay = (ch.handleDisplay || '').trim();
                        const displayHandle = candidateDisplay.startsWith('@')
                            ? candidateDisplay
                            : (canonicalHandle || '');
                        const collaborationGroupId = typeof ch.collaborationGroupId === 'string' ? ch.collaborationGroupId : null;
                        const collaborationWith = Array.isArray(ch.collaborationWith) ? ch.collaborationWith : null;
                        const allCollaborators = Array.isArray(ch.allCollaborators) ? ch.allCollaborators : null;
                        const channelObj = {
                            name: ch.name,
                            id: ch.id || ch.originalInput || ch.handle || ch.customUrl || ch.name || '',
                            handle: normalizedHandle,
                            handleDisplay: displayHandle || null,
                            canonicalHandle: canonicalHandle || null,
                            logo: ch.logo || null,
                            filterAll: ch.filterAll || false,
                            filterAllComments: ch.filterAllComments ?? true,
                            originalInput: ch.originalInput || ch.id || ch.handle || ch.name || null,
                            customUrl: ch.customUrl || null,
                            source: typeof ch.source === 'string' ? ch.source : null,
                            addedAt: typeof ch.addedAt === 'number' ? ch.addedAt : null,
                            collaborationGroupId,
                            collaborationWith,
                            allCollaborators
                        };
                        if (!channelObj.id && !channelObj.handle && !channelObj.customUrl && !channelObj.name) continue;
                        out.push(channelObj);
                    }
                }
                return dedupeChannels(out);
            };

            compiledSettings.whitelistChannels = compileWhitelistChannels(
                rawWhitelistChannels.filter(channel => (
                    compiledSettings.listMode === 'whitelist' || channel?.modeBootstrapCopy !== true
                ))
            );

            const storedChannels = shouldUseKidsProfile
                ? effectiveKidsChannels
                : (() => {
                    // Main profile blocklist channels are written by the dashboard/popup under
                    // `channels`; `blockedChannels` is kept as a migration/schema alias.
                    const mainChannels = Array.isArray(activeMain.channels)
                        ? activeMain.channels
                        : (Array.isArray(activeMain.blockedChannels) ? activeMain.blockedChannels : items.filterChannels);
                    if (!syncKidsToMain) return mainChannels;
                    if (mainModeFromV4 !== 'blocklist') return mainChannels;
                    if (kidsModeFromV4 !== 'blocklist') return mainChannels;
                    const kidsChannelsWithTag = effectiveKidsChannelsForSync.map(ch => ({ ...ch, __ftFromKids: true }));
                    const merged = dedupeChannels([...(Array.isArray(mainChannels) ? mainChannels : []), ...kidsChannelsWithTag]);
                    return merged;
                })();
            let compiledChannels = [];
            const additionalKeywordsFromChannels = [];

            if (Array.isArray(storedChannels)) {
                compiledChannels = storedChannels.map(ch => {
                    if (typeof ch === 'string') {
                        const trimmed = ch.trim();
                        const looksLikeHandle = trimmed.startsWith('@');
                        const looksLikeUc = trimmed.toUpperCase().startsWith('UC');
                        const canonicalHandle = looksLikeHandle ? trimmed : null;
                        const normalizedHandle = looksLikeHandle ? trimmed.toLowerCase() : null;
                        // Legacy string format - convert to object format
                        return {
                            name: trimmed,
                            id: trimmed, // Preserve case for UC IDs
                            handle: normalizedHandle,
                            handleDisplay: looksLikeHandle ? trimmed : null,
                            canonicalHandle: canonicalHandle,
                            logo: null,
                            filterAll: false,
                            originalInput: trimmed
                        };
                    } else if (ch && typeof ch === 'object') {
                        if (ch.managedListPaused === true) return null;
                        // New object format - preserve the original case for IDs and handles
                        // canonicalHandle should only come from actual handle sources, not channel name
                        const candidateCanonical = (ch.canonicalHandle || ch.handle || '').trim();
                        const canonicalHandle = candidateCanonical.startsWith('@') ? candidateCanonical : '';
                        // normalizedHandle must only be set if there's an actual @handle, never from channel name
                        const normalizedHandle = canonicalHandle ? canonicalHandle.toLowerCase() : null;
                        const candidateDisplay = (ch.handleDisplay || '').trim();
                        const displayHandle = candidateDisplay.startsWith('@')
                            ? candidateDisplay
                            : (canonicalHandle || '');
                        const filterAllComments = (typeof ch.filterAllComments === 'boolean') ? ch.filterAllComments : true;
                        const collaborationGroupId = typeof ch.collaborationGroupId === 'string' ? ch.collaborationGroupId : null;
                        const collaborationWith = Array.isArray(ch.collaborationWith) ? ch.collaborationWith : null;
                        const allCollaborators = Array.isArray(ch.allCollaborators) ? ch.allCollaborators : null;
                        const channelObj = {
                            name: ch.name,
                            id: ch.id || '', // Preserve case for UC IDs
                            handle: normalizedHandle,
                            handleDisplay: displayHandle || null,
                            canonicalHandle: canonicalHandle || null,
                            logo: ch.logo || null,
                            filterAll: !!ch.filterAll,
                            filterAllComments,
                            originalInput: ch.originalInput || ch.id || ch.handle || ch.name || null,
                            customUrl: ch.customUrl || null,  // c/Name or user/Name for legacy channels
                            source: typeof ch.source === 'string' ? ch.source : null,
                            addedAt: typeof ch.addedAt === 'number' ? ch.addedAt : null,
                            collaborationGroupId,
                            collaborationWith,
                            allCollaborators
                        };

                        // If filterAll is enabled, add the channel name to keywords
                        const filterAllWord = channelObj.filterAll ? getChannelDerivedKeywordWord(channelObj) : '';
                        if (filterAllWord) {
                            additionalKeywordsFromChannels.push(compileKeywordPattern(filterAllWord, true));
                        }

                        return channelObj;
                    }
                    return null;
                }).filter(Boolean);

                const beforeCount = compiledChannels.length;
                compiledChannels = compiledChannels.filter(ch => {
                    if (!ch || typeof ch !== 'object') return false;
                    const id = typeof ch.id === 'string' ? ch.id.trim() : '';
                    const handle = typeof ch.handle === 'string' ? ch.handle.trim() : '';
                    const customUrl = typeof ch.customUrl === 'string' ? ch.customUrl.trim() : '';
                    const originalInput = typeof ch.originalInput === 'string' ? ch.originalInput.trim() : '';

                    if (id && id.toUpperCase().startsWith('UC')) return true;
                    if (id) return true;
                    if (handle.startsWith('@')) return true;
                    if (customUrl.startsWith('c/') || customUrl.startsWith('user/')) return true;
                    if (originalInput.startsWith('watch:')) return true;
                    if (ch.source === 'blocktube-channel-name' && (originalInput || typeof ch.name === 'string')) return true;

                    console.warn('FilterTube Background: Dropping invalid channel entry missing id/handle/customUrl', ch);
                    return false;
                });

                if (compiledChannels.length !== beforeCount) {
                    if (!shouldUseKidsProfile) {
                        storageUpdates.filterChannels = compiledChannels;
                    }
                }
            } else if (typeof storedChannels === 'string') {
                // Legacy string format
                compiledChannels = storedChannels
                    .split(',')
                    .map(c => c.trim()) // Preserve case for UC IDs
                    .filter(Boolean)
                    .map(c => ({ name: c, id: c, handle: null, handleDisplay: c, canonicalHandle: null, filterAll: false }));
                if (!shouldUseKidsProfile) {
                    storageUpdates.filterChannels = compiledChannels;
                    storageUpdates.uiChannels = compiledChannels.map(ch => ch.name);
                }
            }

            compiledSettings.filterChannels = compiledChannels;

            // Merge channel-based keywords with existing keywords (with deduplication)
            if (additionalKeywordsFromChannels.length > 0) {
                // Create a Set of existing patterns for deduplication
                const existingPatterns = new Set(
                    compiledSettings.filterKeywords.map(kw => kw.pattern.toLowerCase())
                );

                // Only add channel keywords that don't already exist
                const uniqueChannelKeywords = additionalKeywordsFromChannels.filter(kw => {
                    return !existingPatterns.has(kw.pattern.toLowerCase());
                });

                if (uniqueChannelKeywords.length > 0) {
                    compiledSettings.filterKeywords = [
                        ...compiledSettings.filterKeywords,
                        ...uniqueChannelKeywords
                    ];

                    // Persist channel-based keywords to Main's keyword storage
                    // Only if NOT using Kids profile (Main profile only)
                    if (!shouldUseKidsProfile) {
                        const activeProfileId = items.ftActiveProfileId || 'default';
                        
                        // Determine which keyword list to update based on Main's mode
                        // V4 schema uses 'blockedKeywords' for blocklist mode, 'whitelistKeywords' for whitelist mode
                        const isWhitelistMode = mainModeFromV4 === 'whitelist';
                        const keywordKey = isWhitelistMode ? 'whitelistKeywords' : 'blockedKeywords';
                        const currentKeywords = Array.isArray(activeMain[keywordKey]) ? activeMain[keywordKey] : [];
                        
                        // Get existing words to avoid duplicates
                        const existingWords = new Set(
                            currentKeywords.map(k => (typeof k === 'object' ? k.word : String(k)).toLowerCase())
                        );
                        
                        // Convert compiled keyword format back to storage format
                        const keywordsToPersist = uniqueChannelKeywords
                            .map(kw => {
                                const word = kw.pattern.replace(/\\([.*+?^${}()|[\]\\])/g, '$1');
                                // Skip if already exists in storage
                                if (existingWords.has(word.toLowerCase())) return null;
                                return {
                                    word: word,
                                    exact: false,
                                    comments: false,
                                    addedAt: Date.now(),
                                    source: 'filterAll_channel'
                                };
                            })
                            .filter(Boolean);
                        
                        if (keywordsToPersist.length > 0 && items.ftProfilesV4?.profiles?.[activeProfileId]) {
                            const updatedKeywords = [...currentKeywords, ...keywordsToPersist];
                            // Update the nested structure properly
                            const updatedProfilesV4 = {
                                ...items.ftProfilesV4,
                                profiles: {
                                    ...items.ftProfilesV4.profiles,
                                    [activeProfileId]: {
                                        ...items.ftProfilesV4.profiles[activeProfileId],
                                        main: {
                                            ...items.ftProfilesV4.profiles[activeProfileId].main,
                                            [keywordKey]: updatedKeywords
                                        }
                                    }
                                }
                            };
                            // Save to storage immediately
                            browserAPI.storage.local.set({ ftProfilesV4: updatedProfilesV4 });
                            console.log(`[FilterTube Sync] Persisted ${keywordsToPersist.length} new channel keywords to Main ${keywordKey}`);
                        }
                    }
                }

                if (uniqueChannelKeywords.length > 0) {
                    console.log(`[FilterTube Sync] Added ${uniqueChannelKeywords.length} channel keywords to compiled settings`);
                }
            }

            // Pass through the channel map (UC ID <-> @handle mappings)
            compiledSettings.channelMap = items.channelMap || {};

            // Pass through the video-channel map (videoId -> channelId for Shorts/playlist persistence).
            // Include pending in-memory updates so a just-blocked playlist row can re-filter
            // before the debounced storage flush completes.
            const compiledVideoChannelMap = {
                ...((items.videoChannelMap && typeof items.videoChannelMap === 'object') ? items.videoChannelMap : {})
            };
            for (const [pendingVideoId, pendingChannelId] of pendingVideoChannelMapUpdates.entries()) {
                if (pendingVideoId && pendingChannelId) {
                    compiledVideoChannelMap[pendingVideoId] = pendingChannelId;
                }
            }
            compiledSettings.videoChannelMap = compiledVideoChannelMap;
            videoChannelMapCache = { ...compiledVideoChannelMap };

            compiledSettings.videoMetaMap = items.videoMetaMap || {};

            // Kids profile keyword compilation (YouTube Kids domain only)
            if (shouldUseKidsProfile) {
                const rawKidsKeywords = effectiveKidsKeywords;
                // Same compiler as Main: plain-string rows (Android stores Kids words as strings),
                // regex rows, date windows and paused rows all behave as on the phone.
                const compiledKidsKeywords = compileKeywordEntries(rawKidsKeywords, entry => {
                    return !(typeof entry === 'object' && entry?.scope === 'comment');
                });

                const compiledKidsKeywordsComments = compileKeywordEntries(rawKidsKeywords, entry => {
                    return (typeof entry === 'object' && entry) ? entry.comments === true : false;
                });

                // Preserve channel-derived keywords (Filter All) alongside kids keyword list.
                // We want: (kids keyword entries) + (channel-derived patterns) with de-dup.
                const mergeWithChannels = (baseList = []) => {
                    const merged = [];
                    const seen = new Set();
                    const pushUnique = (entry) => {
                        if (!entry?.pattern) return;
                        const key = `${String(entry.pattern).toLowerCase()}::${String(entry.flags || '').toLowerCase()}`;
                        if (seen.has(key)) return;
                        seen.add(key);
                        merged.push(entry);
                    };
                    baseList.forEach(pushUnique);
                    (additionalKeywordsFromChannels || []).forEach(pushUnique);
                    return merged;
                };

                compiledSettings.filterKeywords = mergeWithChannels(compiledKidsKeywords);
                compiledSettings.filterKeywordsComments = mergeWithChannels(compiledKidsKeywordsComments);
            }

            // Pass through boolean flags
            compiledSettings.enabled = enabledFromV4;
            compiledSettings.hideAllComments = hideCommentsFromV4;
            compiledSettings.filterComments = false;
            compiledSettings.useExactWordMatching = useExact;
            const activeAppControls = activeProfile?.study?.appControls && typeof activeProfile.study.appControls === 'object'
                ? activeProfile.study.appControls
                : null;
            const appControlsWeb = globalThis.FilterTubeAppControlsWeb;
            const appControlsContext = appControlsWeb
                ? appControlsWeb.activeContextFromStudy(compiledSettings.study)
                : 'FREE';
            compiledSettings.appControls = activeAppControls;
            compiledSettings.appControlsContext = appControlsContext;
            const appControlsHidesShorts = !!(appControlsWeb && activeAppControls
                && appControlsWeb.shouldHideVideoShorts(activeAppControls, { context: appControlsContext, nowMs: Date.now() }));
            compiledSettings.hideAllShorts = boolFromV4('hideShorts', items.hideAllShorts || false) || appControlsHidesShorts;
            compiledSettings.hideHomeFeed = boolFromV4('hideHomeFeed', items.hideHomeFeed || false);
            compiledSettings.hideSponsoredCards = boolFromV4('hideSponsoredCards', items.hideSponsoredCards !== false);
            compiledSettings.contentOnlyPlayback = hasProfilesV4 ? activeSettings.contentOnlyPlayback !== false : items.contentOnlyPlayback !== false;
            compiledSettings.hidePlayables = boolFromV4('hidePlayables', items.hidePlayables || false);
            compiledSettings.hideWatchPlaylistPanel = boolFromV4('hideWatchPlaylistPanel', items.hideWatchPlaylistPanel || false);
            compiledSettings.hidePlaylistCards = boolFromV4('hidePlaylistCards', items.hidePlaylistCards || false);
            compiledSettings.hideMembersOnly = boolFromV4('hideMembersOnly', items.hideMembersOnly || false);
            compiledSettings.hideAiLabelled = boolFromV4('hideAiLabelled', items.hideAiLabelled || false);
            if (compiledSettings.hideAiLabelled && aiLabelledVideos) {
                // Every video this profile has seen with the platform's label.
                compiledSettings.blockedVideoIds = Array.from(new Set(
                    (compiledSettings.blockedVideoIds || []).concat(aiLabelledVideos.list(activeProfileId))
                ));
            }
            compiledSettings.hideMixPlaylists = boolFromV4('hideMixPlaylists', items.hideMixPlaylists || false);
            compiledSettings.hideVideoSidebar = boolFromV4('hideVideoSidebar', items.hideVideoSidebar || false);
            compiledSettings.hideRecommended = boolFromV4('hideRecommended', items.hideRecommended || false);
            compiledSettings.hideLiveChat = boolFromV4('hideLiveChat', items.hideLiveChat || false);
            compiledSettings.hideVideoInfo = boolFromV4('hideVideoInfo', items.hideVideoInfo || false);
            compiledSettings.hideVideoButtonsBar = boolFromV4('hideVideoButtonsBar', items.hideVideoButtonsBar || false);
            compiledSettings.hideAskButton = boolFromV4('hideAskButton', items.hideAskButton || false);
            compiledSettings.hideVideoChannelRow = boolFromV4('hideVideoChannelRow', items.hideVideoChannelRow || false);
            compiledSettings.hideVideoDescription = boolFromV4('hideVideoDescription', items.hideVideoDescription || false);
            compiledSettings.hideMerchTicketsOffers = boolFromV4('hideMerchTicketsOffers', items.hideMerchTicketsOffers || false);
            compiledSettings.hideEndscreenVideowall = boolFromV4('hideEndscreenVideowall', items.hideEndscreenVideowall || false);
            compiledSettings.hideEndscreenCards = boolFromV4('hideEndscreenCards', items.hideEndscreenCards || false);
            compiledSettings.disableAutoplay = boolFromV4('disableAutoplay', items.disableAutoplay || false);
            compiledSettings.skipBlockedAutoplay = boolFromV4('skipBlockedAutoplay', items.skipBlockedAutoplay !== false);
            compiledSettings.quietBlocking = boolFromV4('quietBlocking', items.quietBlocking || false);
            // The Kids space has its own Quiet blocking (profile.kids.quietBlocking, off by default);
            // Main's setting never quiets the Kids site, and the Kids one never quiets Main.
            if (shouldUseKidsProfile) {
                compiledSettings.quietBlocking = activeKids.quietBlocking === true;
            }
            compiledSettings.alwaysUseOriginalAudio = boolFromV4('alwaysUseOriginalAudio', items.alwaysUseOriginalAudio || false);
            compiledSettings.disableAnnotations = boolFromV4('disableAnnotations', items.disableAnnotations || false);
            compiledSettings.hideTopHeader = boolFromV4('hideTopHeader', items.hideTopHeader || false);
            compiledSettings.hideNotificationBell = boolFromV4('hideNotificationBell', items.hideNotificationBell || false);
            compiledSettings.hideExploreTrending = boolFromV4('hideExploreTrending', items.hideExploreTrending || false);
            compiledSettings.hideMoreFromYouTube = boolFromV4('hideMoreFromYouTube', items.hideMoreFromYouTube || false);
            compiledSettings.hideSubscriptions = boolFromV4('hideSubscriptions', items.hideSubscriptions || false);
            compiledSettings.showQuickBlockButton = boolFromV4('showQuickBlockButton', items.showQuickBlockButton !== false);
            compiledSettings.showBlockMenuItem = boolFromV4('showBlockMenuItem', items.showBlockMenuItem !== false);
            compiledSettings.hideSearchShelves = boolFromV4('hideSearchShelves', items.hideSearchShelves || false);

            const profileSettings = activeProfile?.settings || {};
            compiledSettings.searchFilters = profileSettings.searchFilters && typeof profileSettings.searchFilters === "object" ? profileSettings.searchFilters : null;
            const profileContentFilters = (() => {
                try {
                    if (shouldUseKidsProfile) {
                        const kidsFilters = activeKids && typeof activeKids === 'object' ? activeKids.contentFilters : null;
                        if (kidsFilters && typeof kidsFilters === 'object' && !Array.isArray(kidsFilters)) return kidsFilters;
                        return null;
                    }
                    const mainFilters = profileSettings && typeof profileSettings === 'object' ? profileSettings.contentFilters : null;
                    if (mainFilters && typeof mainFilters === 'object' && !Array.isArray(mainFilters)) return mainFilters;
                } catch (e) {
                }
                return null;
            })();
            const legacyContentFilters = (!shouldUseKidsProfile && items.contentFilters && typeof items.contentFilters === 'object' && !Array.isArray(items.contentFilters))
                ? items.contentFilters
                : null;
            compiledSettings.contentFilters = profileContentFilters || legacyContentFilters || {
                duration: { enabled: false, minMinutes: 0, maxMinutes: 0, condition: 'between' },
                uploadDate: { enabled: false, fromDate: '', toDate: '', condition: 'newer' },
                uppercase: { enabled: false, mode: 'single_word', minWordLength: 2 }
            };

            const profileCategoryFilters = (() => {
                try {
                    if (shouldUseKidsProfile) {
                        const kidsFilters = activeKids && typeof activeKids === 'object' ? activeKids.categoryFilters : null;
                        if (kidsFilters && typeof kidsFilters === 'object' && !Array.isArray(kidsFilters)) return kidsFilters;
                        return null;
                    }
                    const mainFilters = profileSettings && typeof profileSettings === 'object' ? profileSettings.categoryFilters : null;
                    if (mainFilters && typeof mainFilters === 'object' && !Array.isArray(mainFilters)) return mainFilters;
                } catch (e) {
                }
                return null;
            })();
            const legacyCategoryFilters = (!shouldUseKidsProfile && items.categoryFilters && typeof items.categoryFilters === 'object' && !Array.isArray(items.categoryFilters))
                ? items.categoryFilters
                : null;
            compiledSettings.categoryFilters = profileCategoryFilters || legacyCategoryFilters || {
                enabled: false,
                mode: 'block',
                selected: []
            };

            const profileLanguageFilters = (() => {
                try {
                    if (shouldUseKidsProfile) return null;
                    const mainFilters = profileSettings && typeof profileSettings === 'object' ? profileSettings.languageFilters : null;
                    if (mainFilters && typeof mainFilters === 'object' && !Array.isArray(mainFilters)) return mainFilters;
                } catch (e) {
                }
                return null;
            })();
            const legacyLanguageFilters = (!shouldUseKidsProfile && items.languageFilters && typeof items.languageFilters === 'object' && !Array.isArray(items.languageFilters))
                ? items.languageFilters
                : null;
            compiledSettings.languageFilters = profileLanguageFilters || legacyLanguageFilters || {
                enabled: false,
                mode: 'block',
                selected: []
            };

            console.log(`FilterTube Background: Compiled ${targetProfile} settings: ${compiledChannels.length} channels, ${compiledSettings.filterKeywords.length} keywords`);

            // Update cache
            compiledSettingsCache[targetProfile] = compiledSettings;

            resolve(compiledSettings);
        });
    });
}

const FILTERTUBE_YOUTUBE_TAB_URLS = ['*://*.youtube.com/*', '*://*.youtubekids.com/*'];
const SHOW_UPDATE_REFRESH_PROMPT_KEY = 'showUpdateRefreshPrompt';

/**
 * The refresh reminder is a device-wide preference. A missing value is
 * intentionally treated as enabled so existing installations receive the
 * same behavior as fresh installs until they opt out.
 */
function shouldShowUpdateRefreshPrompt(settings = {}) {
    return settings?.[SHOW_UPDATE_REFRESH_PROMPT_KEY] !== false
        && settings?.firstRunRefreshNeeded !== false;
}

function refreshYouTubeTabs() {
    try {
        browserAPI.tabs.query({ url: FILTERTUBE_YOUTUBE_TAB_URLS }, (tabs) => {
            if (browserAPI.runtime.lastError) {
                console.warn('FilterTube: tabs.query failed', browserAPI.runtime.lastError);
                return;
            }
            (tabs || []).forEach(tab => {
                if (!tab?.id) return;
                sendMessageToTabQuietly(tab.id, { action: 'FilterTube_RefreshNow' });
            });
        });
    } catch (e) {
    }
}

// Extension installed or updated handler
browserAPI.runtime.onInstalled.addListener(function (details) {
    if (details.reason === 'install') {
        console.log('FilterTube extension installed');

        // Initialize with some default settings
        browserAPI.storage.local.set({
            filterKeywords: '',
            filterChannels: '',
            useExactWordMatching: false,
            hideAllComments: false,
            hideAllShorts: false,
            hideSponsoredCards: true,
            contentOnlyPlayback: true,
            // #82: autoplay and Next move past a blocked video (playlists and Mixes always do).
            // New installs only; an existing choice is never changed.
            skipBlockedAutoplay: true,
            showQuickBlockButton: true,
            showBlockMenuItem: true,
            [SHOW_UPDATE_REFRESH_PROMPT_KEY]: true,
            firstRunRefreshNeeded: true,
            releaseNotesSeenVersion: CURRENT_VERSION,
            releaseNotesPayload: null,
            // The options page shows Kriti's welcome once, on its first open (js/mascots.js).
            ftMascotWelcomePending: true
        }, () => {
            applyQuickBlockDefaultMigrationOnce({ isInstall: true })
                .then(() => applyKeywordCommentsScopeMigrationOnce())
                .then(() => applyAdvertVoidDefaultMigrationOnce())
                .catch(() => {
                })
                .finally(refreshYouTubeTabs);
        });
    } else if (details.reason === 'update') {
        console.log('FilterTube extension updated from version ' + details.previousVersion);
        applyQuickBlockDefaultMigrationOnce({ previousVersion: details.previousVersion || '' })
            .then(() => applyKeywordCommentsScopeMigrationOnce())
            .then(() => applyAdvertVoidDefaultMigrationOnce())
            .catch(() => {
            })
            .finally(refreshYouTubeTabs);
        buildReleaseNotesPayload(CURRENT_VERSION).then((payload) => {
            browserAPI.storage.local.set({
                releaseNotesPayload: payload,
                firstRunRefreshNeeded: true
            });
        }).catch(error => {
            console.warn('FilterTube Background: unable to prepare release notes payload', error);
        });
        // You could handle migration of settings between versions here if needed
    }
});

function handleFetchShortsIdentityMessage(request, sendResponse) {
    const videoId = typeof request.videoId === 'string' ? request.videoId.trim() : '';
    if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
        sendResponse({ success: false, error: 'invalid_video_id' });
        return;
    }

    const normalizedHandle = typeof FilterTubeIdentity?.normalizeHandleValue === 'function'
        ? FilterTubeIdentity.normalizeHandleValue(request.expectedHandle || '')
        : '';
    const cacheKey = normalizedHandle ? `${videoId}:${normalizedHandle}` : videoId;

    if (shortsIdentitySessionCache.has(cacheKey)) {
        sendResponse({ success: true, identity: shortsIdentitySessionCache.get(cacheKey) });
        return;
    }

    if (pendingShortsIdentityFetches.has(cacheKey)) {
        pendingShortsIdentityFetches.get(cacheKey).then(sendResponse);
        return;
    }

    const fetchPromise = (async () => {
        try {
            const identity = await performShortsIdentityFetch(videoId, normalizedHandle);
            if (identity) {
                shortsIdentitySessionCache.set(cacheKey, identity);
                return { success: true, identity };
            }
            return { success: false, identity: null, error: 'not_found' };
        } catch (error) {
            console.debug('FilterTube Background: fetchShortsIdentity failed', error);
            return { success: false, error: 'shorts_fetch_failed' };
        } finally {
            pendingShortsIdentityFetches.delete(cacheKey);
        }
    })();

    pendingShortsIdentityFetches.set(cacheKey, fetchPromise);
    fetchPromise.then(sendResponse);
}

function handleFetchWatchIdentityMessage(request, sendResponse) {
    const videoId = typeof request.videoId === 'string' ? request.videoId.trim() : '';
    if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
        sendResponse({ success: false, error: 'invalid_video_id' });
        return;
    }

    const profileType = request?.profileType === 'kids' ? 'kids' : 'main';

    (async () => {
        try {
            const identity = profileType === 'kids'
                ? (await performKidsWatchIdentityFetch(videoId) || await performWatchIdentityFetch(videoId))
                : await performWatchIdentityFetch(videoId);

            if (identity) {
                sendResponse({ success: true, identity });
                return;
            }

            sendResponse({ success: false, identity: null, error: 'not_found' });
        } catch (error) {
            console.debug('FilterTube Background: fetchWatchIdentity failed', error);
            sendResponse({ success: false, error: 'watch_fetch_failed' });
        }
    })();
}

function storageGet(keys) {
    return new Promise((resolve) => browserAPI.storage.local.get(keys, resolve));
}

function identityHasAlternateMetadata(identity) {
    return Boolean(
        identity &&
        (
            identity.handle ||
            identity.canonicalHandle ||
            identity.handleDisplay ||
            identity.customUrl
        )
    );
}

function mergeStoredVideoIdentity(storedIdentity, fetchedIdentity) {
    if (!storedIdentity) return fetchedIdentity || null;
    if (!fetchedIdentity) return storedIdentity;

    const storedId = typeof storedIdentity.id === 'string' ? storedIdentity.id.trim() : '';
    const fetchedId = typeof fetchedIdentity.id === 'string' ? fetchedIdentity.id.trim() : '';
    const idsConflict = Boolean(
        storedId &&
        fetchedId &&
        storedId.toLowerCase() !== fetchedId.toLowerCase()
    );

    if (idsConflict) {
        return {
            ...storedIdentity,
            videoId: storedIdentity.videoId || fetchedIdentity.videoId,
            name: storedIdentity.name || fetchedIdentity.name || '',
            logo: storedIdentity.logo || fetchedIdentity.logo || null
        };
    }

    return {
        ...storedIdentity,
        ...fetchedIdentity,
        id: storedIdentity.id || fetchedIdentity.id,
        videoId: fetchedIdentity.videoId || storedIdentity.videoId,
        handle: fetchedIdentity.handle || fetchedIdentity.canonicalHandle || fetchedIdentity.handleDisplay || storedIdentity.handle || null,
        canonicalHandle: fetchedIdentity.canonicalHandle || fetchedIdentity.handle || storedIdentity.canonicalHandle || storedIdentity.handle || null,
        handleDisplay: fetchedIdentity.handleDisplay || fetchedIdentity.handle || storedIdentity.handleDisplay || storedIdentity.handle || null,
        customUrl: fetchedIdentity.customUrl || storedIdentity.customUrl || null,
        name: fetchedIdentity.name || storedIdentity.name || '',
        logo: fetchedIdentity.logo || storedIdentity.logo || null
    };
}

async function buildStoredVideoIdentity(videoId, storedId) {
    if (!videoId || !storedId || !/^UC[a-zA-Z0-9_-]{22}$/.test(String(storedId).trim())) {
        return null;
    }

    const id = String(storedId).trim();
    const idKey = id.toLowerCase();
    const identity = {
        id,
        videoId,
        source: 'videoChannelMap'
    };

    try {
        const stored = await storageGet([
            'channelMap',
            'filterChannels',
            'ftProfilesV3',
            FT_PROFILES_V4_KEY
        ]);
        const channelMap = stored?.channelMap && typeof stored.channelMap === 'object' ? stored.channelMap : {};
        const mappedAlias = typeof channelMap[idKey] === 'string' ? channelMap[idKey].trim() : '';
        if (mappedAlias) {
            if (mappedAlias.startsWith('@')) {
                identity.handle = mappedAlias;
                identity.canonicalHandle = mappedAlias;
                identity.handleDisplay = mappedAlias;
            } else if (mappedAlias.startsWith('c/') || mappedAlias.startsWith('user/')) {
                identity.customUrl = mappedAlias;
            }
        }

        const channelLists = [];
        if (Array.isArray(stored?.filterChannels)) channelLists.push(stored.filterChannels);

        const profilesV3 = safeObject(stored?.ftProfilesV3);
        const profilesV3Main = safeObject(profilesV3.main);
        const profilesV3Kids = safeObject(profilesV3.kids);
        [
            profilesV3Main.channels,
            profilesV3Main.whitelistChannels,
            profilesV3Main.whitelistedChannels,
            profilesV3Kids.blockedChannels,
            profilesV3Kids.whitelistChannels,
            profilesV3Kids.whitelistedChannels
        ].forEach(list => {
            if (Array.isArray(list)) channelLists.push(list);
        });

        const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
        if (profilesV4 && typeof profilesV4 === 'object' && profilesV4.profiles && typeof profilesV4.profiles === 'object') {
            Object.values(profilesV4.profiles).forEach(profile => {
                const main = safeObject(profile?.main);
                const kids = safeObject(profile?.kids);
                [
                    main.channels,
                    main.whitelistChannels,
                    kids.blockedChannels,
                    kids.whitelistChannels
                ].forEach(list => {
                    if (Array.isArray(list)) channelLists.push(list);
                });
            });
        }

        let matched = null;
        for (const list of channelLists) {
            matched = list.find(channel => {
                const channelId = typeof channel?.id === 'string' ? channel.id.trim().toLowerCase() : '';
                return channelId === idKey;
            });
            if (matched) break;
        }

        if (matched) {
            const handle = normalizeHandleForStorage(matched.handle || matched.canonicalHandle || matched.handleDisplay || '');
            if (handle) {
                identity.handle = identity.handle || handle;
                identity.canonicalHandle = identity.canonicalHandle || handle;
                identity.handleDisplay = identity.handleDisplay || normalizeHandleForStorage(matched.handleDisplay || '') || handle;
            }
            if (!identity.customUrl && matched.customUrl) identity.customUrl = matched.customUrl;
            if (!identity.name && matched.name) identity.name = matched.name;
            if (!identity.logo && matched.logo) identity.logo = matched.logo;
        }
    } catch (error) {
        console.debug('FilterTube Background: stored video identity enrichment failed', error);
    }

    return identity;
}

async function performShortsIdentityFetch(videoId, normalizedHandle) {
    const stored = await storageGet(['videoChannelMap']);
    const storedId = stored?.videoChannelMap?.[videoId];
    let storedIdentity = null;
    if (storedId) {
        storedIdentity = await buildStoredVideoIdentity(videoId, storedId);
        if (identityHasAlternateMetadata(storedIdentity)) return storedIdentity;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort('timeout'), SHORTS_FETCH_TIMEOUT_MS);
    try {
        const response = await fetch(`https://www.youtube.com/shorts/${videoId}`, {
            credentials: 'include',
            headers: { 'Accept': 'text/html' },
            signal: controller.signal
        });

        if (!response.ok || !response.body) {
            console.debug('FilterTube Background: Shorts response not usable', response.status);
            return storedIdentity;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let previewBuffer = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            previewBuffer += decoder.decode(value, { stream: true });
            const quickIdentity = extractIdentityFromPreview(previewBuffer, normalizedHandle);
            if (quickIdentity) {
                controller.abort('identity_found');
                quickIdentity.partial = true;
                quickIdentity.videoId = videoId;
                return mergeStoredVideoIdentity(storedIdentity, quickIdentity);
            }

            if (previewBuffer.length >= SHORTS_PARTIAL_STREAM_LIMIT) {
                await reader.cancel();
                controller.abort('preview_limit');
                break;
            }
        }

        previewBuffer += decoder.decode();
        const fallbackIdentity = extractIdentityFromPreview(previewBuffer, normalizedHandle);
        if (fallbackIdentity) {
            fallbackIdentity.videoId = videoId;
            return mergeStoredVideoIdentity(storedIdentity, fallbackIdentity);
        }

        return storedIdentity;
    } catch (error) {
        if (error?.name === 'AbortError') {
            console.debug('FilterTube Background: Shorts fetch aborted', error?.message || '');
        } else {
            console.debug('FilterTube Background: Shorts fetch exception', error);
        }
        return storedIdentity;
    } finally {
        clearTimeout(timeoutId);
    }
}

function extractIdentityFromPreview(preview, normalizedHandle) {
    if (!preview || typeof FilterTubeIdentity?.fastExtractIdentityFromHtmlChunk !== 'function') {
        return null;
    }
    const identity = FilterTubeIdentity.fastExtractIdentityFromHtmlChunk(preview);
    if (!identity) return null;

    const normalizedFound = typeof FilterTubeIdentity.normalizeHandleValue === 'function'
        ? FilterTubeIdentity.normalizeHandleValue(identity.handle || '')
        : '';

    if (normalizedHandle && normalizedFound && normalizedFound !== normalizedHandle) {
        return null;
    }

    return identity;
}

function extractKidsWatchIdentityFromPreview(preview) {
    if (!preview || typeof preview !== 'string') return null;

    const base = typeof FilterTubeIdentity?.fastExtractIdentityFromHtmlChunk === 'function'
        ? FilterTubeIdentity.fastExtractIdentityFromHtmlChunk(preview)
        : null;
    if (base?.id || base?.handle || base?.customUrl) return base;

    const hrefIdMatch = preview.match(/href="\/channel\/(UC[\w-]{22})"/i);
    if (hrefIdMatch && hrefIdMatch[1]) {
        return { id: hrefIdMatch[1] };
    }

    return null;
}

async function performKidsWatchIdentityFetch(videoId) {
    if (!videoId || typeof videoId !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
        return null;
    }

    const stored = await storageGet(['videoChannelMap']);
    const storedId = stored?.videoChannelMap?.[videoId];
    let storedIdentity = null;
    if (storedId) {
        storedIdentity = await buildStoredVideoIdentity(videoId, storedId);
        if (identityHasAlternateMetadata(storedIdentity)) return storedIdentity;
    }

    const cachedKidsIdentity = kidsWatchIdentitySessionCache.get(videoId) || null;
    storedIdentity = mergeStoredVideoIdentity(storedIdentity, cachedKidsIdentity);
    if (identityHasAlternateMetadata(storedIdentity)) {
        return storedIdentity;
    }

    if (pendingKidsWatchIdentityFetches.has(videoId)) {
        return await pendingKidsWatchIdentityFetches.get(videoId);
    }

    const fetchPromise = (async () => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort('timeout'), SHORTS_FETCH_TIMEOUT_MS);
        try {
            const response = await fetch(`https://www.youtubekids.com/watch?v=${videoId}`, {
                credentials: 'include',
                headers: { 'Accept': 'text/html' },
                signal: controller.signal
            });

            if (!response.ok || !response.body) {
                console.debug('FilterTube Background: Kids watch response not usable', response.status);
                return storedIdentity;
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let previewBuffer = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                previewBuffer += decoder.decode(value, { stream: true });
                const quickIdentity = extractKidsWatchIdentityFromPreview(previewBuffer);
                if (quickIdentity) {
                    controller.abort('identity_found');
                    quickIdentity.partial = true;
                    quickIdentity.videoId = videoId;
                    return mergeStoredVideoIdentity(storedIdentity, quickIdentity);
                }

                if (previewBuffer.length >= WATCH_PARTIAL_STREAM_LIMIT) {
                    await reader.cancel();
                    controller.abort('preview_limit');
                    break;
                }
            }

            previewBuffer += decoder.decode();
            const fallbackIdentity = extractKidsWatchIdentityFromPreview(previewBuffer);
            if (fallbackIdentity) {
                fallbackIdentity.videoId = videoId;
                return mergeStoredVideoIdentity(storedIdentity, fallbackIdentity);
            }

            return storedIdentity;
        } catch (error) {
            if (error?.name === 'AbortError') {
                console.debug('FilterTube Background: Kids watch fetch aborted', error?.message || '');
            } else {
                console.debug('FilterTube Background: Kids watch fetch exception', error);
            }
            return storedIdentity;
        } finally {
            clearTimeout(timeoutId);
        }
    })();

    pendingKidsWatchIdentityFetches.set(videoId, fetchPromise);
    try {
        const identity = await fetchPromise;
        if (identity) {
            kidsWatchIdentitySessionCache.set(videoId, identity);
        }
        return identity;
    } finally {
        pendingKidsWatchIdentityFetches.delete(videoId);
    }
}

async function performWatchIdentityFetch(videoId) {
    if (!videoId || typeof videoId !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
        return null;
    }

    const cachedWatchIdentity = watchIdentitySessionCache.get(videoId) || null;
    if (cachedWatchIdentity && identityHasAlternateMetadata(cachedWatchIdentity)) {
        return cachedWatchIdentity;
    }

    if (pendingWatchIdentityFetches.has(videoId)) {
        return await pendingWatchIdentityFetches.get(videoId);
    }

    const fetchPromise = (async () => {
        let storedIdentity = cachedWatchIdentity;
        const stored = await storageGet(['videoChannelMap']);
        const storedId = stored?.videoChannelMap?.[videoId];
        if (storedId) {
            storedIdentity = mergeStoredVideoIdentity(storedIdentity, await buildStoredVideoIdentity(videoId, storedId));
            if (identityHasAlternateMetadata(storedIdentity)) return storedIdentity;
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort('timeout'), SHORTS_FETCH_TIMEOUT_MS);
        try {
            const response = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
                credentials: 'include',
                headers: { 'Accept': 'text/html' },
                signal: controller.signal
            });

            if (!response.ok || !response.body) {
                console.debug('FilterTube Background: Watch response not usable', response.status);
                return storedIdentity;
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let previewBuffer = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                previewBuffer += decoder.decode(value, { stream: true });
                const quickIdentity = extractIdentityFromPreview(previewBuffer, '');
                if (quickIdentity) {
                    controller.abort('identity_found');
                    quickIdentity.partial = true;
                    quickIdentity.videoId = videoId;
                    return mergeStoredVideoIdentity(storedIdentity, quickIdentity);
                }

                if (previewBuffer.length >= WATCH_PARTIAL_STREAM_LIMIT) {
                    await reader.cancel();
                    controller.abort('preview_limit');
                    break;
                }
            }

            previewBuffer += decoder.decode();
            const fallbackIdentity = extractIdentityFromPreview(previewBuffer, '');
            if (fallbackIdentity) {
                fallbackIdentity.videoId = videoId;
                return mergeStoredVideoIdentity(storedIdentity, fallbackIdentity);
            }

            return storedIdentity;
        } catch (error) {
            if (error?.name === 'AbortError') {
                console.debug('FilterTube Background: Watch fetch aborted', error?.message || '');
            } else {
                console.debug('FilterTube Background: Watch fetch exception', error);
            }
            return storedIdentity;
        } finally {
            clearTimeout(timeoutId);
        }
    })();

    pendingWatchIdentityFetches.set(videoId, fetchPromise);
    try {
        const identity = await fetchPromise;
        if (identity) {
            watchIdentitySessionCache.set(videoId, identity);
        }
        return identity;
    } finally {
        pendingWatchIdentityFetches.delete(videoId);
    }
}

// Ask a parent (Android AskParentService): js/ask_parent_background.js keeps the device-local state.
async function readAppControlsForProfile(profileId) {
    try {
        const stored = await storageGet([FT_PROFILES_V4_KEY]);
        const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
        const profile = safeObject(safeObject(profilesV4?.profiles)[profileId]);
        const study = safeObject(profile.study);
        const extra = safeObject(study.extraJson);
        const raw = study.appControls || extra.focusShield || null;
        if (raw && typeof raw === 'object') return raw;
    } catch (e) { }
    return null;
}

/** Quick lock and Strict mode live in focusShield (Android's shape); older data kept them at the top. */
function appControlsLayers(appControls) {
    const focus = safeObject(appControls?.focusShield);
    return [safeObject(appControls), ...(focus.enabled === false ? [] : [focus])];
}

/** The time App controls locks end on; moving the computer's clock doesn't change it (js/shared/web_day_clock.js). */
async function appControlsNow() {
    try { return webControls ? await webControls.lockTime() : Date.now(); } catch (e) { return Date.now(); }
}

const askParentService = globalThis.FilterTubeAskParentBackground?.createAskParentService
    ? globalThis.FilterTubeAskParentBackground.createAskParentService({
        browserAPI,
        Ask: globalThis.FilterTubeAskParent,
        parentUnlockFresh: profileId => isParentUnlockFresh(profileId),
        writeChannelRule: args => writeAskParentChannelRule(args),
        // Ask for time: a parent's minutes go to the study runtime; a child's report carries its week.
        addGrant: grant => studyBackground?.addGrant ? studyBackground.addGrant(grant) : { ok: false },
        studyReport: profileId => studyBackground?.reportFor ? studyBackground.reportFor(profileId) : null,
        isStrictModeActive: async profileId => {
            const [ac, at] = await Promise.all([readAppControlsForProfile(profileId), appControlsNow()]);
            return appControlsLayers(ac).some(layer => globalThis.FilterTubeAppControlsWeb.isStrictActive(layer, at));
        },
        isQuickLockActive: async profileId => {
            const [ac, at] = await Promise.all([readAppControlsForProfile(profileId), appControlsNow()]);
            return appControlsLayers(ac).some(layer => Number(layer.quickLockUntilMs || layer.quickLockEndsAt || 0) > at);
        },
        shortVideosFor: profileId => webControls ? webControls.reportFor(profileId) : undefined,
        // A pass changes what plays: recompile and tell the open tabs, like a study transition.
        onChange: () => { scheduleAskParentBadge(); return broadcastStudyTransition(); }
    })
    : null;

// App controls on every website: js/app_controls_web_background.js decides from the tab's address.
const webControls = globalThis.FilterTubeAppControlsWebBackground?.createWebControls && globalThis.FilterTubeAppControlsWeb
    ? globalThis.FilterTubeAppControlsWebBackground.createWebControls({
        api: browserAPI,
        getSettings: async () => {
            const settings = safeObject(await getCompiledSettings(null, 'main'));
            return { profileId: normalizeString(settings.activeProfileId), appControls: settings.appControls, context: settings.appControlsContext };
        },
        askState: target => askParentService ? askParentService.appControlsStateFor({ target }) : null,
        networkTime: () => readStudyNetworkTime(),
        recordUsage: usage => askParentService ? askParentService.recordAppControlsUsage(usage) : null
    })
    : null;
webControls?.install();

/**
 * What Friends shares about the active adult profile (Android FriendsService.ownDays): for the last 14 days
 * the short videos, focus minutes and today's streak. A browser sees only its own short videos, so the count
 * goes out as "counted in FilterTube only" (c, p), which friends see with that label and never ranked.
 */
async function friendsOwnDays() {
    const profilesV4 = safeObject((await storageGet([FT_PROFILES_V4_KEY]))?.[FT_PROFILES_V4_KEY]);
    const profileId = normalizeString(profilesV4.activeProfileId) || 'default';
    const profile = safeObject(safeObject(profilesV4.profiles)[profileId]);
    const adult = profileId === 'default' || (normalizeString(profile.type) !== 'child' && Object.keys(profile).length > 0);
    if (!adult || !webControls || !studyBackground) return { ok: true, profileId, adult: false, days: [], profileIds: Object.keys(safeObject(profilesV4.profiles)) };
    const counts = await webControls.countsFor(profileId);
    const minutes = await studyBackground.minutesOnDays(profileId, counts.map(day => day.date));
    const controls = askParentService ? await askParentService.appControlsStateFor({ target: 'filtertube' }).catch(() => null) : null;
    const streak = Math.min(3650, Math.max(0, Math.trunc(Number(controls?.streak?.currentDays) || 0)));
    const days = counts.map(({ date, count }, index) => ({
        d: date,
        f: Math.min(1440, Math.max(0, Math.trunc(Number(minutes[date]) || 0))),
        k: index === counts.length - 1 ? streak : 0,
        ...(count === null ? {} : { c: ['filtertube'], p: Math.min(2000, count) })
    }));
    return { ok: true, profileId, adult: true, days, profileIds: Object.keys(safeObject(profilesV4.profiles)) };
}

/**
 * Requests for a parent (Android notifies with "New family request"). The extension doesn't ask for the
 * `notifications` permission, which would add an install warning; instead the toolbar badge shows how
 * many asks and time requests the active parent profile can answer, next to the dashboard's
 * "Requests · N" row and the popup's Requests entry. A child or nothing open shows no badge.
 */
let askParentBadgeTimer = null;
function scheduleAskParentBadge() {
    if (askParentBadgeTimer) clearTimeout(askParentBadgeTimer);
    askParentBadgeTimer = setTimeout(() => { askParentBadgeTimer = null; void refreshAskParentBadge(); }, 250);
}

async function refreshAskParentBadge() {
    const action = browserAPI.action || browserAPI.browserAction;
    if (!askParentService || typeof action?.setBadgeText !== 'function') return;
    try {
        const count = await askParentService.openRequestCount();
        const text = count > 0 ? String(Math.min(count, 99)) : '';
        await Promise.resolve(action.setBadgeText({ text }));
        if (text && typeof action.setBadgeBackgroundColor === 'function') {
            await Promise.resolve(action.setBadgeBackgroundColor({ color: '#AB4438' }));
        }
        if (text && typeof action.setBadgeTextColor === 'function') {
            await Promise.resolve(action.setBadgeTextColor({ color: '#FFFAF4' }));
        }
    } catch (e) {
    }
}

try {
    browserAPI.storage?.onChanged?.addListener?.((changes, area) => {
        if (area === 'local' && (changes.ftAskParentV1 || changes[FT_PROFILES_V4_KEY] || changes.ftNanahTrustedLinks)) scheduleAskParentBadge();
    });
} catch (e) {
}
scheduleAskParentBadge();

/**
 * "Always allow this channel" (Android AskParentRuleWrite): on each surface of the child's profile, a
 * block list drops the channel and an allow list gains it. The parent's authority was checked by the
 * caller (askParentService.answer); this re-reads the profiles and writes once.
 */
async function writeAskParentChannelRule({ parentId, childId, channelId, channelName }) {
    if (await getActiveSelfControlSession()) return { ok: false, error: 'self_control_settings_locked' };
    const stored = await storageGet([FT_PROFILES_V4_KEY]);
    const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
    const id = normalizeString(channelId);
    if (!isValidProfilesV4(profilesV4) || !id) return { ok: false, error: 'profiles_unavailable' };
    const profiles = safeObject(profilesV4.profiles);
    const child = safeObject(profiles[childId]);
    if (normalizeString(child.type) !== 'child' || normalizeString(profilesV4.activeProfileId) !== parentId) return { ok: false, error: 'not_parent' };
    const Identity = globalThis.FilterTubeIdentity;
    // An ask from a channel page may know only the @handle; the rule then holds the handle.
    const handle = id.startsWith('@') ? id : null;
    const meta = handle ? { handle } : { id };
    const matches = entry => {
        if (!entry) return false;
        if (typeof entry === 'string') return entry.trim().toLowerCase() === id.toLowerCase();
        if (Identity?.channelMatchesFilter) return Identity.channelMatchesFilter(meta, entry, {});
        return normalizeString(handle ? entry.handle : entry.id).toLowerCase() === id.toLowerCase();
    };
    const row = { id: handle ? '' : id, name: normalizeString(channelName) || id, handle, filterAll: false, source: 'ask_parent', addedAt: Date.now() };
    const next = { ...child };
    const main = { ...safeObject(child.main) };
    if (normalizeString(main.mode) === 'whitelist') {
        const list = safeArray(main.whitelistChannels);
        main.whitelistChannels = list.some(matches) ? list : [...list, row];
    } else {
        main.channels = safeArray(main.channels).filter(entry => !matches(entry));
    }
    next.main = main;
    const kids = { ...safeObject(child.kids) };
    if (normalizeString(kids.mode) === 'whitelist') {
        const list = safeArray(kids.whitelistChannels);
        kids.whitelistChannels = list.some(matches) ? list : [...list, row];
    } else {
        kids.blockedChannels = safeArray(kids.blockedChannels).filter(entry => !matches(entry));
    }
    next.kids = kids;
    await browserAPI.storage.local.set({ [FT_PROFILES_V4_KEY]: { ...profilesV4, profiles: { ...profiles, [childId]: next } } });
    return { ok: true };
}

const ASK_PARENT_PAGE_ACTIONS = new Set([
    'FilterTube_AskParentInbox', 'FilterTube_AskParentAnswer', 'FilterTube_AskParentSetAsking',
    'FilterTube_AskParentTimeState', 'FilterTube_AskParentTimeAsk', 'FilterTube_AskParentTimeCancel', 'FilterTube_AskParentTimeAnswer',
    'FilterTube_AskParentAppControlsAnswer',
    'FilterTube_AskParentNanahOutbox', 'FilterTube_AskParentNanahSent', 'FilterTube_AskParentNanahReceive'
]);

const ASK_PARENT_APP_CONTROLS_CONTENT_ACTIONS = new Set([
    'FilterTube_AskParentAppControlsState',
    'FilterTube_AskParentAppControlsAsk',
    'FilterTube_AskParentAppControlsCancel',
    'FilterTube_AskParentAppControlsRecordUsage'
]);

function handleAskParentMessage(request, sender, sendResponse) {
    const action = request?.action;
    const extensionPage = isTrustedUiSender(sender);
    const youtubeContent = isYouTubeContentSender(sender);
    const webContent = Boolean(sender?.tab && ASK_PARENT_APP_CONTROLS_CONTENT_ACTIONS.has(action));
    if (!askParentService) { sendResponse?.({ ok: false, error: 'unavailable' }); return false; }
    if (!extensionPage && !webContent && (!youtubeContent || ASK_PARENT_PAGE_ACTIONS.has(action))) {
        sendResponse?.({ ok: false, error: 'untrusted_sender' });
        return false;
    }
    const run = (() => {
        switch (action) {
            case 'FilterTube_AskParentState': return askParentService.stateFor(request);
            case 'FilterTube_AskParentCreate': return askParentService.ask(request);
            case 'FilterTube_AskParentCancel': return askParentService.cancel(request.askId);
            case 'FilterTube_AskParentMarkSeen': return askParentService.markSeen(request.askId);
            case 'FilterTube_AskParentInbox': return askParentService.inbox();
            case 'FilterTube_AskParentAnswer': return askParentService.answer(request);
            case 'FilterTube_AskParentSetAsking': return askParentService.setAsking(request);
            case 'FilterTube_AskParentTimeState': return askParentService.timeState();
            case 'FilterTube_AskParentTimeAsk': return askParentService.askTime(request);
            case 'FilterTube_AskParentTimeCancel': return askParentService.cancelTime(request.requestId);
            case 'FilterTube_AskParentTimeAnswer': return askParentService.answerTime(request);
            case 'FilterTube_AskParentAppControlsAnswer': return askParentService.answerAppControls(request);
            case 'FilterTube_AskParentAppControlsState': return askParentService.appControlsStateFor(request);
            case 'FilterTube_AskParentAppControlsAsk': return askParentService.askAppControls(request);
            case 'FilterTube_AskParentAppControlsCancel': return askParentService.cancelAppControls(request.requestId);
            case 'FilterTube_AskParentAppControlsRecordUsage': return askParentService.recordAppControlsUsage(request);
            case 'FilterTube_AskParentNanahOutbox': return askParentService.outbox(request.remote);
            case 'FilterTube_AskParentNanahSent': return askParentService.markSent(request.sentByLink).then(() => ({ ok: true }));
            case 'FilterTube_AskParentNanahReceive': return askParentService.receive(normalizeString(request.remoteDeviceId), request.message);
            default: return Promise.resolve({ ok: false, error: 'unknown_action' });
        }
    })();
    Promise.resolve(run).then(result => sendResponse?.(result)).catch(e => sendResponse?.({ ok: false, error: e?.message || 'ask_parent_failed' }));
    return true;
}

// Listen for messages sent from other parts of the extension (e.g., content scripts, popup).
browserAPI.runtime.onMessage.addListener(function (request, sender, sendResponse) {
    if (typeof request?.action === 'string' && request.action.startsWith('FilterTube_AskParent')) {
        return handleAskParentMessage(request, sender, sendResponse);
    }
    if (request?.action === 'FilterTube_FriendsOwnDays') {
        if (!isTrustedUiSender(sender)) { sendResponse?.({ ok: false, error: 'untrusted_sender' }); return false; }
        friendsOwnDays().then(response => sendResponse?.(response), () => sendResponse?.({ ok: false, error: 'friends_failed' }));
        return true;
    }
    const webControlsResponse = webControls?.handleMessage(request, sender, {
        extensionPage: isTrustedUiSender(sender),
        youtubeContent: isYouTubeContentSender(sender)
    });
    if (webControlsResponse) {
        webControlsResponse
            .then(response => sendResponse?.(response))
            .catch(e => sendResponse?.({ ok: false, error: e?.message || 'web_controls_failed' }));
        return true;
    }
    const lectureResponse = lectureNotes?.handleMessage(request, sender, {
        extensionPage: isTrustedUiSender(sender),
        youtubeContent: isYouTubeContentSender(sender)
    });
    if (lectureResponse) {
        lectureResponse.then(response => sendResponse?.(response));
        return true;
    }
    const studyResponse = studyBackground?.handleMessage(request, {
        extensionPage: isTrustedUiSender(sender),
        youtubeContent: isYouTubeContentSender(sender)
    });
    if (studyResponse) {
        studyResponse
            .then(response => sendResponse?.(response))
            .catch(e => sendResponse?.({ ok: false, error: e?.message || 'study_failed' }));
        return true;
    }
    const action = request?.action || request?.type;
    if (action === 'FilterTube_StudySwitchDecision' || action === 'FilterTube_StudySwitchAuthorize') {
        handleStudySwitchMessage(request, sender, sendResponse);
        return true;
    }
    if (action === 'FilterTube_AutoSyncAuthorize') return handleAutoSyncAuthorization(request, sender, sendResponse);
    if (action === 'FilterTube_PersonalPlaylistsRead' || action === 'FilterTube_PersonalPlaylistsMerge') {
        return handlePersonalPlaylistsSync(request, sender, sendResponse);
    }
    if (action === 'FilterTube_KidsProfilesRoster' || action === 'FilterTube_KidsProfilesSwitch' || action === 'FilterTube_KidsParentSwitch') {
        return handleKidsYouTubeProfiles(request, sender, sendResponse);
    }

    if (IMPORTED_CHANNEL_ENRICHMENT_ACTIONS.has(action)) {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ ok: false, error: 'untrusted_sender' });
            return false;
        }

        let operation = null;
        if (!importedChannelEnrichmentScheduler) {
            operation = Promise.resolve({ ok: false, error: 'scheduler_unavailable' });
        } else if (action === 'FilterTube_StartImportedChannelEnrichment') {
            operation = importedChannelEnrichmentScheduler.start({
                profileIds: request?.profileIds
            });
        } else if (action === 'FilterTube_ResumeImportedChannelEnrichment') {
            operation = importedChannelEnrichmentScheduler.resume({
                profileIds: request?.profileIds,
                unpause: request?.unpause === true
            });
        } else if (action === 'FilterTube_PauseImportedChannelEnrichment') {
            operation = importedChannelEnrichmentScheduler.pause();
        } else {
            operation = importedChannelEnrichmentScheduler.getStatus();
        }

        Promise.resolve(operation)
            .then(result => sendResponse?.(result || { ok: false, error: 'scheduler_unavailable' }))
            .catch(error => sendResponse?.({
                ok: false,
                error: error?.message || 'imported_enrichment_request_failed'
            }));
        return true;
    }

    if (action === 'FilterTube_ReleaseNotesCheck') {
        storageGet([SHOW_UPDATE_REFRESH_PROMPT_KEY, 'releaseNotesSeenVersion', 'releaseNotesPayload']).then(async (data) => {
            if (data?.[SHOW_UPDATE_REFRESH_PROMPT_KEY] === false) {
                sendResponse({ needed: false });
                return;
            }

            const seenVersion = typeof data?.releaseNotesSeenVersion === 'string'
                ? data.releaseNotesSeenVersion
                : '';
            const cachedPayload = data?.releaseNotesPayload && typeof data.releaseNotesPayload === 'object'
                ? data.releaseNotesPayload
                : null;

            if (cachedPayload?.version && cachedPayload.version !== seenVersion) {
                sendResponse({ needed: true, payload: cachedPayload });
                return;
            }

            if (seenVersion && seenVersion === CURRENT_VERSION) {
                sendResponse({ needed: false });
                return;
            }

            try {
                const payload = await buildReleaseNotesPayload(CURRENT_VERSION);
                await browserAPI.storage.local.set({ releaseNotesPayload: payload });
                sendResponse({ needed: true, payload });
            } catch (e) {
                console.warn('FilterTube Background: release notes check failed', e);
                sendResponse({ needed: false });
            }
        });
        return true;
    } else if (action === 'FilterTube_ReleaseNotesAck') {
        const version = typeof request?.version === 'string' ? request.version.trim() : '';
        browserAPI.storage.local.set({
            releaseNotesSeenVersion: version || CURRENT_VERSION,
            releaseNotesPayload: null
        }).then(() => sendResponse?.({ ok: true })).catch((e) => {
            console.warn('FilterTube Background: release notes ack failed', e);
            sendResponse?.({ ok: false });
        });
        return true;
    } else if (action === 'FilterTube_FirstRunCheck') {
        storageGet(['firstRunRefreshNeeded', SHOW_UPDATE_REFRESH_PROMPT_KEY]).then((data) => {
            sendResponse?.({ needed: shouldShowUpdateRefreshPrompt(data) });
        }).catch(() => sendResponse?.({ needed: false }));
        return true;
    } else if (action === 'FilterTube_FirstRunComplete') {
        browserAPI.storage.local.set({ firstRunRefreshNeeded: false })
            .then(() => sendResponse?.({ ok: true }))
            .catch((e) => {
                console.warn('FilterTube Background: first-run completion failed', e);
                sendResponse?.({ ok: false });
            });
        return true;
    } else if (action === 'FilterTube_OpenWhatsNew') {
        // Open the What's New page in a new tab
        const url = request?.url || WHATS_NEW_PAGE_URL;
        browserAPI.tabs.create({ url: url, active: true }, (tab) => {
            if (browserAPI.runtime.lastError) {
                console.warn('FilterTube Background: failed to open What\'s New tab', browserAPI.runtime.lastError);
                sendResponse?.({ ok: false, error: browserAPI.runtime.lastError.message });
            } else {
                sendResponse?.({ ok: true, tabId: tab.id });
            }
        });
        return true;
    } else if (action === 'FilterTube_OpenDashboard') {
        const requestedView = normalizeString(request?.view).toLowerCase();
        // The page's calm states open Filters or Study (allowlist_feed_view.js); only known views pass.
        const dashboardUrl = requestedView === 'sync'
            ? `${DASHBOARD_PAGE_URL}?view=sync&flow=switch-profile`
            : (['filters', 'study', 'kids'].includes(requestedView) ? `${DASHBOARD_PAGE_URL}?view=${requestedView}` : DASHBOARD_PAGE_URL);
        browserAPI.tabs.create({ url: dashboardUrl, active: true }, (tab) => {
            if (browserAPI.runtime.lastError) {
                console.warn('FilterTube Background: failed to open dashboard tab', browserAPI.runtime.lastError);
                sendResponse?.({ ok: false, error: browserAPI.runtime.lastError.message });
            } else {
                sendResponse?.({ ok: true, tabId: tab.id });
            }
        });
        return true;
    } else if (action === 'FilterTube_SubscriptionsImportProgress') {
        console.log('FilterTube Subscriptions Import:', {
            stage: 'background-progress',
            requestId: normalizeString(request?.requestId) || '',
            sourceTabId: Number(request?.sourceTabId) || null,
            progress: request?.progress || {}
        });
        sendResponse?.({ acknowledged: true });
        return false;
    } else if (action === 'FilterTube_ManagedTimeLimitHeartbeat') {
        handleManagedTimeLimitHeartbeat(request, sender, sendResponse);
        return true;
    } else if (action === 'FilterTube_GetSelfControlSession') {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ ok: false, error: 'untrusted_sender' });
            return false;
        }
        getActiveSelfControlSession()
            .then(session => sendResponse?.(publicSelfControlSessionState(session)))
            .catch(e => sendResponse?.({ ok: false, error: e?.message || 'self_control_state_failed' }));
        return true;
    } else if (action === 'FilterTube_StartSelfControlSession') {
        startSelfControlSession(request, sender, sendResponse);
        return true;
    } else if (action === 'FilterTube_StartHardWhitelistSession') {
        startSelfControlSession(
            request,
            sender,
            sendResponse,
            SELF_CONTROL_SESSION_KIND_HARD_WHITELIST
        );
        return true;
    } else if (action === 'FilterTube_GetManagedTimeLimitState') {
        handleManagedTimeLimitStateQuery(request, sender, sendResponse);
        return true;
    } else if (action === 'FilterTube_GetManagedProfileSwitchOptions') {
        handleManagedProfileSwitchOptions(request, sender, sendResponse);
        return true;
    } else if (action === 'FilterTube_SwitchManagedProfile') {
        handleManagedProfileSwitch(request, sender, sendResponse);
        return true;
    } else if (action === 'FilterTube_ManagedTimeLimitParentRequest') {
        handleManagedTimeLimitParentRequest(request, sender, sendResponse);
        return true;
    } else if (action === "getCompiledSettings") {
        const senderUrl = sender?.tab?.url || sender?.url || '';
        const requestedProfile = request.profileType;
        const profileType = requestedProfile === 'kids' ? 'kids' : (requestedProfile === 'main' ? 'main' : (isKidsUrl(senderUrl) ? 'kids' : 'main'));

        if (compiledSettingsCache[profileType] && !request.forceRefresh) {
            if (compiledSettingsStillFresh(compiledSettingsCache[profileType])) {
                sendResponse(compiledSettingsCache[profileType]);
                return;
            }
        }

        console.log(`FilterTube Background: Received getCompiledSettings message for profile: ${profileType} (force: ${!!request.forceRefresh})`);
        getCompiledSettings(sender, profileType, !!request.forceRefresh).then(compiledSettings => {
            if (browserAPI.runtime.lastError) {
                console.error("FilterTube Background: Error retrieving settings from storage:", browserAPI.runtime.lastError);
                sendResponse({ error: browserAPI.runtime.lastError.message });
            } else {
                compiledSettingsCache[profileType] = compiledSettings;
                sendResponse(compiledSettings);
            }
        }).catch(error => {
            console.error("FilterTube Background: Unhandled error in getCompiledSettings promise:", error);
            sendResponse({ error: error.message || "Unknown error occurred while compiling settings." });
        });
        return true; // Indicates that the response is sent asynchronously.
    } else if (action === 'FilterTube_SessionPinAuth') {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ ok: false, error: 'untrusted_sender' });
            return false;
        }
        const profileId = normalizeString(request?.profileId) || DEFAULT_PROFILE_ID;
        const pin = normalizeString(request?.pin);
        verifyAndCacheSessionPin(profileId, pin, sender).then((result) => {
            if (result?.ok === true) void wakeImportedChannelEnrichment();
            sendResponse?.(result);
        }).catch((e) => {
            sendResponse?.({ ok: false, error: e?.message || 'failed' });
        });
        return true;
    } else if (action === 'FilterTube_ClearSessionPin') {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ ok: false, error: 'untrusted_sender' });
            return false;
        }
        const profileId = normalizeString(request?.profileId);
        if (profileId) {
            sessionPinCache.delete(profileId);
        }
        void wakeImportedChannelEnrichment();
        sendResponse?.({ ok: true });
        return false;
    } else if (action === 'FilterTube_SetListMode') {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ ok: false, error: 'untrusted_sender' });
            return false;
        }

        const requestedMode = (typeof request?.mode === 'string' && request.mode === 'whitelist')
            ? 'whitelist'
            : 'blocklist';
        const requestedProfile = (typeof request?.profileType === 'string' && request.profileType === 'kids')
            ? 'kids'
            : 'main';
        const shouldCopyBlocklist = request?.copyBlocklist === true;
        (async () => {
            // During study the list mode is the plan's; switching it would loosen the rules.
            const studyRefusal = await studyLooseningRefusal();
            if (studyRefusal) {
                sendResponse?.(studyRefusal);
                return;
            }
            const selfControlSession = await getActiveSelfControlSession();
            if (selfControlSession) {
                sendResponse?.({
                    ok: false,
                    error: 'self_control_settings_locked',
                    lockedUntil: selfControlSession.lockedUntil,
                    remainingSeconds: selfControlSession.remainingSeconds
                });
                return;
            }
            const storage = await storageGet([
                FT_PROFILES_V4_KEY,
                'filterChannels',
                'uiKeywords',
                'filterKeywords',
                'ftProfilesV3'
            ]);

            let profilesV4 = storage?.[FT_PROFILES_V4_KEY];
            if (!isValidProfilesV4(profilesV4)) {
                try {
                    profilesV4 = buildProfilesV4FromLegacyState(storage, {});
                } catch (e) {
                    profilesV4 = null;
                }
            }
            if (!profilesV4 || !isValidProfilesV4(profilesV4)) {
                sendResponse?.({ ok: false, error: 'profiles_unavailable' });
                return;
            }

            const activeId = typeof profilesV4.activeProfileId === 'string' ? profilesV4.activeProfileId : DEFAULT_PROFILE_ID;
            const profiles = safeObject(profilesV4.profiles);
            if (!isProfileSessionAuthorized(profilesV4, activeId)) {
                sendResponse?.({ ok: false, error: 'Profile is locked', errorCode: 'profile_locked' });
                return;
            }
            const activeProfile = safeObject(profiles[activeId]);
            const activeMain = safeObject(activeProfile.main);
            const activeKids = safeObject(activeProfile.kids);

            const nextMain = { ...activeMain };
            const nextKids = { ...activeKids };

            if (requestedProfile === 'kids') {
                nextKids.mode = requestedMode;
            } else {
                nextMain.mode = requestedMode;
            }

            const mergeUniqueChannels = (existing, incoming, markIncomingAsBootstrap = false) => {
                const merged = [];
                const seen = new Set();
                const rows = [
                    ...safeArray(existing).map(channel => ({ channel, bootstrap: false })),
                    ...safeArray(incoming).map(channel => ({ channel, bootstrap: markIncomingAsBootstrap }))
                ];
                for (const { channel, bootstrap } of rows) {
                    if (!channel || typeof channel !== 'object') continue;
                    const identity = normalizeString(channel.id || channel.handle || channel.customUrl || channel.name).toLowerCase();
                    if (!identity || seen.has(identity)) continue;
                    seen.add(identity);
                    merged.push({ ...channel, ...(bootstrap ? { modeBootstrapCopy: true } : {}) });
                }
                return merged;
            };
            const mergeUniqueKeywords = (existing, incoming, markIncomingAsBootstrap = false) => {
                const merged = [];
                const seen = new Set();
                const rows = [
                    ...safeArray(existing).map(keyword => ({ keyword, bootstrap: false })),
                    ...safeArray(incoming).map(keyword => ({ keyword, bootstrap: markIncomingAsBootstrap }))
                ];
                for (const { keyword, bootstrap } of rows) {
                    const row = typeof keyword === 'string' ? { word: keyword } : keyword;
                    if (!row || typeof row !== 'object') continue;
                    const word = normalizeString(row.word);
                    if (!word) continue;
                    const identity = `${word.toLowerCase()}::${row.exact === true ? 'exact' : 'contains'}`;
                    if (seen.has(identity)) continue;
                    seen.add(identity);
                    merged.push({ ...row, word, ...(bootstrap ? { modeBootstrapCopy: true } : {}) });
                }
                return merged;
            };

            let copiedChannels = 0;
            let copiedKeywords = 0;
            if (requestedMode === 'whitelist' && shouldCopyBlocklist) {
                if (requestedProfile === 'kids') {
                    const priorChannels = safeArray(nextKids.whitelistChannels);
                    const priorKeywords = safeArray(nextKids.whitelistKeywords);
                    nextKids.whitelistChannels = mergeUniqueChannels(priorChannels, nextKids.blockedChannels, true);
                    nextKids.whitelistKeywords = mergeUniqueKeywords(priorKeywords, nextKids.blockedKeywords, true);
                    copiedChannels = Math.max(0, nextKids.whitelistChannels.length - priorChannels.length);
                    copiedKeywords = Math.max(0, nextKids.whitelistKeywords.length - priorKeywords.length);
                } else {
                    const blockedChannels = Array.isArray(nextMain.channels)
                        ? nextMain.channels
                        : (Array.isArray(nextMain.blockedChannels) ? nextMain.blockedChannels : storage.filterChannels);
                    const blockedKeywords = Array.isArray(nextMain.keywords)
                        ? nextMain.keywords
                        : (Array.isArray(nextMain.blockedKeywords) ? nextMain.blockedKeywords : storage.uiKeywords);
                    const priorChannels = safeArray(nextMain.whitelistChannels);
                    const priorKeywords = safeArray(nextMain.whitelistKeywords);
                    nextMain.whitelistChannels = mergeUniqueChannels(priorChannels, blockedChannels, true);
                    nextMain.whitelistKeywords = mergeUniqueKeywords(priorKeywords, blockedKeywords, true);
                    copiedChannels = Math.max(0, nextMain.whitelistChannels.length - priorChannels.length);
                    copiedKeywords = Math.max(0, nextMain.whitelistKeywords.length - priorKeywords.length);
                }
            }

            profiles[activeId] = {
                ...activeProfile,
                name: typeof activeProfile.name === 'string' ? activeProfile.name : 'Default',
                settings: safeObject(activeProfile.settings),
                main: nextMain,
                kids: nextKids
            };

            const nextProfilesV4 = {
                ...profilesV4,
                schemaVersion: 4,
                activeProfileId: activeId,
                profiles
            };

            const writePayload = { [FT_PROFILES_V4_KEY]: nextProfilesV4 };

            if (requestedProfile === 'main') {
                const retainedChannels = Array.isArray(nextMain.channels)
                    ? nextMain.channels
                    : (Array.isArray(nextMain.blockedChannels) ? nextMain.blockedChannels : []);
                const retainedKeywords = Array.isArray(nextMain.keywords)
                    ? nextMain.keywords
                    : (Array.isArray(nextMain.blockedKeywords) ? nextMain.blockedKeywords : []);
                writePayload.filterChannels = retainedChannels;
                writePayload.uiChannels = retainedChannels
                    .map(channel => typeof channel?.name === 'string' ? channel.name : '')
                    .filter(Boolean);
                writePayload.uiKeywords = retainedKeywords;
            }

            await browserAPI.storage.local.set(writePayload);

            compiledSettingsCache.main = null;
            compiledSettingsCache.kids = null;

            try {
                scheduleAutoBackupInBackground('mode_changed');
            } catch (e) {
            }

            try {
                const urlPattern = requestedProfile === 'kids' ? ['*://*.youtubekids.com/*'] : ['*://*.youtube.com/*'];
                browserAPI.tabs.query({ url: urlPattern }, tabs => {
                    (tabs || []).forEach(tab => {
                        if (tab?.id) sendMessageToTabQuietly(tab.id, { action: 'FilterTube_RefreshNow' });
                    });
                });
            } catch (e) {
            }

            sendResponse?.({
                ok: true,
                profileType: requestedProfile,
                mode: requestedMode,
                copiedBlocklist: requestedMode === 'whitelist' && shouldCopyBlocklist,
                copiedChannels,
                copiedKeywords
            });
        })().catch((e) => {
            sendResponse?.({ ok: false, error: e?.message || 'failed' });
        });

        return true;
    } else if (action === 'addWhitelistChannelPersistent') {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ success: false, error: 'untrusted_sender' });
            return false;
        }

        const input = typeof request?.input === 'string' ? request.input.trim() : '';
        if (!input) {
            sendResponse?.({ success: false, error: 'Empty input' });
            return false;
        }

        handleAddFilteredChannel(
            input,
            false,
            null,
            null,
            { source: 'user' },
            'main',
            '',
            'whitelist'
        ).then(result => {
            try {
                if (result && result.success) {
                    scheduleAutoBackupInBackground('whitelist_channel_added');
                }
            } catch (e) {
            }

            if (result?.success) {
                sendResponse?.({ success: true, channel: result.channelData || null, updated: !!result.updated });
            } else {
                sendResponse?.({ success: false, error: result?.error || 'Failed to add whitelist channel' });
            }
        }).catch((error) => {
            sendResponse?.({ success: false, error: error?.message || 'Failed to add whitelist channel' });
        });

        return true;
    } else if (action === 'FilterTube_BatchImportWhitelistChannels') {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ success: false, error: 'untrusted_sender' });
            return false;
        }

        (async () => {
            const targetProfileId = normalizeString(request?.targetProfileId) || DEFAULT_PROFILE_ID;
            const requestId = normalizeString(request?.requestId) || '';
            const incomingChannels = safeArray(request?.channels);
            // Allowed channels added while study holds that profile would open them at once.
            const studyRefusal = await studyLooseningRefusal();
            if (studyRefusal && studyRefusal.notice.profileId === targetProfileId) {
                sendResponse?.(studyRefusal);
                return;
            }

            const storage = await storageGet([FT_PROFILES_V4_KEY, 'ftProfilesV3', 'channelMap']);
            let profilesV4 = storage?.[FT_PROFILES_V4_KEY];
            if (!isValidProfilesV4(profilesV4)) {
                try {
                    profilesV4 = buildProfilesV4FromLegacyState(storage, {});
                } catch (e) {
                    profilesV4 = null;
                }
            }

            if (!profilesV4 || !isValidProfilesV4(profilesV4)) {
                sendResponse?.({ success: false, error: 'profiles_unavailable', errorCode: 'profiles_unavailable' });
                return;
            }

            const activeId = normalizeString(profilesV4.activeProfileId) || DEFAULT_PROFILE_ID;
            if (activeId !== targetProfileId) {
                sendResponse?.({ success: false, error: 'Profile changed during import', errorCode: 'profile_changed' });
                return;
            }

            if (!isProfileSessionAuthorized(profilesV4, targetProfileId)) {
                sendResponse?.({ success: false, error: 'Profile is locked', errorCode: 'profile_locked' });
                return;
            }

            const profiles = safeObject(profilesV4.profiles);
            const targetProfile = safeObject(profiles[targetProfileId]);
            const targetMain = safeObject(targetProfile.main);
            const existingWhitelist = Array.isArray(targetMain.whitelistChannels) ? targetMain.whitelistChannels : [];
            const mergeResult = mergeImportedWhitelistChannels(existingWhitelist, incomingChannels);
            const mergedChannels = mergeResult.channels;
            const counts = mergeResult.counts;
            const targetMode = targetMain.mode === 'whitelist' ? 'whitelist' : 'blocklist';

            console.log('FilterTube Subscriptions Import:', {
                stage: 'background-merge-start',
                requestId,
                targetProfileId,
                currentMode: targetMode,
                existingWhitelistCount: existingWhitelist.length,
                incomingCount: incomingChannels.length,
                incomingSample: buildSubscriptionsImportLogSample(incomingChannels),
                trackedMatches: getSubscriptionsImportTrackedMatches(incomingChannels)
            });

            if (incomingChannels.length === 0) {
                sendResponse?.({
                    success: true,
                    requestId,
                    channels: existingWhitelist,
                    counts,
                    currentMode: targetMode,
                    importedIntoProfileId: targetProfileId
                });
                return;
            }

            profiles[targetProfileId] = {
                ...targetProfile,
                main: {
                    ...targetMain,
                    whitelistChannels: mergedChannels
                }
            };

            const profilesV3 = safeObject(storage.ftProfilesV3);
            const mainV3 = safeObject(profilesV3.main);
            profilesV3.main = {
                ...mainV3,
                mode: mainV3.mode === 'whitelist' ? 'whitelist' : 'blocklist',
                whitelistChannels: mergedChannels,
                whitelistedChannels: mergedChannels
            };

            const writePayload = {
                [FT_PROFILES_V4_KEY]: {
                    ...profilesV4,
                    schemaVersion: 4,
                    activeProfileId: activeId,
                    profiles
                },
                ftProfilesV3: profilesV3
            };

            const nextChannelMap = safeObject(storage.channelMap);
            let didUpdateChannelMap = false;
            mergedChannels.forEach((entry) => {
                const id = normalizeString(entry?.id);
                const handle = normalizeHandleForStorage(entry?.handle || entry?.canonicalHandle || entry?.handleDisplay || '').toLowerCase();
                const customUrl = normalizeString(entry?.customUrl).toLowerCase();
                if (id && handle && nextChannelMap[handle] !== id) {
                    nextChannelMap[handle] = id;
                    didUpdateChannelMap = true;
                }
                if (id && customUrl && nextChannelMap[customUrl] !== id) {
                    nextChannelMap[customUrl] = id;
                    didUpdateChannelMap = true;
                }
                if (id && handle && nextChannelMap[id.toLowerCase()] !== handle) {
                    nextChannelMap[id.toLowerCase()] = handle;
                    didUpdateChannelMap = true;
                }
            });
            if (didUpdateChannelMap) {
                writePayload.channelMap = nextChannelMap;
            }

            await browserAPI.storage.local.set(writePayload);

            compiledSettingsCache.main = null;
            compiledSettingsCache.kids = null;

            try {
                scheduleAutoBackupInBackground('whitelist_subscriptions_imported');
            } catch (e) {
            }

            try {
                browserAPI.tabs.query({ url: ['*://*.youtube.com/*'] }, tabs => {
                    (tabs || []).forEach(tab => {
                        if (tab?.id) {
                            sendMessageToTabQuietly(tab.id, { action: 'FilterTube_RefreshNow' });
                        }
                    });
                });
            } catch (e) {
            }

            sendResponse?.({
                success: true,
                requestId,
                channels: mergedChannels,
                counts,
                currentMode: targetMode,
                importedIntoProfileId: targetProfileId
            });

            console.log('FilterTube Subscriptions Import:', {
                stage: 'background-merge-complete',
                requestId,
                targetProfileId,
                currentMode: targetMode,
                counts,
                mergedCount: mergedChannels.length,
                channelMapUpdated: didUpdateChannelMap,
                mergedSample: buildSubscriptionsImportLogSample(mergedChannels),
                trackedMatches: getSubscriptionsImportTrackedMatches(mergedChannels)
            });
        })().catch((error) => {
            sendResponse?.({
                success: false,
                error: error?.message || 'Failed to import subscriptions into whitelist',
                errorCode: 'batch_import_failed'
            });
        });

        return true;
    } else if (action === 'FilterTube_KidsWhitelistChannel') {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ success: false, error: 'untrusted_sender' });
            return false;
        }

        const channel = request?.channel && typeof request.channel === 'object' ? request.channel : {};
        const rawVideoId = typeof request?.videoId === 'string' ? request.videoId.trim() : '';
        const originalInput = typeof channel?.originalInput === 'string' ? channel.originalInput.trim() : '';

        const input = originalInput
            || (rawVideoId ? `watch:${rawVideoId}` : '')
            || (typeof channel?.id === 'string' ? channel.id.trim() : '')
            || (typeof channel?.name === 'string' ? channel.name.trim() : '');

        if (!input) {
            sendResponse?.({ success: false, error: 'Empty input' });
            return false;
        }

        // An allowed Kids channel added while study holds the profile would loosen it.
        studyLooseningRefusal().then(studyRefusal => studyRefusal || handleAddFilteredChannel(
            input,
            false,
            null,
            null,
            {
                displayHandle: channel?.handleDisplay || null,
                canonicalHandle: channel?.canonicalHandle || null,
                channelName: channel?.name || null,
                customUrl: channel?.customUrl || null,
                source: channel?.source || 'user'
            },
            'kids',
            rawVideoId,
            'whitelist'
        )).then(result => {
            if (result?.error === 'study_loosening') {
                sendResponse?.(result);
                return;
            }
            try {
                if (result && result.success) {
                    scheduleAutoBackupInBackground('kids_whitelist_channel_added');
                }
            } catch (e) {
            }

            if (result?.success) {
                sendResponse?.({ success: true, channel: result.channelData || null, updated: !!result.updated });
            } else {
                sendResponse?.({ success: false, error: result?.error || 'Failed to add Kids whitelist channel' });
            }
        }).catch(error => {
            sendResponse?.({ success: false, error: error?.message || 'Failed to add Kids whitelist channel' });
        });

        return true;
    } else if (action === 'FilterTube_TransferWhitelistToBlocklist') {
        if (!isTrustedUiSender(sender)) {
            sendResponse?.({ ok: false, error: 'untrusted_sender' });
            return false;
        }

        const requestedProfile = (typeof request?.profileType === 'string' && request.profileType === 'kids')
            ? 'kids'
            : 'main';

        (async () => {
            // The list mode is the plan's during study; moving the allow list back would loosen it.
            const studyRefusal = await studyLooseningRefusal();
            if (studyRefusal) {
                sendResponse?.(studyRefusal);
                return;
            }
            const storage = await storageGet([
                FT_PROFILES_V4_KEY,
                'filterChannels',
                'uiKeywords',
                'filterKeywords',
                'filterKeywordsComments',
                'ftProfilesV3'
            ]);

            let profilesV4 = storage?.[FT_PROFILES_V4_KEY];
            if (!isValidProfilesV4(profilesV4)) {
                try {
                    profilesV4 = buildProfilesV4FromLegacyState(storage, {});
                } catch (e) {
                    profilesV4 = null;
                }
            }
            if (!profilesV4 || !isValidProfilesV4(profilesV4)) {
                sendResponse?.({ ok: false, error: 'profiles_unavailable' });
                return;
            }

            const activeId = typeof profilesV4.activeProfileId === 'string' ? profilesV4.activeProfileId : DEFAULT_PROFILE_ID;
            if (!isProfileSessionAuthorized(profilesV4, activeId)) {
                sendResponse?.({ ok: false, error: 'Profile is locked', errorCode: 'profile_locked' });
                return;
            }

            const profiles = safeObject(profilesV4.profiles);
            const activeProfile = safeObject(profiles[activeId]);
            const activeMain = safeObject(activeProfile.main);
            const activeKids = safeObject(activeProfile.kids);

            const nextMain = { ...activeMain };
            const nextKids = { ...activeKids };

            const sanitizeKeywordList = (raw) => {
                return (Array.isArray(raw) ? raw : [])
                    .map(entry => {
                        if (!entry) return null;
                        if (typeof entry === 'string') {
                            const word = entry.trim();
                            if (!word) return null;
                            return { word, exact: false, comments: false, source: 'user', channelRef: null, addedAt: Date.now() };
                        }
                        if (typeof entry === 'object') {
                            const word = typeof entry.word === 'string' ? entry.word.trim() : '';
                            if (!word) return null;
                            const packedSource = parsePackedChannelKeywordSource(entry.source);
                            const channelRef = entry.source === 'channel'
                                ? (entry.channelRef || null)
                                : (packedSource?.channelRef || null);
                            const source = (entry.source === 'channel' || packedSource || channelRef) ? 'channel' : 'user';
                            return {
                                ...entry,
                                word,
                                exact: entry.exact === true,
                                comments: entry.comments === true,
                                source,
                                channelRef: source === 'channel' ? channelRef : null,
                                addedAt: (typeof entry.addedAt === 'number' && Number.isFinite(entry.addedAt)) ? entry.addedAt : Date.now()
                            };
                        }
                        return null;
                    })
                    .filter(Boolean);
            };

            const dedupeKeywordList = (list) => {
                const out = [];
                const seen = new Set();
                for (const entry of Array.isArray(list) ? list : []) {
                    const word = typeof entry?.word === 'string' ? entry.word.trim() : '';
                    if (!word) continue;
                    const exact = entry.exact === true;
                    const key = `${word.toLowerCase()}::${exact ? '1' : '0'}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    out.push(entry);
                }
                return out;
            };

            const dedupeChannels = (channels = []) => {
                const out = [];
                const seen = new Set();
                for (const ch of Array.isArray(channels) ? channels : []) {
                    if (!ch || typeof ch !== 'object') continue;
                    const id = typeof ch.id === 'string' ? ch.id.trim().toLowerCase() : '';
                    const handle = typeof ch.handle === 'string' ? ch.handle.trim().toLowerCase() : '';
                    const customUrl = typeof ch.customUrl === 'string' ? ch.customUrl.trim().toLowerCase() : '';
                    const name = typeof ch.name === 'string' ? ch.name.trim().toLowerCase() : '';
                    const key = id ? `id:${id}` : (handle ? `handle:${handle}` : (customUrl ? `custom:${customUrl}` : (name ? `name:${name}` : '')));
                    if (!key) continue;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    out.push(ch);
                }
                return out;
            };

            if (requestedProfile === 'kids') {
                const whitelistChannels = Array.isArray(nextKids.whitelistChannels) ? nextKids.whitelistChannels : [];
                const whitelistKeywords = Array.isArray(nextKids.whitelistKeywords) ? nextKids.whitelistKeywords : [];
                const blockedChannels = Array.isArray(nextKids.blockedChannels) ? nextKids.blockedChannels : [];
                const blockedKeywords = Array.isArray(nextKids.blockedKeywords) ? nextKids.blockedKeywords : [];

                nextKids.blockedChannels = dedupeChannels([...blockedChannels, ...whitelistChannels]);
                nextKids.blockedKeywords = dedupeKeywordList([
                    ...sanitizeKeywordList(blockedKeywords),
                    ...sanitizeKeywordList(whitelistKeywords)
                ]);
                nextKids.whitelistChannels = [];
                nextKids.whitelistKeywords = [];
                nextKids.mode = 'blocklist';
            } else {
                const whitelistChannels = Array.isArray(nextMain.whitelistChannels) ? nextMain.whitelistChannels : [];
                const whitelistKeywords = Array.isArray(nextMain.whitelistKeywords) ? nextMain.whitelistKeywords : [];
                const blockedChannels = Array.isArray(nextMain.channels)
                    ? nextMain.channels
                    : (Array.isArray(nextMain.blockedChannels) ? nextMain.blockedChannels : []);
                const blockedKeywords = Array.isArray(nextMain.keywords)
                    ? nextMain.keywords
                    : (Array.isArray(nextMain.blockedKeywords) ? nextMain.blockedKeywords : []);

                nextMain.channels = dedupeChannels([...blockedChannels, ...whitelistChannels]);
                nextMain.keywords = dedupeKeywordList([
                    ...sanitizeKeywordList(blockedKeywords),
                    ...sanitizeKeywordList(whitelistKeywords)
                ]);
                nextMain.blockedChannels = nextMain.channels;
                nextMain.blockedKeywords = nextMain.keywords;
                nextMain.whitelistChannels = [];
                nextMain.whitelistKeywords = [];
                nextMain.mode = 'blocklist';
            }

            profiles[activeId] = {
                ...activeProfile,
                name: typeof activeProfile.name === 'string' ? activeProfile.name : 'Default',
                settings: safeObject(activeProfile.settings),
                main: nextMain,
                kids: nextKids
            };

            const nextProfilesV4 = {
                ...profilesV4,
                schemaVersion: 4,
                activeProfileId: activeId,
                profiles
            };

            const writePayload = { [FT_PROFILES_V4_KEY]: nextProfilesV4 };

            if (requestedProfile === 'main') {
                writePayload.filterChannels = Array.isArray(nextMain.channels) ? nextMain.channels : [];
                writePayload.uiKeywords = Array.isArray(nextMain.keywords) ? nextMain.keywords : [];
                try {
                    writePayload.uiChannels = safeArray(writePayload.filterChannels)
                        .map(ch => (typeof ch?.name === 'string' ? ch.name : ''))
                        .filter(Boolean);
                } catch (e) {
                }
            }

            await browserAPI.storage.local.set(writePayload);

            compiledSettingsCache.main = null;
            compiledSettingsCache.kids = null;

            try {
                const urlPattern = requestedProfile === 'kids' ? ['*://*.youtubekids.com/*'] : ['*://*.youtube.com/*'];
                browserAPI.tabs.query({ url: urlPattern }, tabs => {
                    (tabs || []).forEach(tab => {
                        if (tab?.id) sendMessageToTabQuietly(tab.id, { action: 'FilterTube_RefreshNow' });
                    });
                });
            } catch (e) {
            }

            try {
                scheduleAutoBackupInBackground('whitelist_to_blocklist_transfer');
            } catch (e) {
            }

            sendResponse?.({ ok: true, profileType: requestedProfile });
        })().catch((e) => {
            sendResponse?.({ ok: false, error: e?.message || 'failed' });
        });

        return true;
    } else if (action === 'FilterTube_ScheduleAutoBackup') {
        try {
            const triggerType = typeof request?.triggerType === 'string' ? request.triggerType : 'unknown';
            const delay = typeof request?.delay === 'number' && Number.isFinite(request.delay) ? request.delay : 1000;
            const options = request?.options && typeof request.options === 'object' ? request.options : {};
            scheduleAutoBackupInBackground(triggerType, options, delay);
            sendResponse?.({ ok: true });
        } catch (e) {
            sendResponse?.({ ok: false, error: e?.message || 'failed' });
        }
        return true;
    } else if (action === 'fetchShortsIdentity') {
        handleFetchShortsIdentityMessage(request, sendResponse);
        return true;
    } else if (action === 'fetchWatchIdentity') {
        handleFetchWatchIdentityMessage(request, sendResponse);
        return true;
    } else if (action === 'FilterTube_KidsBlockChannel') {
        const rawVideoId = typeof request?.videoId === 'string' ? request.videoId.trim() : '';
        const channel = request?.channel && typeof request.channel === 'object' ? request.channel : {};
        const originalInput = typeof channel?.originalInput === 'string' ? channel.originalInput.trim() : '';

        const input = originalInput
            || (rawVideoId ? `watch:${rawVideoId}` : '')
            || (typeof channel?.id === 'string' ? channel.id.trim() : '')
            || (typeof channel?.name === 'string' ? channel.name.trim() : '');

        handleAddFilteredChannel(
            input,
            false,
            null,
            null,
            {
                displayHandle: channel?.handleDisplay || null,
                canonicalHandle: channel?.canonicalHandle || null,
                channelName: channel?.name || null,
                customUrl: channel?.customUrl || null,
                source: channel?.source || 'kidsNative'
            },
            'kids',
            rawVideoId
        ).then(result => {
            try {
                if (result && result.success) {
                    scheduleAutoBackupInBackground('kids_channel_added');
                }
            } catch (e) {
            }

            if (result?.success) {
                sendResponse({ success: true, channel: result.channelData || null, updated: !!result.updated });
            } else {
                sendResponse({ success: false, error: result?.error || 'Failed to block Kids channel' });
            }
        }).catch(error => {
            sendResponse({ success: false, error: error?.message || 'Failed to block Kids channel' });
        });

        return true;
    } else if (request.action === "injectScripts") {
        const tabId = Number(sender?.tab?.id);
        const frameId = Number(sender?.frameId);
        const scripts = Array.isArray(request?.scripts)
            ? request.scripts
                .map((entry) => String(entry || '').trim())
                .filter(Boolean)
            : [];

        console.log("FilterTube Background: Received injectScripts request for:", scripts);

        if (!Number.isFinite(tabId)) {
            sendResponse({ success: false, error: 'No sender tab available for script injection' });
            return false;
        }

        if (!browserAPI?.scripting?.executeScript) {
            sendResponse({ success: false, error: 'Scripting API unavailable' });
            return false;
        }

        const files = scripts
            .map((scriptName) => scriptName.startsWith('js/') ? scriptName : `js/${scriptName}.js`)
            .filter(Boolean);

        if (!files.length) {
            sendResponse({ success: true });
            return false;
        }

        const target = Number.isFinite(frameId)
            ? { tabId, frameIds: [frameId] }
            : { tabId };

        browserAPI.scripting.executeScript({
            target,
            files,
            world: 'MAIN'
        }).then(() => {
            sendResponse({ success: true });
        }).catch((error) => {
            console.warn('FilterTube Background: injectScripts failed', error);
            sendResponse({ success: false, error: error?.message || 'Failed to inject requested scripts' });
        });

        return true;
    } else if (request.action === 'FilterTube_EnsureSubscriptionsImportBridge') {
        const tabId = Number(request?.tabId);

        if (!Number.isFinite(tabId)) {
            sendResponse({ success: false, error: 'Invalid tab id' });
            return false;
        }

        if (!browserAPI?.tabs?.sendMessage) {
            sendResponse({ success: false, error: 'Tabs messaging unavailable', errorCode: 'receiver_unavailable' });
            return false;
        }

        try {
            browserAPI.tabs.sendMessage(tabId, {
                action: 'FilterTube_Ping',
                feature: 'subscriptions_import'
            }, response => {
                const error = browserAPI.runtime?.lastError;
                if (!error && response) {
                    sendResponse({ success: true, ready: response?.ok === true });
                    return;
                }

                sendResponse({
                    success: false,
                    errorCode: 'receiver_unavailable',
                    error: 'FilterTube is not ready in that YouTube tab. Reload the YouTube tab, then retry.'
                });
            });
        } catch (error) {
            sendResponse({
                success: false,
                errorCode: 'receiver_unavailable',
                error: error?.message || 'FilterTube is not ready in that YouTube tab. Reload the YouTube tab, then retry.'
            });
        }

        return true;
    } else if (request.action === "processFetchData") {
        // Handle fetch/XHR data processing from content_bridge
        if (request.url && request.data) {
            console.log(`FilterTube Background: Received data to process from ${request.url}`);
            // You could implement centralized data processing here if needed
            // For now, we'll let content scripts handle filtering
        }
        return false; // No response needed
    } else if (request.action === "addChannelPersistent") {
        const input = request.input;
        console.log(`FilterTube Background: persistent add request for "${input}"`);

        // Helper to normalize input (URL/Handle/ID) -> @handle or UC...
        const normalizeChannelInput = (rawInput) => {
            if (!rawInput) return '';
            let cleaned = rawInput.trim();

            try {
                cleaned = decodeURIComponent(cleaned);
            } catch (e) {
                // ignore
            }

            // Handle full URLs
            try {
                const url = new URL(cleaned);
                const path = url.pathname; // e.g. /@handle, /channel/UC..., /c/User

                // Case 1: /channel/UC...
                if (path.match(/^\/channel\/(UC[\w-]{22})/)) {
                    return path.match(/^\/channel\/(UC[\w-]{22})/)[1];
                }

                // Case 2: /@handle
                if (path.startsWith('/@')) {
                    const handlePart = path.substring(2).split('/')[0];
                    let decodedHandle = handlePart;
                    try {
                        decodedHandle = decodeURIComponent(handlePart);
                    } catch (e) {
                        // ignore
                    }
                    return '@' + decodedHandle;
                }

                // Case 3: /c/User or /user/User (Legacy) - return as is for search fallback
                if (path.startsWith('/c/')) {
                    const slug = path.split('/')[2];
                    let decodedSlug = slug;
                    try {
                        decodedSlug = decodeURIComponent(slug);
                    } catch (e) {
                        // ignore
                    }
                    return decodedSlug ? `c/${decodedSlug}` : '';
                }

                if (path.startsWith('/user/')) {
                    const slug = path.split('/')[2];
                    let decodedSlug = slug;
                    try {
                        decodedSlug = decodeURIComponent(slug);
                    } catch (e) {
                        // ignore
                    }
                    return decodedSlug ? `user/${decodedSlug}` : '';
                }

                // Case 4: Just the path (fallback)
                return path.substring(1);
            } catch (e) {
                // Not a URL, treat as string
            }

            // Handle "youtube.com/..." without protocol
            if (cleaned.includes('youtube.com/') || cleaned.includes('youtu.be/')) {
                const cleanedPath = cleaned.split(/[?#]/)[0];
                const parts = cleanedPath.split('/');
                const lastPart = parts[parts.length - 1];
                const secondLast = parts[parts.length - 2];

                if (secondLast === 'channel' && lastPart.startsWith('UC')) return lastPart;
                if (lastPart.startsWith('@')) return lastPart;
                if (secondLast === 'c' && lastPart) return `c/${lastPart}`;
                if (secondLast === 'user' && lastPart) return `user/${lastPart}`;
            }

            // Handle direct inputs
            if (cleaned.startsWith('channel/')) return cleaned.replace('channel/', '');
            if (cleaned.startsWith('c/')) return cleaned;
            if (cleaned.startsWith('user/')) return cleaned;
            if (cleaned.startsWith('/c/')) {
                const slug = cleaned.split('/')[2];
                return slug ? `c/${slug}` : '';
            }
            if (cleaned.startsWith('/user/')) {
                const slug = cleaned.split('/')[2];
                return slug ? `user/${slug}` : '';
            }

            return cleaned;
        };

        // Keep service worker alive while processing
        (async () => {
            try {
                // 1. Get current channels
                const data = await new Promise(resolve => browserAPI.storage.local.get([
                    'filterChannels',
                    'uiKeywords',
                    'filterKeywords',
                    'ftProfilesV3',
                    FT_PROFILES_V4_KEY
                ], resolve));
                let channels = data.filterChannels || [];

                let profilesV4ForMutation = data?.[FT_PROFILES_V4_KEY];
                if (!isValidProfilesV4(profilesV4ForMutation)) {
                    try {
                        profilesV4ForMutation = buildProfilesV4FromLegacyState(data, {});
                    } catch (e) {
                        profilesV4ForMutation = null;
                    }
                }

                if (!profilesV4ForMutation || !isValidProfilesV4(profilesV4ForMutation)) {
                    sendResponse({ success: false, error: 'profiles_unavailable', errorCode: 'profiles_unavailable' });
                    return;
                }

                const activeProfileIdForMutation = typeof profilesV4ForMutation.activeProfileId === 'string'
                    ? profilesV4ForMutation.activeProfileId
                    : DEFAULT_PROFILE_ID;
                if (!isProfileSessionAuthorized(profilesV4ForMutation, activeProfileIdForMutation)) {
                    sendResponse({ success: false, error: 'Profile is locked', errorCode: 'profile_locked' });
                    return;
                }

                // Normalize legacy string arrays to objects if necessary
                if (Array.isArray(channels) && typeof channels[0] === 'string') {
                    channels = channels.map(c => ({ name: c, id: c, handle: null, filterAll: false, addedAt: Date.now() }));
                }

                // 2. Normalize Input & Check duplicates
                const normalizedInput = normalizeChannelInput(input);
                console.log(`FilterTube Background: Normalized "${input}" -> "${normalizedInput}"`);

                const isHandle = typeof normalizedInput === 'string' && normalizedInput.startsWith('@');
                const isUcId = typeof normalizedInput === 'string' && normalizedInput.toUpperCase().startsWith('UC') && normalizedInput.length === 24;

                const exists = channels.some(ch => {
                    const normId = (ch.id || '').toLowerCase();
                    const normHandle = (ch.handle || '').toLowerCase();
                    const normName = (ch.name || '').toLowerCase();
                    const checkInput = normalizedInput.toLowerCase();

                    return normId === checkInput || normHandle === checkInput || normName === checkInput;
                });

                if (exists) {
                    sendResponse({ success: false, error: 'Channel already exists' });
                    return;
                }

                // 3. Fetch details (This is the slow part that was getting killed)
                let lookupValue = normalizedInput;
                let mappedId = null;
                if (isHandle) {
                    try {
                        const mapStorage = await new Promise(resolve => browserAPI.storage.local.get(['channelMap'], resolve));
                        const channelMap = mapStorage.channelMap || {};
                        const candidateId = channelMap[normalizedInput.toLowerCase()];
                        if (candidateId && typeof candidateId === 'string' && candidateId.toUpperCase().startsWith('UC')) {
                            mappedId = candidateId;
                            lookupValue = candidateId;
                            console.log('FilterTube Background: Using mapped UC ID for handle', normalizedInput, '->', mappedId);
                        }
                    } catch (e) {
                        console.warn('FilterTube Background: Failed to read channelMap for persistent handle resolution:', e);
                    }
                }

                let details = await fetchChannelInfo(lookupValue);

                if (!details.success && isHandle && mappedId) {
                    console.warn('FilterTube Background: fetchChannelInfo failed, falling back to mapped UC ID for handle', normalizedInput);
                    details = {
                        success: true,
                        id: mappedId,
                        handle: normalizedInput,
                        name: normalizedInput,
                        logo: null
                    };
                }

                if (!details.success) {
                    sendResponse({ success: false, error: details.error || 'Failed to fetch channel info' });
                    return;
                }

                if (!details.id || typeof details.id !== 'string' || !details.id.toUpperCase().startsWith('UC')) {
                    sendResponse({ success: false, error: 'Failed to resolve channel UC ID' });
                    return;
                }

                const normalizedResolvedId = details.id.toUpperCase();
                const existingById = channels.find(ch =>
                    ch && (ch.id === normalizedResolvedId || ch.handle === normalizedResolvedId)
                );

                if (existingById) {
                    console.log('FilterTube Background: Channel already exists (matched by UC ID), skipping duplicate add:', normalizedResolvedId);
                    sendResponse({ success: false, error: 'Channel already exists' });
                    return;
                }

                // 4. Construct entry
                // Determine customUrl: from fetchChannelInfo result OR from normalizedInput if it's a c/Name or user/Name
                // Decode for unicode consistency (like handles)
                let customUrl = details.customUrl || null;
                const lowerInput = normalizedInput.toLowerCase();
                if (!customUrl && (lowerInput.startsWith('c/') || lowerInput.startsWith('user/'))) {
                    customUrl = normalizedInput; // The input itself is the customUrl
                }
                if (customUrl) {
                    try {
                        customUrl = decodeURIComponent(customUrl);
                    } catch (e) { /* already decoded or invalid */ }
                }

                const newEntry = {
                    name: details.name || details.handle || normalizedInput,
                    id: details.id,
                    handle: isHandle ? (details.handle || normalizedInput) : (details.handle || null),
                    logo: details.logo || null,
                    filterAll: false,
                    originalInput: normalizedInput, // Store normalized value, not the raw URL
                    customUrl: customUrl, // c/Name or user/Name for legacy channels
                    addedAt: Date.now()
                };

                // 5. Update channelMap with customUrl → UC ID mapping if available
                if (customUrl && details.id) {
                    try {
                        const mapStorage = await new Promise(resolve => browserAPI.storage.local.get(['channelMap'], resolve));
                        const channelMap = mapStorage.channelMap || {};
                        let normalizedCustomUrl = customUrl.toLowerCase();
                        try {
                            normalizedCustomUrl = decodeURIComponent(normalizedCustomUrl).toLowerCase();
                        } catch (e) { /* ignore */ }
                        if (!channelMap[normalizedCustomUrl]) {
                            channelMap[normalizedCustomUrl] = details.id;
                            console.log('FilterTube Background: Added customUrl mapping (popup):', normalizedCustomUrl, '->', details.id);
                            await new Promise(resolve => browserAPI.storage.local.set({ channelMap: channelMap }, resolve));
                        }
                    } catch (e) {
                        console.warn('FilterTube Background: Failed to update channelMap with customUrl:', e);
                    }
                }

                // 6. Add to list and save
                channels.unshift(newEntry); // Add to top

                let nextProfilesV4 = null;
                try {
                    const existingV4 = data?.[FT_PROFILES_V4_KEY];
                    const profilesV4 = isValidProfilesV4(existingV4)
                        ? existingV4
                        : buildProfilesV4FromLegacyState(data, {});

                    const activeId = typeof profilesV4?.activeProfileId === 'string' ? profilesV4.activeProfileId : DEFAULT_PROFILE_ID;
                    const profiles = safeObject(profilesV4?.profiles);
                    const activeProfile = safeObject(profiles?.[activeId]);
                    const main = safeObject(activeProfile.main);

                    profiles[activeId] = {
                        ...activeProfile,
                        name: typeof activeProfile.name === 'string' ? activeProfile.name : 'Default',
                        settings: safeObject(activeProfile.settings),
                        main: {
                            ...main,
                            channels: channels
                        },
                        kids: {
                            ...safeObject(activeProfile.kids)
                        }
                    };

                    nextProfilesV4 = {
                        ...profilesV4,
                        schemaVersion: 4,
                        profiles
                    };
                } catch (e) {
                }

                const writePayload = { filterChannels: channels };
                if (nextProfilesV4) {
                    writePayload[FT_PROFILES_V4_KEY] = nextProfilesV4;
                }
                await new Promise(resolve => browserAPI.storage.local.set(writePayload, resolve));
                compiledSettingsCache.main = null;
                compiledSettingsCache.kids = null;

                console.log("FilterTube Background: Persistent add success", newEntry);
                try {
                    scheduleAutoBackupInBackground('channel_added');
                } catch (e) {
                }
                sendResponse({ success: true, channel: newEntry });

            } catch (err) {
                console.error("FilterTube Background: Persistent add failed", err);
                sendResponse({ success: false, error: err.message });
            }
        })();

        return true; // Keep message channel open for async response
    } else if (request.action === "FilterTube_ApplySettings" && request.settings) {
        // Treat UI-pushed settings as an invalidation signal; runtime truth must
        // come from the background compiler so list mode, maps, and aliases stay in sync.
        const targetProfile = request.profile === 'kids' ? 'kids' : 'main';
        const urlPattern = targetProfile === 'kids' ? ["*://*.youtubekids.com/*"] : ["*://*.youtube.com/*"];
        const syntheticSender = {
            tab: {
                url: targetProfile === 'kids'
                    ? 'https://www.youtubekids.com/'
                    : 'https://www.youtube.com/'
            }
        };

        compiledSettingsCache[targetProfile] = null;

        getCompiledSettings(syntheticSender, targetProfile, true).then(compiledSettings => {
            browserAPI.tabs.query({ url: urlPattern }, tabs => {
                tabs.forEach(tab => {
                    sendMessageToTabQuietly(tab.id, { action: 'FilterTube_ApplySettings', settings: compiledSettings });
                });
            });
            sendResponse({ acknowledged: true, profile: targetProfile });
        }).catch(error => {
            compiledSettingsCache[targetProfile] = null;
            console.error("FilterTube Background: Failed to recompile settings for apply broadcast:", error);
            sendResponse({ acknowledged: false, error: error?.message || "Failed to recompile settings." });
        });
        return true;
    } else if (request.action === "updateChannelMap") {
        enqueueChannelMapMappings(request.mappings);
        return false; // No response needed
    } else if (request.action === "updateVideoChannelMap") {
        // Store videoId → channelId mappings for Shorts persistence after refresh
        if (request.videoId && request.channelId) {
            enqueueVideoChannelMapUpdate(request.videoId, request.channelId);
            console.log("FilterTube Background: Video-channel mapping stored:", request.videoId, "->", request.channelId);
        }
        return false;
    } else if (request.action === "rememberAiLabelledVideo") {
        void rememberAiLabelledVideo(request.videoId).catch(() => {});
        return false;
    } else if (request.action === "updateVideoMetaMap") {
        const entries = Array.isArray(request.entries)
            ? request.entries
            : (request.videoId ? [{
                videoId: request.videoId,
                lengthSeconds: request.lengthSeconds,
                publishDate: request.publishDate,
                uploadDate: request.uploadDate,
                category: request.category
            }] : []);

        for (const entry of entries) {
            const videoId = entry?.videoId;
            if (!videoId) continue;
            enqueueVideoMetaMapUpdate(videoId, entry);
        }
        return false;
    } else if (request.action === "recordTimeSaved") {
        // Accumulate saved time
        browserAPI.storage.local.get(['stats'], (result) => {
            const stats = result.stats || { savedSeconds: 0, hiddenCount: 0 };
            const oldSeconds = stats.savedSeconds || 0;
            stats.savedSeconds = oldSeconds + (request.seconds || 0);

            // console.log(`FilterTube Background: Time Saved Updated. Added: ${request.seconds}s. Total: ${stats.savedSeconds}s`);

            browserAPI.storage.local.set({ stats });
        });
        return false;
    }

    else if (request.action === "FilterTube_PackChannelAvatar") {
        studyChannelAvatar(request).then(logo => sendResponse({ ok: !!logo, logo: logo || null })).catch(() => sendResponse({ ok: false, logo: null }));
        return true;
    }

    else if (request.action === "FilterTube_UpdateSearchFilters") {
        (async () => {
            try {
                const stored = await new Promise(resolve => browserAPI.storage.local.get(['ftProfilesV4'], resolve));
                const root = stored?.ftProfilesV4 && typeof stored.ftProfilesV4 === 'object'
                    ? JSON.parse(JSON.stringify(stored.ftProfilesV4))
                    : null;
                if (!root || !root.profiles || typeof root.profiles !== 'object') {
                    sendResponse({ ok: false, error: 'no_profiles' });
                    return;
                }
                const activeId = typeof root.activeProfileId === 'string' && root.profiles[root.activeProfileId]
                    ? root.activeProfileId
                    : 'default';
                const profile = root.profiles[activeId];
                if (!profile || typeof profile !== 'object') {
                    sendResponse({ ok: false, error: 'no_active_profile' });
                    return;
                }
                if (!profile.settings || typeof profile.settings !== 'object') profile.settings = {};
                const nextFilters = request.searchFilters && typeof request.searchFilters === 'object'
                    ? request.searchFilters
                    : null;
                if (nextFilters) {
                    profile.settings.searchFilters = nextFilters;
                } else {
                    delete profile.settings.searchFilters;
                }
                await new Promise(resolve => browserAPI.storage.local.set({ ftProfilesV4: root }, resolve));
                compiledSettingsCache.main = null;
                const syntheticSender = { tab: { url: 'https://www.youtube.com/' } };
                const compiledSettings = await getCompiledSettings(syntheticSender, 'main', true);
                browserAPI.tabs.query({ url: ["*://*.youtube.com/*"] }, tabs => {
                    (tabs || []).forEach(tab => {
                        sendMessageToTabQuietly(tab.id, { action: 'FilterTube_ApplySettings', settings: compiledSettings });
                    });
                });
                sendResponse({ ok: true, searchFilters: compiledSettings.searchFilters || null });
            } catch (error) {
                compiledSettingsCache.main = null;
                sendResponse({ ok: false, error: error?.message || 'save_failed' });
            }
        })();
        return true;
    }

    else if (request.action === "fetchChannelDetails") {
        console.log("FilterTube Background: Received fetchChannelDetails request for:", request.channelIdOrHandle);
        fetchChannelInfo(request.channelIdOrHandle).then(channelInfo => {
            sendResponse(channelInfo);
        }).catch(error => {
            console.error("FilterTube Background: Error fetching channel details:", error);
            sendResponse({ success: false, error: error.message || "Failed to fetch channel details." });
        });
        return true; // Indicates that the response is sent asynchronously.
    }

    // Handle any browser-specific actions if needed
    if (request.action === "getBrowserInfo") {
        sendResponse({
            isFirefox: IS_FIREFOX,
            browser: IS_FIREFOX ? "Firefox" : "Chrome/Edge/Other"
        });
        return false; // Synchronous response
    }
});

// Listen for storage changes to re-compile settings
browserAPI.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
        invalidateManagedTimeAccountingForProfileChange(changes[FT_PROFILES_V4_KEY]);
        const importedMetadataWrite = Boolean(changes.ftImportedChannelMetadataRevision);
        if (changes[FT_PROFILES_V4_KEY] && importedChannelEnrichmentScheduler && !importedMetadataWrite) {
            importedChannelEnrichmentScheduler.profilesChanged().catch((error) => {
                console.warn('FilterTube Background: imported enrichment profile rescan failed', error);
            });
        }
        if (changes[FT_PROFILES_V4_KEY]?.newValue && !importedMetadataWrite) {
            enforceSelfControlProfileSnapshot(changes[FT_PROFILES_V4_KEY].newValue).catch((error) => {
                console.warn('FilterTube Background: failed to restore Self-Control Session policy', error);
            });
        }
        if (changes[FT_PROFILES_V4_KEY]?.newValue && changes[FT_PROFILES_V4_KEY]?.oldValue && !importedMetadataWrite) {
            enforceStudyProfileSwitch(changes[FT_PROFILES_V4_KEY]).catch((error) => {
                console.warn('FilterTube Background: failed to check a profile switch during study', error);
            });
            enforceStudyRuleLoosening(changes[FT_PROFILES_V4_KEY]).catch((error) => {
                console.warn('FilterTube Background: failed to check a rule change during study', error);
            });
        }
        const relevantKeys = [
            'uiKeywords',
            'filterKeywords',
            'filterKeywordsComments',
            'uiChannels',
            'filterChannels',
            'contentFilters',
            'hideMembersOnly',
            'hideAiLabelled',
            'hideAllShorts',
            'hideAllComments',
            'hideComments',
            'filterComments',
            'hideHomeFeed',
            'hideSponsoredCards',
            'contentOnlyPlayback',
            'hidePlayables',
            'alwaysUseOriginalAudio',
            'ftProfilesV3',
            FT_PROFILES_V4_KEY
        ];
        let settingsChanged = false;
        for (const key of relevantKeys) {
            if (changes[key]) {
                settingsChanged = true;
                console.log(`FilterTube Background: Setting changed - ${key}:`, changes[key]);
                break;
            }
        }
        const metadataOnlyChange = isMetadataOnlySettingsChange(changes);

        if (settingsChanged && !metadataOnlyChange) {
            console.log('FilterTube Background: Settings changed, invalidating caches and re-compiling.');
            compiledSettingsCache.main = null;
            compiledSettingsCache.kids = null;

            // Re-compile both to be safe, though this won't broadcast automatically.
            // Content scripts will re-request via their own onChanged listeners.
            getCompiledSettings({ url: 'https://www.youtube.com/' });
            getCompiledSettings({ url: 'https://www.youtubekids.com/' });
            // Metadata-only channel enrichment changes the dashboard row but
            // does not change the already-blocking UC rule. Refreshing every
            // YouTube tab here would make Home repaint/reflow once per lookup.
            refreshYouTubeTabs();
        }
    }
});

/**
 * Fetch channel name and handle from YouTube by scraping the channel page
 * More reliable than API calls which can be blocked
 */
function extractCustomUrlFromPath(path) {
    if (!path || typeof path !== 'string') return '';
    let working = path;
    try {
        if (/^https?:\/\//i.test(working)) {
            working = new URL(working).pathname;
        }
    } catch (e) { /* ignore */ }

    if (!working.startsWith('/')) working = '/' + working;
    working = working.split(/[?#]/)[0];

    if (working.startsWith('/c/')) {
        const parts = working.split('/');
        if (parts[2]) {
            try { return `c/${decodeURIComponent(parts[2])}`; }
            catch (e) { return `c/${parts[2]}`; }
        }
    } else if (working.startsWith('/user/')) {
        const parts = working.split('/');
        if (parts[2]) {
            try { return `user/${decodeURIComponent(parts[2])}`; }
            catch (e) { return `user/${parts[2]}`; }
        }
    }

    return '';
}

/**
 * Android StudyChannelAvatars: a study pack channel's round picture. Pack channels carry no picture, so
 * each one is looked up once, one at a time, and its address is remembered on this device
 * (ftStudyChannelAvatarsV1, channel id or lower-case handle -> https picture address).
 */
const STUDY_CHANNEL_AVATARS_KEY = 'ftStudyChannelAvatarsV1';
const STUDY_CHANNEL_AVATARS_MAX = 600;
let studyChannelAvatarQueue = Promise.resolve();
const studyChannelAvatarPending = new Map();
function studyChannelAvatar(request) {
    const channelId = typeof request?.channelId === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(request.channelId.trim()) ? request.channelId.trim() : '';
    const handle = typeof request?.handle === 'string' ? request.handle.trim().replace(/^@/, '') : '';
    const key = channelId || handle.toLowerCase();
    if (!key) return Promise.resolve(null);
    if (studyChannelAvatarPending.has(key)) return studyChannelAvatarPending.get(key);
    const job = new Promise(resolve => browserAPI.storage.local.get([STUDY_CHANNEL_AVATARS_KEY], resolve)).then(stored => {
        const known = stored?.[STUDY_CHANNEL_AVATARS_KEY]?.[key];
        if (typeof known === 'string' && known.startsWith('https://')) return known;
        const lookup = studyChannelAvatarQueue.then(async () => {
            const info = await fetchChannelInfo(channelId || `@${handle}`);
            // A 40 px circle needs a small picture: the channel's s900 becomes s88.
            const logo = typeof info?.logo === 'string' && info.logo.startsWith('https://') ? info.logo.replace(/=s\d+-/, '=s88-') : null;
            if (!logo) return null;
            const current = await new Promise(resolve => browserAPI.storage.local.get([STUDY_CHANNEL_AVATARS_KEY], resolve));
            const table = { ...(current?.[STUDY_CHANNEL_AVATARS_KEY] || {}), [key]: logo };
            const keys = Object.keys(table);
            if (keys.length > STUDY_CHANNEL_AVATARS_MAX) keys.slice(0, keys.length - STUDY_CHANNEL_AVATARS_MAX).forEach(old => delete table[old]);
            await new Promise(resolve => browserAPI.storage.local.set({ [STUDY_CHANNEL_AVATARS_KEY]: table }, resolve));
            return logo;
        }).catch(() => null);
        studyChannelAvatarQueue = lookup.then(() => undefined);
        return lookup;
    }).finally(() => studyChannelAvatarPending.delete(key));
    studyChannelAvatarPending.set(key, job);
    return job;
}

async function fetchChannelInfo(channelIdOrHandle) {
    try {
        // Determine if it's a handle or a UC ID
        const safeValue = String(channelIdOrHandle || '').trim();
        const isHandle = safeValue.startsWith('@');
        let cleanId = safeValue.replace(/^channel\//i, ''); // cleanId is input without "channel/"
        let channelUrl = '';
        let resolvedChannelId = null; // Initialize early
        let customUrl = null; // Track if this is a c/Name or user/Name channel
        const lowerCleanId = cleanId.toLowerCase();
        const isCustomUrl = lowerCleanId.startsWith('c/');
        const isUserUrl = lowerCleanId.startsWith('user/');

        const assignCustomUrl = (value) => {
            if (!value || customUrl) return;
            const extracted = extractCustomUrlFromPath(value);
            if (extracted) customUrl = extracted;
        };

        let channelName = null;
        let channelHandle = null;
        let channelLogo = null;

        const normalizeHandleOutput = (value) => {
            if (!value || typeof value !== 'string') return null;
            let v = value.trim();
            if (!v) return null;
            if (v.startsWith('/@')) v = v.slice(1);
            if (!v.startsWith('@')) return null;
            v = v.split(/[/?#]/)[0].trim();
            return v || null;
        };

        // If the input itself is a UC ID, use it directly as the resolved ID and construct canonical URL
        if (cleanId.toUpperCase().startsWith('UC') && cleanId.length === 24) { // UC + 22 chars
            resolvedChannelId = cleanId;
            channelUrl = `https://www.youtube.com/channel/${resolvedChannelId}`;
        } else if (isHandle) {
            // For handles, try /about first, then fall back to the channel root.
            // Some handles (or certain surfaces) may 404 on /about.
            const handleWithoutAt = cleanId
                .replace(/^@+/, '')
                .split(/[/?#]/)[0]
                .trim();
            const encodedHandle = encodeURIComponent(handleWithoutAt);
            channelUrl = `https://www.youtube.com/@${encodedHandle}/about`;
        } else if (isCustomUrl) {
            const slug = cleanId
                .substring(2)
                .replace(/^\//, '')
                .split(/[/?#]/)[0]
                .trim();
            let decodedSlug = slug;
            try {
                decodedSlug = decodeURIComponent(slug);
            } catch (e) {
                // ignore
            }
            customUrl = `c/${decodedSlug}`; // Store the customUrl
            const encodedSlug = encodeURIComponent(decodedSlug);
            channelUrl = `https://www.youtube.com/c/${encodedSlug}`;
        } else if (isUserUrl) {
            const slug = cleanId
                .substring(5)
                .replace(/^\//, '')
                .split(/[/?#]/)[0]
                .trim();
            let decodedSlug = slug;
            try {
                decodedSlug = decodeURIComponent(slug);
            } catch (e) {
                // ignore
            }
            customUrl = `user/${decodedSlug}`; // Store the customUrl
            const encodedSlug = encodeURIComponent(decodedSlug);
            channelUrl = `https://www.youtube.com/user/${encodedSlug}`;
        } else {
            // If it's not a handle and not a direct UC ID, assume it's a malformed URL or invalid ID initially
            // We'll still try to fetch, but resolvedChannelId will remain null unless found in page data
            channelUrl = `https://www.youtube.com/channel/${cleanId}`; // Best guess for URL
        }

        console.log('FilterTube Background: Fetching channel info for:', cleanId);

        // Fetch the channel page HTML
        let response = await fetch(channelUrl, {
            credentials: 'include',
            headers: { 'Accept': 'text/html' }
        });

        // If /@handle/about 404s, fall back to /@handle
        if (!response.ok && isHandle) {
            try {
                const handleWithoutAt = cleanId
                    .replace(/^@+/, '')
                    .split(/[/?#]/)[0]
                    .trim();
                const encodedHandle = encodeURIComponent(handleWithoutAt);
                const fallbackUrl = `https://www.youtube.com/@${encodedHandle}`;
                response = await fetch(fallbackUrl, {
                    credentials: 'include',
                    headers: { 'Accept': 'text/html' }
                });
            } catch (fallbackError) {
                // Ignore, keep original response for error handling below
            }
        }

        if (!response.ok) {
            console.error('FilterTube Background: Failed to fetch channel page:', response.status, response.statusText);
            const status = Number(response.status) || 0;
            if (status === 404 || status === 410) {
                return {
                    success: false,
                    error: 'This channel does not exist.',
                    errorCode: 'channel_not_found',
                    retryable: false
                };
            }
            return {
                success: false,
                error: `Failed to fetch channel page: ${status}`,
                errorCode: 'channel_page_http_error'
            };
        }

        let html = await response.text();
        let publicHtmlFallbackAttempted = false;

        // YouTube can return a successful HTML response for a channel that was
        // deleted or never existed. Keep this distinct from a parser/CORS
        // failure: the saved identifier may remain an active filtering rule,
        // but it must not be retried forever as if metadata were temporarily
        // unavailable.
        if (/This account has been terminated/i.test(html)) {
            return {
                success: false,
                error: "This account has been terminated for a violation of YouTube's Terms of Service.",
                errorCode: 'channel_terminated',
                retryable: false
            };
        }
        if (/(?:This channel does not exist|This page isn't available|This page is not available)/i.test(html)) {
            return {
                success: false,
                error: 'This channel does not exist.',
                errorCode: 'channel_not_found',
                retryable: false
            };
        }

        const topicChannel = /id=["']links-section["'][\s\S]*?Auto-generated by YouTube/i.test(html)
            || /ytChannelExternalLinkViewModelTitle[\s\S]*?>\s*Auto-generated by YouTube\s*</i.test(html);

        const decodeHtmlEntities = (value) => {
            if (!value || typeof value !== 'string') return value;
            return value
                .replace(/&amp;/g, '&')
                .replace(/&quot;/g, '"')
                .replace(/&#39;/g, "'")
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>');
        };

        const extractMeta = (key) => {
            if (!key) return null;
            const escapedKey = String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const patterns = [
                new RegExp(`<meta[^>]+property=["']${escapedKey}["'][^>]+content=["']([^"']+)["'][^>]*>`, 'i'),
                new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${escapedKey}["'][^>]*>`, 'i'),
                new RegExp(`<meta[^>]+name=["']${escapedKey}["'][^>]+content=["']([^"']+)["'][^>]*>`, 'i'),
                new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+name=["']${escapedKey}["'][^>]*>`, 'i')
            ];
            for (const re of patterns) {
                const match = html.match(re);
                if (match && match[1]) return decodeHtmlEntities(match[1].trim());
            }
            return null;
        };

        const extractCanonicalHref = () => {
            const match = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["'][^>]*>/i)
                || html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["'][^>]*>/i);
            return match && match[1] ? decodeHtmlEntities(match[1].trim()) : null;
        };

        const decodeEmbeddedUrlValue = (value) => {
            if (!value || typeof value !== 'string') return '';
            return decodeHtmlEntities(value)
                .replace(/\\u002F/g, '/')
                .replace(/\\u0026/g, '&')
                .replace(/\\\//g, '/')
                .replace(/\\"/g, '"')
                .trim();
        };

        const extractHandleFromUrlLikeValue = (value) => {
            const decoded = decodeEmbeddedUrlValue(value);
            if (!decoded) return null;
            let path = decoded;
            try {
                if (/^https?:\/\//i.test(path)) {
                    path = new URL(path).pathname || path;
                }
            } catch (e) {
                // keep decoded value
            }
            const direct = normalizeHandleOutput(path);
            if (direct) return direct;
            const match = path.match(/(?:^|\/)(@[^/?#"\\]+)/);
            return match && match[1] ? normalizeHandleOutput(match[1]) : null;
        };

        const learnIdentityFromCanonicalLikeValue = (value) => {
            const decoded = decodeEmbeddedUrlValue(value);
            if (!decoded) return;
            if (!channelHandle) {
                const normalized = extractHandleFromUrlLikeValue(decoded);
                if (normalized) {
                    channelHandle = normalized;
                }
            }
            assignCustomUrl(decoded);
            if (!resolvedChannelId) {
                const ucMatch = decoded.match(/\/channel\/(UC[\w-]{22})/i);
                if (ucMatch && ucMatch[1]) {
                    resolvedChannelId = ucMatch[1];
                }
            }
        };

        const learnIdentityFromHtml = () => {
            const patterns = [
                /"canonicalBaseUrl"\s*:\s*"((?:\\.|[^"\\])+)"/,
                /"vanityChannelUrl"\s*:\s*"((?:\\.|[^"\\])+)"/,
                /"channelUrl"\s*:\s*"((?:\\.|[^"\\])+)"/
            ];
            patterns.forEach((pattern) => {
                const match = html.match(pattern);
                if (match && match[1]) {
                    learnIdentityFromCanonicalLikeValue(match[1]);
                }
            });
        };

        const learnHandleFromHtmlFallback = () => {
            if (channelHandle) return;
            const candidates = [];
            const pushMatches = (re) => {
                if (!re) return;
                let match;
                while ((match = re.exec(html)) && candidates.length < 40) {
                    if (match[1]) candidates.push(match[1]);
                }
            };

            pushMatches(/"vanityChannelUrl"\s*:\s*"((?:\\.|[^"\\])+)"/ig);
            const expectedId = resolvedChannelId || (cleanId.toUpperCase().startsWith('UC') && cleanId.length === 24 ? cleanId : '');
            if (expectedId) {
                const escapedId = expectedId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                pushMatches(new RegExp(`"browseId"\\s*:\\s*"${escapedId}"[\\s\\S]{0,1000}?"canonicalBaseUrl"\\s*:\\s*"((?:\\\\.|[^"\\\\])+)"`
                    , 'ig'));
            }
            pushMatches(/"canonicalBaseUrl"\s*:\s*"((?:\\.|[^"\\])+)"/ig);
            pushMatches(/"url"\s*:\s*"((?:\\.|[^"\\])*\/@(?:\\.|[^"\\])+)"/ig);
            pushMatches(/"content"\s*:\s*"(@(?:\\.|[^"\\])+)"/ig);

            for (const candidate of candidates) {
                const normalized = extractHandleFromUrlLikeValue(candidate);
                if (normalized) {
                    channelHandle = normalized;
                    return;
                }
            }
        };

        const fetchPublicChannelHtmlForAlternateIdentity = async () => {
            if (publicHtmlFallbackAttempted || channelHandle) return false;
            publicHtmlFallbackAttempted = true;

            const fallbackId = resolvedChannelId || (cleanId.toUpperCase().startsWith('UC') && cleanId.length === 24 ? cleanId : '');
            const fallbackUrl = fallbackId
                ? `https://www.youtube.com/channel/${fallbackId}`
                : channelUrl;
            if (!fallbackUrl) return false;

            try {
                const fallbackResponse = await fetch(fallbackUrl, {
                    credentials: 'omit',
                    cache: 'no-store',
                    headers: {
                        'Accept': 'text/html',
                        'Cache-Control': 'no-cache'
                    }
                });
                if (!fallbackResponse.ok) return false;
                const fallbackHtml = await fallbackResponse.text();
                if (!fallbackHtml || fallbackHtml === html) return false;

                html = `${html}\n${fallbackHtml}`;
                learnIdentityFromCanonicalLikeValue(fallbackResponse?.url || '');
                learnIdentityFromHtml();
                learnHandleFromHtmlFallback();

                const fallbackFastIdentity = typeof FilterTubeIdentity?.fastExtractIdentityFromHtmlChunk === 'function'
                    ? FilterTubeIdentity.fastExtractIdentityFromHtmlChunk(fallbackHtml)
                    : null;
                if (fallbackFastIdentity && typeof fallbackFastIdentity === 'object') {
                    if (!resolvedChannelId && fallbackFastIdentity.id && /^UC[\w-]{22}$/i.test(fallbackFastIdentity.id)) {
                        resolvedChannelId = fallbackFastIdentity.id;
                    }
                    if (!channelHandle && fallbackFastIdentity.handle) {
                        channelHandle = normalizeHandleOutput(fallbackFastIdentity.handle) || channelHandle;
                    }
                    if (!customUrl && fallbackFastIdentity.customUrl) {
                        customUrl = fallbackFastIdentity.customUrl;
                    }
                    if (!channelName && fallbackFastIdentity.name) {
                        channelName = fallbackFastIdentity.name;
                    }
                }

                return Boolean(channelHandle || customUrl);
            } catch (e) {
                return false;
            }
        };

        const ogTitle = extractMeta('og:title') || extractMeta('twitter:title');
        const ogImage = extractMeta('og:image') || extractMeta('twitter:image');
        learnIdentityFromCanonicalLikeValue(response?.url || '');
        const ogUrl = extractMeta('og:url') || extractCanonicalHref();
        if (ogUrl) {
            learnIdentityFromCanonicalLikeValue(ogUrl);
        }
        learnIdentityFromHtml();
        learnHandleFromHtmlFallback();

        const fastHtmlIdentity = typeof FilterTubeIdentity?.fastExtractIdentityFromHtmlChunk === 'function'
            ? FilterTubeIdentity.fastExtractIdentityFromHtmlChunk(html)
            : null;
        if (fastHtmlIdentity && typeof fastHtmlIdentity === 'object') {
            if (!resolvedChannelId && fastHtmlIdentity.id && /^UC[\w-]{22}$/i.test(fastHtmlIdentity.id)) {
                resolvedChannelId = fastHtmlIdentity.id;
            }
            if (!channelHandle && fastHtmlIdentity.handle) {
                channelHandle = normalizeHandleOutput(fastHtmlIdentity.handle) || channelHandle;
            }
            if (!customUrl && fastHtmlIdentity.customUrl) {
                customUrl = fastHtmlIdentity.customUrl;
            }
            if (!channelName && fastHtmlIdentity.name) {
                channelName = fastHtmlIdentity.name;
            }
        }
        learnHandleFromHtmlFallback();

        // Extract ytInitialData from the page using a more robust method
        let data = null;

        // Helper function to extract JSON with balanced braces
        function extractJSON(text, startPattern) {
            const startIndex = text.search(startPattern);
            if (startIndex === -1) return null;

            const jsonStart = text.indexOf('{', startIndex);
            if (jsonStart === -1) return null;

            let depth = 0;
            let inString = false;
            let escapeNext = false;

            for (let i = jsonStart; i < text.length; i++) {
                const char = text[i];

                if (escapeNext) {
                    escapeNext = false;
                    continue;
                }

                if (char === '\\') {
                    escapeNext = true;
                    continue;
                }

                if (char === '"') {
                    inString = !inString;
                    continue;
                }

                if (!inString) {
                    if (char === '{') depth++;
                    else if (char === '}') {
                        depth--;
                        if (depth === 0) {
                            return text.substring(jsonStart, i + 1);
                        }
                    }
                }
            }

            return null;
        }

        // Try different patterns
        const patterns = [
            /var ytInitialData\s*=/,
            /window\["ytInitialData"\]\s*=/,
            /ytInitialData"\s*:/
        ];

        for (const pattern of patterns) {
            const jsonStr = extractJSON(html, pattern);
            if (jsonStr) {
                try {
                    data = JSON.parse(jsonStr);
                    console.log('FilterTube Background: Successfully extracted ytInitialData using pattern:', pattern);
                    break;
                } catch (e) {
                    console.debug('FilterTube Background: Skipping unparsable ytInitialData chunk for pattern:', pattern, e.message);
                }
            }
        }

        if (!data) {
            if (!resolvedChannelId && cleanId.toUpperCase().startsWith('UC') && cleanId.length === 24) {
                resolvedChannelId = cleanId;
            }

            if (!resolvedChannelId) {
                const match = html.match(/\/channel\/(UC[\w-]{22})/);
                if (match && match[1]) {
                    resolvedChannelId = match[1];
                }
            }

            if (!resolvedChannelId) {
                console.error('FilterTube Background: Could not extract ytInitialData from page');
                return { success: false, error: 'Could not extract channel data' };
            }

            channelName = ogTitle || channelName;
            channelLogo = ogImage || channelLogo;
            learnHandleFromHtmlFallback();
            if (!channelHandle && !customUrl) {
                await fetchPublicChannelHtmlForAlternateIdentity();
            }
            channelHandle = normalizeHandleOutput(channelHandle) || null;

            return {
                success: true,
                name: channelName || resolvedChannelId, // Fallback to ID if name fails
                id: resolvedChannelId,
                handle: channelHandle,
                logo: channelLogo,
                customUrl: customUrl, // c/Name or user/Name if that was the input
                topicChannel
            };
        }

        // --- BLOCK 1: Metadata Renderer (Standard & Most Reliable) ---
        const metadata = data?.metadata?.channelMetadataRenderer;
        if (metadata) {
            console.log('FilterTube Background: Found metadata:', metadata);

            // Name
            if (metadata.title) {
                channelName = metadata.title;
                console.log('FilterTube Background: Got name from metadata:', channelName);
            }

            // Handle from vanityChannelUrl
            if (metadata.vanityChannelUrl) {
                const match = metadata.vanityChannelUrl.match(/@([^/]+)/);
                if (match) {
                    channelHandle = normalizeHandleOutput('@' + match[1]) || channelHandle;
                }
                assignCustomUrl(metadata.vanityChannelUrl);
            }

            if (!customUrl && metadata.channelUrl) assignCustomUrl(metadata.channelUrl);
            if (!customUrl && Array.isArray(metadata.ownerUrls)) {
                metadata.ownerUrls.forEach(assignCustomUrl);
            }

            if (!resolvedChannelId && metadata.externalId && typeof metadata.externalId === 'string' && metadata.externalId.toUpperCase().startsWith('UC')) {
                resolvedChannelId = metadata.externalId;
                console.log('FilterTube Background: Got resolvedChannelId from metadata.externalId:', resolvedChannelId);
            }

            if (!resolvedChannelId && metadata.channelUrl && typeof metadata.channelUrl === 'string') {
                const match = metadata.channelUrl.match(/channel\/(UC[\w-]{22})/);
                if (match) {
                    resolvedChannelId = match[1];
                    console.log('FilterTube Background: Got resolvedChannelId from metadata.channelUrl:', resolvedChannelId);
                }
            }

            if (!resolvedChannelId && metadata.rssUrl && typeof metadata.rssUrl === 'string') {
                const match = metadata.rssUrl.match(/channel_id=(UC[\w-]{22})/);
                if (match) {
                    resolvedChannelId = match[1];
                    console.log('FilterTube Background: Got resolvedChannelId from metadata.rssUrl:', resolvedChannelId);
                }
            }

            // Resolved Channel ID (from the canonical link)
            if (metadata.canonicalUrl) {
                const match = metadata.canonicalUrl.match(/channel\/(UC[\w-]{22})/);
                if (match) {
                    resolvedChannelId = match[1];
                    console.log('FilterTube Background: Got resolvedChannelId from metadata:', resolvedChannelId);
                }
            }

            // Logo (Avatar)
            if (metadata.avatar?.thumbnails?.length > 0) {
                channelLogo = metadata.avatar.thumbnails[metadata.avatar.thumbnails.length - 1].url;
                console.log('FilterTube Background: Got logo from metadata:', channelLogo);
            }
        } else {
            console.log('FilterTube Background: No metadata block found');
        }

        // --- BLOCK 2: Page Header ViewModel (New YouTube Structure) ---
        if (!channelName || !channelLogo || !resolvedChannelId) {
            const pageHeader = data?.header?.pageHeaderRenderer?.content?.pageHeaderViewModel;

            if (pageHeader) {
                console.log('FilterTube Background: Found pageHeaderViewModel:', pageHeader);

                // Name from ViewModel
                if (!channelName && pageHeader.title?.dynamicTextViewModel?.text?.content) {
                    channelName = pageHeader.title.dynamicTextViewModel.text.content;
                }

                // Handle from metadata rows
                if (!channelHandle) {
                    const metadataRows = pageHeader.metadata?.contentMetadataViewModel?.metadataRows;
                    if (metadataRows && metadataRows.length > 0) {
                        const handlePart = metadataRows[0]?.metadataParts?.[0]?.text?.content;
                        if (handlePart && handlePart.startsWith('@')) {
                            channelHandle = normalizeHandleOutput(handlePart) || channelHandle;
                        } else {
                            const canonicalUrl = metadataRows[0]?.metadataParts?.[0]?.navigationEndpoint?.urlEndpoint?.url;
                            if (canonicalUrl && canonicalUrl.startsWith('/@')) {
                                channelHandle = normalizeHandleOutput(canonicalUrl) || channelHandle;
                            }
                            assignCustomUrl(canonicalUrl);
                        }
                    }
                }

                // Resolved Channel ID from ViewModel
                if (!resolvedChannelId) {
                    const canonicalUrl = pageHeader.actions?.channelHeaderMenuViewModel?.primaryNavigationButtons?.[0]?.buttonViewModel?.command?.urlEndpoint?.url;
                    if (canonicalUrl) {
                        const match = canonicalUrl.match(/channel\/(UC[\w-]{22})/);
                        if (match) {
                            resolvedChannelId = match[1];
                        }
                        assignCustomUrl(canonicalUrl);
                    }
                }

                // Logo from decoratedAvatarViewModel
                if (!channelLogo) {
                    const sources = pageHeader.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources;
                    if (sources && sources.length > 0) {
                        channelLogo = sources[sources.length - 1].url;
                    }
                }
            }
        }

        // --- BLOCK 3: Legacy Headers (c4TabbedHeaderRenderer / pageHeaderRenderer) ---
        if (!channelName || !channelLogo || !resolvedChannelId) {
            const header = data?.header?.c4TabbedHeaderRenderer || data?.header?.pageHeaderRenderer;
            if (header) {
                console.log('FilterTube Background: Trying legacy header:', header);

                // Name
                if (!channelName) {
                    channelName = header.title || header.channelTitle?.simpleText || header.pageTitle;
                }

                // Handle
                if (!channelHandle) {
                    if (header.channelHandleText?.runs?.[0]?.text) {
                        channelHandle = normalizeHandleOutput(header.channelHandleText.runs[0].text) || channelHandle;
                    } else if (header.handle?.simpleText) {
                        channelHandle = normalizeHandleOutput(header.handle.simpleText) || channelHandle;
                    }
                }

                // Resolved Channel ID
                if (!resolvedChannelId && header.channelId) { // c4TabbedHeaderRenderer has channelId directly
                    resolvedChannelId = header.channelId;
                } else if (!resolvedChannelId && header.url) { // pageHeaderRenderer might have it in URL
                    const match = header.url.match(/channel\/(UC[\w-]{22})/);
                    if (match) {
                        resolvedChannelId = match[1];
                    }
                    assignCustomUrl(header.url);
                }

                // Logo
                if (!channelLogo && header.avatar?.thumbnails?.length > 0) {
                    channelLogo = header.avatar.thumbnails[header.avatar.thumbnails.length - 1].url;
                }
            }
        }

        // --- BLOCK 4: Microformat (Backup) ---
        if (!channelName || !channelHandle || !resolvedChannelId) {
            const microformat = data?.microformat?.microformatDataRenderer;
            if (microformat) {
                console.log('FilterTube Background: Trying microformat:', microformat);

                if (!channelName) {
                    channelName = microformat.title;
                }

                if (!channelHandle && microformat.vanityChannelUrl) {
                    const match = microformat.vanityChannelUrl.match(/@([^/]+)/);
                    if (match) channelHandle = normalizeHandleOutput('@' + match[1]) || channelHandle;
                    assignCustomUrl(microformat.vanityChannelUrl);
                }

                if (!resolvedChannelId && microformat.url) {
                    const match = microformat.url.match(/channel\/(UC[\w-]{22})/);
                    if (match) {
                        resolvedChannelId = match[1];
                    }
                    assignCustomUrl(microformat.url);
                }

                if (!channelLogo && microformat.thumbnail?.thumbnails?.length > 0) {
                    channelLogo = microformat.thumbnail.thumbnails[microformat.thumbnail.thumbnails.length - 1].url;
                }
            }
        }

        // --- Try to find UC ID directly in HTML if not found yet (especially for handles) ---
        if (!resolvedChannelId) {
            const match = html.match(/\/channel\/(UC[\w-]{22})/);
            if (match && match[1]) {
                resolvedChannelId = match[1];
                console.log('FilterTube Background: Got resolvedChannelId from direct HTML match:', resolvedChannelId);
            }
        }

        if (!channelName && ogTitle) {
            channelName = ogTitle;
        }

        if (!channelLogo && ogImage) {
            channelLogo = ogImage;
        }
        learnHandleFromHtmlFallback();
        if (!channelHandle && !customUrl) {
            await fetchPublicChannelHtmlForAlternateIdentity();
        }

        if (!customUrl) {
            const canonicalMatch = html.match(/"canonicalBaseUrl":"(\/(?:c|user)\/[^"]+)"/);
            if (canonicalMatch && canonicalMatch[1]) {
                const extracted = extractCustomUrlFromPath(canonicalMatch[1]);
                if (extracted) {
                    customUrl = extracted;
                    console.log('FilterTube Background: Learned customUrl from HTML canonicalBaseUrl:', customUrl);
                }
            }
        }

        // Fallback to original cleanId if it looks like a UC ID and resolvedChannelId is still missing
        // This is now less critical as direct UC ID is handled at the start
        if (!resolvedChannelId && cleanId.toUpperCase().startsWith('UC') && cleanId.length === 24) {
            resolvedChannelId = cleanId;
            console.log('FilterTube Background: Falling back to cleanId as resolvedChannelId:', resolvedChannelId);
        }


        console.log('FilterTube Background: Extracted -', { name: channelName, handle: channelHandle, logo: channelLogo, resolvedChannelId: resolvedChannelId });

        if (!resolvedChannelId) {
            console.error('FilterTube Background: Could not resolve actual Channel ID from page data.');
            return { success: false, error: 'Could not resolve actual Channel ID.' };
        }

        channelHandle = normalizeHandleOutput(channelHandle) || null;

        return {
            success: true,
            name: channelName || resolvedChannelId, // Fallback to ID if name fails
            id: resolvedChannelId,
            handle: channelHandle,
            logo: channelLogo,
            customUrl: customUrl, // c/Name or user/Name if that was the input
            topicChannel
        };
    } catch (error) {
        console.error('FilterTube Background: Failed to fetch channel info:', error);
        return { success: false, error: error.message || 'Unknown error during channel info fetch.' };
    }
}


// ==========================================
// MESSAGE HANDLERS - Support 3-Dot Menu Feature
// ==========================================

browserAPI.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message?.type) return false;
    try {
        if (globalThis?.__filtertubeDebug) {
            console.log('FilterTube Background: Received message:', message.type);
        }
    } catch (e) {
    }

    if (message.type === 'addFilteredChannel') {
        const targetProfile = message.profile || 'main';
        const targetListType = message.listType === 'whitelist' ? 'whitelist' : 'blocklist';
        const enrichmentMetadata = {
            displayHandle: message.displayHandle,
            canonicalHandle: message.canonicalHandle,
            channelName: message.channelName,
            channelLogo: message.channelLogo,
            videoTitleHint: message.videoTitleHint,
            expectedChannelName: message.expectedChannelName,
            lowConfidenceExpectedName: message.lowConfidenceExpectedName === true,
            customUrl: message.customUrl,
            source: message.source || null
        };
        if (Array.isArray(message.alternateIds) && message.alternateIds.length > 0) {
            enrichmentMetadata.alternateIds = message.alternateIds;
        }
        if (message.enrichmentFromImport === true) {
            enrichmentMetadata.enrichmentFromImport = true;
        }
        const targetProfileId = typeof message.targetProfileId === 'string'
            ? message.targetProfileId.trim()
            : '';
        if (targetProfileId) {
            enrichmentMetadata.targetProfileId = targetProfileId;
        }
        const actorProfileId = typeof message.actorProfileId === 'string'
            ? message.actorProfileId.trim()
            : '';
        if (actorProfileId) {
            enrichmentMetadata.actorProfileId = actorProfileId;
        }

        handleAddFilteredChannel(
            message.input,
            message.filterAll,
            message.collaborationWith,
            message.collaborationGroupId,
            enrichmentMetadata,
            targetProfile,
            message.videoId || '',
            targetListType
        ).then(result => {
            try {
                if (result && result.success && message.enrichmentFromImport !== true) {
                    const backupTrigger = targetListType === 'whitelist'
                        ? (targetProfile === 'kids' ? 'kids_whitelist_channel_added' : 'whitelist_channel_added')
                        : (targetProfile === 'kids' ? 'kids_channel_added' : 'channel_added');
                    scheduleAutoBackupInBackground(backupTrigger);
                }
            } catch (e) {
            }
            // "Comments from X hidden · Undo" on the site: a block from a comment can be taken back.
            if (result && result.success && isYouTubeContentSender(sender)) {
                rememberCommentAuthorBlock(result, targetProfile);
            }
            sendResponse(result);
        });
        return true;
    }

    if (message.type === 'undoCommentAuthorBlock') {
        undoCommentAuthorBlock(message, sender).then(sendResponse).catch(e => sendResponse({ success: false, error: e?.message || 'undo_failed' }));
        return true;
    }

    if (message.type === 'toggleChannelFilterAll') {
        handleToggleChannelFilterAll(message.channelId, message.value).then(result => {
            try {
                if (result && result.success) {
                    scheduleAutoBackupInBackground('filter_all_toggled');
                }
            } catch (e) {
            }
            sendResponse(result);
        });
        return true;
    }

    return false;
});

// "Comments from X hidden · Undo" (Android NativeCommentsHiddenNote): a channel blocked from a
// comment on the site can be taken back from the note that takes the comment's place, for as long as
// the note can still be on screen (10 minutes) and only for blocks this worker made.
const COMMENT_AUTHOR_UNDO_TTL_MS = 10 * 60 * 1000;
const recentCommentAuthorBlocks = new Map();

function commentAuthorBlockKey(value) {
    return normalizeString(value).toLowerCase();
}

function rememberCommentAuthorBlock(result, profile) {
    const data = safeObject(result.channelData);
    const key = commentAuthorBlockKey(data.id || data.handle);
    if (!key) return;
    const now = Date.now();
    for (const [existing, entry] of recentCommentAuthorBlocks) {
        if (now - entry.at > COMMENT_AUTHOR_UNDO_TTL_MS) recentCommentAuthorBlocks.delete(existing);
    }
    recentCommentAuthorBlocks.set(key, { at: now, profile: profile === 'kids' ? 'kids' : 'main', id: normalizeString(data.id), handle: normalizeString(data.handle) });
}

async function undoCommentAuthorBlock(message, sender) {
    if (!isYouTubeContentSender(sender)) return { success: false, error: 'untrusted_sender' };
    const key = commentAuthorBlockKey(message.channelKey);
    const entry = recentCommentAuthorBlocks.get(key);
    if (!entry || Date.now() - entry.at > COMMENT_AUTHOR_UNDO_TTL_MS) return { success: false, error: 'undo_expired' };
    if (await getActiveSelfControlSession()) return { success: false, error: 'self_control_settings_locked' };
    recentCommentAuthorBlocks.delete(key);
    const stored = await storageGet([FT_PROFILES_V4_KEY, 'filterChannels']);
    const profilesV4 = stored?.[FT_PROFILES_V4_KEY];
    if (!isValidProfilesV4(profilesV4)) return { success: false, error: 'profiles_unavailable' };
    const activeId = normalizeString(profilesV4.activeProfileId) || DEFAULT_PROFILE_ID;
    const profiles = safeObject(profilesV4.profiles);
    const profile = safeObject(profiles[activeId]);
    const matches = row => {
        const value = typeof row === 'string' ? { id: row } : safeObject(row);
        return (entry.id && commentAuthorBlockKey(value.id) === commentAuthorBlockKey(entry.id))
            || (entry.handle && [value.handle, value.handleDisplay, value.canonicalHandle].some(handle => commentAuthorBlockKey(handle) === commentAuthorBlockKey(entry.handle)));
    };
    const update = {};
    if (entry.profile === 'kids') {
        const kids = safeObject(profile.kids);
        profiles[activeId] = { ...profile, kids: { ...kids, blockedChannels: safeArray(kids.blockedChannels).filter(row => !matches(row)) } };
    } else {
        const main = safeObject(profile.main);
        const channels = safeArray(main.channels).filter(row => !matches(row));
        const keywords = syncStoredMainKeywordsWithChannels(Array.isArray(main.keywords) ? main.keywords : safeArray(main.blockedKeywords), channels);
        profiles[activeId] = { ...profile, main: { ...main, channels, keywords, blockedKeywords: keywords } };
        if (activeId === DEFAULT_PROFILE_ID && Array.isArray(stored?.filterChannels)) {
            update.filterChannels = stored.filterChannels.filter(row => !matches(row));
        }
    }
    update[FT_PROFILES_V4_KEY] = { ...profilesV4, schemaVersion: 4, profiles };
    await browserAPI.storage.local.set(update);
    compiledSettingsCache.main = null;
    compiledSettingsCache.kids = null;
    return { success: true };
}

/**
 * Handle adding a filtered channel (from 3-dot menu or enrichment queue)
 * @param {string} input - Channel identifier (@handle or UC ID)
 * @param {boolean} filterAll - Whether to enable Filter All for this channel
 * @param {Array<string>} collaborationWith - Optional list of handles/names this channel is collaborating with
 * @param {string} collaborationGroupId - Optional UUID linking channels blocked together
 * @param {Object} metadata - Optional metadata about the channel (display handle, canonical handle, etc.)
 * @param {string} profile - 'main' or 'kids'
 * @param {string} videoId - Optional video ID to help with identity resolution
 * @returns {Promise<Object>} Result with success status
 */
async function handleAddFilteredChannel(input, filterAll = false, collaborationWith = null, collaborationGroupId = null, metadata = {}, profile = 'main', videoId = '', listType = 'blocklist') {
    try {
        const isHandleLike = (value) => {
            if (!value || typeof value !== 'string') return false;
            return value.trim().startsWith('@');
        };

        const normalizeChannelInput = (rawInput) => {
            if (!rawInput) return '';
            let cleaned = String(rawInput).trim();

            // decode percent-encoded unicode handles/custom URLs
            try {
                cleaned = decodeURIComponent(cleaned);
            } catch (e) {
                // ignore
            }

            const extractSlug = (path, marker) => {
                const rx = new RegExp(`/${marker}/([^/?#]+)`, 'i');
                const m = path.match(rx);
                if (m && m[1]) {
                    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
                }
                const parts = path.split('/').filter(Boolean);
                const idx = parts.findIndex(p => p.toLowerCase() === marker.toLowerCase());
                if (idx !== -1 && parts[idx + 1]) {
                    try { return decodeURIComponent(parts[idx + 1]); } catch (e) { return parts[idx + 1]; }
                }
                return '';
            };

            // URL form
            try {
                const url = new URL(cleaned);
                const path = url.pathname;

                if (path.match(/^\/channel\/(UC[\w-]{22})/)) {
                    return path.match(/^\/channel\/(UC[\w-]{22})/)[1];
                }

                if (path.startsWith('/@')) {
                    const handlePart = path.substring(2).split('/')[0];
                    let decodedHandle = handlePart;
                    try {
                        decodedHandle = decodeURIComponent(handlePart);
                    } catch (e) {
                        // ignore
                    }
                    return '@' + decodedHandle;
                }

                if (path.startsWith('/c/')) {
                    const slug = extractSlug(path, 'c');
                    let decodedSlug = slug;
                    try {
                        decodedSlug = decodeURIComponent(slug);
                    } catch (e) {
                        // ignore
                    }
                    return decodedSlug ? `c/${decodedSlug}` : '';
                }

                if (path.startsWith('/user/')) {
                    const slug = extractSlug(path, 'user');
                    let decodedSlug = slug;
                    try {
                        decodedSlug = decodeURIComponent(slug);
                    } catch (e) {
                        // ignore
                    }
                    return decodedSlug ? `user/${decodedSlug}` : '';
                }

                return path.substring(1);
            } catch (e) {
                // Not a URL, treat as string
            }

            if (cleaned.includes('youtube.com/') || cleaned.includes('youtu.be/')) {
                const cleanedPath = cleaned.split(/[?#]/)[0];
                const cSlug = extractSlug(cleanedPath, 'c');
                if (cSlug) return `c/${cSlug}`;
                const userSlug = extractSlug(cleanedPath, 'user');
                if (userSlug) return `user/${userSlug}`;

                const ucMatch = cleanedPath.match(/\/channel\/(UC[\w-]{22})/i);
                if (ucMatch && ucMatch[1]) return ucMatch[1];

                const handleMatch = cleanedPath.match(/\/@([^/?#]+)/);
                if (handleMatch && handleMatch[1]) return '@' + handleMatch[1];
            }

            if (cleaned.startsWith('channel/')) return cleaned.replace('channel/', '');
            if (cleaned.startsWith('c/')) return cleaned;
            if (cleaned.startsWith('user/')) return cleaned;
            if (cleaned.startsWith('/c/')) {
                const slug = cleaned.split('/')[2];
                return slug ? `c/${slug}` : '';
            }
            if (cleaned.startsWith('/user/')) {
                const slug = cleaned.split('/')[2];
                return slug ? `user/${slug}` : '';
            }

            return cleaned;
        };

        const rawValue = String(input || '').trim();
        if (!rawValue) {
            return { success: false, error: 'Empty input' };
        }

        // Support Kids/native flows that send `watch:<videoId>` as a placeholder identifier
        // when channel identity isn't available on the client.
        let videoIdFromInput = '';
        let videoIdResolverMode = '';
        if (rawValue.startsWith('watch:')) {
            const candidate = rawValue.slice('watch:'.length).trim();
            if (/^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
                videoIdFromInput = candidate;
                videoIdResolverMode = 'watch';
            }
        } else if (rawValue.startsWith('shorts:')) {
            const candidate = rawValue.slice('shorts:'.length).trim();
            if (/^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
                videoIdFromInput = candidate;
                videoIdResolverMode = 'shorts';
            }
        } else if (/^[a-zA-Z0-9_-]{11}$/.test(rawValue)) {
            // Allow callers to pass a bare videoId as input.
            videoIdFromInput = rawValue;
            videoIdResolverMode = 'watch';
        }

        const normalizedValue = normalizeChannelInput(rawValue);
        if (!normalizedValue) {
            return { success: false, error: 'Invalid channel identifier' };
        }

        // Validate format (but allow resolution by videoId when provided)
        const isHandle = normalizedValue.startsWith('@');
        const lowerNormalized = normalizedValue.toLowerCase();
        const isUcId = lowerNormalized.startsWith('uc') || lowerNormalized.startsWith('channel/uc');
        const isCustomUrl = lowerNormalized.startsWith('c/');
        const isUserUrl = lowerNormalized.startsWith('user/');

        const effectiveVideoId = (typeof videoId === 'string' && videoId.trim())
            ? videoId.trim()
            : videoIdFromInput;

        if (!isHandle && !isUcId && !isCustomUrl && !isUserUrl) {
            if (!effectiveVideoId) {
                return { success: false, error: 'Invalid channel identifier' };
            }
        }

        const storage = await storageGet([
            FT_PROFILES_V4_KEY,
            'filterChannels',
            'uiKeywords',
            'filterKeywords',
            'ftProfilesV3'
        ]);

        let profilesV4 = storage?.[FT_PROFILES_V4_KEY];
        let profilesV3 = storage.ftProfilesV3 || {};
        let activeProfileId = DEFAULT_PROFILE_ID;
        let activeProfile = {};
        let activeMain = {};
        let activeKids = {};

        if (!isValidProfilesV4(profilesV4)) {
            try {
                profilesV4 = buildProfilesV4FromLegacyState(storage, {});
            } catch (e) {
                profilesV4 = null;
            }
        }

        if (!profilesV4 || !isValidProfilesV4(profilesV4)) {
            return { success: false, error: 'profiles_unavailable', errorCode: 'profiles_unavailable' };
        }

        activeProfileId = typeof profilesV4.activeProfileId === 'string' ? profilesV4.activeProfileId : DEFAULT_PROFILE_ID;
        const sessionProfileId = activeProfileId;
        if (!isProfileSessionAuthorized(profilesV4, sessionProfileId)) {
            return { success: false, error: 'Profile is locked', errorCode: 'profile_locked' };
        }

        const requestedTargetProfileId = normalizeString(metadata?.targetProfileId);
        const requestedActorProfileId = normalizeString(metadata?.actorProfileId)
            || requestedTargetProfileId
            || sessionProfileId;
        if (requestedActorProfileId !== sessionProfileId) {
            return {
                success: false,
                error: 'The active profile changed before channel enrichment completed',
                errorCode: 'target_profile_changed'
            };
        }
        if (
            requestedTargetProfileId
            && !canActiveProfileManageEnrichmentTarget(profilesV4, requestedTargetProfileId)
        ) {
            return {
                success: false,
                error: 'The target profile is not managed by the active profile',
                errorCode: 'target_profile_not_managed'
            };
        }

        activeProfileId = requestedTargetProfileId || sessionProfileId;

        activeProfile = safeObject(safeObject(profilesV4.profiles)[activeProfileId]);
        activeMain = safeObject(activeProfile.main);
        activeKids = safeObject(activeProfile.kids);

        // Prefer canonical UC IDs via channelMap when available, especially for @handles
        let lookupValue = normalizedValue;
        let mappedId = null;

        if (isHandle) {
            try {
                const mapStorage = await storageGet(['channelMap']);
                const channelMap = mapStorage.channelMap || {};
                const lowerHandle = normalizedValue.toLowerCase();
                const candidateId = channelMap[lowerHandle];

                if (candidateId && candidateId.toUpperCase().startsWith('UC')) {
                    mappedId = candidateId;
                    lookupValue = candidateId;
                    console.log('FilterTube Background: Using mapped UC ID for handle', normalizedValue, '->', mappedId);
                }
            } catch (e) {
                console.warn('FilterTube Background: Failed to read channelMap for handle resolution:', e);
            }
        }

        // If we have a videoId and NO UC ID yet, try to resolve from the video page (Shorts, Watch, Kids)
        if (effectiveVideoId && (!lookupValue || !lookupValue.toUpperCase().startsWith('UC'))) {
            try {
                const isKids = profile === 'kids';
                const resolution = isKids
                    ? (await performKidsWatchIdentityFetch(effectiveVideoId) || await performWatchIdentityFetch(effectiveVideoId))
                    : (
                        videoIdResolverMode === 'shorts'
                            ? (await performShortsIdentityFetch(effectiveVideoId, '') || await performWatchIdentityFetch(effectiveVideoId))
                            : (await performWatchIdentityFetch(effectiveVideoId) || await performShortsIdentityFetch(effectiveVideoId, ''))
                    );

                if (resolution?.id && resolution.id.toUpperCase().startsWith('UC')) {
                    mappedId = resolution.id;
                    lookupValue = resolution.id;
                    if (!metadata.channelName && resolution.name) metadata.channelName = resolution.name;
                    if (!metadata.displayHandle && resolution.handle) metadata.displayHandle = resolution.handle;
                    console.log('FilterTube Background: Resolved UC ID from videoId:', effectiveVideoId, '->', mappedId);

                    try {
                        enqueueVideoChannelMapUpdate(effectiveVideoId, mappedId);
                    } catch (e) {
                    }

                    // If we have both handle and ID now, persist to channelMap
                    const resolvedHandle = (resolution.handle || (isHandle ? normalizedValue : '')).toLowerCase();
                    if (resolvedHandle && resolvedHandle.startsWith('@')) {
                        try {
                            enqueueChannelMapUpdate(resolvedHandle, mappedId);
                            enqueueChannelMapUpdate(String(mappedId).toLowerCase(), resolution.handle || resolvedHandle);
                        } catch (e) { }
                    }
                }
            } catch (e) {
                console.warn('FilterTube Background: Resolution from videoId failed:', e);
            }
        }

        // Fetch channel info (by UC ID when possible, otherwise by original input)
        console.log('FilterTube Background: Fetching channel info for:', lookupValue);
        let channelInfo = null;
        let metadataLookupError = '';
        let metadataLookupErrorCode = '';
        const isUcIdLike = (value) => {
            if (!value || typeof value !== 'string') return false;
            return /^UC[a-zA-Z0-9_-]{22}$/.test(value.trim());
        };

        const normalizeComparableName = (value) => {
            if (!value || typeof value !== 'string') return '';
            return value.replace(/\s+/g, ' ').trim().toLowerCase();
        };

        const isProbablyNotChannelName = (value) => {
            if (!value || typeof value !== 'string') return true;
            const trimmed = value.trim();
            if (!trimmed) return true;
            if (isUcIdLike(trimmed)) return true;
            if (trimmed.startsWith('@')) return true;
            if (trimmed.toLowerCase() === 'channel') return true;
            if (trimmed.includes('•')) return true;
            if (/\bviews?\b/i.test(trimmed)) return true;
            if (/\bago\b/i.test(trimmed)) return true;
            if (/\bwatching\b/i.test(trimmed)) return true;
            return false;
        };

        const incomingSource = typeof metadata?.source === 'string' ? metadata.source.trim() : '';
        const normalizedVideoTitleHint = normalizeComparableName(metadata?.videoTitleHint || '');
        const normalizedExpectedChannelName = normalizeComparableName(metadata?.expectedChannelName || '');
        const hasLowConfidenceExpectedName = metadata?.lowConfidenceExpectedName === true;

        const sanitizePersistedChannelName = (value) => {
            if (!value || typeof value !== 'string') return '';
            const trimmed = value.trim();
            if (!trimmed) return '';
            if (normalizedVideoTitleHint && normalizeComparableName(trimmed) === normalizedVideoTitleHint) return '';
            if (hasLowConfidenceExpectedName && normalizedExpectedChannelName && normalizeComparableName(trimmed) === normalizedExpectedChannelName) return '';
            if (isProbablyNotChannelName(trimmed)) return '';
            return trimmed;
        };

        const pickPersistedChannelName = (...candidates) => {
            for (const candidate of candidates) {
                const sanitized = sanitizePersistedChannelName(candidate);
                if (sanitized) return sanitized;
            }
            return '';
        };

        const hasMetadataName = typeof metadata.channelName === 'string' && metadata.channelName.trim();
        const hasGoodMetadataName = Boolean(hasMetadataName && !isProbablyNotChannelName(metadata.channelName));
        const looksLikeTopicName = hasMetadataName && /\s-\sTopic$/i.test(metadata.channelName.trim());
        const hasMetadataHandle = typeof metadata.displayHandle === 'string' && metadata.displayHandle.trim();
        const hasMetadataLogo = typeof metadata.channelLogo === 'string' && metadata.channelLogo.trim();
        const hasMetadataCustomUrl = typeof metadata.customUrl === 'string' && metadata.customUrl.trim();
        const hasAlternateMetadataIdentity = Boolean(hasMetadataHandle || hasMetadataCustomUrl);

        // Important: do NOT skip fetch purely because we have a handle or logo.
        // Handles are enough to block, but not enough to persist a complete row:
        // they can otherwise save with a blank name/logo and make the UI fall back
        // to showing @handle until post-block enrichment repairs it.
        // Also do not skip the authoritative fetch for video-derived UC IDs when we still
        // lack a handle/custom URL; that is exactly how content titles leaked into channel rows.
        const shouldSkipFetch = lookupValue
            && String(lookupValue).toUpperCase().startsWith('UC')
            && hasGoodMetadataName
            && !looksLikeTopicName
            && (!effectiveVideoId || hasAlternateMetadataIdentity);
        if (shouldSkipFetch) {
            const metadataHandleForSkip = normalizeHandleForStorage(
                metadata.canonicalHandle ||
                metadata.displayHandle ||
                ''
            );
            channelInfo = {
                success: true,
                id: String(lookupValue),
                handle: metadataHandleForSkip || (isHandle ? normalizedValue : null),
                name: (metadata.channelName || metadata.displayHandle || (isHandle ? normalizedValue : '') || String(lookupValue)),
                logo: metadata.channelLogo || null,
                customUrl: metadata.customUrl || null,
                topicChannel: false
            };
        } else {
            channelInfo = await fetchChannelInfo(lookupValue);
            if (!channelInfo?.success) {
                metadataLookupError = typeof channelInfo?.error === 'string' ? channelInfo.error.trim() : '';
                metadataLookupErrorCode = typeof channelInfo?.errorCode === 'string'
                    ? channelInfo.errorCode.trim()
                    : '';
            }
        }

        // If channel page scraping failed (often due to google.com/sorry redirects + CORS),
        // fall back to watch identity resolution when a videoId is available.
        // This path is spec-aligned: it uses video payload surfaces and avoids brittle channel page HTML.
        if (!channelInfo.success && effectiveVideoId) {
            try {
                const isKids = profile === 'kids';
                const identity = isKids
                    ? (await performKidsWatchIdentityFetch(effectiveVideoId) || await performWatchIdentityFetch(effectiveVideoId))
                    : await performWatchIdentityFetch(effectiveVideoId);

                if (identity && (identity.id || identity.handle || identity.name)) {
                    channelInfo = {
                        success: true,
                        id: identity.id || mappedId || (lookupValue && String(lookupValue).toUpperCase().startsWith('UC') ? lookupValue : ''),
                        handle: identity.handle || (isHandle ? normalizedValue : null),
                        name: identity.name || metadata.channelName || metadata.displayHandle || (isHandle ? normalizedValue : null),
                        logo: (identity.logo || metadata.channelLogo || null),
                        customUrl: identity.customUrl || metadata.customUrl || null
                    };
                    if (!metadata.channelName && identity.name) metadata.channelName = identity.name;
                    if (!metadata.displayHandle && identity.handle) metadata.displayHandle = identity.handle;
                }
            } catch (e) {
            }
        }

        // YTM/watch fallback rows can initially persist a bare UC ID from the playlist rail.
        // If channel-page scraping "succeeds" without any alternate identity, still give the
        // watch payload a chance to recover the canonical handle/custom URL before we save it.
        const shouldRepairPlaylistFallbackIdentity = Boolean(
            channelInfo?.success
            && effectiveVideoId
            && (incomingSource === 'playlist_fallback_menu' || incomingSource === 'postBlockEnrichment')
            && lookupValue
            && String(lookupValue).toUpperCase().startsWith('UC')
            && !channelInfo?.handle
            && !channelInfo?.customUrl
        );
        if (shouldRepairPlaylistFallbackIdentity) {
            try {
                const isKids = profile === 'kids';
                const identity = isKids
                    ? (await performKidsWatchIdentityFetch(effectiveVideoId) || await performWatchIdentityFetch(effectiveVideoId))
                    : await performWatchIdentityFetch(effectiveVideoId);

                if (identity && (identity.handle || identity.customUrl || identity.name)) {
                    channelInfo = {
                        ...channelInfo,
                        success: true,
                        id: channelInfo.id || identity.id || lookupValue,
                        handle: identity.handle || channelInfo.handle || null,
                        name: identity.name || channelInfo.name || metadata.channelName || null,
                        logo: identity.logo || channelInfo.logo || metadata.channelLogo || null,
                        customUrl: identity.customUrl || channelInfo.customUrl || metadata.customUrl || null
                    };
                    if (!metadata.channelName && identity.name) metadata.channelName = identity.name;
                    if (!metadata.displayHandle && identity.handle) metadata.displayHandle = identity.handle;
                }
            } catch (e) {
            }
        }

        // If scraping failed for a handle but we know a UC ID from channelMap, synthesize a minimal entry
        if (!channelInfo.success && isHandle && mappedId) {
            console.warn('FilterTube Background: fetchChannelInfo failed, falling back to mapped UC ID for handle', normalizedValue);
            const fallbackNameFromMetadata = sanitizePersistedChannelName(
                metadata.channelName || metadata.expectedChannelName || ''
            );
            channelInfo = {
                success: true,
                id: mappedId,
                handle: normalizedValue,
                name: fallbackNameFromMetadata || '',
                logo: null
            };
        }

        if (!channelInfo.success) {
            const fetchError = metadataLookupError || channelInfo.error || null;
            const fetchErrorCode = metadataLookupErrorCode || channelInfo.errorCode || '';
            const fallbackId = (mappedId && String(mappedId).toUpperCase().startsWith('UC'))
                ? mappedId
                : (normalizedValue && String(normalizedValue).toUpperCase().startsWith('UC') ? normalizedValue
                    : (lookupValue && String(lookupValue).toUpperCase().startsWith('UC') ? lookupValue : ''));

            if (fallbackId) {
                const candidateHandle = (metadata.canonicalHandle || metadata.displayHandle || '').trim();
                const normalizedHandle = candidateHandle && candidateHandle.startsWith('@') ? candidateHandle.toLowerCase()
                    : (isHandle ? normalizedValue.toLowerCase() : '');

                const candidateName = sanitizePersistedChannelName(metadata.channelName || '');
                const expectedNameFromMetadata = sanitizePersistedChannelName(metadata.expectedChannelName || '');
                channelInfo = {
                    success: true,
                    id: fallbackId,
                    handle: normalizedHandle || null,
                    name: expectedNameFromMetadata || candidateName || normalizedHandle || fallbackId,
                    logo: metadata.channelLogo || null,
                    customUrl: metadata.customUrl || null,
                    error: fetchError || null,
                    errorCode: fetchErrorCode || ''
                };
                console.warn('FilterTube Background: fetchChannelInfo failed; persisting minimal channel entry with UC ID', {
                    input: rawValue,
                    lookupValue,
                    id: fallbackId,
                    error: fetchError
                });
            }
        }

        if (!channelInfo.success) {
            return {
                success: false,
                error: channelInfo.error || metadataLookupError || 'Failed to fetch channel info',
                ...(channelInfo.errorCode || metadataLookupErrorCode
                    ? { errorCode: channelInfo.errorCode || metadataLookupErrorCode }
                    : {})
            };
        }

        // A migration lookup can spend seconds on YouTube before returning.
        // Re-read the active profile immediately before mutating storage so a
        // profile switch during that fetch cannot overwrite another profile's
        // rules with the stale snapshot captured above.
        if (requestedTargetProfileId) {
            const latestProfileStorage = await storageGet([FT_PROFILES_V4_KEY]);
            const latestProfilesV4 = latestProfileStorage?.[FT_PROFILES_V4_KEY];
            const latestActiveProfileId = normalizeString(latestProfilesV4?.activeProfileId);
            if (latestActiveProfileId !== requestedActorProfileId) {
                return {
                    success: false,
                    error: 'The active profile changed before channel enrichment completed',
                    errorCode: 'target_profile_changed'
                };
            }
            if (!isProfileSessionAuthorized(latestProfilesV4, latestActiveProfileId)) {
                return { success: false, error: 'Profile is locked', errorCode: 'profile_locked' };
            }
            if (!canActiveProfileManageEnrichmentTarget(latestProfilesV4, requestedTargetProfileId)) {
                return {
                    success: false,
                    error: 'The target profile is not managed by the active profile',
                    errorCode: 'target_profile_not_managed'
                };
            }
            profilesV4 = latestProfilesV4;
            activeProfileId = requestedTargetProfileId;
            activeProfile = safeObject(safeObject(profilesV4.profiles)[activeProfileId]);
            activeMain = safeObject(activeProfile.main);
            activeKids = safeObject(activeProfile.kids);
        }

        // Never persist a channel without a resolved UC ID.
        if (!channelInfo.id || typeof channelInfo.id !== 'string' || !channelInfo.id.toUpperCase().startsWith('UC')) {
            console.warn('FilterTube Background: Refusing to persist channel without UC ID', {
                input: rawValue,
                lookupValue,
                mappedId,
                channelInfo
            });
            return { success: false, error: 'Failed to resolve channel UC ID' };
        }

        // Get existing channels from the correct profile
        const isKids = profile === 'kids';
        const targetListType = listType === 'whitelist' ? 'whitelist' : 'blocklist';

        let channels = [];
        if (isKids) {
            const kidsFromV4 = targetListType === 'whitelist'
                ? (Array.isArray(activeKids.whitelistChannels) ? activeKids.whitelistChannels : null)
                : (Array.isArray(activeKids.blockedChannels) ? activeKids.blockedChannels : null);
            const kidsProfile = safeObject(profilesV3.kids);
            const kidsFromV3 = targetListType === 'whitelist'
                ? (Array.isArray(kidsProfile.whitelistChannels) ? kidsProfile.whitelistChannels : safeArray(kidsProfile.whitelistedChannels))
                : (Array.isArray(kidsProfile.blockedChannels) ? kidsProfile.blockedChannels : []);
            channels = kidsFromV4 || kidsFromV3;
        } else {
            const mainFromV4 = targetListType === 'whitelist'
                ? (Array.isArray(activeMain.whitelistChannels) ? activeMain.whitelistChannels : null)
                : (Array.isArray(activeMain.channels) ? activeMain.channels : null);
            const mainProfile = safeObject(profilesV3.main);
            const mainFromV3 = targetListType === 'whitelist'
                ? (Array.isArray(mainProfile.whitelistChannels) ? mainProfile.whitelistChannels : safeArray(mainProfile.whitelistedChannels))
                : null;
            channels = mainFromV4
                || (targetListType === 'whitelist'
                    ? mainFromV3
                    : (Array.isArray(storage.filterChannels) ? storage.filterChannels : []));
        }

        // Build allCollaborators array from collaborationWith for popup grouping
        const allCollaborators = collaborationWith && collaborationWith.length > 0
            ? [{ handle: channelInfo.handle, name: channelInfo.name }, ...collaborationWith.map(h => ({ handle: h }))]
            : [];

        const canonicalCandidate = (metadata.canonicalHandle || channelInfo.canonicalHandle || channelInfo.handle || (isHandle ? rawValue : '') || '').trim();
        const canonicalHandle = isHandleLike(canonicalCandidate) ? canonicalCandidate : '';
        const normalizedHandle = canonicalHandle
            ? canonicalHandle.toLowerCase()
            : (isHandleLike(channelInfo.handle) ? String(channelInfo.handle).trim().toLowerCase() : '');
        const displayCandidate = String(metadata.displayHandle || channelInfo.handleDisplay || '').trim();
        const handleDisplay = isHandleLike(displayCandidate)
            ? displayCandidate
            : (canonicalHandle || '');

        // The custom fallback 3-dot menu can seed metadata.channelName from the row title,
        // so fetched channel info is more authoritative for that recovery path.
        const preferFetchedNameFirst = incomingSource === 'playlist_fallback_menu' || incomingSource === 'postBlockEnrichment';
        const finalChannelName = preferFetchedNameFirst
            ? pickPersistedChannelName(channelInfo.name, metadata.expectedChannelName, metadata.channelName, normalizedValue)
            : pickPersistedChannelName(metadata.channelName, metadata.expectedChannelName, channelInfo.name, normalizedValue);

        if (normalizedHandle) {
            channelInfo.handle = normalizedHandle;
        }
        channelInfo.canonicalHandle = canonicalHandle || null;
        channelInfo.handleDisplay = handleDisplay || null;
        channelInfo.name = finalChannelName;
        channelInfo.topicChannel = channelInfo.topicChannel === true || metadata.topicChannel === true;

        // Check if channel already exists; if so, upgrade instead of rejecting.
        // IMPORTANT: Never match on empty/null handles. That caused unrelated channels
        // (both with null handle) to collide and overwrite each other.
        const normalizeHandleForMatch = (value) => {
            if (!value || typeof value !== 'string') return '';
            const trimmed = value.trim();
            if (!trimmed || !trimmed.startsWith('@')) return '';
            return trimmed.toLowerCase();
        };
        const normalizeAlternateChannelIds = (values, primaryId = '') => Array.from(new Set(
            (Array.isArray(values) ? values : [])
                .map(value => typeof value === 'string' && /^UC[\w-]{22}$/i.test(value.trim()) ? value.trim() : '')
                .filter(Boolean)
                .filter(value => value.toLowerCase() !== String(primaryId || '').toLowerCase())
        ));
        const incomingIdForMatch = (typeof channelInfo.id === 'string' ? channelInfo.id.trim() : '');
        const incomingAlternateIds = normalizeAlternateChannelIds(metadata.alternateIds, incomingIdForMatch);
        channelInfo.alternateIds = incomingAlternateIds;
        const incomingIdsForMatch = new Set(
            [incomingIdForMatch, ...incomingAlternateIds].filter(Boolean).map(value => value.toLowerCase())
        );
        const incomingHandleForMatch = normalizeHandleForMatch(
            channelInfo.handle || channelInfo.canonicalHandle || channelInfo.handleDisplay || ''
        );
        const normalizeCustomUrlForMatch = (value) => {
            const normalized = normalizeChannelInput(value);
            return /^(?:c|user)\/[^\s/?#]+$/i.test(normalized)
                ? normalized.toLowerCase()
                : '';
        };
        const incomingCustomUrlForMatch = normalizeCustomUrlForMatch(
            metadata.customUrl
            || channelInfo.customUrl
            || ((isCustomUrl || isUserUrl) ? normalizedValue : '')
        );
        const isImportedChannelSource = (value) => {
            const source = typeof value === 'string' ? value.trim().toLowerCase() : '';
            return source === 'import'
                || source === 'managed_channel_list'
                || source === 'blocktube'
                || source === 'blocktube-channel-name';
        };
        const isImportedPlaceholderName = (channel, value) => {
            const name = String(value || '').trim().toLowerCase();
            if (!name) return true;
            const candidates = [
                channel?.id,
                channel?.handle,
                channel?.handleDisplay,
                channel?.canonicalHandle,
                channel?.customUrl,
                channel?.originalInput
            ].map(item => String(item || '').trim().toLowerCase()).filter(Boolean);
            return candidates.includes(name)
                || name.startsWith('@')
                || name.startsWith('c/')
                || name.startsWith('user/')
                || name.includes('youtube.com/')
                || name.includes('youtu.be/');
        };
        const existingIndex = channels.findIndex((ch) => {
            if (!ch) return false;

            const existingIdForMatch = (typeof ch.id === 'string' ? ch.id.trim() : '');
            const existingIdsForMatch = [
                existingIdForMatch,
                ...normalizeAlternateChannelIds(ch.alternateIds, existingIdForMatch)
            ].filter(Boolean).map(value => value.toLowerCase());
            if (existingIdsForMatch.some(id => incomingIdsForMatch.has(id))) {
                return true;
            }

            const existingHandleForMatch = normalizeHandleForMatch(
                ch.handle || ch.canonicalHandle || ch.handleDisplay || ''
            );
            if (incomingHandleForMatch && existingHandleForMatch && existingHandleForMatch === incomingHandleForMatch) {
                // Defensive: if both sides also have UC IDs and they differ, do not merge.
                if (incomingIdForMatch && existingIdForMatch && incomingIdForMatch !== existingIdForMatch) {
                    return false;
                }
                return true;
            }

            const existingCustomUrlForMatch = normalizeCustomUrlForMatch(
                ch.customUrl || ch.originalInput || ''
            );
            if (incomingCustomUrlForMatch && existingCustomUrlForMatch === incomingCustomUrlForMatch) {
                return true;
            }

            return false;
        });

        const normalizeChannelForWriteComparison = (channel) => {
            const sortedStrings = (value) => Array.isArray(value)
                ? value.map(item => String(item || '').trim()).filter(Boolean).sort()
                : [];
            const sortedCollaborators = (value) => Array.isArray(value)
                ? value.map(item => ({
                    id: typeof item?.id === 'string' ? item.id.trim() : null,
                    alternateIds: normalizeAlternateChannelIds(item?.alternateIds, item?.id).sort(),
                    handle: typeof item?.handle === 'string' ? item.handle.trim() : null,
                    name: typeof item?.name === 'string' ? item.name.trim() : null,
                    customUrl: typeof item?.customUrl === 'string' ? item.customUrl.trim() : null
                })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
                : [];
            return {
                id: typeof channel?.id === 'string' ? channel.id.trim() : null,
                handle: typeof channel?.handle === 'string' ? channel.handle.trim() : null,
                handleDisplay: typeof channel?.handleDisplay === 'string' ? channel.handleDisplay.trim() : null,
                canonicalHandle: typeof channel?.canonicalHandle === 'string' ? channel.canonicalHandle.trim() : null,
                name: typeof channel?.name === 'string' ? channel.name.trim() : null,
                logo: typeof channel?.logo === 'string' ? channel.logo.trim() : null,
                customUrl: typeof channel?.customUrl === 'string' ? channel.customUrl.trim() : null,
                alternateIds: normalizeAlternateChannelIds(channel?.alternateIds, channel?.id).sort(),
                filterAll: channel?.filterAll === true,
                filterAllComments: typeof channel?.filterAllComments === 'boolean' ? channel.filterAllComments : null,
                collaborationWith: sortedStrings(channel?.collaborationWith),
                collaborationGroupId: typeof channel?.collaborationGroupId === 'string' ? channel.collaborationGroupId : null,
                allCollaborators: sortedCollaborators(channel?.allCollaborators),
                topicChannel: channel?.topicChannel === true,
                source: typeof channel?.source === 'string' ? channel.source.trim() : null,
                originalInput: typeof channel?.originalInput === 'string' ? channel.originalInput.trim() : null,
                videoId: typeof channel?.videoId === 'string' ? channel.videoId.trim() : null,
                videoTitleHint: typeof channel?.videoTitleHint === 'string' ? channel.videoTitleHint.trim() : null,
                addedAt: channel?.addedAt || null
            };
        };

        const channelRecordsEqual = (a, b) => {
            try {
                return JSON.stringify(normalizeChannelForWriteComparison(a)) === JSON.stringify(normalizeChannelForWriteComparison(b));
            } catch (e) {
                return false;
            }
        };

        let finalChannelData = null;
        let didMutateChannelList = false;

        if (existingIndex !== -1) {
            const existing = channels[existingIndex] || {};
            // Determine customUrl from metadata, channelInfo, or existing (decode for unicode consistency)
            let customUrl = metadata.customUrl || channelInfo.customUrl || existing.customUrl || null;
            if (customUrl) {
                try {
                    customUrl = decodeURIComponent(customUrl);
                } catch (e) { /* already decoded or invalid */ }
            }

            const mergedName = (() => {
                const rawExistingName = typeof existing?.name === 'string' ? existing.name.trim() : '';
                const existingName = sanitizePersistedChannelName(rawExistingName);
                const incomingName = sanitizePersistedChannelName(finalChannelName || '');
                if (!existingName) return incomingName;
                if (!incomingName) return existingName;

                const existingSource = typeof existing?.source === 'string' ? existing.source.trim() : '';
                const existingId = String(existing?.id || '').trim();
                const incomingResolvedId = String(channelInfo?.id || '').trim();
                const sameChannelId = Boolean(
                    existingId
                    && incomingResolvedId
                    && existingId.toLowerCase() === incomingResolvedId.toLowerCase()
                );
                const existingCustomUrlForMatch = normalizeCustomUrlForMatch(
                    existing.customUrl || existing.originalInput || ''
                );
                const customUrlMatches = Boolean(
                    incomingCustomUrlForMatch
                    && existingCustomUrlForMatch
                    && incomingCustomUrlForMatch === existingCustomUrlForMatch
                );
                const canRepairFallbackMenuName = (
                    incomingName
                    && incomingName !== existingName
                    && sameChannelId
                    && existingSource === 'playlist_fallback_menu'
                    && (incomingSource === 'playlist_fallback_menu' || incomingSource === 'postBlockEnrichment')
                );

                const existingAltIdentity = Boolean(
                    normalizeHandleForMatch(existing.handle || existing.canonicalHandle || existing.handleDisplay || '') ||
                    (typeof existing.customUrl === 'string' && existing.customUrl.trim())
                );
                const canRepairImportedExistingName = (
                    incomingName !== existingName
                    && metadata.enrichmentFromImport === true
                    && isImportedChannelSource(existingSource)
                    && (sameChannelId || customUrlMatches || isImportedPlaceholderName(existing, existingName))
                );
                const canRepairWeakExistingName = (
                    incomingName !== existingName
                    && sameChannelId
                    && incomingSource === 'postBlockEnrichment'
                    && !existingAltIdentity
                    && existingName === existingId
                );

                if (canRepairFallbackMenuName) {
                    return incomingName;
                }

                if (canRepairImportedExistingName || canRepairWeakExistingName) {
                    return incomingName;
                }

                return existingName;
            })();

            const existingId = String(existing?.id || '').trim();
            const incomingResolvedId = String(channelInfo?.id || '').trim();
            const resolvedPrimaryId = isUcIdLike(existingId)
                ? existingId
                : (isUcIdLike(incomingResolvedId) ? incomingResolvedId : (existingId || incomingResolvedId));
            const mergedAlternateIds = normalizeAlternateChannelIds(
                [
                    ...(Array.isArray(existing.alternateIds) ? existing.alternateIds : []),
                    ...incomingAlternateIds,
                    ...(isUcIdLike(existingId) && isUcIdLike(incomingResolvedId) ? [incomingResolvedId] : [])
                ],
                resolvedPrimaryId
            );
            const updated = {
                ...existing,
                id: resolvedPrimaryId,
                handle: existing.handle || channelInfo.handle,
                handleDisplay: (isHandleLike(existing.handleDisplay) ? existing.handleDisplay : '') || channelInfo.handleDisplay || null,
                canonicalHandle: (isHandleLike(existing.canonicalHandle) ? existing.canonicalHandle : '') || channelInfo.canonicalHandle || null,
                name: mergedName,
                logo: existing.logo || channelInfo.logo,
                customUrl: existing.customUrl || customUrl,
                ...(mergedAlternateIds.length > 0 ? { alternateIds: mergedAlternateIds } : {}),
                topicChannel: existing.topicChannel === true || channelInfo.topicChannel === true,
                source: existing.source || metadata.source || null,
                originalInput: existing.originalInput || customUrl || channelInfo.handle || channelInfo.id || rawValue,
                videoId: existing.videoId || metadata.videoId || effectiveVideoId || null,
                videoTitleHint: existing.videoTitleHint || metadata.videoTitleHint || null,
                addedAt: existing.addedAt || Date.now()
            };

            if (filterAll && !existing.filterAll) {
                updated.filterAll = true;
            }

            if (Array.isArray(collaborationWith) && collaborationWith.length > 0) {
                const existingWith = Array.isArray(existing.collaborationWith) ? existing.collaborationWith : [];
                const mergedWith = [...new Set([...existingWith, ...collaborationWith])];
                updated.collaborationWith = mergedWith;
                updated.allCollaborators = allCollaborators;
            }

            if (collaborationGroupId) {
                updated.collaborationGroupId = collaborationGroupId;
            }

            if (channelRecordsEqual(existing, updated)) {
                finalChannelData = existing;
                console.log(`FilterTube Background: Existing channel unchanged (${profile}); skipping channel list write:`, existing);
            } else {
                channels[existingIndex] = updated;
                finalChannelData = updated;
                didMutateChannelList = true;
                console.log(`FilterTube Background: Updated existing channel (${profile}):`, updated);
            }
        } else {
            // Add new channel
            let customUrl = metadata.customUrl || channelInfo.customUrl || null;
            if (customUrl) {
                try {
                    customUrl = decodeURIComponent(customUrl);
                } catch (e) { /* already decoded or invalid */ }
            }

            const newChannel = {
                id: channelInfo.id,
                handle: channelInfo.handle,
                handleDisplay: isHandleLike(channelInfo.handleDisplay) ? channelInfo.handleDisplay : null,
                canonicalHandle: isHandleLike(channelInfo.canonicalHandle) ? channelInfo.canonicalHandle : null,
                name: finalChannelName,
                logo: channelInfo.logo,
                filterAll: filterAll,
                collaborationWith: collaborationWith || [],
                collaborationGroupId: collaborationGroupId || null,
                allCollaborators: allCollaborators,
                customUrl: customUrl || null,
                ...(incomingAlternateIds.length > 0 ? { alternateIds: incomingAlternateIds } : {}),
                topicChannel: channelInfo.topicChannel === true,
                source: metadata.source || (isKids ? 'user' : null),
                originalInput: customUrl || channelInfo.handle || channelInfo.id || rawValue,
                videoId: metadata.videoId || effectiveVideoId || null,
                videoTitleHint: metadata.videoTitleHint || null,
                addedAt: Date.now()
            };

            channels.unshift(newChannel);
            finalChannelData = newChannel;
            didMutateChannelList = true;
            console.log(`FilterTube Background: Successfully added channel (${profile}):`, newChannel);
        }

        // Update channelMap with customUrl → UC ID mapping if available
        const customUrlToMap = finalChannelData.customUrl || metadata.customUrl || channelInfo.customUrl;
        if (customUrlToMap && finalChannelData.id) {
            try {
                const mapStorage = await storageGet(['channelMap']);
                const channelMap = mapStorage.channelMap || {};
                let normalizedCustomUrl = customUrlToMap.toLowerCase();
                try {
                    normalizedCustomUrl = decodeURIComponent(normalizedCustomUrl).toLowerCase();
                } catch (e) { }

                if (!channelMap[normalizedCustomUrl] || channelMap[normalizedCustomUrl] !== finalChannelData.id) {
                    channelMap[normalizedCustomUrl] = finalChannelData.id;
                    await browserAPI.storage.local.set({ channelMap: channelMap });
                    console.log('FilterTube Background: Added customUrl mapping:', normalizedCustomUrl, '->', finalChannelData.id);
                }
            } catch (e) { }
        }

        if (finalChannelData?.id && typeof finalChannelData.id === 'string' && finalChannelData.id.toUpperCase().startsWith('UC')) {
            const handleToMap = (finalChannelData.handleDisplay || finalChannelData.canonicalHandle || finalChannelData.handle || '').trim();
            const normalizedHandleKey = (finalChannelData.handle || '').trim().toLowerCase();
            if (handleToMap && handleToMap.startsWith('@')) {
                try {
                    const mapStorage = await storageGet(['channelMap']);
                    const channelMap = mapStorage.channelMap || {};
                    const keyId = finalChannelData.id.toLowerCase();
                    const keyHandle = normalizedHandleKey || handleToMap.toLowerCase();
                    let hasChange = false;
                    if (keyHandle && channelMap[keyHandle] !== finalChannelData.id) {
                        channelMap[keyHandle] = finalChannelData.id;
                        hasChange = true;
                    }
                    if (channelMap[keyId] !== handleToMap) {
                        channelMap[keyId] = handleToMap;
                        hasChange = true;
                    }
                    for (const alternateId of normalizeAlternateChannelIds(finalChannelData.alternateIds, finalChannelData.id)) {
                        const alternateKey = alternateId.toLowerCase();
                        if (channelMap[alternateKey] !== handleToMap) {
                            channelMap[alternateKey] = handleToMap;
                            hasChange = true;
                        }
                    }
                    if (hasChange) {
                        await browserAPI.storage.local.set({ channelMap });
                    }
                } catch (e) {
                }
            }
        }

        const finalHasAlternateIdentity = Boolean(
            (typeof finalChannelData?.handle === 'string' && finalChannelData.handle.trim()) ||
            (typeof finalChannelData?.canonicalHandle === 'string' && finalChannelData.canonicalHandle.trim()) ||
            (typeof finalChannelData?.handleDisplay === 'string' && finalChannelData.handleDisplay.trim()) ||
            (typeof finalChannelData?.customUrl === 'string' && finalChannelData.customUrl.trim())
        );
        const canQueueExistingIdentityRepair = Boolean(
            existingIndex !== -1 &&
            !finalHasAlternateIdentity &&
            incomingSource !== 'postBlockEnrichment' &&
            metadata.enrichmentFromImport !== true &&
            finalChannelData?.id &&
            String(finalChannelData.id).toUpperCase().startsWith('UC')
        );

        // Save back to storage only when the channel row actually changed. Rewriting
        // an identical channel list causes options/app UIs to redraw every row and
        // makes avatars visibly reload after harmless enrichment or toggle flows.
        const storageWritePayload = {};

        if (didMutateChannelList && profilesV4 && isValidProfilesV4(profilesV4)) {
            const profiles = safeObject(profilesV4.profiles);
            const baseProfile = safeObject(profiles[activeProfileId]);
            const nextMain = safeObject(baseProfile.main);
            const nextKids = safeObject(baseProfile.kids);
            const nextMainChannels = (!isKids && targetListType === 'blocklist') ? channels : safeArray(nextMain.channels);
            const syncedMainKeywords = syncStoredMainKeywordsWithChannels(
                Array.isArray(nextMain.keywords) ? nextMain.keywords : safeArray(nextMain.blockedKeywords),
                nextMainChannels
            );

            profiles[activeProfileId] = {
                ...baseProfile,
                name: typeof baseProfile.name === 'string' ? baseProfile.name : 'Default',
                settings: safeObject(baseProfile.settings),
                main: {
                    ...nextMain,
                    channels: nextMainChannels,
                    keywords: syncedMainKeywords,
                    blockedKeywords: syncedMainKeywords,
                    whitelistChannels: (!isKids && targetListType === 'whitelist') ? channels : safeArray(nextMain.whitelistChannels)
                },
                kids: {
                    ...nextKids,
                    mode: nextKids.mode === 'whitelist' ? 'whitelist' : 'blocklist',
                    strictMode: nextKids.strictMode !== false,
                    blockedChannels: (isKids && targetListType === 'blocklist') ? channels : safeArray(nextKids.blockedChannels),
                    blockedKeywords: safeArray(nextKids.blockedKeywords),
                    whitelistChannels: (isKids && targetListType === 'whitelist') ? channels : safeArray(nextKids.whitelistChannels),
                    whitelistKeywords: safeArray(nextKids.whitelistKeywords)
                }
            };

            storageWritePayload[FT_PROFILES_V4_KEY] = {
                ...profilesV4,
                schemaVersion: 4,
                profiles
            };
        }

        // V4 is the authoritative per-profile store. A child/managed-profile
        // enrichment must not project its private channel list into the
        // legacy global `filterChannels`/V3 mirrors, which cannot represent
        // profile ownership and could make the parent/default view appear to
        // change while a child row is being repaired.
        const shouldWriteLegacyMainProjection = !requestedTargetProfileId
            || requestedTargetProfileId === DEFAULT_PROFILE_ID;
        const shouldProjectImportedMetadataToLegacy = metadata.enrichmentFromImport !== true;

        if (didMutateChannelList && isKids && shouldWriteLegacyMainProjection && shouldProjectImportedMetadataToLegacy) {
            const existingKidsV3 = safeObject(profilesV3.kids);
            profilesV3.kids = {
                ...existingKidsV3,
                blockedChannels: targetListType === 'blocklist'
                    ? channels
                    : safeArray(existingKidsV3.blockedChannels),
                whitelistedChannels: targetListType === 'whitelist'
                    ? channels
                    : safeArray(existingKidsV3.whitelistedChannels),
                mode: existingKidsV3.mode === 'whitelist' ? 'whitelist' : 'blocklist'
            };
            storageWritePayload.ftProfilesV3 = profilesV3;

            // Broadcast refresh for Kids
            try {
                browserAPI.tabs.query({ url: ['*://*.youtubekids.com/*'] }, tabs => {
                    (tabs || []).forEach(tab => {
                        if (tab?.id) sendMessageToTabQuietly(tab.id, { action: 'FilterTube_RefreshNow' });
                    });
                });
            } catch (e) { }
        } else if (didMutateChannelList && shouldWriteLegacyMainProjection && shouldProjectImportedMetadataToLegacy) {
            if (targetListType === 'blocklist') {
                storageWritePayload.filterChannels = channels;
                try {
                    storageWritePayload.uiChannels = safeArray(channels).map(ch => (typeof ch?.name === 'string' ? ch.name : '')).filter(Boolean);
                } catch (e) {
                }
            }

            if (targetListType === 'whitelist') {
                const existingMainV3 = safeObject(profilesV3.main);
                profilesV3.main = {
                    ...existingMainV3,
                    whitelistedChannels: channels,
                    mode: existingMainV3.mode === 'whitelist' ? 'whitelist' : 'blocklist'
                };
                storageWritePayload.ftProfilesV3 = profilesV3;
            }
        }

        if (didMutateChannelList && metadata.enrichmentFromImport === true) {
            storageWritePayload.ftImportedChannelMetadataRevision = {
                updatedAt: Date.now(),
                targetProfileId: activeProfileId,
                surface: isKids ? 'kids' : 'main',
                listType: targetListType,
                channelId: normalizeString(finalChannelData?.id),
                channel: finalChannelData
            };
        }

        if (didMutateChannelList && Object.keys(storageWritePayload).length > 0) {
            await browserAPI.storage.local.set(storageWritePayload);
            compiledSettingsCache.main = null;
            compiledSettingsCache.kids = null;
        }

        try {
            if (existingIndex === -1 || canQueueExistingIdentityRepair) {
                schedulePostBlockEnrichment(finalChannelData, profile, {
                    ...metadata,
                    forceEnrichment: canQueueExistingIdentityRepair === true
                });
            }
        } catch (e) {
        }

        const result = {
            success: true,
            channelData: finalChannelData,
            updated: existingIndex !== -1
        };
        if (metadata.enrichmentFromImport === true && metadataLookupError) {
            result.error = metadataLookupError;
            if (metadataLookupErrorCode) result.errorCode = metadataLookupErrorCode;
        }
        return result;

    } catch (error) {
        console.error('FilterTube Background: Error adding channel:', error);
        return { success: false, error: error.message };
    }
}

/**
 * Handle toggling Filter All Content for a channel
 * @param {string} channelId - Channel ID or handle
 * @param {boolean} value - New filterAll value
 * @returns {Promise<Object>} Result with success status
 */
async function handleToggleChannelFilterAll(channelId, value) {
    try {
        // Get existing channels
        const storage = await new Promise(resolve => {
            browserAPI.storage.local.get([
                'filterChannels',
                'uiKeywords',
                'filterKeywords',
                'ftProfilesV3',
                FT_PROFILES_V4_KEY
            ], resolve);
        });

        const channels = Array.isArray(storage.filterChannels) ? storage.filterChannels : [];

        let profilesV4ForMutation = storage?.[FT_PROFILES_V4_KEY];
        if (!isValidProfilesV4(profilesV4ForMutation)) {
            try {
                profilesV4ForMutation = buildProfilesV4FromLegacyState(storage, {});
            } catch (e) {
                profilesV4ForMutation = null;
            }
        }

        if (!profilesV4ForMutation || !isValidProfilesV4(profilesV4ForMutation)) {
            return { success: false, error: 'profiles_unavailable', errorCode: 'profiles_unavailable' };
        }

        const activeProfileIdForMutation = typeof profilesV4ForMutation.activeProfileId === 'string'
            ? profilesV4ForMutation.activeProfileId
            : DEFAULT_PROFILE_ID;
        if (!isProfileSessionAuthorized(profilesV4ForMutation, activeProfileIdForMutation)) {
            return { success: false, error: 'Profile is locked', errorCode: 'profile_locked' };
        }

        // Find channel by ID or handle
        const channelIndex = channels.findIndex(ch =>
            ch.id === channelId || ch.handle === channelId
        );

        if (channelIndex === -1) {
            return { success: false, error: 'Channel not found' };
        }

        // Toggle filterAll
        channels[channelIndex].filterAll = value;

        let nextProfilesV4 = null;
        try {
            const existingV4 = storage?.[FT_PROFILES_V4_KEY];
            const profilesV4 = isValidProfilesV4(existingV4)
                ? existingV4
                : buildProfilesV4FromLegacyState(storage, {});

            const activeId = typeof profilesV4?.activeProfileId === 'string' ? profilesV4.activeProfileId : DEFAULT_PROFILE_ID;
            const profiles = safeObject(profilesV4?.profiles);
            const activeProfile = safeObject(profiles?.[activeId]);
            const main = safeObject(activeProfile.main);
            const nextChannels = channels.map((channel, index) => (
                index === channelIndex
                    ? { ...channel, filterAll: value }
                    : channel
            ));
            const syncedKeywords = syncStoredMainKeywordsWithChannels(
                Array.isArray(main.keywords) ? main.keywords : safeArray(main.blockedKeywords),
                nextChannels
            );

            profiles[activeId] = {
                ...activeProfile,
                name: typeof activeProfile.name === 'string' ? activeProfile.name : 'Default',
                settings: safeObject(activeProfile.settings),
                main: {
                    ...main,
                    channels: nextChannels,
                    keywords: syncedKeywords,
                    blockedKeywords: syncedKeywords
                },
                kids: {
                    ...safeObject(activeProfile.kids),
                    mode: safeObject(activeProfile.kids).mode === 'whitelist' ? 'whitelist' : 'blocklist'
                }
            };

            nextProfilesV4 = {
                ...profilesV4,
                schemaVersion: 4,
                activeProfileId: activeId,
                profiles
            };
        } catch (e) {
        }

        // Save to storage
        await new Promise(resolve => {
            const payload = { filterChannels: channels };
            if (nextProfilesV4) {
                payload[FT_PROFILES_V4_KEY] = nextProfilesV4;
            }
            browserAPI.storage.local.set(payload, resolve);
        });

        compiledSettingsCache.main = null;
        compiledSettingsCache.kids = null;

        console.log('FilterTube Background: Toggled filterAll for channel:', channelId, 'to:', value);

        return { success: true };

    } catch (error) {
        console.error('FilterTube Background: Error toggling filterAll:', error);
        return { success: false, error: error.message };
    }
}

async function loadImportedChannelEnrichmentProfiles() {
    const stored = await storageGet([
        FT_PROFILES_V4_KEY,
        'ftProfilesV3',
        'filterChannels',
        'uiKeywords',
        'filterKeywords'
    ]);
    if (isValidProfilesV4(stored?.[FT_PROFILES_V4_KEY])) {
        return stored[FT_PROFILES_V4_KEY];
    }
    try {
        return buildProfilesV4FromLegacyState(stored, {});
    } catch (error) {
        return null;
    }
}

function isCompleteImportedChannelEnrichment(channel) {
    if (!channel || typeof channel !== 'object') return false;
    if (channel.topicChannel === true) return true;

    const id = normalizeString(channel.id);
    const name = normalizeString(channel.name);
    const hasAlternateIdentity = Boolean(
        normalizeString(channel.handle)
        || normalizeString(channel.handleDisplay)
        || normalizeString(channel.canonicalHandle)
        || normalizeString(channel.customUrl)
    );
    const hasDisplayName = Boolean(
        name
        && name.toLowerCase() !== id.toLowerCase()
        && !name.startsWith('@')
    );
    return /^UC[a-zA-Z0-9_-]{22}$/.test(id)
        && hasAlternateIdentity
        && hasDisplayName
        && Boolean(normalizeString(channel.logo));
}

function canImportedChannelEnrichmentTarget(profilesV4, actorProfileId, targetProfileId) {
    const actorId = normalizeString(actorProfileId) || DEFAULT_PROFILE_ID;
    return canActiveProfileManageEnrichmentTarget({
        ...safeObject(profilesV4),
        activeProfileId: actorId
    }, targetProfileId);
}

function isImportedChannelEnrichmentAuthorized(profilesV4, actorProfileId) {
    return isProfileSessionAuthorized(profilesV4, normalizeString(actorProfileId) || DEFAULT_PROFILE_ID);
}

const importedChannelEnrichmentScheduler = globalThis.FilterTubeImportedChannelEnrichment?.create?.({
    storageGet: (keys) => storageGet(keys),
    storageSet: (payload) => browserAPI.storage.local.set(payload),
    storageRemove: (key) => browserAPI.storage.local.remove(key),
    createAlarm: (name, when) => browserAPI.alarms?.create(name, { when }),
    clearAlarm: (name) => browserAPI.alarms?.clear(name),
    loadProfiles: loadImportedChannelEnrichmentProfiles,
    isAuthorized: isImportedChannelEnrichmentAuthorized,
    canManageTarget: canImportedChannelEnrichmentTarget,
    isComplete: isCompleteImportedChannelEnrichment,
    enrich: (task) => handleAddFilteredChannel(
        task.input,
        false,
        null,
        null,
        {
            source: task.source || 'import',
            enrichmentFromImport: true,
            targetProfileId: task.targetProfileId || '',
            actorProfileId: task.actorProfileId || ''
        },
        task.profile || 'main',
        '',
        task.listType || 'blocklist'
    )
}) || null;

function wakeImportedChannelEnrichment() {
    try {
        return importedChannelEnrichmentScheduler?.wake?.() || Promise.resolve(null);
    } catch (error) {
        return Promise.resolve(null);
    }
}

function initializeImportedChannelEnrichment() {
    try {
        return Promise.resolve(importedChannelEnrichmentScheduler?.initialize?.()).catch((error) => {
            console.warn('FilterTube Background: imported enrichment initialization failed', error);
            return null;
        });
    } catch (error) {
        return Promise.resolve(null);
    }
}

async function reconcileSelfControlSessionExpiry() {
    try {
        const data = await storageGet([SELF_CONTROL_SESSION_KEY]);
        const guardedNow = await selfControlClockNow();
        const session = normalizeSelfControlSession(data?.[SELF_CONTROL_SESSION_KEY], guardedNow);
        if (session?.active === true) {
            // A forward clock fired the alarm early: wake again when the guarded time really runs out.
            await scheduleSelfControlSessionExpiry(session, Date.now() + Math.max(1000, session.lockedUntil - guardedNow));
            return session;
        }
        if (session) {
            // This also restores an expired hard session before clearing it.
            await getActiveSelfControlSession();
            return null;
        }
        await clearSelfControlSessionExpiryAlarm();
    } catch (error) {
        // Keep the persisted session untouched when storage is unavailable;
        // the next alarm/startup retry remains the recovery path.
        console.warn('FilterTube: Self-Control expiry reconciliation failed', error);
    }
    return null;
}

if (browserAPI.alarms?.onAlarm && typeof browserAPI.alarms.onAlarm.addListener === 'function') {
    browserAPI.alarms.onAlarm.addListener((alarm) => {
        if (alarm?.name === SELF_CONTROL_SESSION_ALARM) {
            reconcileSelfControlSessionExpiry().catch(() => {});
            return;
        }
        if (studyBackground && alarm?.name === studyBackground.ALARM) {
            studyBackground.onAlarm(alarm.name).catch(() => {});
            return;
        }
        importedChannelEnrichmentScheduler?.handleAlarm?.(alarm?.name);
    });
}

if (browserAPI.runtime?.onStartup && typeof browserAPI.runtime.onStartup.addListener === 'function') {
    browserAPI.runtime.onStartup.addListener(() => {
        reconcileSelfControlSessionExpiry().catch(() => {});
        initializeImportedChannelEnrichment().catch(() => {});
    });
}

void reconcileSelfControlSessionExpiry();
void initializeImportedChannelEnrichment();
void studyBackground?.schedule().catch(() => {});

console.log(`FilterTube Background ${IS_FIREFOX ? 'Script' : 'Service Worker'} loaded and ready to serve filtered content.`);

function installFilterTubeBackgroundConsoleGate() {
    try {
        if (globalThis.__filterTubeBackgroundConsoleGateInstalled) return;
        const originalLog = typeof console?.log === 'function' ? console.log.bind(console) : null;
        const originalInfo = typeof console?.info === 'function' ? console.info.bind(console) : null;
        const originalDebug = typeof console?.debug === 'function' ? console.debug.bind(console) : null;
        const isEnabled = () => globalThis.__filtertubeDebug === true
            || globalThis.FILTERTUBE_DEBUG_LOGS === true;

        if (originalLog) console.log = (...args) => { if (isEnabled()) originalLog(...args); };
        if (originalInfo) console.info = (...args) => { if (isEnabled()) originalInfo(...args); };
        if (originalDebug) console.debug = (...args) => { if (isEnabled()) originalDebug(...args); };
        globalThis.__filterTubeBackgroundConsoleGateInstalled = true;
    } catch (e) {
    }
}
