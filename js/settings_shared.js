/**
 * Shared utilities for managing FilterTube settings across popup and tab views.
 * Exposes a global `FilterTubeSettings` object with helpers for loading,
 * normalizing, and persisting settings, as well as theme preference helpers.
 */
(function (global) {
    const STORAGE_NAMESPACE = chrome?.storage?.local;
    if (!STORAGE_NAMESPACE) {
        console.warn('FilterTubeSettings: chrome.storage.local unavailable');
    }

    const THEME_KEY = 'ftThemePreference';
    const AUTO_BACKUP_KEY = 'ftAutoBackupEnabled';
    const FT_PROFILES_V3_KEY = 'ftProfilesV3';
    const FT_PROFILES_V4_KEY = 'ftProfilesV4';
    const DEFAULT_PROFILE_ID = 'default';
    // Profile settings loadSettings never back-fills: a missing key keeps meaning "default".
    const UNSET_STAYS_UNSET_KEYS = new Set(['skipBlockedAutoplay']);
    const CJK_KEYWORD_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;
    const SETTINGS_KEYS = [
        'enabled',
        'filterKeywords',
        'uiKeywords',
        'filterChannels',
        'hideAllShorts',
        'hideAllComments',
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
        'showQuickBlockButton',
        'showBlockMenuItem',
        'hideSearchShelves',
        'contentFilters',
        'categoryFilters',
        'languageFilters',
        'stats',
        'statsBySurface',
        'channelMap'
    ];

    const SETTINGS_CHANGE_KEYS = new Set([...SETTINGS_KEYS, THEME_KEY, AUTO_BACKUP_KEY]);

    function safeObject(value) {
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    }

    function normalizeContentFilters(value) {
        const filters = safeObject(value), views = safeObject(filters.views);
        const minimum = typeof views.minViews === 'number' ? views.minViews
            : (typeof views.minViews === 'string' && /^\d+$/.test(views.minViews.trim()) ? Number(views.minViews) : NaN);
        const valid = Number.isSafeInteger(minimum) && minimum >= 0;
        return { ...filters, views: { ...views, enabled: views.enabled === true && valid, minViews: valid ? minimum : 500 } };
    }

    function safeArray(value) {
        return Array.isArray(value) ? value : [];
    }

    function parsePackedChannelKeywordSource(sourceValue) {
        const raw = typeof sourceValue === 'string' ? sourceValue.trim() : '';
        if (!raw.toLowerCase().startsWith('channel:')) return null;
        const ref = raw.slice(raw.indexOf(':') + 1).split('|')[0].trim().toLowerCase();
        return ref ? { source: 'channel', channelRef: ref } : null;
    }

    function getSystemThemePreference() {
        try {
            return global?.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light';
        } catch (e) {
            return 'light';
        }
    }

    // "system" is a real stored choice (Follow system): it resolves to the OS theme wherever it is shown.
    function isStoredThemePreference(value) {
        return value === 'dark' || value === 'light' || value === 'system';
    }

    function isExplicitThemePreference(value) {
        return value === 'dark' || value === 'light';
    }

    function resolveThemePreference(value) {
        return isExplicitThemePreference(value) ? value : getSystemThemePreference();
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

    function sanitizeKeywordDateFilter(value) {
        const raw = safeObject(value);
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
    }

    function buildProfilesV4FromLegacyState(storage, mainChannels, mainKeywords) {
        const profilesV3 = safeObject(storage?.[FT_PROFILES_V3_KEY]);
        const kidsV3 = safeObject(profilesV3.kids);
        const mainV3 = safeObject(profilesV3.main);

        const enabled = storage?.enabled !== false;
        const hideComments = storage?.hideAllComments === true;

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
                        hideShorts: !!storage?.hideAllShorts,
                        hideComments,
                        hideHomeFeed: !!storage?.hideHomeFeed,
                        hideSponsoredCards: storage?.hideSponsoredCards !== false,
                        contentOnlyPlayback: storage?.contentOnlyPlayback !== false,
                        hidePlayables: !!storage?.hidePlayables,
                        hideWatchPlaylistPanel: !!storage?.hideWatchPlaylistPanel,
                        hidePlaylistCards: !!storage?.hidePlaylistCards,
                        hideMembersOnly: !!storage?.hideMembersOnly,
                        hideAiLabelled: !!storage?.hideAiLabelled,
                        hideMixPlaylists: !!storage?.hideMixPlaylists,
                        hideVideoSidebar: !!storage?.hideVideoSidebar,
                        hideRecommended: !!storage?.hideRecommended,
                        hideLiveChat: !!storage?.hideLiveChat,
                        hideVideoInfo: !!storage?.hideVideoInfo,
                        hideVideoButtonsBar: !!storage?.hideVideoButtonsBar,
                        hideAskButton: !!storage?.hideAskButton,
                        hideVideoChannelRow: !!storage?.hideVideoChannelRow,
                        hideVideoDescription: !!storage?.hideVideoDescription,
                        hideMerchTicketsOffers: !!storage?.hideMerchTicketsOffers,
                        hideEndscreenVideowall: !!storage?.hideEndscreenVideowall,
                        hideEndscreenCards: !!storage?.hideEndscreenCards,
                        disableAutoplay: !!storage?.disableAutoplay,
                        // Unset reads as on (the default), never as off.
                        skipBlockedAutoplay: storage?.skipBlockedAutoplay !== false,
                        quietBlocking: !!storage?.quietBlocking,
                        alwaysUseOriginalAudio: !!storage?.alwaysUseOriginalAudio,
                        disableAnnotations: !!storage?.disableAnnotations,
                        hideTopHeader: !!storage?.hideTopHeader,
                        hideNotificationBell: !!storage?.hideNotificationBell,
                        hideExploreTrending: !!storage?.hideExploreTrending,
                        hideMoreFromYouTube: !!storage?.hideMoreFromYouTube,
                        hideSubscriptions: !!storage?.hideSubscriptions,
                        showQuickBlockButton: storage?.showQuickBlockButton !== false,
                        showBlockMenuItem: storage?.showBlockMenuItem !== false,
                        hideSearchShelves: !!storage?.hideSearchShelves,
                        contentFilters: normalizeContentFilters(storage?.contentFilters),
                        categoryFilters: safeObject(storage?.categoryFilters),
                        languageFilters: safeObject(storage?.languageFilters)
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

    function sanitizeKeywordEntry(entry, overrides = {}) {
        if (!entry) return null;
        const word = typeof entry.word === 'string' ? entry.word.trim() : '';
        if (!word) return null;

        const addedAtCandidate = Object.prototype.hasOwnProperty.call(overrides, 'addedAt')
            ? overrides.addedAt
            : entry.addedAt;
        const addedAt = (typeof addedAtCandidate === 'number' && Number.isFinite(addedAtCandidate))
            ? addedAtCandidate
            : Date.now();

        const commentsCandidate = Object.prototype.hasOwnProperty.call(overrides, 'comments')
            ? overrides.comments
            : entry.comments;
        const comments = (typeof commentsCandidate === 'boolean') ? commentsCandidate : false;
        const packedSource = parsePackedChannelKeywordSource(overrides.source) || parsePackedChannelKeywordSource(entry.source);
        const explicitChannelRef = overrides.channelRef || entry.channelRef || packedSource?.channelRef || null;
        const source = packedSource || explicitChannelRef || overrides.source === 'channel' || entry.source === 'channel'
            ? 'channel'
            : (overrides.source || 'user');

        return {
            word,
            exact: !!entry.exact,
            semantic: !!entry.semantic,
            source,
            channelRef: explicitChannelRef,
            comments,
            matchMode: entry.matchMode === 'regex' ? 'regex' : 'literal',
            regexFlags: entry.matchMode === 'regex' && /^[gimsuy]*$/.test(String(entry.regexFlags || ''))
                ? String(entry.regexFlags || '')
                : '',
            scope: ['title', 'channel_name', 'comment'].includes(entry.scope) ? entry.scope : null,
            dateFilter: sanitizeKeywordDateFilter(entry.dateFilter),
            ...(entry.modeBootstrapCopy === true ? { modeBootstrapCopy: true } : {}),
            addedAt // Track insertion time
        };
    }

    function normalizeKeywords(rawKeywords, compiledKeywords) {
        const parseCompiledKeyword = (pattern) => {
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

        if (Array.isArray(rawKeywords)) {
            // For existing keywords without timestamps, assign them based on array position
            // This ensures older entries get older timestamps
            const now = Date.now();
            return rawKeywords
                .map((entry, index) => {
                    // Preserve source and channelRef if they exist (for channel-derived keywords)
                    const packedSource = parsePackedChannelKeywordSource(entry.source);
                    const source = (entry.source === 'channel' || packedSource) ? 'channel' : 'user';
                    const channelRef = entry.source === 'channel' ? entry.channelRef : packedSource?.channelRef || null;
                    // If no timestamp exists, assign based on position (newer items have higher timestamps)
                    const addedAt = entry.addedAt || (now - index * 1000);
                    return sanitizeKeywordEntry(entry, { source, channelRef, addedAt });
                })
                .filter(Boolean);
        }

        if (Array.isArray(compiledKeywords)) {
            return compiledKeywords
                .map(entry => {
                    if (!entry || typeof entry.pattern !== 'string') return null;
                    const parsed = parseCompiledKeyword(entry.pattern);
                    const raw = parsed.raw.replace(/\\(.)/g, '$1');
                    return sanitizeKeywordEntry({ word: raw, exact: parsed.exact }, { source: 'user', channelRef: null });
                })
                .filter(Boolean);
        }

        if (typeof compiledKeywords === 'string') {
            return compiledKeywords
                .split(',')
                .map(word => sanitizeKeywordEntry({ word: word.trim() }, { source: 'user', channelRef: null }))
                .filter(Boolean);
        }

        return [];
    }

    function sanitizeChannelEntry(entry, overrides = {}) {
        if (typeof entry === 'string') {
            const trimmed = entry.trim();
            if (!trimmed) return null;
            return {
                name: trimmed,
                id: trimmed,
                handle: null,
                handleDisplay: null,
                canonicalHandle: null,
                logo: null,
                customUrl: null,
                filterAll: false,
                source: overrides.source || null,
                originalInput: trimmed,
                addedAt: overrides.addedAt || Date.now()
            };
        }

        if (!entry || typeof entry !== 'object') return null;

        const id = typeof entry.id === 'string' ? entry.id.trim() : (entry.id || '');
        const handle = typeof entry.handle === 'string' ? entry.handle : null;
        const handleDisplay = typeof entry.handleDisplay === 'string' ? entry.handleDisplay : null;
        const canonicalHandle = typeof entry.canonicalHandle === 'string' ? entry.canonicalHandle : null;
        const customUrl = typeof entry.customUrl === 'string' ? entry.customUrl : null;
        const alternateIds = Array.from(new Set(
            (Array.isArray(entry.alternateIds) ? entry.alternateIds : [])
                .map(value => typeof value === 'string' && /^UC[\w-]{22}$/i.test(value.trim()) ? value.trim() : '')
                .filter(Boolean)
                .filter(value => value.toLowerCase() !== String(id || '').toLowerCase())
        ));
        const source = overrides.source || (typeof entry.source === 'string' ? entry.source : null);
        const filterAllCommentsCandidate = Object.prototype.hasOwnProperty.call(overrides, 'filterAllComments')
            ? overrides.filterAllComments
            : entry.filterAllComments;
        const filterAllComments = (typeof filterAllCommentsCandidate === 'boolean') ? filterAllCommentsCandidate : true;
        const name = entry.name || id || handle || entry.originalInput || '';
        const originalInput = entry.originalInput || customUrl || handle || id || name || '';
        const collaborationGroupId = typeof entry.collaborationGroupId === 'string'
            ? entry.collaborationGroupId
            : null;
        const collaborationWith = Array.isArray(entry.collaborationWith)
            ? entry.collaborationWith.filter(Boolean)
            : [];
        const allCollaborators = Array.isArray(entry.allCollaborators)
            ? entry.allCollaborators
                .map(collab => {
                    if (!collab || typeof collab !== 'object') return null;
                    const collabHandle = typeof collab.handle === 'string' ? collab.handle : null;
                    const collabName = collab.name || collabHandle || collab.id || null;
                    const collabId = typeof collab.id === 'string' ? collab.id : null;
                    const collabCustomUrl = typeof collab.customUrl === 'string' ? collab.customUrl : null;
                    const collabLogo = typeof collab.logo === 'string' ? collab.logo : null;
                    const collabAlternateIds = Array.from(new Set(
                        (Array.isArray(collab.alternateIds) ? collab.alternateIds : [])
                            .map(value => typeof value === 'string' && /^UC[\w-]{22}$/i.test(value.trim()) ? value.trim() : '')
                            .filter(Boolean)
                            .filter(value => value.toLowerCase() !== String(collabId || '').toLowerCase())
                    ));
                    if (!collabHandle && !collabName && !collabId) return null;
                    return {
                        handle: collabHandle,
                        name: collabName,
                        id: collabId,
                        customUrl: collabCustomUrl,
                        logo: collabLogo,
                        ...(collabAlternateIds.length > 0 ? { alternateIds: collabAlternateIds } : {})
                    };
                })
                .filter(Boolean)
            : [];

        const addedAtCandidate = Object.prototype.hasOwnProperty.call(overrides, 'addedAt')
            ? overrides.addedAt
            : entry.addedAt;
        const addedAt = (typeof addedAtCandidate === 'number' && Number.isFinite(addedAtCandidate))
            ? addedAtCandidate
            : Date.now();

        return {
            name: name || id,
            id,
            handle,
            handleDisplay,
            canonicalHandle,
            logo: entry.logo || null,
            customUrl,
            ...(alternateIds.length > 0 ? { alternateIds } : {}),
            filterAll: !!entry.filterAll,
            filterAllComments,
            source,
            originalInput,
            addedAt,
            ...(typeof entry.managedListId === 'string' && entry.managedListId.trim() ? { managedListId: entry.managedListId.trim() } : {}),
            ...(typeof entry.managedListName === 'string' && entry.managedListName.trim() ? { managedListName: entry.managedListName.trim() } : {}),
            ...(typeof entry.managedListSourceLabel === 'string' && entry.managedListSourceLabel.trim() ? { managedListSourceLabel: entry.managedListSourceLabel.trim() } : {}),
            ...(typeof entry.managedListSourceUrl === 'string' && entry.managedListSourceUrl.trim() ? { managedListSourceUrl: entry.managedListSourceUrl.trim() } : {}),
            ...(typeof entry.managedListSourceTitle === 'string' && entry.managedListSourceTitle.trim() ? { managedListSourceTitle: entry.managedListSourceTitle.trim() } : {}),
            ...(typeof entry.managedListSourceVersion === 'string' && entry.managedListSourceVersion.trim() ? { managedListSourceVersion: entry.managedListSourceVersion.trim() } : {}),
            ...(typeof entry.managedListSourceUpdatedLabel === 'string' && entry.managedListSourceUpdatedLabel.trim() ? { managedListSourceUpdatedLabel: entry.managedListSourceUpdatedLabel.trim() } : {}),
            ...(typeof entry.managedListSourceHomepage === 'string' && entry.managedListSourceHomepage.trim() ? { managedListSourceHomepage: entry.managedListSourceHomepage.trim() } : {}),
            ...(typeof entry.managedListImportedAt === 'number' && Number.isFinite(entry.managedListImportedAt) ? { managedListImportedAt: entry.managedListImportedAt } : {}),
            ...(typeof entry.managedListLastCheckedAt === 'number' && Number.isFinite(entry.managedListLastCheckedAt) ? { managedListLastCheckedAt: entry.managedListLastCheckedAt } : {}),
            ...(typeof entry.managedListContentHash === 'string' && entry.managedListContentHash.trim() ? { managedListContentHash: entry.managedListContentHash.trim() } : {}),
            ...(entry.managedListPaused === true ? { managedListPaused: true } : {}),
            ...(entry.modeBootstrapCopy === true ? { modeBootstrapCopy: true } : {}),
            collaborationGroupId,
            collaborationWith,
            allCollaborators
        };
    }

    function normalizeChannels(rawChannels) {
        if (Array.isArray(rawChannels)) {
            const now = Date.now();
            return rawChannels
                .map((entry, index) => {
                    const addedAtRaw = entry && typeof entry === 'object' ? entry.addedAt : null;
                    const addedAt = (typeof addedAtRaw === 'number' && Number.isFinite(addedAtRaw))
                        ? addedAtRaw
                        : (now - index * 1000);
                    return sanitizeChannelEntry(entry, { addedAt });
                })
                .filter(Boolean);
        }

        if (typeof rawChannels === 'string') {
            return rawChannels
                .split(',')
                .map(entry => sanitizeChannelEntry(entry))
                .filter(Boolean);
        }

        return [];
    }

    function sanitizeChannelsList(channels) {
        if (!Array.isArray(channels)) return [];
        return channels.map(sanitizeChannelEntry).filter(Boolean);
    }

    function extractUserKeywords(keywords) {
        if (!Array.isArray(keywords)) return [];
        return keywords
            .filter(entry => entry && entry.source !== 'channel')
            .map(entry => sanitizeKeywordEntry(entry, { source: 'user', channelRef: null }))
            .filter(Boolean);
    }

    function compileKeywords(keywords, predicate = null) {
        return (keywords || [])
            .map(entry => sanitizeKeywordEntry(entry, { source: entry?.source, channelRef: entry?.channelRef, comments: entry?.comments }))
            .filter(Boolean)
            .filter(entry => (typeof predicate === 'function' ? predicate(entry) : true))
            .map(entry => {
                const rawRegex = entry.matchMode === 'regex';
                const escaped = rawRegex
                    ? entry.word
                    : entry.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                // Han/Hangul/Kana text has no spaces between words and Korean
                // attaches particles directly to nouns, so a whole-word
                // boundary would never match there (#79). Such keywords are
                // compiled as substrings; other scripts keep the boundary.
                const exactPattern = CJK_KEYWORD_SCRIPT_RE.test(entry.word)
                    ? escaped
                    : `(^|[^\\p{L}\\p{N}_])${escaped}(?=$|[^\\p{L}\\p{N}_])`;
                return {
                    pattern: rawRegex ? escaped : (entry.exact ? exactPattern : escaped),
                    flags: rawRegex ? (entry.regexFlags || 'i') : (entry.exact ? 'iu' : 'i'),
                    dateFilter: entry.dateFilter?.enabled ? entry.dateFilter : undefined,
                    // Lets a reason name the user's rule ("FilterTubeIdentity.describeKeywordRule").
                    ...(rawRegex ? { matchMode: 'regex' } : {})
                };
            });
    }

    // "Filter all" word and key: Android FilterPayloadCompiler channelKey / channelKeywordWord (the
    // same rules as FilterTubeIdentity.channelFilterAllKey / channelFilterAllWord in the background).
    function channelText(channel, key) {
        return typeof channel?.[key] === 'string' ? channel[key].trim() : '';
    }

    function getChannelDerivedKey(channel) {
        if (!channel || typeof channel !== 'object') return '';
        return (channelText(channel, 'id') || channelText(channel, 'handle') || channelText(channel, 'canonicalHandle')
            || channelText(channel, 'handleDisplay') || channelText(channel, 'customUrl')
            || channelText(channel, 'originalInput') || channelText(channel, 'name')).toLowerCase();
    }

    function getChannelKeywordWord(channel) {
        if (!channel || typeof channel !== 'object') return '';
        const name = channelText(channel, 'name');
        if (name && name.toLowerCase() !== channelText(channel, 'id').toLowerCase()) return name;
        return channelText(channel, 'handle') || channelText(channel, 'handleDisplay') || channelText(channel, 'canonicalHandle')
            || channelText(channel, 'customUrl') || channelText(channel, 'id') || channelText(channel, 'originalInput') || '';
    }

    function syncFilterAllKeywords(keywords, channels) {
        // Existing keywords (user + channel-derived)
        const existing = Array.isArray(keywords) ? keywords : [];
        const sanitizedChannels = sanitizeChannelsList(
            (Array.isArray(channels) ? channels : [])
                .filter(channel => !(channel && typeof channel === 'object' && channel.managedListPaused === true))
        );

        // Create a set of channel keys that should have keywords
        const activeChannelKeys = new Set();
        const channelKeywordMap = new Map();

        sanitizedChannels.forEach(channel => {
            if (!channel.filterAll) return;
            const key = getChannelDerivedKey(channel);
            if (!key) return;

            activeChannelKeys.add(key);
            channelKeywordMap.set(key, {
                word: getChannelKeywordWord(channel),
                exact: true,
                semantic: false,
                source: 'channel',
                channelRef: key,
                comments: (typeof channel.filterAllComments === 'boolean') ? channel.filterAllComments : true,
                addedAt: channel.addedAt || Date.now() // Use channel timestamp if available
            });
        });

        // Filter existing keywords and preserve order with timestamps
        const result = [];

        // First pass: keep existing keywords (both user and channel-derived) in their current order
        if (Array.isArray(keywords)) {
            keywords.forEach(entry => {
                if (!entry) return;

                // If it's a user keyword, always keep it
                if (entry.source !== 'channel') {
                    result.push(entry);
                    return;
                }

                // If it's a channel-derived keyword, only keep if channel still has filterAll
                if (entry.channelRef && activeChannelKeys.has(entry.channelRef)) {
                    const nextKeyword = channelKeywordMap.get(entry.channelRef);
                    result.push({
                        ...entry,
                        word: nextKeyword?.word || entry.word,
                        exact: true,
                        semantic: false,
                        source: 'channel',
                        channelRef: entry.channelRef,
                        comments: (typeof nextKeyword?.comments === 'boolean') ? nextKeyword.comments : entry.comments,
                        addedAt: entry.addedAt || nextKeyword?.addedAt || Date.now()
                    });
                    activeChannelKeys.delete(entry.channelRef); // Mark as already added
                }
            });
        }

        // Second pass: add new channel-derived keywords
        activeChannelKeys.forEach(key => {
            const keyword = channelKeywordMap.get(key);
            if (keyword) {
                result.push(keyword);
            }
        });

        // Sort by addedAt timestamp to maintain true insertion order (newest first = reverse chronological)
        result.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

        return result;
    }

    function buildCompiledSettings({
        keywords,
        channels,
        enabled,
        hideShorts,
        hideComments,
        hideHomeFeed,
        hideSponsoredCards,
        contentOnlyPlayback,
        hidePlayables,
        hideWatchPlaylistPanel,
        hidePlaylistCards,
        hideMembersOnly,
        hideAiLabelled,
        hideMixPlaylists,
        hideVideoSidebar,
        hideRecommended,
        hideLiveChat,
        hideVideoInfo,
        hideVideoButtonsBar,
        hideAskButton,
        hideVideoChannelRow,
        hideVideoDescription,
        hideMerchTicketsOffers,
        hideEndscreenVideowall,
        hideEndscreenCards,
        disableAutoplay,
        skipBlockedAutoplay,
        quietBlocking,
        alwaysUseOriginalAudio,
        disableAnnotations,
        hideTopHeader,
        hideNotificationBell,
        hideExploreTrending,
        hideMoreFromYouTube,
        hideSubscriptions,
        showQuickBlockButton,
        showBlockMenuItem,
        hideSearchShelves,
        contentFilters,
        categoryFilters,
        languageFilters
    }) {
        const sanitizedChannels = sanitizeChannelsList(channels);
        const sanitizedKeywords = syncFilterAllKeywords(keywords, sanitizedChannels);
        const sanitizedContentFilters = normalizeContentFilters(contentFilters);
        const sanitizedCategoryFilters = safeObject(categoryFilters);
        const sanitizedLanguageFilters = safeObject(languageFilters);
        return {
            enabled: enabled !== false,
            filterKeywords: compileKeywords(sanitizedKeywords, entry => entry.scope !== 'comment'),
            filterKeywordsComments: compileKeywords(sanitizedKeywords, entry => entry.comments === true),
            filterChannels: sanitizedChannels,
            hideAllShorts: !!hideShorts,
            hideAllComments: !!hideComments,
            filterComments: false,
            hideHomeFeed: !!hideHomeFeed,
            hideSponsoredCards: !!hideSponsoredCards,
            contentOnlyPlayback: contentOnlyPlayback !== false,
            hidePlayables: !!hidePlayables,
            hideWatchPlaylistPanel: !!hideWatchPlaylistPanel,
            hidePlaylistCards: !!hidePlaylistCards,
            hideMembersOnly: !!hideMembersOnly,
            hideAiLabelled: !!hideAiLabelled,
            hideMixPlaylists: !!hideMixPlaylists,
            hideVideoSidebar: !!hideVideoSidebar,
            hideRecommended: !!hideRecommended,
            hideLiveChat: !!hideLiveChat,
            hideVideoInfo: !!hideVideoInfo,
            hideVideoButtonsBar: !!hideVideoButtonsBar,
            hideAskButton: !!hideAskButton,
            hideVideoChannelRow: !!hideVideoChannelRow,
            hideVideoDescription: !!hideVideoDescription,
            hideMerchTicketsOffers: !!hideMerchTicketsOffers,
            hideEndscreenVideowall: !!hideEndscreenVideowall,
            hideEndscreenCards: !!hideEndscreenCards,
            disableAutoplay: !!disableAutoplay,
            skipBlockedAutoplay: !!skipBlockedAutoplay,
            quietBlocking: !!quietBlocking,
            alwaysUseOriginalAudio: !!alwaysUseOriginalAudio,
            disableAnnotations: !!disableAnnotations,
            hideTopHeader: !!hideTopHeader,
            hideNotificationBell: !!hideNotificationBell,
            hideExploreTrending: !!hideExploreTrending,
            hideMoreFromYouTube: !!hideMoreFromYouTube,
            hideSubscriptions: !!hideSubscriptions,
            showQuickBlockButton: showQuickBlockButton !== false,
            showBlockMenuItem: showBlockMenuItem !== false,
            hideSearchShelves: !!hideSearchShelves,
            contentFilters: sanitizedContentFilters,
            categoryFilters: sanitizedCategoryFilters,
            languageFilters: sanitizedLanguageFilters
        };
    }

    function loadSettings() {
        return new Promise(resolve => {
            STORAGE_NAMESPACE?.get([...SETTINGS_KEYS, THEME_KEY, AUTO_BACKUP_KEY, FT_PROFILES_V3_KEY, FT_PROFILES_V4_KEY], result => {
                const profilesV4 = result?.[FT_PROFILES_V4_KEY];
                const hasProfilesV4 = isValidProfilesV4(profilesV4);

                let mainRawKeywords = result.uiKeywords;
                let mainRawChannels = result.filterChannels;

                if (hasProfilesV4) {
                    const activeId = profilesV4.activeProfileId;
                    const activeProfile = safeObject(safeObject(profilesV4.profiles)[activeId]);
                    const main = safeObject(activeProfile.main);
                    mainRawKeywords = Array.isArray(main.keywords) ? main.keywords : mainRawKeywords;
                    mainRawChannels = Array.isArray(main.channels) ? main.channels : mainRawChannels;
                }

                // Load all keywords (user + channel-derived) from storage
                const allKeywords = normalizeKeywords(mainRawKeywords, result.filterKeywords);
                const channels = normalizeChannels(mainRawChannels);

                // Sync keywords with current channel filterAll state (preserves order)
                const keywords = syncFilterAllKeywords(allKeywords, channels);

                // Extract just user keywords for compatibility
                const userKeywords = extractUserKeywords(keywords);

                const activeId = hasProfilesV4 ? profilesV4.activeProfileId : '';
                const activeProfile = hasProfilesV4 ? safeObject(safeObject(profilesV4.profiles)[activeId]) : {};
                const profileSettings = safeObject(activeProfile.settings);

                const readBool = (key, fallback) => {
                    if (Object.prototype.hasOwnProperty.call(profileSettings, key)) {
                        return !!profileSettings[key];
                    }
                    return !!fallback;
                };

                const enabled = Object.prototype.hasOwnProperty.call(profileSettings, 'enabled')
                    ? profileSettings.enabled !== false
                    : (result.enabled !== false);

                // A valid V4 profile is the settings authority. Do not resurrect a
                // stale legacy root hideAllComments value when this profile never
                // explicitly selected Hide All Comments.
                const hideComments = hasProfilesV4
                    ? profileSettings.hideComments === true
                    : result.hideAllComments === true;
                const hasExplicitTheme = isExplicitThemePreference(result?.[THEME_KEY]);
                const theme = resolveThemePreference(result?.[THEME_KEY]);
                // The stored choice, "system" included; no stored choice follows the system too.
                const themePreference = isStoredThemePreference(result?.[THEME_KEY]) ? result[THEME_KEY] : 'system';
                const autoBackupEnabled = Object.prototype.hasOwnProperty.call(profileSettings, 'autoBackupEnabled')
                    ? (profileSettings.autoBackupEnabled === true)
                    : (result?.[AUTO_BACKUP_KEY] === true);

                const effectiveSettings = {
                    autoBackupEnabled,
                    enabled,
                    hideShorts: readBool('hideShorts', !!result.hideAllShorts),
                    hideComments,
                    hideHomeFeed: readBool('hideHomeFeed', !!result.hideHomeFeed),
                    hideSponsoredCards: readBool('hideSponsoredCards', result.hideSponsoredCards !== false),
                    contentOnlyPlayback: hasProfilesV4 ? profileSettings.contentOnlyPlayback !== false : result.contentOnlyPlayback !== false,
                    hidePlayables: readBool('hidePlayables', !!result.hidePlayables),
                    hideWatchPlaylistPanel: readBool('hideWatchPlaylistPanel', !!result.hideWatchPlaylistPanel),
                    hidePlaylistCards: readBool('hidePlaylistCards', !!result.hidePlaylistCards),
                    hideMembersOnly: readBool('hideMembersOnly', !!result.hideMembersOnly),
                    hideAiLabelled: readBool('hideAiLabelled', !!result.hideAiLabelled),
                    hideMixPlaylists: readBool('hideMixPlaylists', !!result.hideMixPlaylists),
                    hideVideoSidebar: readBool('hideVideoSidebar', !!result.hideVideoSidebar),
                    hideRecommended: readBool('hideRecommended', !!result.hideRecommended),
                    hideLiveChat: readBool('hideLiveChat', !!result.hideLiveChat),
                    hideVideoInfo: readBool('hideVideoInfo', !!result.hideVideoInfo),
                    hideVideoButtonsBar: readBool('hideVideoButtonsBar', !!result.hideVideoButtonsBar),
                    hideAskButton: readBool('hideAskButton', !!result.hideAskButton),
                    hideVideoChannelRow: readBool('hideVideoChannelRow', !!result.hideVideoChannelRow),
                    hideVideoDescription: readBool('hideVideoDescription', !!result.hideVideoDescription),
                    hideMerchTicketsOffers: readBool('hideMerchTicketsOffers', !!result.hideMerchTicketsOffers),
                    hideEndscreenVideowall: readBool('hideEndscreenVideowall', !!result.hideEndscreenVideowall),
                    hideEndscreenCards: readBool('hideEndscreenCards', !!result.hideEndscreenCards),
                    disableAutoplay: readBool('disableAutoplay', !!result.disableAutoplay),
                    // A profile or device that never set it keeps the default (on); an app backup has no key.
                    skipBlockedAutoplay: readBool('skipBlockedAutoplay', result.skipBlockedAutoplay !== false),
                    quietBlocking: readBool('quietBlocking', !!result.quietBlocking),
                    alwaysUseOriginalAudio: readBool('alwaysUseOriginalAudio', !!result.alwaysUseOriginalAudio),
                    disableAnnotations: readBool('disableAnnotations', !!result.disableAnnotations),
                    hideTopHeader: readBool('hideTopHeader', !!result.hideTopHeader),
                    hideNotificationBell: readBool('hideNotificationBell', !!result.hideNotificationBell),
                    hideExploreTrending: readBool('hideExploreTrending', !!result.hideExploreTrending),
                    hideMoreFromYouTube: readBool('hideMoreFromYouTube', !!result.hideMoreFromYouTube),
                    hideSubscriptions: readBool('hideSubscriptions', !!result.hideSubscriptions),
                    showQuickBlockButton: readBool('showQuickBlockButton', result.showQuickBlockButton !== false),
                    showBlockMenuItem: readBool('showBlockMenuItem', result.showBlockMenuItem !== false),
                    hideSearchShelves: readBool('hideSearchShelves', !!result.hideSearchShelves)
                };

                if (!hasProfilesV4) {
                    try {
                        const nextProfilesV4 = buildProfilesV4FromLegacyState(result, channels, keywords);
                        STORAGE_NAMESPACE?.set({ [FT_PROFILES_V4_KEY]: nextProfilesV4 }, () => {
                            // ignore
                        });
                    } catch (e) {
                    }
                } else {
                    try {
                        if (activeId && activeProfile && typeof activeProfile === 'object') {
                            const missing = {};
                            let needsWrite = false;
                            for (const [key, value] of Object.entries(effectiveSettings)) {
                                // Unset stays unset, so a backup or sync never turns a default into a choice.
                                if (UNSET_STAYS_UNSET_KEYS.has(key)) continue;
                                if (!Object.prototype.hasOwnProperty.call(profileSettings, key)) {
                                    missing[key] = value;
                                    needsWrite = true;
                                }
                            }

                            if (needsWrite) {
                                const profiles = safeObject(profilesV4.profiles);
                                profiles[activeId] = {
                                    ...activeProfile,
                                    settings: {
                                        ...profileSettings,
                                        ...missing
                                    }
                                };
                                STORAGE_NAMESPACE?.set({
                                    [FT_PROFILES_V4_KEY]: {
                                        ...profilesV4,
                                        schemaVersion: 4,
                                        profiles
                                    }
                                }, () => {
                                    // ignore
                                });
                            }
                        }
                    } catch (e) {
                    }
                }

                // The apps keep Main's content and category filters in profile.main; read them there when
                // this profile's settings have none (as personal_sync.js does).
                const activeMainSurface = safeObject(activeProfile.main);
                const contentFilters = normalizeContentFilters(Object.prototype.hasOwnProperty.call(profileSettings, 'contentFilters')
                    ? profileSettings.contentFilters : activeMainSurface.contentFilters);
                const categoryFilters = safeObject(Object.prototype.hasOwnProperty.call(profileSettings, 'categoryFilters')
                    ? profileSettings.categoryFilters : activeMainSurface.categoryFilters);
                const languageFilters = safeObject(profileSettings.languageFilters);

                resolve({
                    enabled,
                    keywords,
                    userKeywords,
                    channels,
                    hideShorts: effectiveSettings.hideShorts,
                    hideComments,
                    filterComments: false,
                    hideHomeFeed: effectiveSettings.hideHomeFeed,
                    hideSponsoredCards: effectiveSettings.hideSponsoredCards,
                    contentOnlyPlayback: effectiveSettings.contentOnlyPlayback,
                    hidePlayables: effectiveSettings.hidePlayables,
                    hideWatchPlaylistPanel: effectiveSettings.hideWatchPlaylistPanel,
                    hidePlaylistCards: effectiveSettings.hidePlaylistCards,
                    hideMembersOnly: effectiveSettings.hideMembersOnly,
                    hideAiLabelled: effectiveSettings.hideAiLabelled,
                    hideMixPlaylists: effectiveSettings.hideMixPlaylists,
                    hideVideoSidebar: effectiveSettings.hideVideoSidebar,
                    hideRecommended: effectiveSettings.hideRecommended,
                    hideLiveChat: effectiveSettings.hideLiveChat,
                    hideVideoInfo: effectiveSettings.hideVideoInfo,
                    hideVideoButtonsBar: effectiveSettings.hideVideoButtonsBar,
                    hideAskButton: effectiveSettings.hideAskButton,
                    hideVideoChannelRow: effectiveSettings.hideVideoChannelRow,
                    hideVideoDescription: effectiveSettings.hideVideoDescription,
                    hideMerchTicketsOffers: effectiveSettings.hideMerchTicketsOffers,
                    hideEndscreenVideowall: effectiveSettings.hideEndscreenVideowall,
                    hideEndscreenCards: effectiveSettings.hideEndscreenCards,
                    disableAutoplay: effectiveSettings.disableAutoplay,
                    skipBlockedAutoplay: effectiveSettings.skipBlockedAutoplay,
                    quietBlocking: effectiveSettings.quietBlocking,
                    alwaysUseOriginalAudio: effectiveSettings.alwaysUseOriginalAudio,
                    disableAnnotations: effectiveSettings.disableAnnotations,
                    hideTopHeader: effectiveSettings.hideTopHeader,
                    hideNotificationBell: effectiveSettings.hideNotificationBell,
                    hideExploreTrending: effectiveSettings.hideExploreTrending,
                    hideMoreFromYouTube: effectiveSettings.hideMoreFromYouTube,
                    hideSubscriptions: effectiveSettings.hideSubscriptions,
                    showQuickBlockButton: effectiveSettings.showQuickBlockButton,
                    showBlockMenuItem: effectiveSettings.showBlockMenuItem,
                    hideSearchShelves: effectiveSettings.hideSearchShelves,
                    stats: result.stats || { hiddenCount: 0, savedMinutes: 0 },
                    statsBySurface: safeObject(result.statsBySurface),
                    channelMap: result.channelMap || {},
                    theme,
                    themePreference,
                    themeSource: hasExplicitTheme ? 'user' : 'system',
                    autoBackupEnabled,
                    contentFilters,
                    categoryFilters,
                    languageFilters
                });
            });
        });
    }

    function saveSettings(options = {}) {
        const opts = options && typeof options === 'object' ? options : {};
        const hasCategoryFiltersInput = Object.prototype.hasOwnProperty.call(opts, 'categoryFilters');
        const hasLanguageFiltersInput = Object.prototype.hasOwnProperty.call(opts, 'languageFilters');

        const {
            keywords,
            channels,
            enabled,
            hideShorts,
            hideComments,
            hideHomeFeed,
            hideSponsoredCards,
            contentOnlyPlayback,
            hidePlayables,
            hideWatchPlaylistPanel,
            hidePlaylistCards,
            hideMembersOnly,
            hideAiLabelled,
            hideMixPlaylists,
            hideVideoSidebar,
            hideRecommended,
            hideLiveChat,
            hideVideoInfo,
            hideVideoButtonsBar,
            hideAskButton,
            hideVideoChannelRow,
            hideVideoDescription,
            hideMerchTicketsOffers,
            hideEndscreenVideowall,
            hideEndscreenCards,
            disableAutoplay,
            skipBlockedAutoplay,
            quietBlocking,
            alwaysUseOriginalAudio,
            disableAnnotations,
            hideTopHeader,
            hideNotificationBell,
            hideExploreTrending,
            hideMoreFromYouTube,
            hideSubscriptions,
            showQuickBlockButton,
            showBlockMenuItem,
            hideSearchShelves,
            autoBackupEnabled,
            contentFilters,
            categoryFilters,
            languageFilters
        } = opts;

        const sanitizedChannels = sanitizeChannelsList(channels);
        const sanitizedKeywords = syncFilterAllKeywords(keywords, sanitizedChannels);
        const sanitizedContentFilters = normalizeContentFilters(contentFilters);

        return new Promise(resolve => {
            STORAGE_NAMESPACE?.get([FT_PROFILES_V4_KEY, FT_PROFILES_V3_KEY], (existing) => {
                let nextProfilesV4 = null;
                let effectiveCategoryFilters = null;
                let effectiveLanguageFilters = null;
                try {
                    const existingV4 = existing?.[FT_PROFILES_V4_KEY];
                    if (isValidProfilesV4(existingV4)) {
                        const profiles = safeObject(existingV4.profiles);
                        const activeId = existingV4.activeProfileId;
                        const activeProfile = safeObject(profiles[activeId]);
                        const existingKids = safeObject(activeProfile.kids);

                        const existingSettings = safeObject(activeProfile.settings);
                        const existingCategoryFilters = safeObject(existingSettings.categoryFilters);
                        effectiveCategoryFilters = hasCategoryFiltersInput
                            ? safeObject(categoryFilters)
                            : existingCategoryFilters;
                        const existingLanguageFilters = safeObject(existingSettings.languageFilters);
                        effectiveLanguageFilters = hasLanguageFiltersInput
                            ? safeObject(languageFilters)
                            : existingLanguageFilters;

                        const compiledSettings = buildCompiledSettings({
                            keywords: sanitizedKeywords,
                            channels: sanitizedChannels,
                            enabled,
                            hideShorts,
                            hideComments,
                            hideHomeFeed,
                            hideSponsoredCards,
                            contentOnlyPlayback,
                            hidePlayables,
                            hideWatchPlaylistPanel,
                            hidePlaylistCards,
                            hideMembersOnly,
                            hideAiLabelled,
                            hideMixPlaylists,
                            hideVideoSidebar,
                            hideRecommended,
                            hideLiveChat,
                            hideVideoInfo,
                            hideVideoButtonsBar,
                            hideAskButton,
                            hideVideoChannelRow,
                            hideVideoDescription,
                            hideMerchTicketsOffers,
                            hideEndscreenVideowall,
                            hideEndscreenCards,
                            disableAutoplay,
                            skipBlockedAutoplay,
                            quietBlocking,
                            alwaysUseOriginalAudio,
                            disableAnnotations,
                            hideTopHeader,
                            hideNotificationBell,
                            hideExploreTrending,
                            hideMoreFromYouTube,
                            hideSubscriptions,
                            showQuickBlockButton,
                            showBlockMenuItem,
                            hideSearchShelves,
                            contentFilters: sanitizedContentFilters,
                            categoryFilters: effectiveCategoryFilters,
                            languageFilters: effectiveLanguageFilters
                        });

                        const payload = {
                            enabled: compiledSettings.enabled,
                            uiKeywords: sanitizedKeywords,
                            filterKeywords: compiledSettings.filterKeywords,
                            filterKeywordsComments: compiledSettings.filterKeywordsComments,
                            filterChannels: compiledSettings.filterChannels,
                            hideAllShorts: compiledSettings.hideAllShorts,
                            hideAllComments: compiledSettings.hideAllComments,
                            hideHomeFeed: compiledSettings.hideHomeFeed,
                            hideSponsoredCards: compiledSettings.hideSponsoredCards,
                            contentOnlyPlayback: compiledSettings.contentOnlyPlayback,
                            hidePlayables: compiledSettings.hidePlayables,
                            hideWatchPlaylistPanel: compiledSettings.hideWatchPlaylistPanel,
                            hidePlaylistCards: compiledSettings.hidePlaylistCards,
                            hideMembersOnly: compiledSettings.hideMembersOnly,
                            hideAiLabelled: compiledSettings.hideAiLabelled,
                            hideMixPlaylists: compiledSettings.hideMixPlaylists,
                            hideVideoSidebar: compiledSettings.hideVideoSidebar,
                            hideRecommended: compiledSettings.hideRecommended,
                            hideLiveChat: compiledSettings.hideLiveChat,
                            hideVideoInfo: compiledSettings.hideVideoInfo,
                            hideVideoButtonsBar: compiledSettings.hideVideoButtonsBar,
                            hideAskButton: compiledSettings.hideAskButton,
                            hideVideoChannelRow: compiledSettings.hideVideoChannelRow,
                            hideVideoDescription: compiledSettings.hideVideoDescription,
                            hideMerchTicketsOffers: compiledSettings.hideMerchTicketsOffers,
                            hideEndscreenVideowall: compiledSettings.hideEndscreenVideowall,
                            hideEndscreenCards: compiledSettings.hideEndscreenCards,
                            disableAutoplay: compiledSettings.disableAutoplay,
                            skipBlockedAutoplay: compiledSettings.skipBlockedAutoplay,
                            quietBlocking: compiledSettings.quietBlocking,
                            alwaysUseOriginalAudio: compiledSettings.alwaysUseOriginalAudio,
                            disableAnnotations: compiledSettings.disableAnnotations,
                            hideTopHeader: compiledSettings.hideTopHeader,
                            hideNotificationBell: compiledSettings.hideNotificationBell,
                            hideExploreTrending: compiledSettings.hideExploreTrending,
                            hideMoreFromYouTube: compiledSettings.hideMoreFromYouTube,
                            hideSubscriptions: compiledSettings.hideSubscriptions,
                            showQuickBlockButton: compiledSettings.showQuickBlockButton,
                            showBlockMenuItem: compiledSettings.showBlockMenuItem,
                            hideSearchShelves: compiledSettings.hideSearchShelves,
                            [AUTO_BACKUP_KEY]: autoBackupEnabled === true
                        };

                        const nextSettings = {
                            ...existingSettings,
                            autoBackupEnabled: autoBackupEnabled === true,
                            enabled: compiledSettings.enabled,
                            hideShorts: compiledSettings.hideAllShorts,
                            hideComments: compiledSettings.hideAllComments,
                            hideHomeFeed: compiledSettings.hideHomeFeed,
                            hideSponsoredCards: compiledSettings.hideSponsoredCards,
                            contentOnlyPlayback: compiledSettings.contentOnlyPlayback,
                            hidePlayables: compiledSettings.hidePlayables,
                            hideWatchPlaylistPanel: compiledSettings.hideWatchPlaylistPanel,
                            hidePlaylistCards: compiledSettings.hidePlaylistCards,
                            hideMembersOnly: compiledSettings.hideMembersOnly,
                            hideAiLabelled: compiledSettings.hideAiLabelled,
                            hideMixPlaylists: compiledSettings.hideMixPlaylists,
                            hideVideoSidebar: compiledSettings.hideVideoSidebar,
                            hideRecommended: compiledSettings.hideRecommended,
                            hideLiveChat: compiledSettings.hideLiveChat,
                            hideVideoInfo: compiledSettings.hideVideoInfo,
                            hideVideoButtonsBar: compiledSettings.hideVideoButtonsBar,
                            hideAskButton: compiledSettings.hideAskButton,
                            hideVideoChannelRow: compiledSettings.hideVideoChannelRow,
                            hideVideoDescription: compiledSettings.hideVideoDescription,
                            hideMerchTicketsOffers: compiledSettings.hideMerchTicketsOffers,
                            hideEndscreenVideowall: compiledSettings.hideEndscreenVideowall,
                            hideEndscreenCards: compiledSettings.hideEndscreenCards,
                            disableAutoplay: compiledSettings.disableAutoplay,
                            skipBlockedAutoplay: compiledSettings.skipBlockedAutoplay,
                            quietBlocking: compiledSettings.quietBlocking,
                            alwaysUseOriginalAudio: compiledSettings.alwaysUseOriginalAudio,
                            disableAnnotations: compiledSettings.disableAnnotations,
                            hideTopHeader: compiledSettings.hideTopHeader,
                            hideNotificationBell: compiledSettings.hideNotificationBell,
                            hideExploreTrending: compiledSettings.hideExploreTrending,
                            hideMoreFromYouTube: compiledSettings.hideMoreFromYouTube,
                            hideSubscriptions: compiledSettings.hideSubscriptions,
                            showQuickBlockButton: compiledSettings.showQuickBlockButton,
                            showBlockMenuItem: compiledSettings.showBlockMenuItem,
                            hideSearchShelves: compiledSettings.hideSearchShelves,
                            contentFilters: sanitizedContentFilters,
                            categoryFilters: effectiveCategoryFilters,
                            languageFilters: effectiveLanguageFilters
                        };

                        const existingMain = safeObject(activeProfile.main);
                        const mainMode = existingMain.mode === 'whitelist' ? 'whitelist' : 'blocklist';
                        const nextMainProfile = {
                            ...existingMain,
                            channels: sanitizedChannels,
                            keywords: sanitizedKeywords
                        };
                        if (mainMode === 'blocklist') {
                            nextMainProfile.blockedChannels = sanitizedChannels;
                            nextMainProfile.blockedKeywords = sanitizedKeywords;
                        }

                        profiles[activeId] = {
                            ...activeProfile,
                            name: typeof activeProfile.name === 'string' ? activeProfile.name : 'Default',
                            settings: nextSettings,
                            main: nextMainProfile,
                            kids: {
                                ...existingKids,
                                mode: (typeof existingKids.mode === 'string' && existingKids.mode === 'whitelist') ? 'whitelist' : 'blocklist',
                                strictMode: existingKids.strictMode !== false,
                                blockedChannels: safeArray(existingKids.blockedChannels),
                                blockedKeywords: safeArray(existingKids.blockedKeywords)
                            }
                        };

                        nextProfilesV4 = {
                            ...existingV4,
                            schemaVersion: 4,
                            profiles
                        };

                        payload[FT_PROFILES_V4_KEY] = nextProfilesV4;
                        STORAGE_NAMESPACE?.set(payload, () => {
                            const error = chrome.runtime?.lastError || null;
                            resolve({ compiledSettings, error });
                        });
                        return;
                    }

                    // No profiles v4: fall back to legacy migration path.
                    // In this mode we cannot reliably preserve categoryFilters.
                    const compiledSettings = buildCompiledSettings({
                        keywords: sanitizedKeywords,
                        channels: sanitizedChannels,
                        enabled,
                        hideShorts,
                        hideComments,
                        hideHomeFeed,
                        hideSponsoredCards,
                        contentOnlyPlayback,
                        hidePlayables,
                        hideWatchPlaylistPanel,
                        hidePlaylistCards,
                        hideMembersOnly,
                        hideAiLabelled,
                        hideMixPlaylists,
                        hideVideoSidebar,
                        hideRecommended,
                        hideLiveChat,
                        hideVideoInfo,
                        hideVideoButtonsBar,
                        hideAskButton,
                        hideVideoChannelRow,
                        hideVideoDescription,
                        hideMerchTicketsOffers,
                        hideEndscreenVideowall,
                        hideEndscreenCards,
                        disableAutoplay,
                        skipBlockedAutoplay,
                        quietBlocking,
                        alwaysUseOriginalAudio,
                        disableAnnotations,
                        hideTopHeader,
                        hideNotificationBell,
                        hideExploreTrending,
                        hideMoreFromYouTube,
                        hideSubscriptions,
                        showQuickBlockButton,
                        showBlockMenuItem,
                        hideSearchShelves,
                        contentFilters: sanitizedContentFilters,
                        categoryFilters: safeObject(categoryFilters),
                        languageFilters: safeObject(languageFilters)
                    });

                    const payload = {
                        enabled: compiledSettings.enabled,
                        uiKeywords: sanitizedKeywords,
                        filterKeywords: compiledSettings.filterKeywords,
                        filterKeywordsComments: compiledSettings.filterKeywordsComments,
                        filterChannels: compiledSettings.filterChannels,
                        hideAllShorts: compiledSettings.hideAllShorts,
                        hideAllComments: compiledSettings.hideAllComments,
                        hideHomeFeed: compiledSettings.hideHomeFeed,
                        hideSponsoredCards: compiledSettings.hideSponsoredCards,
                        contentOnlyPlayback: compiledSettings.contentOnlyPlayback,
                        hidePlayables: compiledSettings.hidePlayables,
                        hideWatchPlaylistPanel: compiledSettings.hideWatchPlaylistPanel,
                        hidePlaylistCards: compiledSettings.hidePlaylistCards,
                        hideMembersOnly: compiledSettings.hideMembersOnly,
                        hideAiLabelled: compiledSettings.hideAiLabelled,
                        hideMixPlaylists: compiledSettings.hideMixPlaylists,
                        hideVideoSidebar: compiledSettings.hideVideoSidebar,
                        hideRecommended: compiledSettings.hideRecommended,
                        hideLiveChat: compiledSettings.hideLiveChat,
                        hideVideoInfo: compiledSettings.hideVideoInfo,
                        hideVideoButtonsBar: compiledSettings.hideVideoButtonsBar,
                        hideAskButton: compiledSettings.hideAskButton,
                        hideVideoChannelRow: compiledSettings.hideVideoChannelRow,
                        hideVideoDescription: compiledSettings.hideVideoDescription,
                        hideMerchTicketsOffers: compiledSettings.hideMerchTicketsOffers,
                        hideEndscreenVideowall: compiledSettings.hideEndscreenVideowall,
                        hideEndscreenCards: compiledSettings.hideEndscreenCards,
                        disableAutoplay: compiledSettings.disableAutoplay,
                        skipBlockedAutoplay: compiledSettings.skipBlockedAutoplay,
                        quietBlocking: compiledSettings.quietBlocking,
                        alwaysUseOriginalAudio: compiledSettings.alwaysUseOriginalAudio,
                        disableAnnotations: compiledSettings.disableAnnotations,
                        hideTopHeader: compiledSettings.hideTopHeader,
                        hideNotificationBell: compiledSettings.hideNotificationBell,
                        hideExploreTrending: compiledSettings.hideExploreTrending,
                        hideMoreFromYouTube: compiledSettings.hideMoreFromYouTube,
                        hideSubscriptions: compiledSettings.hideSubscriptions,
                        showQuickBlockButton: compiledSettings.showQuickBlockButton,
                        showBlockMenuItem: compiledSettings.showBlockMenuItem,
                        hideSearchShelves: compiledSettings.hideSearchShelves,
                        contentFilters: compiledSettings.contentFilters,
                        categoryFilters: compiledSettings.categoryFilters,
                        languageFilters: compiledSettings.languageFilters,
                        [AUTO_BACKUP_KEY]: autoBackupEnabled === true
                    };

                    try {
                        const legacyStorage = {
                            ...safeObject(existing),
                            enabled: compiledSettings.enabled,
                            hideAllShorts: compiledSettings.hideAllShorts,
                            hideAllComments: compiledSettings.hideAllComments,
                            hideHomeFeed: compiledSettings.hideHomeFeed,
                            hideSponsoredCards: compiledSettings.hideSponsoredCards,
                            contentOnlyPlayback: compiledSettings.contentOnlyPlayback,
                            hidePlayables: compiledSettings.hidePlayables,
                            hideWatchPlaylistPanel: compiledSettings.hideWatchPlaylistPanel,
                            hidePlaylistCards: compiledSettings.hidePlaylistCards,
                            hideMembersOnly: compiledSettings.hideMembersOnly,
                            hideAiLabelled: compiledSettings.hideAiLabelled,
                            hideMixPlaylists: compiledSettings.hideMixPlaylists,
                            hideVideoSidebar: compiledSettings.hideVideoSidebar,
                            hideRecommended: compiledSettings.hideRecommended,
                            hideLiveChat: compiledSettings.hideLiveChat,
                            hideVideoInfo: compiledSettings.hideVideoInfo,
                            hideVideoButtonsBar: compiledSettings.hideVideoButtonsBar,
                            hideAskButton: compiledSettings.hideAskButton,
                            hideVideoChannelRow: compiledSettings.hideVideoChannelRow,
                            hideVideoDescription: compiledSettings.hideVideoDescription,
                            hideMerchTicketsOffers: compiledSettings.hideMerchTicketsOffers,
                            hideEndscreenVideowall: compiledSettings.hideEndscreenVideowall,
                            hideEndscreenCards: compiledSettings.hideEndscreenCards,
                            disableAutoplay: compiledSettings.disableAutoplay,
                            skipBlockedAutoplay: compiledSettings.skipBlockedAutoplay,
                            quietBlocking: compiledSettings.quietBlocking,
                            alwaysUseOriginalAudio: compiledSettings.alwaysUseOriginalAudio,
                            disableAnnotations: compiledSettings.disableAnnotations,
                            hideTopHeader: compiledSettings.hideTopHeader,
                            hideNotificationBell: compiledSettings.hideNotificationBell,
                            hideExploreTrending: compiledSettings.hideExploreTrending,
                            hideMoreFromYouTube: compiledSettings.hideMoreFromYouTube,
                            hideSubscriptions: compiledSettings.hideSubscriptions,
                            showQuickBlockButton: compiledSettings.showQuickBlockButton,
                            showBlockMenuItem: compiledSettings.showBlockMenuItem,
                            hideSearchShelves: compiledSettings.hideSearchShelves,
                            [FT_PROFILES_V3_KEY]: existing?.[FT_PROFILES_V3_KEY]
                        };
                        payload[FT_PROFILES_V4_KEY] = buildProfilesV4FromLegacyState(legacyStorage, sanitizedChannels, sanitizedKeywords);
                    } catch (e) {
                    }

                    STORAGE_NAMESPACE?.set(payload, () => {
                        const error = chrome.runtime?.lastError || null;
                        resolve({ compiledSettings, error });
                    });
                } catch (e) {
                    const compiledSettings = buildCompiledSettings({
                        keywords: sanitizedKeywords,
                        channels: sanitizedChannels,
                        enabled,
                        hideShorts,
                        hideComments,
                        hideHomeFeed,
                        hideSponsoredCards,
                        contentOnlyPlayback,
                        hidePlayables,
                        hideWatchPlaylistPanel,
                        hidePlaylistCards,
                        hideMembersOnly,
                        hideAiLabelled,
                        hideMixPlaylists,
                        hideVideoSidebar,
                        hideRecommended,
                        hideLiveChat,
                        hideVideoInfo,
                        hideVideoButtonsBar,
                        hideAskButton,
                        hideVideoChannelRow,
                        hideVideoDescription,
                        hideMerchTicketsOffers,
                        hideEndscreenVideowall,
                        hideEndscreenCards,
                        disableAutoplay,
                        skipBlockedAutoplay,
                        quietBlocking,
                        alwaysUseOriginalAudio,
                        disableAnnotations,
                        hideTopHeader,
                        hideNotificationBell,
                        hideExploreTrending,
                        hideMoreFromYouTube,
                        hideSubscriptions,
                        showQuickBlockButton,
                        showBlockMenuItem,
                        hideSearchShelves,
                        contentFilters: sanitizedContentFilters,
                        categoryFilters: safeObject(categoryFilters),
                        languageFilters: safeObject(languageFilters)
                    });
                    resolve({ compiledSettings, error: e });
                }
            });
        });
    }

    function applyThemePreference(theme) {
        const normalized = resolveThemePreference(theme);
        if (typeof document !== 'undefined') {
            document.documentElement.setAttribute('data-theme', normalized);
        }
        return normalized;
    }

    function getThemePreference() {
        return new Promise(resolve => {
            STORAGE_NAMESPACE?.get([THEME_KEY], result => {
                resolve(resolveThemePreference(result?.[THEME_KEY]));
            });
        });
    }

    function setThemePreference(theme) {
        // "system" is stored as itself; anything else unknown is stored as the theme it resolves to.
        const stored = isStoredThemePreference(theme) ? theme : resolveThemePreference(theme);
        const normalized = resolveThemePreference(stored);
        return new Promise(resolve => {
            STORAGE_NAMESPACE?.set({ [THEME_KEY]: stored }, () => resolve(normalized));
        });
    }

    // With "Follow system" stored, an open page follows the OS theme as it changes.
    function watchSystemTheme() {
        try {
            const query = global?.matchMedia?.('(prefers-color-scheme: dark)');
            if (!query || typeof query.addEventListener !== 'function' || typeof document === 'undefined') return;
            query.addEventListener('change', () => {
                STORAGE_NAMESPACE?.get([THEME_KEY], result => {
                    if (isExplicitThemePreference(result?.[THEME_KEY])) return;
                    applyThemePreference(result?.[THEME_KEY]);
                });
            });
        } catch (e) {
        }
    }
    watchSystemTheme();

    function isSettingsChange(changes) {
        return Object.keys(changes).some(key => SETTINGS_CHANGE_KEYS.has(key));
    }

    function isThemeChange(changes) {
        return Object.prototype.hasOwnProperty.call(changes, THEME_KEY);
    }

    function getThemeFromChange(changes) {
        if (!isThemeChange(changes)) return null;
        const newValue = changes[THEME_KEY]?.newValue;
        return resolveThemePreference(newValue);
    }

    global.FilterTubeSettings = {
        STORAGE_KEYS: SETTINGS_KEYS,
        THEME_KEY,
        AUTO_BACKUP_KEY,
        normalizeKeywords,
        normalizeChannels,
        compileKeywords,
        extractUserKeywords,
        syncFilterAllKeywords,
        getChannelDerivedKey,
        getChannelKeywordWord,
        buildCompiledSettings,
        loadSettings,
        saveSettings,
        applyThemePreference,
        getSystemThemePreference,
        isStoredThemePreference,
        resolveThemePreference,
        getThemePreference,
        setThemePreference,
        isSettingsChange,
        isThemeChange,
        getThemeFromChange
    };
})(typeof window !== 'undefined' ? window : this);
