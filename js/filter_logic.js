// js/filter_logic.js - Comprehensive YouTube content filtering logic
// FilterTube - Independent implementation inspired by data interception concepts

(function () {
    'use strict';

    // Idempotency guard
    if (window.filterTubeLogicHasRun) {
        try {
            if (window.__filtertubeDebug || document.documentElement?.getAttribute('data-filtertube-debug') === 'true') {
                console.debug('FilterTube (FilterLogic): Already initialized, skipping');
            }
        } catch (e) {
        }
        return; // Now legal because it's inside a function
    }
    window.filterTubeLogicHasRun = true;

    // A keyword rule for logs as the user wrote it ("AI" (exact word)), never its compiled pattern.
    function keywordRuleLabel(regex) {
        try {
            const label = window.FilterTubeIdentity?.keywordRuleLabel?.(regex);
            if (label) return label;
        } catch (e) {
        }
        return 'a blocked word';
    }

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
                console.warn('[FilterTube Perf]', stage, JSON.stringify(details));
            } catch (e) {
            }
        }
    };

    // Debug logging with sequence numbers and bridge relay
    let filterLogicDebugSequence = 0;
    function postLogToBridge(level, ...args) {
        if (level === 'log' && !window.__filtertubeDebug) {
            return;
        }
        filterLogicDebugSequence++;
        console[level](`[${filterLogicDebugSequence}] FilterTube (FilterLogic):`, ...args);

        // Relay to content_bridge for extension console visibility
        try {
            window.postMessage({
                type: 'FilterTube_FilterLogicToBridge_Log',
                payload: {
                    level: level,
                    message: args,
                    seq: filterLogicDebugSequence
                },
                source: 'filter_logic'
            }, '*');
        } catch (e) {
            // Don't let relay failures break functionality
        }
    }

    postLogToBridge('log', 'filter_logic.js loaded and initializing FilterTubeEngine');

    const pendingVideoChannelUpdates = [];
    const seenVideoChannelUpdates = new Map();
    let pendingVideoChannelFlush = null;
    const AUTOPLAY_ENDPOINT_KEYS = new Set(['autoplayVideo', 'nextButtonVideo', 'previousButtonVideo']);
    const AUTOPLAY_POOL_RENDERERS = new Set(['compactVideoRenderer', 'videoWithContextRenderer', 'lockupViewModel']);
    const BLOCKTUBE_CHANNEL_NAME_SOURCE = 'blocktube-channel-name';
    const BLOCKTUBE_CHANNEL_NAME_BOUNDARY = "[ \n\r\t!@#$%^&*()_\\-=+\\[\\]\\\\\\|;:'\",\\.\\/<>\\?`~:]+";
    const blockTubeChannelNameRegexCache = new WeakMap();

    function isBlockTubeChannelNameRule(entry) {
        return Boolean(entry && typeof entry === 'object' && entry.source === BLOCKTUBE_CHANNEL_NAME_SOURCE);
    }

    function getBlockTubeChannelNameRegex(entry) {
        if (!isBlockTubeChannelNameRule(entry)) return null;
        const cached = blockTubeChannelNameRegexCache.get(entry);
        if (cached !== undefined) return cached;

        const raw = (typeof entry.originalInput === 'string' ? entry.originalInput : entry.name || '').trim();
        if (!raw) {
            blockTubeChannelNameRegexCache.set(entry, null);
            return null;
        }

        let pattern = '';
        let flags = 'i';
        const regexLiteral = raw.match(/^\/((?:\\.|[^/])+)\/([gimsuy]*)$/);
        if (regexLiteral) {
            pattern = regexLiteral[1];
            flags = regexLiteral[2] || '';
        } else {
            const escaped = raw.replace(/[\\^$*+?.()|[\]{}]/g, '\\$&');
            pattern = `(^|${BLOCKTUBE_CHANNEL_NAME_BOUNDARY})(${escaped})(${BLOCKTUBE_CHANNEL_NAME_BOUNDARY}|$)`;
        }

        let compiled = null;
        try {
            compiled = new RegExp(pattern, flags);
        } catch (e) {
            compiled = null;
        }
        blockTubeChannelNameRegexCache.set(entry, compiled);
        return compiled;
    }

    function matchesBlockTubeChannelNameRule(entry, channelInfo) {
        const regex = getBlockTubeChannelNameRegex(entry);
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

    function hasAutoplayEndpointKey(obj) {
        if (!obj || typeof obj !== 'object') return false;
        for (const key of AUTOPLAY_ENDPOINT_KEYS) {
            if (obj[key] && typeof obj[key] === 'object') return true;
        }
        return false;
    }

    function queueVideoChannelMapping(videoId, channelId) {
        if (!videoId || typeof videoId !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return;
        if (!channelId || typeof channelId !== 'string' || !channelId.startsWith('UC')) return;

        const key = `${videoId}:${channelId}`;
        if (seenVideoChannelUpdates.has(key)) return;
        seenVideoChannelUpdates.set(key, Date.now());

        if (seenVideoChannelUpdates.size > 4000) {
            const keys = Array.from(seenVideoChannelUpdates.keys());
            keys.slice(0, 1000).forEach(k => seenVideoChannelUpdates.delete(k));
        }

        pendingVideoChannelUpdates.push({ videoId, channelId });

        if (pendingVideoChannelFlush) return;
        pendingVideoChannelFlush = setTimeout(() => {
            pendingVideoChannelFlush = null;
            if (pendingVideoChannelUpdates.length === 0) return;

            const batch = pendingVideoChannelUpdates.splice(0, pendingVideoChannelUpdates.length);
            try {
                window.postMessage({
                    type: 'FilterTube_UpdateVideoChannelMap',
                    payload: batch,
                    source: 'filter_logic'
                }, '*');
            } catch (e) {
                // ignore
            }
        }, 50);
    }

    const pendingVideoMetaUpdates = [];
    const seenVideoMetaUpdates = new Map();
    let pendingVideoMetaFlush = null;

    function normalizeVideoLanguageCode(value) {
        const raw = typeof value === 'string' ? value.trim().replace(/_/g, '-') : '';
        if (!raw) return '';
        const parts = raw.split('-').filter(Boolean);
        if (parts.length === 0 || !/^[A-Za-z]{2,3}$/.test(parts[0])) return '';
        const legacyBaseMap = { iw: 'he', in: 'id', ji: 'yi' };
        const base = legacyBaseMap[parts[0].toLowerCase()] || parts[0].toLowerCase();
        return [base, ...parts.slice(1)].join('-');
    }

    function inferVideoLanguageFromPlayerMetadata(playerResponse) {
        const details = playerResponse?.videoDetails || {};
        const microformat = playerResponse?.microformat?.playerMicroformatRenderer || {};
        const text = [
            details.title,
            details.shortDescription,
            ...(Array.isArray(details.keywords) ? details.keywords : []),
            microformat?.title?.simpleText,
            microformat?.description?.simpleText
        ].filter(value => typeof value === 'string' && value.trim()).join('\n');
        if (!text) return null;

        const count = regex => (text.match(regex) || []).length;
        const letters = count(/\p{L}/gu);
        if (letters < 4) return null;
        const dominant = (regex, minimum = 4) => {
            const matches = count(regex);
            return matches >= minimum && matches / letters >= 0.2;
        };

        if (dominant(/\p{Script=Hiragana}|\p{Script=Katakana}/gu)) return { code: 'ja', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Hangul}/gu)) return { code: 'ko', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Han}/gu)) return { code: 'zh', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Thai}/gu)) return { code: 'th', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Hebrew}/gu)) return { code: 'he', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Bengali}/gu)) return { code: 'bn', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Gurmukhi}/gu)) return { code: 'pa', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Tamil}/gu)) return { code: 'ta', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Telugu}/gu)) return { code: 'te', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Malayalam}/gu)) return { code: 'ml', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Kannada}/gu)) return { code: 'kn', source: 'player-metadata-script' };
        if (dominant(/\p{Script=Cyrillic}/gu)) {
            if (/[іїєґ]/iu.test(text)) return { code: 'uk', source: 'player-metadata-script' };
            if (/[ыэёъ]/iu.test(text) || /\b(?:русск(?:ая|ий|ое|ую)|между|нами|музык[аи])\b/iu.test(text)) {
                return { code: 'ru', source: 'player-metadata-script' };
            }
        }
        return null;
    }

    function extractDefaultAudioFormatLanguage(playerResponse) {
        const formats = [
            ...(Array.isArray(playerResponse?.streamingData?.formats) ? playerResponse.streamingData.formats : []),
            ...(Array.isArray(playerResponse?.streamingData?.adaptiveFormats) ? playerResponse.streamingData.adaptiveFormats : [])
        ];
        const tracks = formats
            .map(format => format?.audioTrack)
            .filter(track => track && typeof track === 'object');
        const original = tracks.find(track => track.audioIsDefault === true && track.isAutoDubbed !== true)
            || tracks.find(track => track.isAutoDubbed !== true && /\boriginal\b/i.test(String(track.displayName || '')))
            || tracks.find(track => track.audioIsDefault === true);
        const rawId = typeof original?.id === 'string' ? original.id.trim().replace(/\.\d+$/, '') : '';
        return normalizeVideoLanguageCode(rawId);
    }

    function extractVideoLanguageFromPlayerResponse(playerResponse) {
        const defaultAudioCode = extractDefaultAudioFormatLanguage(playerResponse);
        if (defaultAudioCode) {
            return {
                languageCode: defaultAudioCode,
                languageSource: 'default-audio-format',
                languageConfidence: 'high'
            };
        }
        const renderer = playerResponse?.captions?.playerCaptionsTracklistRenderer;
        const captionTracks = Array.isArray(renderer?.captionTracks) ? renderer.captionTracks : [];
        const audioTracks = Array.isArray(renderer?.audioTracks) ? renderer.audioTracks : [];
        if (captionTracks.length === 0) {
            const inferred = inferVideoLanguageFromPlayerMetadata(playerResponse);
            if (inferred) {
                return { languageCode: inferred.code, languageSource: inferred.source, languageConfidence: 'medium' };
            }
            return { languageCode: 'und', languageSource: 'player-unavailable-v2', languageConfidence: 'unknown' };
        }
        const defaultAudioIndex = Number.isInteger(renderer?.defaultAudioTrackIndex) ? renderer.defaultAudioTrackIndex : 0;
        const audioTrack = audioTracks[defaultAudioIndex] || audioTracks[0] || null;
        const defaultCaptionIndex = Number.isInteger(audioTrack?.defaultCaptionTrackIndex)
            ? audioTrack.defaultCaptionTrackIndex
            : -1;
        const defaultCaption = defaultCaptionIndex >= 0 ? captionTracks[defaultCaptionIndex] : null;
        const defaultCode = normalizeVideoLanguageCode(defaultCaption?.languageCode);
        if (defaultCode) {
            return {
                languageCode: defaultCode,
                languageSource: defaultCaption?.kind === 'asr' ? 'default-asr-track' : 'default-caption-track',
                languageConfidence: 'high'
            };
        }
        const linkedIndices = Array.isArray(audioTrack?.captionTrackIndices)
            ? audioTrack.captionTrackIndices.filter(index => Number.isInteger(index))
            : captionTracks.map((_, index) => index);
        const linkedTracks = linkedIndices.map(index => captionTracks[index]).filter(Boolean);
        const asrCodes = Array.from(new Set(linkedTracks
            .filter(track => track?.kind === 'asr')
            .map(track => normalizeVideoLanguageCode(track?.languageCode))
            .filter(Boolean)));
        if (asrCodes.length === 1) {
            return { languageCode: asrCodes[0], languageSource: 'unique-asr-track', languageConfidence: 'high' };
        }
        const linkedCodes = Array.from(new Set(linkedTracks
            .map(track => normalizeVideoLanguageCode(track?.languageCode))
            .filter(Boolean)));
        if (linkedCodes.length === 1) {
            return { languageCode: linkedCodes[0], languageSource: 'single-caption-track', languageConfidence: 'medium' };
        }
        return { languageCode: 'und', languageSource: 'ambiguous-caption-tracks', languageConfidence: 'unknown' };
    }

    function queueVideoMetaMapping(videoId, meta) {
        if (!videoId || typeof videoId !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return;
        if (!meta || typeof meta !== 'object') return;

        const lengthSeconds = meta.lengthSeconds;
        const viewCount = (typeof meta.viewCount === 'string' || typeof meta.viewCount === 'number')
            && /^\d+$/.test(String(meta.viewCount)) && Number.isSafeInteger(Number(meta.viewCount)) ? String(meta.viewCount) : null;
        const publishDate = meta.publishDate;
        const uploadDate = meta.uploadDate;
        const category = meta.category;
        const languageCode = normalizeVideoLanguageCode(meta.languageCode) || (meta.languageCode === 'und' ? 'und' : '');
        const languageSource = typeof meta.languageSource === 'string' ? meta.languageSource.trim() : '';
        const languageConfidence = ['high', 'medium', 'unknown'].includes(meta.languageConfidence)
            ? meta.languageConfidence
            : '';
        const title = typeof meta.title === 'string' ? meta.title.trim() : '';
        const channelId = typeof meta.channelId === 'string' && /^UC[a-zA-Z0-9_-]{22}$/.test(meta.channelId.trim())
            ? meta.channelId.trim()
            : '';
        const channelName = typeof meta.channelName === 'string' ? meta.channelName.trim() : '';
        const channelHandle = typeof meta.channelHandle === 'string' ? meta.channelHandle.trim() : '';
        const identityVerified = meta.identityVerified === true;
        const textVerified = meta.textVerified === true;
        const shortDescription = typeof meta.shortDescription === 'string' ? meta.shortDescription.trim() : '';
        const keywords = Array.isArray(meta.keywords)
            ? meta.keywords.map(value => typeof value === 'string' ? value.trim() : '').filter(Boolean)
            : [];
        const hasAny = Boolean(
            viewCount !== null
            || (typeof lengthSeconds === 'number' && Number.isFinite(lengthSeconds) && lengthSeconds > 0)
            || (typeof lengthSeconds === 'string' && /^\d+$/.test(lengthSeconds.trim()))
            || (typeof publishDate === 'string' && publishDate.trim())
            || (typeof uploadDate === 'string' && uploadDate.trim())
            || (typeof category === 'string' && category.trim())
            || languageCode
            || identityVerified
            || textVerified
            || shortDescription
            || keywords.length > 0
        );
        if (!hasAny) return;

        const signature = [
            videoId,
            viewCount ?? '',
            typeof meta.isLive === 'boolean' ? String(meta.isLive) : '',
            (typeof lengthSeconds === 'number' ? String(lengthSeconds) : (typeof lengthSeconds === 'string' ? lengthSeconds.trim() : '')),
            (typeof publishDate === 'string' ? publishDate.trim() : ''),
            (typeof uploadDate === 'string' ? uploadDate.trim() : ''),
            (typeof category === 'string' ? category.trim() : ''),
            languageCode,
            languageSource,
            languageConfidence,
            title,
            channelId,
            channelName,
            channelHandle,
            identityVerified ? 'identity-verified' : '',
            textVerified ? 'text-verified' : '',
            shortDescription,
            keywords.join('\u0001')
        ].join('|');
        if (seenVideoMetaUpdates.has(signature)) return;
        seenVideoMetaUpdates.set(signature, Date.now());

        if (seenVideoMetaUpdates.size > 6000) {
            const keys = Array.from(seenVideoMetaUpdates.keys());
            keys.slice(0, 1500).forEach(k => seenVideoMetaUpdates.delete(k));
        }

        pendingVideoMetaUpdates.push({
            videoId,
            ...(viewCount !== null ? { viewCount } : {}),
            ...(typeof meta.isLive === 'boolean' ? { isLive: meta.isLive } : {}),
            lengthSeconds,
            publishDate,
            uploadDate,
            category,
            languageCode,
            languageSource,
            languageConfidence,
            ...(title ? { title } : {}),
            ...(channelId ? { channelId } : {}),
            ...(channelName ? { channelName } : {}),
            ...(channelHandle ? { channelHandle } : {}),
            ...(identityVerified ? { identityVerified: true } : {}),
            ...(textVerified ? { textVerified: true } : {}),
            ...(shortDescription ? { shortDescription } : {}),
            ...(keywords.length > 0 ? { keywords } : {})
        });

        if (pendingVideoMetaFlush) return;
        pendingVideoMetaFlush = setTimeout(() => {
            pendingVideoMetaFlush = null;
            if (pendingVideoMetaUpdates.length === 0) return;

            const batch = pendingVideoMetaUpdates.splice(0, pendingVideoMetaUpdates.length);
            try {
                window.postMessage({
                    type: 'FilterTube_UpdateVideoMetaMap',
                    payload: batch,
                    source: 'filter_logic'
                }, '*');
            } catch (e) {
                // ignore
            }
        }, 75);
    }

    // ============================================================================
    // AI-LABELLED VIDEOS (Android AiLabelledVideoDetector)
    // ============================================================================
    // Only the platform's own disclosure counts, and only where the platform puts it: the watch page's
    // panels and the short-video overlay. Its "Learn more" link is the same help article in every
    // language, and auto-dubbed or "Captured with a camera" notes link to other articles. The older
    // wording is still matched. A title or description that mentions AI never matches.
    const AI_LABELS = new Set(['altered or synthetic content', 'altered or synthetic', 'synthetic content', 'बदली गई या सिंथेटिक सामग्री']);
    const AI_DISCLOSURES = ['sounds or visuals were altered or fully generated',
        'sound or visuals were significantly edited or digitally generated', 'altered or synthetic content'];
    const AI_DISCLOSURE_LINK = /^(?:https?:)?\/\/support\.google\.com\/youtube\/answer\/15447836(?:[/?#]|$)/;
    const reportedAiVideos = new Set();

    /** Visits everything under `root` until `visit` returns true. Bounded, so a huge response stays cheap. */
    function someNode(root, visit, budget = 20000) {
        const stack = [root];
        while (stack.length && budget-- > 0) {
            const node = stack.pop();
            if (visit(node)) return true;
            if (node && typeof node === 'object') for (const value of Object.values(node)) stack.push(value);
        }
        return false;
    }

    function isAiDisclosure(node) {
        if (typeof node !== 'string' || node.length > 4000) return false;
        if (AI_DISCLOSURE_LINK.test(node)) return true;
        const text = node.toLowerCase().replace(/\s+/g, ' ').trim();
        return AI_LABELS.has(text.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '')) || AI_DISCLOSURES.some(part => text.includes(part));
    }

    /** The ID of the video this watch or short-video response is about, when it carries the AI disclosure. */
    function aiLabelledVideoIn(response) {
        if (!response || typeof response !== 'object') return '';
        const overlay = response.overlay?.reelPlayerOverlayRenderer;
        const panels = response.engagementPanels;
        if (!overlay && !Array.isArray(panels)) return '';
        // The disclosure sits in its own section, or in the sheet its row opens; never in a description or comment.
        const disclosed = (Array.isArray(panels) && panels.some(panel => someNode(panel, node => {
            const place = node?.howThisWasMadeSectionViewModel || node?.sheetViewModel;
            return !!place && someNode(place, isAiDisclosure, 2000);
        }))) || (!!overlay && someNode(overlay, isAiDisclosure));
        if (!disclosed) return '';
        const endpoint = response.currentVideoEndpoint;
        let id = endpoint?.watchEndpoint?.videoId || endpoint?.reelWatchEndpoint?.videoId || '';
        // Short videos name themselves only in their own buttons: the like target, or where sign-in returns to.
        // Any other video link there may lead to a different video.
        if (!id && overlay) someNode(overlay, node => {
            const own = node?.target?.videoId || node?.signInEndpoint?.nextEndpoint?.watchEndpoint?.videoId;
            if (typeof own === 'string') id = own;
            return !!id;
        });
        return /^[\w-]{11}$/.test(id) ? id : '';
    }

    function harvestAiDisclosure(data) {
        try {
            for (const item of Array.isArray(data) ? data : [data]) {
                const id = aiLabelledVideoIn(item) || aiLabelledVideoIn(item?.response);
                if (!id || reportedAiVideos.has(id)) continue;
                reportedAiVideos.add(id);
                window.postMessage({ type: 'FilterTube_AiLabelledVideo', payload: { videoId: id }, source: 'filter_logic' }, '*');
            }
        } catch (e) { /* the label is a bonus; filtering goes on without it */ }
    }

    // ============================================================================
    // UTILITY FUNCTIONS
    // ============================================================================

    /**
     * Get nested object property by dot-notation path
     * @param {Object} obj - Source object
     * @param {string|Array} path - Property path (e.g., 'title.simpleText' or ['title', 'simpleText'])
     * @param {*} defaultValue - Default value if path not found
     * @returns {*} Property value or default
     */
    function getByPath(obj, path, defaultValue = undefined) {
        if (!obj || typeof obj !== 'object') return defaultValue;

        const keys = Array.isArray(path) ? path : path.split('.');
        let current = obj;

        for (const key of keys) {
            if (current === null || current === undefined || !(key in current)) {
                return defaultValue;
            }
            current = current[key];
        }

        return current;
    }

    /**
     * Flatten YouTube's text structures (runs, simpleText) into plain strings
     * @param {Object|string} textObj - YouTube text object or plain string
     * @returns {string} Flattened text
     */
    function flattenText(textObj) {
        if (typeof textObj === 'number' && Number.isFinite(textObj)) return String(textObj);
        if (typeof textObj === 'string') return textObj;
        if (!textObj) return '';
        if (Array.isArray(textObj)) {
            return textObj
                .map(part => {
                    if (!part) return '';
                    if (typeof part === 'string') return part;
                    if (typeof part === 'number' && Number.isFinite(part)) return String(part);
                    if (typeof part === 'object') return part.text || flattenText(part);
                    return '';
                })
                .join('');
        }
        if (typeof textObj !== 'object') return '';

        // Handle new viewModel text shape: { content: "..." }
        if (typeof textObj.content === 'string' && textObj.content) return textObj.content;

        // Handle simpleText
        if (textObj.simpleText) return textObj.simpleText;

        // Handle runs array
        if (textObj.runs && Array.isArray(textObj.runs)) {
            return textObj.runs.map(run => run.text || '').join('');
        }

        return '';
    }

    /**
     * Get text content from multiple possible paths
     * @param {Object} obj - Source object
     * @param {Array} paths - Array of possible paths to check
     * @returns {string} First found text or empty string
     */
    function getTextFromPaths(obj, paths) {
        for (const path of paths) {
            const value = getByPath(obj, path);
            if (value) {
                if (typeof value === 'number' && !Number.isNaN(value)) {
                    return String(value);
                }
                const text = flattenText(value);
                if (text) return text;
            }
        }
        return '';
    }

    function normalizeChannelHandle(rawHandle) {
        if (typeof rawHandle !== 'string') return '';

        const sharedExtractRawHandle = window.FilterTubeIdentity?.extractRawHandle;
        if (typeof sharedExtractRawHandle === 'function') {
            return sharedExtractRawHandle(rawHandle) || '';
        }
        let candidate = rawHandle.trim();
        if (!candidate) return '';

        if (candidate.startsWith('http://') || candidate.startsWith('https://')) {
            try {
                const url = new URL(candidate);
                candidate = url.pathname || '';
            } catch (e) {
                // Ignore malformed URL; fall back to original string
            }
        }

        const atIndex = candidate.indexOf('@');
        if (atIndex === -1) return '';

        const handleCore = candidate.substring(atIndex + 1).split(/[/?#]/)[0];
        if (!handleCore) return '';

        let decoded = handleCore;
        try {
            decoded = decodeURIComponent(decoded);
        } catch (e) {
            // ignore decode failures
        }
        decoded = decoded.replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').trim();
        if (!decoded) return '';
        return `@${decoded}`;
    }

    function findHandleInValue(value) {
        if (!value) return '';

        if (typeof value === 'string') {
            const normalized = normalizeChannelHandle(value);
            if (normalized) return normalized;
        }

        if (typeof value === 'object') {
            if (value.simpleText || value.runs) {
                const textHandle = normalizeChannelHandle(flattenText(value));
                if (textHandle) return textHandle;
            }

            const candidateKeys = [
                'canonicalBaseUrl',
                'browseEndpoint.canonicalBaseUrl',
                'commandMetadata.webCommandMetadata.url',
                'url',
                'navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'navigationEndpoint.commandMetadata.webCommandMetadata.url',
                'text'
            ];

            for (const key of candidateKeys) {
                const nested = getByPath(value, key);
                const handle = findHandleInValue(nested);
                if (handle) return handle;
            }
        }

        return '';
    }

    function extractChannelHandleFromPaths(obj, paths = []) {
        for (const path of paths) {
            const value = getByPath(obj, path);
            const handle = findHandleInValue(value);
            if (handle) return handle;
        }
        return '';
    }

    function flattenMetadataRow(row) {
        if (!row || typeof row !== 'object') return '';

        const parts = [];

        if (Array.isArray(row.metadataParts)) {
            for (const part of row.metadataParts) {
                if (!part) continue;
                if (part.text) {
                    const text = flattenText(part.text);
                    if (text) parts.push(text);
                } else if (part.simpleText) {
                    parts.push(part.simpleText);
                } else if (part.runs) {
                    const text = flattenText(part);
                    if (text) parts.push(text);
                }
            }
        }

        const additionalKeys = ['text', 'title', 'subtitle', 'badgeText'];
        for (const key of additionalKeys) {
            if (row[key]) {
                const text = flattenText(row[key]);
                if (text) parts.push(text);
            }
        }

        return parts.filter(Boolean).join(' ');
    }

    function flattenMetadataRowsContainer(container) {
        if (!container) return '';

        let rows = container;
        if (!Array.isArray(rows)) {
            rows = rows.metadataRows || rows.rows || [];
        }

        if (!Array.isArray(rows)) return '';

        const collected = [];
        for (const row of rows) {
            const text = flattenMetadataRow(row);
            if (text) collected.push(text);
        }

        return collected.join(' | ');
    }

    function getMetadataRowsText(obj, paths) {
        for (const path of paths) {
            const value = getByPath(obj, path);
            const text = flattenMetadataRowsContainer(value);
            if (text) return text;
        }
        return '';
    }

    // ============================================================================
    // FILTER RULES - YouTube Renderer Definitions
    // ============================================================================

    // Base video rules that can be reused across different renderer types
    const BASE_VIDEO_RULES = {
        videoId: 'videoId',
        title: ['title.simpleText', 'title.runs', 'title'],
        channelName: ['shortBylineText.runs', 'longBylineText.runs', 'ownerText.runs'],
        channelId: [
            'shortBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId',
            'longBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId',
            'ownerText.runs.0.navigationEndpoint.browseEndpoint.browseId'
        ],
        channelHandle: [
            'shortBylineText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
            'longBylineText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
            'ownerText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl'
        ],
        description: [
            'descriptionSnippet.runs',
            'descriptionSnippet.simpleText',
            'detailedMetadataSnippets.0.snippetText.runs',
            'detailedMetadataSnippets.0.snippetText.simpleText'
        ],
        duration: [
            'thumbnailOverlays.0.thumbnailOverlayTimeStatusRenderer.text.simpleText',
            'thumbnailOverlays.0.thumbnailOverlayTimeStatusRenderer.text.runs.0.text',
            'lengthText.simpleText',
            'lengthText.runs.0.text'
        ],
        publishedTime: [
            'publishedTimeText.simpleText',
            'publishedTimeText.runs.0.text',
            'videoInfo.runs.0.text',
            'videoInfo.runs.2.text'
        ],
        viewCount: ['viewCountText.simpleText', 'shortViewCountText.simpleText']
    };

    const CHANNEL_ONLY_RENDERERS = new Set([
        'channelRenderer',
        'gridChannelRenderer'
    ]);

    const CHANNEL_SHELF_VIDEO_RENDERERS = new Set([
        'videoRenderer', 'compactVideoRenderer', 'gridVideoRenderer',
        'videoWithContextRenderer', 'richGridMedia', 'lockupViewModel'
    ]);

    const SEARCH_FILTER_RENDERERS = new Set(['videoRenderer', 'reelItemRenderer', 'shortsLockupViewModel', 'shortsLockupViewModelV2', 'lockupViewModel']);
    const SEARCH_SHORT_RENDERERS = new Set(['reelItemRenderer', 'shortsLockupViewModel', 'shortsLockupViewModelV2']);
    const CHIP_RENDERERS = new Set([
        'relatedChipCloudRenderer',
        'chipCloudRenderer',
        'chipCloudChipRenderer'
    ]);

    const WHITELIST_CONTAINER_RENDERERS = new Set([
        'shelfRenderer',
        'richShelfRenderer',
        'horizontalListRenderer',
        'itemSectionRenderer',
        'sectionListRenderer',
        'guideSectionRenderer',
        'guideRenderer'
    ]);

    // YouTube has a small number of policy-owned card keys that do not use the
    // Renderer/ViewModel suffix convention. Keep this explicit so arbitrary
    // layout objects never become filtering authorities.
    const NON_SUFFIX_POLICY_RENDERERS = new Set([
        'richGridMedia',
        'shortsLockupViewModelV2'
    ]);

    // Comprehensive filter rules for all YouTube renderer types
    const FILTER_RULES = {
        // ------------------------------------------------------------------
        // Shared video card renderers (used across multiple surfaces)
        videoRenderer: BASE_VIDEO_RULES,
        compactVideoRenderer: BASE_VIDEO_RULES,
        gridVideoRenderer: BASE_VIDEO_RULES,
        playlistVideoRenderer: BASE_VIDEO_RULES,
        playlistPanelVideoRenderer: BASE_VIDEO_RULES,
        watchCardCompactVideoRenderer: BASE_VIDEO_RULES,
        endScreenVideoRenderer: BASE_VIDEO_RULES,
        videoWithContextRenderer: {
            videoId: ['videoId', 'inlinePlaybackEndpoint.watchEndpoint.videoId'],
            title: ['headline.runs', 'headline.simpleText'],
            channelName: ['shortBylineText.runs', 'longBylineText.runs', 'ownerText.runs'],
            channelId: [
                'shortBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId',
                'channelThumbnail.channelThumbnailWithLinkRenderer.navigationEndpoint.browseEndpoint.browseId',
                'longBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId',
                'ownerText.runs.0.navigationEndpoint.browseEndpoint.browseId'
            ],
            channelHandle: [
                'shortBylineText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'channelThumbnail.channelThumbnailWithLinkRenderer.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'longBylineText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'ownerText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl'
            ],
            description: [
                'descriptionSnippet.runs',
                'descriptionSnippet.simpleText'
            ],
            duration: [
                'lengthText.simpleText',
                'lengthText.runs.0.text'
            ],
            publishedTime: [
                'publishedTimeText.simpleText',
                'publishedTimeText.runs.0.text'
            ],
            viewCount: ['shortViewCountText.simpleText', 'shortViewCountText.runs.0.text']
        },

        // ------------------------------------------------------------------
        // Home feed & shelf surfaces
        richItemRenderer: {
            // richItemRenderer usually wraps other renderers, need to check content
            videoId: 'content.videoRenderer.videoId',
            title: ['content.videoRenderer.title.runs', 'content.videoRenderer.title.simpleText'],
            channelName: ['content.videoRenderer.shortBylineText.runs', 'content.videoRenderer.longBylineText.runs'],
            channelId: ['content.videoRenderer.shortBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId'],
            duration: [
                'content.videoRenderer.thumbnailOverlays.0.thumbnailOverlayTimeStatusRenderer.text.simpleText',
                'content.videoRenderer.thumbnailOverlays.0.thumbnailOverlayTimeStatusRenderer.text.runs.0.text',
                'content.videoRenderer.lengthText.simpleText',
                'content.videoRenderer.lengthText.runs.0.text'
            ],
            publishedTime: [
                'content.videoRenderer.publishedTimeText.simpleText',
                'content.videoRenderer.publishedTimeText.runs.0.text'
            ]
        },
        shelfRenderer: {
            title: ['header.shelfHeaderRenderer.title.simpleText']
        },
        lockupViewModel: {
            videoId: [
                'rendererContext.commandContext.onTap.innertubeCommand.watchEndpoint.videoId',
                'contentId'
            ],
            title: ['metadata.lockupMetadataViewModel.title.content', 'accessibilityText'],
            channelName: ['metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows.0.metadataParts.0.text.content'],
            channelId: ['metadata.lockupMetadataViewModel.image.decoratedAvatarViewModel.rendererContext.commandContext.onTap.innertubeCommand.browseEndpoint.browseId'],
            channelHandle: [
                'metadata.lockupMetadataViewModel.image.decoratedAvatarViewModel.rendererContext.commandContext.onTap.innertubeCommand.browseEndpoint.canonicalBaseUrl',
                'metadata.lockupMetadataViewModel.image.decoratedAvatarViewModel.rendererContext.commandContext.onTap.innertubeCommand.commandMetadata.webCommandMetadata.url'
            ],
            metadataRows: ['metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows'],
            duration: [
                'contentImage.thumbnailViewModel.overlays.0.thumbnailOverlayBadgeViewModel.thumbnailBadges.0.thumbnailBadgeViewModel.text',
                'contentImage.thumbnailViewModel.overlays.0.thumbnailOverlayBadgeViewModel.thumbnailBadgeViewModel.text',
                'contentImage.thumbnailViewModel.overlays.0.thumbnailBottomOverlayViewModel.badges.0.thumbnailBadgeViewModel.text',
                'contentImage.collectionThumbnailViewModel.primaryThumbnail.thumbnailViewModel.overlays.0.thumbnailOverlayBadgeViewModel.thumbnailBadges.0.thumbnailBadgeViewModel.text',
                'contentImage.collectionThumbnailViewModel.primaryThumbnail.thumbnailViewModel.overlays.0.thumbnailBottomOverlayViewModel.badges.0.thumbnailBadgeViewModel.text',
                'contentImage.primaryThumbnail.thumbnailViewModel.overlays.0.thumbnailOverlayBadgeViewModel.thumbnailBadges.0.thumbnailBadgeViewModel.text'
            ],
            publishedTime: [
                'metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows.0.metadataParts.1.text.content',
                'metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows.1.metadataParts.0.text.content'
            ]
        },

        // ------------------------------------------------------------------
        // Watch page (primary metadata)
        videoPrimaryInfoRenderer: {
            title: ['title.runs', 'title.simpleText']
        },
        videoSecondaryInfoRenderer: {
            channelId: ['owner.videoOwnerRenderer.navigationEndpoint.browseEndpoint.browseId'],
            channelName: ['owner.videoOwnerRenderer.title.runs']
        },

        // ------------------------------------------------------------------
        // Watch page related modules & secondary surfaces
        universalWatchCardRenderer: {
            videoId: [
                'watchCardRichHeaderRenderer.navigationEndpoint.videoId',
                'callToAction.watchCardHeroVideoRenderer.watchEndpoint.videoId'
            ],
            title: [
                'header.watchCardRichHeaderRenderer.title.runs',
                'header.watchCardRichHeaderRenderer.title.simpleText',
                'watchCardRichHeaderRenderer.title.runs',
                'watchCardRichHeaderRenderer.title.simpleText',
                'callToAction.watchCardHeroVideoRenderer.callToActionButton.callToActionButtonRenderer.label.runs',
                'callToAction.watchCardHeroVideoRenderer.callToActionButton.callToActionButtonRenderer.label.simpleText'
            ],
            channelName: [
                'header.watchCardRichHeaderRenderer.subtitle.runs',
                'header.watchCardRichHeaderRenderer.subtitle.simpleText',
                'watchCardRichHeaderRenderer.subtitle.runs',
                'watchCardRichHeaderRenderer.subtitle.simpleText'
            ],
            channelId: [
                'header.watchCardRichHeaderRenderer.titleNavigationEndpoint.browseEndpoint.browseId',
                'header.watchCardRichHeaderRenderer.subtitle.navigationEndpoint.browseEndpoint.browseId',
                'header.watchCardRichHeaderRenderer.subtitle.runs.0.navigationEndpoint.browseEndpoint.browseId',
                'watchCardRichHeaderRenderer.subtitle.navigationEndpoint.browseEndpoint.browseId',
                'watchCardRichHeaderRenderer.subtitle.runs.0.navigationEndpoint.browseEndpoint.browseId',
                'watchCardRichHeaderRenderer.title.navigationEndpoint.browseEndpoint.browseId',
                'watchCardRichHeaderRenderer.title.runs.0.navigationEndpoint.browseEndpoint.browseId'
            ],
            channelHandle: [
                'header.watchCardRichHeaderRenderer.subtitle.runs.0.text',
                'header.watchCardRichHeaderRenderer.subtitle.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'header.watchCardRichHeaderRenderer.subtitle.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'watchCardRichHeaderRenderer.subtitle.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'watchCardRichHeaderRenderer.subtitle.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'watchCardRichHeaderRenderer.subtitle.navigationEndpoint.commandMetadata.webCommandMetadata.url',
                'watchCardRichHeaderRenderer.subtitle.runs.0.navigationEndpoint.commandMetadata.webCommandMetadata.url',
                'watchCardRichHeaderRenderer.title.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'watchCardRichHeaderRenderer.title.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl'
            ]
        },
        relatedChipCloudRenderer: {
            title: ['title.simpleText', 'title.runs'],
            description: ['subtitle.simpleText', 'subtitle.runs']
        },
        chipCloudRenderer: {
            title: ['title.simpleText', 'title.runs']
        },
        chipCloudChipRenderer: {
            title: ['text.simpleText', 'text.runs', 'chipText.simpleText', 'chipText.runs'],
            description: ['secondaryText.simpleText', 'secondaryText.runs'],
            channelName: [
                'navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'navigationEndpoint.browseEndpoint.browseId',
                'navigationEndpoint.commandMetadata.webCommandMetadata.url'
            ],
            channelId: ['navigationEndpoint.browseEndpoint.browseId'],
            channelHandle: [
                'navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'navigationEndpoint.commandMetadata.webCommandMetadata.url',
                'text.simpleText',
                'text.runs'
            ]
        },
        secondarySearchContainerRenderer: {
            // Usually contains other renderers, process recursively
        },

        // ------------------------------------------------------------------
        // Channel Page & Grid Surfaces
        richGridMedia: {
            videoId: 'videoId',
            title: ['headline.simpleText', 'headline.runs', 'title.simpleText', 'title.runs'],
            channelName: ['shortBylineText.runs', 'longBylineText.runs'],
            description: ['descriptionSnippet.simpleText', 'descriptionSnippet.runs'],
            channelId: ['shortBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId']
        },
        gridVideoRenderer: {
            videoId: 'videoId',
            title: ['title.simpleText', 'title.runs'],
            channelName: ['shortBylineText.runs', 'longBylineText.runs'],
            description: [
                'descriptionSnippet.simpleText',
                'descriptionSnippet.runs',
                'detailedMetadataSnippets.0.snippetText.simpleText',
                'detailedMetadataSnippets.0.snippetText.runs'
            ],
            channelId: ['shortBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId']
        },

        // ------------------------------------------------------------------
        // Search results & generic lists
        playlistRenderer: {
            videoId: [
                'navigationEndpoint.watchEndpoint.videoId',
                'videos.0.childVideoRenderer.videoId',
                'videos.0.childVideoRenderer.navigationEndpoint.watchEndpoint.videoId',
                'videos.0.playlistVideoRenderer.videoId',
                'videos.0.playlistVideoRenderer.navigationEndpoint.watchEndpoint.videoId'
            ],
            title: ['title.simpleText'],
            channelName: ['shortBylineText.runs'],
            channelId: ['shortBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId'],
            channelHandle: ['shortBylineText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl'],
            duration: [
                'lengthText.simpleText',
                'lengthText.runs.0.text',
                'videos.0.childVideoRenderer.lengthText.simpleText',
                'videos.0.childVideoRenderer.lengthText.runs.0.text',
                'videos.0.playlistVideoRenderer.lengthText.simpleText',
                'videos.0.playlistVideoRenderer.lengthText.runs.0.text'
            ],
            publishedTime: [
                'videos.0.childVideoRenderer.publishedTimeText.simpleText',
                'videos.0.childVideoRenderer.publishedTimeText.runs.0.text',
                'videos.0.playlistVideoRenderer.publishedTimeText.simpleText',
                'videos.0.playlistVideoRenderer.publishedTimeText.runs.0.text'
            ]
        },
        gridPlaylistRenderer: {
            videoId: [
                'navigationEndpoint.watchEndpoint.videoId',
                'videos.0.childVideoRenderer.videoId',
                'videos.0.childVideoRenderer.navigationEndpoint.watchEndpoint.videoId',
                'videos.0.playlistVideoRenderer.videoId',
                'videos.0.playlistVideoRenderer.navigationEndpoint.watchEndpoint.videoId'
            ],
            title: ['title.simpleText', 'title.runs'],
            channelName: ['shortBylineText.runs', 'longBylineText.runs'],
            channelId: [
                'shortBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId',
                'longBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId'
            ],
            channelHandle: [
                'shortBylineText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'longBylineText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl'
            ],
            duration: [
                'lengthText.simpleText',
                'lengthText.runs.0.text',
                'videos.0.childVideoRenderer.lengthText.simpleText',
                'videos.0.childVideoRenderer.lengthText.runs.0.text',
                'videos.0.playlistVideoRenderer.lengthText.simpleText',
                'videos.0.playlistVideoRenderer.lengthText.runs.0.text'
            ],
            publishedTime: [
                'videos.0.childVideoRenderer.publishedTimeText.simpleText',
                'videos.0.childVideoRenderer.publishedTimeText.runs.0.text',
                'videos.0.playlistVideoRenderer.publishedTimeText.simpleText',
                'videos.0.playlistVideoRenderer.publishedTimeText.runs.0.text'
            ]
        },
        radioRenderer: {
            videoId: [
                'navigationEndpoint.watchEndpoint.videoId',
                'inlinePlaybackEndpoint.watchEndpoint.videoId',
                'secondaryNavigationEndpoint.watchEndpoint.videoId'
            ],
            title: ['title.simpleText', 'title.runs'],
            description: ['longBylineText.runs', 'shortBylineText.runs', 'videoCountText.runs', 'videoCountShortText.runs']
        },
        compactRadioRenderer: {
            videoId: [
                'navigationEndpoint.watchEndpoint.videoId',
                'secondaryNavigationEndpoint.watchEndpoint.videoId'
            ],
            title: ['title.simpleText', 'title.runs'],
            description: ['longBylineText.runs', 'shortBylineText.runs', 'videoCountText.runs', 'videoCountShortText.runs']
        },
        ticketShelfRenderer: {
            title: ['header.ticketShelfHeaderRenderer.title.simpleText']
        },
        podcastRenderer: {
            title: ['title.simpleText', 'title.runs'],
            description: ['description.simpleText', 'description.runs', 'subtitle.simpleText', 'subtitle.runs'],
            channelName: [
                'publisherMetadata.publisherName.simpleText',
                'publisherMetadata.publisherName.runs'
            ],
            channelId: [
                'publisherMetadata.navigationEndpoint.browseEndpoint.browseId'
            ],
            channelHandle: ['publisherMetadata.navigationEndpoint.browseEndpoint.canonicalBaseUrl'],
            metadataRows: ['metadataRows', 'decoratedMetadataRows.rows']
        },
        richShelfRenderer: {
            title: ['title.simpleText', 'title.runs']
        },

        // ------------------------------------------------------------------
        // Channel experience
        channelVideoPlayerRenderer: {
            videoId: 'videoId',
            title: ['title.runs', 'title.simpleText']
        },
        channelRenderer: {
            channelId: 'channelId',
            channelName: ['title.simpleText', 'displayName.simpleText'],
            channelHandle: ['navigationEndpoint.browseEndpoint.canonicalBaseUrl']
        },
        compactChannelRenderer: {
            channelId: ['channelId', 'navigationEndpoint.browseEndpoint.browseId'],
            channelName: [
                'title.simpleText',
                'title.runs',
                'displayName.simpleText',
                'displayName.runs'
            ],
            channelHandle: [
                'navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'navigationEndpoint.commandMetadata.webCommandMetadata.url',
                'subscriberCountText.runs'
            ]
        },
        gridChannelRenderer: {
            channelId: 'channelId',
            channelName: ['title.simpleText'],
            channelHandle: ['navigationEndpoint.browseEndpoint.canonicalBaseUrl']
        },
        backstagePostThreadRenderer: {
            title: ['post.backstagePostRenderer.contentText.runs', 'post.backstagePostRenderer.contentText.simpleText'],
            description: ['post.backstagePostRenderer.expandedContentText.runs', 'post.backstagePostRenderer.backstageAttachment.captionText.runs'],
            channelName: ['post.backstagePostRenderer.authorText.simpleText'],
            channelId: ['post.backstagePostRenderer.authorEndpoint.browseEndpoint.browseId'],
            channelHandle: ['post.backstagePostRenderer.authorEndpoint.browseEndpoint.canonicalBaseUrl']
        },
        backstagePostRenderer: {
            title: ['contentText.runs', 'contentText.simpleText'],
            description: ['expandedContentText.runs', 'expandedContentText.simpleText', 'backstageAttachment.captionText.runs'],
            channelName: ['authorText.simpleText'],
            channelId: ['authorEndpoint.browseEndpoint.browseId'],
            channelHandle: ['authorEndpoint.browseEndpoint.canonicalBaseUrl']
        },
        backstagePollRenderer: {
            title: ['pollQuestion.simpleText', 'pollQuestion.runs'],
            description: [
                'choices.0.choiceText.simpleText',
                'choices.0.choiceText.runs',
                'choices.1.choiceText.simpleText',
                'choices.1.choiceText.runs'
            ]
        },
        backstageQuizRenderer: {
            title: ['quizQuestion.simpleText', 'quizQuestion.runs'],
            description: [
                'options.0.text.simpleText',
                'options.0.text.runs',
                'options.1.text.simpleText',
                'options.1.text.runs'
            ]
        },

        // ------------------------------------------------------------------
        // Notifications & inbox surfaces
        notificationRenderer: {
            title: ['title.simpleText', 'title.runs', 'shortMessage.simpleText', 'shortMessage.runs'],
            description: ['longMessage.simpleText', 'longMessage.runs', 'sentTimeText.simpleText'],
            channelName: [
                'navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'navigationEndpoint.commandMetadata.webCommandMetadata.url',
                'collapseStateButton.toggleButtonRenderer.defaultText.simpleText'
            ],
            channelId: [
                'navigationEndpoint.browseEndpoint.browseId',
                'feedbackButton.buttonRenderer.navigationEndpoint.browseEndpoint.browseId'
            ],
            channelHandle: [
                'navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'navigationEndpoint.commandMetadata.webCommandMetadata.url'
            ]
        },
        commentVideoThumbnailHeaderRenderer: {
            title: ['title.simpleText', 'title.runs', 'headline.simpleText', 'headline.runs'],
            description: ['subtitle.simpleText', 'subtitle.runs'],
            channelName: [
                'channelTitle.simpleText',
                'channelTitle.runs',
                'channelName.simpleText',
                'channelName.runs'
            ],
            channelId: [
                'channelThumbnailSupportedRenderers.channelThumbnailWithLinkRenderer.navigationEndpoint.browseEndpoint.browseId',
                'navigationEndpoint.browseEndpoint.browseId'
            ],
            channelHandle: [
                'channelThumbnailSupportedRenderers.channelThumbnailWithLinkRenderer.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                'navigationEndpoint.browseEndpoint.canonicalBaseUrl'
            ]
        },
        thumbnailOverlayPlaybackStatusRenderer: {
            title: ['text.simpleText', 'text.runs']
        },
        thumbnailOverlayTimeStatusRenderer: {
            title: ['text.simpleText', 'text.runs']
        },
        thumbnailOverlayResumePlaybackRenderer: {
            description: ['resumePlaybackRenderer.accessibility.accessibilityData.label']
        },
        thumbnailOverlayNowPlayingRenderer: {
            title: ['text.simpleText', 'text.runs']
        },

        // ------------------------------------------------------------------
        // Shorts surfaces
        reelItemRenderer: {
            videoId: 'videoId',
            title: ['headline.simpleText', 'headline.runs'],
            channelName: [
                'navigationEndpoint.reelWatchEndpoint.overlay.reelPlayerOverlayRenderer.reelPlayerHeaderSupportedRenderers.reelPlayerHeaderRenderer.channelTitleText.simpleText',
                'navigationEndpoint.reelWatchEndpoint.overlay.reelPlayerOverlayRenderer.reelPlayerHeaderSupportedRenderers.reelPlayerHeaderRenderer.channelTitleText.runs'
            ],
            channelId: ['navigationEndpoint.reelWatchEndpoint.overlay.reelPlayerOverlayRenderer.reelPlayerHeaderSupportedRenderers.reelPlayerHeaderRenderer.channelNavigationEndpoint.browseEndpoint.browseId'],
            channelHandle: ['navigationEndpoint.reelWatchEndpoint.overlay.reelPlayerOverlayRenderer.reelPlayerHeaderSupportedRenderers.reelPlayerHeaderRenderer.channelNavigationEndpoint.browseEndpoint.canonicalBaseUrl']
        },
        shortsLockupViewModel: {
            videoId: ['onTap.innertubeCommand.reelWatchEndpoint.videoId'],
            title: ['accessibilityText'],
            channelName: [
                'belowThumbnailMetadata.primaryText.content',
                'belowThumbnailMetadata.primaryText.runs'
            ],
            channelId: [
                'belowThumbnailMetadata.avatar.avatarViewModel.endpoint.innertubeCommand.browseEndpoint.browseId'
            ],
            channelHandle: [
                'belowThumbnailMetadata.avatar.avatarViewModel.endpoint.innertubeCommand.browseEndpoint.canonicalBaseUrl',
                'belowThumbnailMetadata.avatar.avatarViewModel.endpoint.innertubeCommand.commandMetadata.webCommandMetadata.url'
            ]
        },
        shortsLockupViewModelV2: {
            videoId: ['onTap.innertubeCommand.reelWatchEndpoint.videoId'],
            title: ['accessibilityText'],
            channelName: [
                'belowThumbnailMetadata.primaryText.content',
                'belowThumbnailMetadata.primaryText.runs'
            ],
            channelId: [
                'belowThumbnailMetadata.avatar.avatarViewModel.endpoint.innertubeCommand.browseEndpoint.browseId'
            ],
            channelHandle: [
                'belowThumbnailMetadata.avatar.avatarViewModel.endpoint.innertubeCommand.browseEndpoint.canonicalBaseUrl',
                'belowThumbnailMetadata.avatar.avatarViewModel.endpoint.innertubeCommand.commandMetadata.webCommandMetadata.url'
            ]
        },

        // ------------------------------------------------------------------
        // Comment threads
        commentRenderer: {
            channelId: ['authorEndpoint.browseEndpoint.browseId'],
            channelName: ['authorText.simpleText'],
            commentText: ['contentText.simpleText', 'contentText.runs']
        },
        commentThreadRenderer: {
            // Usually contains commentRenderer, handled by recursive processing
        }
    };

    // ============================================================================
    // FILTERING ENGINE
    // ============================================================================

    /**
     * Main filtering class that recursively processes YouTube data structures
     */
    class YouTubeDataFilter {
        constructor(settings) {
            const rawSettings = settings && typeof settings === 'object' ? settings : {};
            this.settings = this._processSettings(rawSettings);
            this.channelMap = rawSettings.channelMap || this.settings.channelMap || {}; // UC ID <-> @handle mappings
            this.filterChannelIndex = this._buildChannelFilterIndex(this.settings.filterChannels);
            this.whitelistChannelIndex = this._buildChannelFilterIndex(this.settings.whitelistChannels);
            this.channelIndexesDirty = false;
            this.blockedVideoIdSet = new Set(Array.isArray(this.settings.blockedVideoIds) ? this.settings.blockedVideoIds : []);
            this.allowedVideoIdSet = new Set(Array.isArray(this.settings.allowedVideoIds) ? this.settings.allowedVideoIds : []);
            this.kidsFallbackAllowedVideoIdSet = new Set(Array.isArray(this.settings.kidsFallbackAllowedVideoIds) ? this.settings.kidsFallbackAllowedVideoIds : []);
            // Ask a parent: "Allow once" (Android AskParentPasses), read like a parent's allowed video.
            this.askParentPassVideoIdSet = new Set(Array.isArray(this.settings.askParentPassVideoIds) ? this.settings.askParentPassVideoIds : []);
            this.pageChannelMeta = null;
            this.blockedCount = 0;
            this.debugEnabled = !!window.__filtertubeDebug;
        }

        _buildChannelFilterIndex(filterChannels) {
            try {
                const buildIndex = window.FilterTubeIdentity?.buildChannelFilterIndex;
                if (typeof buildIndex === 'function') {
                    // The shared index understands BlockTube channel-name
                    // rules and buckets their literal matches. Keep those
                    // rules in the index so a large imported list does not
                    // scan every marker for every video renderer.
                    return buildIndex(filterChannels, this.channelMap);
                }
            } catch (e) {
            }
            return null;
        }

        _refreshChannelFilterIndexesIfNeeded() {
            if (!this.channelIndexesDirty) return;
            this.filterChannelIndex = this._buildChannelFilterIndex(this.settings.filterChannels);
            this.whitelistChannelIndex = this._buildChannelFilterIndex(this.settings.whitelistChannels);
            this.channelIndexesDirty = false;
        }

        _matchesAnyChannel(channelInfo, filterChannels, index = null) {
            if (!channelInfo) return false;
            const list = Array.isArray(filterChannels) ? filterChannels : [];
            try {
                const matchesIndex = window.FilterTubeIdentity?.channelMetaMatchesIndex;
                if (index && typeof matchesIndex === 'function') {
                    return matchesIndex(channelInfo, index, this.channelMap);
                }
            } catch (e) {
            }

            for (const filterChannel of list) {
                if (isBlockTubeChannelNameRule(filterChannel) && Array.isArray(index?.blockTubeNameRules)) {
                    continue;
                }
                if (this._matchesChannel(filterChannel, channelInfo)) {
                    return true;
                }
            }
            return false;
        }

        _harvestBrowseEndpoint(node) {
            if (!node || typeof node !== 'object') return;

            const browse =
                node?.browseEndpoint ||
                node?.navigationEndpoint?.browseEndpoint ||
                node?.command?.browseEndpoint ||
                node?.innertubeCommand?.browseEndpoint ||
                node?.endpoint?.browseEndpoint ||
                null;

            const browseId = browse?.browseId;
            if (!browseId || typeof browseId !== 'string' || !browseId.startsWith('UC')) return;

            let handle = null;
            let customUrl = null;

            const canonical = browse?.canonicalBaseUrl || browse?.canonicalUrl || browse?.url || '';
            if (typeof canonical === 'string' && canonical) {
                const normalized = normalizeChannelHandle(canonical);
                if (normalized) {
                    handle = normalized;
                } else if (canonical.startsWith('/c/')) {
                    const slug = canonical.split('/')[2];
                    if (slug) customUrl = `c/${slug.split('?')[0].split('#')[0]}`;
                } else if (canonical.startsWith('/user/')) {
                    const slug = canonical.split('/')[2];
                    if (slug) customUrl = `user/${slug.split('?')[0].split('#')[0]}`;
                }
            }

            if (!handle && typeof node?.url === 'string') {
                const normalized = normalizeChannelHandle(node.url);
                if (normalized) handle = normalized;
            }

            if (!handle && typeof node?.webCommandMetadata?.url === 'string') {
                const normalized = normalizeChannelHandle(node.webCommandMetadata.url);
                if (normalized) handle = normalized;
            }

            if (handle) {
                this._registerMapping(browseId, handle);
            }
            if (customUrl) {
                this._registerCustomUrlMapping(browseId, customUrl);
            }
        }

        /**
         * Process and validate settings from background script
         */
        _processSettings(settings) {
            const contentFilterDefaults = {
                duration: { enabled: false, condition: 'between', minMinutes: 0, maxMinutes: 0, value: '' },
                uploadDate: { enabled: false, condition: 'newer', fromDate: '', toDate: '', value: '', unit: '', valueMax: 0, unitMax: '' },
                uppercase: { enabled: false, mode: 'single_word', minWordLength: 2 },
                views: { enabled: false, minViews: 500 }
            };

            const categoryFilterDefaults = {
                enabled: false,
                mode: 'block',
                selected: []
            };

            const processed = {
                filterKeywords: [],
                filterChannels: [],
                whitelistKeywords: [],
                whitelistChannels: [],
                blockedVideoIds: [],
                allowedVideoIds: [],
                listMode: 'blocklist',
                hideAllComments: false,
                hideAllShorts: false,
                filterComments: false,
                useExactWordMatching: false,
                ...settings
            };

            const incomingContentFilters = (settings && typeof settings === 'object' && settings.contentFilters && typeof settings.contentFilters === 'object' && !Array.isArray(settings.contentFilters))
                ? settings.contentFilters
                : {};

            processed.contentFilters = {
                duration: {
                    ...contentFilterDefaults.duration,
                    ...(incomingContentFilters.duration && typeof incomingContentFilters.duration === 'object' ? incomingContentFilters.duration : {})
                },
                uploadDate: {
                    ...contentFilterDefaults.uploadDate,
                    ...(incomingContentFilters.uploadDate && typeof incomingContentFilters.uploadDate === 'object' ? incomingContentFilters.uploadDate : {})
                },
                uppercase: {
                    ...contentFilterDefaults.uppercase,
                    ...(incomingContentFilters.uppercase && typeof incomingContentFilters.uppercase === 'object' ? incomingContentFilters.uppercase : {})
                },
                views: {
                    ...contentFilterDefaults.views,
                    ...(incomingContentFilters.views && typeof incomingContentFilters.views === 'object' ? incomingContentFilters.views : {})
                }
            };

            const incomingCategoryFilters = (settings && typeof settings === 'object' && settings.categoryFilters && typeof settings.categoryFilters === 'object' && !Array.isArray(settings.categoryFilters))
                ? settings.categoryFilters
                : {};
            processed.categoryFilters = {
                ...categoryFilterDefaults,
                ...incomingCategoryFilters,
                enabled: incomingCategoryFilters.enabled === true,
                mode: incomingCategoryFilters.mode === 'allow' ? 'allow' : 'block',
                selected: Array.isArray(incomingCategoryFilters.selected)
                    ? incomingCategoryFilters.selected.map(v => (typeof v === 'string' ? v.trim() : '')).filter(Boolean)
                    : []
            };

            // Reconstruct RegExp objects from serialized patterns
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
                return { enabled, condition, fromDate, toDate };
            };
            const buildKeywordRegex = (item) => {
                if (!(item && typeof item === 'object' && item.pattern && item.flags)) return null;
                try {
                    const regex = new RegExp(item.pattern, item.flags);
                    const dateFilter = sanitizeKeywordDateFilter(item.dateFilter);
                    if (dateFilter.enabled) {
                        regex.__filtertubeDateFilter = dateFilter;
                    }
                    // Study pack topics and blocked words: the title only, never description or channel.
                    if (item.titleOnly === true) {
                        regex.__filtertubeTitleOnly = true;
                    }
                    // How the user wrote the rule, for reasons and logs (never the compiled pattern).
                    if (item.matchMode === 'regex' || typeof item.exact === 'boolean') {
                        regex.__filtertubeKeyword = { matchMode: item.matchMode === 'regex' ? 'regex' : 'literal', exact: item.exact === true };
                    }
                    return regex;
                } catch (e) {
                    console.error('FilterTube: Failed to reconstruct RegExp:', item, e);
                    return null;
                }
            };
            if (settings.filterKeywords && Array.isArray(settings.filterKeywords)) {
                processed.filterKeywords = settings.filterKeywords.map(buildKeywordRegex).filter(regex => regex !== null);
            }

            if (Array.isArray(settings.filterKeywordsComments)) {
                // Storage and the content bridge serialize comment patterns too.
                // Keep already-compiled matchers compatible with in-page callers.
                processed.filterKeywordsComments = settings.filterKeywordsComments
                    .map(item => item && typeof item.test === 'function' ? item : buildKeywordRegex(item))
                    .filter(regex => regex !== null);
            }

            if (settings.whitelistKeywords && Array.isArray(settings.whitelistKeywords)) {
                processed.whitelistKeywords = settings.whitelistKeywords.map(buildKeywordRegex).filter(regex => regex !== null);
            }

            // Ensure filterChannels are objects with all properties, and can be matched case-insensitively
            if (settings.filterChannels && Array.isArray(settings.filterChannels)) {
                processed.filterChannels = settings.filterChannels.map(ch => {
                    // Convert legacy string format to object if necessary
                    if (typeof ch === 'string') {
                        return { name: ch, id: ch, handle: null, logo: null, filterAll: false };
                    }
                    // For objects, ensure properties exist for later matching (e.g., lowercasing for internal checks)
                    return {
                        ...ch,
                        id: ch.id ? ch.id.toLowerCase() : '',
                        handle: ch.handle ? ch.handle.toLowerCase() : '',
                        name: ch.name ? ch.name.toLowerCase() : '', // Lowercase name for internal matching consistency
                    };
                }).filter(ch => ch);
            }

            if (settings.whitelistChannels && Array.isArray(settings.whitelistChannels)) {
                processed.whitelistChannels = settings.whitelistChannels.map(ch => {
                    if (typeof ch === 'string') {
                        return { name: ch, id: ch, handle: null, logo: null, filterAll: false };
                    }
                    return {
                        ...ch,
                        id: ch.id ? ch.id.toLowerCase() : '',
                        handle: ch.handle ? ch.handle.toLowerCase() : '',
                        name: ch.name ? ch.name.toLowerCase() : '',
                    };
                }).filter(ch => ch);
            }

            processed.videoMetaMap = (settings && typeof settings === 'object' && settings.videoMetaMap && typeof settings.videoMetaMap === 'object' && !Array.isArray(settings.videoMetaMap))
                ? settings.videoMetaMap
                : {};

            return processed;
        }

        /**
         * Harvest channel ID/Handle mappings from YouTube data
         * This learns the connection between UC IDs and @handles automatically
         */
        _harvestChannelData(data) {
            if (!data || typeof data !== 'object') return;
            harvestAiDisclosure(data);

            // Player/watch responses (ytInitialPlayerResponse, /player fetch) expose direct owner metadata
            this._harvestPlayerOwnerData(data);

            // MWEB get_watch responses are streamed as an array whose player item
            // owns the current video metadata under [i].playerResponse.
            const streamedItems = Array.isArray(data) ? data : [data];
            for (const item of streamedItems) {
                const playerResponse = item && typeof item === 'object' ? item.playerResponse : null;
                if (playerResponse && typeof playerResponse === 'object' && playerResponse !== data) {
                    this._harvestPlayerOwnerData(playerResponse);
                }
            }

            // 1. Check Channel Metadata (appears on channel pages)
            const meta = data?.metadata?.channelMetadataRenderer;
            if (meta?.externalId) {
                const id = meta.externalId;
                let handle = null;
                let customUrl = null;
                const pageName = typeof meta.title === 'string' ? meta.title : (typeof meta.name === 'string' ? meta.name : '');

                const tryExtractCustomUrl = (url) => {
                    if (!url || typeof url !== 'string') return '';
                    if (url.startsWith('/c/')) {
                        const slug = url.split('/')[2];
                        return slug ? `c/${slug.split('?')[0].split('#')[0]}` : '';
                    }
                    if (url.startsWith('/user/')) {
                        const slug = url.split('/')[2];
                        return slug ? `user/${slug.split('?')[0].split('#')[0]}` : '';
                    }
                    return '';
                };

                // Method A: Check vanityChannelUrl (Standard)
                if (meta.vanityChannelUrl) {
                    const normalized = normalizeChannelHandle(meta.vanityChannelUrl);
                    if (normalized) handle = normalized;
                    if (!customUrl) customUrl = tryExtractCustomUrl(meta.vanityChannelUrl);
                }

                // Method B: Check ownerUrls (Alternative location, used by Shakira's channel)
                if (meta.ownerUrls && Array.isArray(meta.ownerUrls)) {
                    for (const url of meta.ownerUrls) {
                        if (!handle) {
                            const normalized = normalizeChannelHandle(url);
                            if (normalized) {
                                handle = normalized;
                            }
                        }
                        if (!customUrl) {
                            customUrl = tryExtractCustomUrl(url);
                        }
                        if (handle && customUrl) break;
                    }
                }

                if (id && handle) {
                    this._registerMapping(id, handle);
                }
                if (id && customUrl) {
                    this._registerCustomUrlMapping(id, customUrl);
                }

                this.pageChannelMeta = {
                    id: id || '',
                    handle: handle || '',
                    customUrl: customUrl || '',
                    name: pageName || ''
                };
            }

            // 2. Check Microformat (appears in video/channel responses)
            const micro = data?.microformat?.microformatDataRenderer;
            if (micro?.urlCanonical && (micro?.vanityChannelUrl || micro?.ownerProfileUrl)) {
                const idMatch = micro.urlCanonical.match(/channel\/(UC[\w-]{22})/);
                // Sometimes it's in vanityChannelUrl, sometimes ownerProfileUrl
                const handleUrl = micro.vanityChannelUrl || micro.ownerProfileUrl;

                const handle = handleUrl ? normalizeChannelHandle(handleUrl) : '';
                if (idMatch && handle) {
                    this._registerMapping(idMatch[1], handle);
                }
            }

            // 3. Check response context (sometimes contains channel info)
            const responseContext = data?.responseContext;
            if (responseContext?.webResponseContextExtensionData?.ytConfigData) {
                const ytConfig = responseContext.webResponseContextExtensionData.ytConfigData;
                if (ytConfig.channelId && ytConfig.channelName) {
                    // Try to find handle from canonicalBaseUrl
                    const handle = normalizeChannelHandle(ytConfig.canonicalBaseUrl);
                    if (handle) {
                        this._registerMapping(ytConfig.channelId, handle);
                    }
                }
            }

            // 4. Harvest mappings from per-video renderers in generic data blobs
            //    (e.g., search results, watch suggestions, lockupViewModel trees).
            //    This allows us to learn UC ID <-> @handle pairs such as
            //    browseId "UCM6nZ84qXYFWPWzlO_zpkWw" + canonicalBaseUrl
            //    "/@Santasmusicroom.Official" directly from ytInitialData.
            try {
                this._harvestRendererChannelMappings(data);
            } catch (e) {
                console.warn('FilterTube: Renderer channel harvest failed', e);
            }
        }

        /**
         * Harvest mappings from ytInitialPlayerResponse / player fetch payloads
         * that include explicit videoOwnerChannelId + ownerProfileUrl.
         */
        _harvestPlayerOwnerData(data) {
            const videoDetails = data?.videoDetails;
            const playerMicroformat = data?.microformat?.playerMicroformatRenderer;

            let ownerId = null;
            let ownerHandle = null;
            let videoId = null;

            if (videoDetails) {
                videoId =
                    videoDetails.videoId ||
                    videoDetails.encryptedVideoId ||
                    videoId;
                ownerId =
                    videoDetails.videoOwnerChannelId ||
                    videoDetails.channelId ||
                    videoDetails.externalChannelId ||
                    videoDetails.authorExternalChannelId ||
                    ownerId;
            }

            if (!ownerId && playerMicroformat) {
                ownerId =
                    playerMicroformat.externalChannelId ||
                    playerMicroformat.channelId ||
                    playerMicroformat.ownerChannelId ||
                    ownerId;
            }

            if (playerMicroformat) {
                ownerHandle =
                    normalizeChannelHandle(playerMicroformat.ownerProfileUrl) ||
                    normalizeChannelHandle(playerMicroformat.canonicalBaseUrl) ||
                    normalizeChannelHandle(playerMicroformat.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl) ||
                    ownerHandle;
            }

            if (!ownerHandle && typeof videoDetails?.author === 'string') {
                ownerHandle = normalizeChannelHandle(videoDetails.author);
            }

            if (ownerId && ownerHandle) {
                this._registerMapping(ownerId, ownerHandle);
            }

            if (videoId && ownerId && ownerId.startsWith('UC')) {
                this._registerVideoChannelMapping(videoId, ownerId);
            }

            if (videoId) {
                const lengthSeconds =
                    (playerMicroformat && playerMicroformat.lengthSeconds) ||
                    (videoDetails && videoDetails.lengthSeconds) ||
                    null;

                const publishDate = (playerMicroformat && playerMicroformat.publishDate) ? String(playerMicroformat.publishDate) : '';
                const rawViewCount = videoDetails?.viewCount;
                const viewCount = (typeof rawViewCount === 'string' || typeof rawViewCount === 'number')
                    && /^\d+$/.test(String(rawViewCount)) && Number.isSafeInteger(Number(rawViewCount)) ? String(rawViewCount) : null;
                const isLive = videoDetails?.isLive === true || videoDetails?.isLiveContent === true;
                const uploadDate = (playerMicroformat && playerMicroformat.uploadDate) ? String(playerMicroformat.uploadDate) : '';
                const category = (playerMicroformat && (playerMicroformat.category || playerMicroformat.genre))
                    ? String(playerMicroformat.category || playerMicroformat.genre)
                    : '';
                const language = extractVideoLanguageFromPlayerResponse(data?.playerResponse || data);

                const shortDescription = typeof videoDetails?.shortDescription === 'string'
                    ? videoDetails.shortDescription.trim()
                    : '';
                const title = typeof videoDetails?.title === 'string'
                    ? videoDetails.title.trim()
                    : (typeof playerMicroformat?.title?.simpleText === 'string' ? playerMicroformat.title.simpleText.trim() : '');
                const channelName = typeof videoDetails?.author === 'string'
                    ? videoDetails.author.trim()
                    : (typeof playerMicroformat?.ownerChannelName === 'string' ? playerMicroformat.ownerChannelName.trim() : '');
                const keywords = Array.isArray(videoDetails?.keywords)
                    ? videoDetails.keywords.map(value => typeof value === 'string' ? value.trim() : '').filter(Boolean)
                    : [];

                if (viewCount !== null || lengthSeconds || publishDate || uploadDate || category || language.languageCode || title || ownerId || ownerHandle || channelName || shortDescription || keywords.length > 0) {
                    this._registerVideoMetaMapping(videoId, {
                        ...(viewCount !== null ? { viewCount, isLive } : {}),
                        lengthSeconds,
                        publishDate,
                        uploadDate,
                        category,
                        ...language,
                        title,
                        channelId: ownerId || '',
                        channelName,
                        channelHandle: ownerHandle || '',
                        identityVerified: true,
                        textVerified: true,
                        shortDescription,
                        keywords
                    });
                }
            }

            const playlistContents =
                data?.playlist?.contents ||
                data?.playlistPanel?.contents ||
                data?.contents?.twoColumnWatchNextResults?.playlist?.playlist?.contents ||
                data?.contents?.playlistPanelRenderer?.contents ||
                [];

            if (Array.isArray(playlistContents) && playlistContents.length > 0) {
                playlistContents.forEach(entry => {
                    const renderer =
                        entry?.playlistPanelVideoRenderer ||
                        entry?.playlistPanelVideoWrapperRenderer?.primaryRenderer;
                    if (!renderer) return;

                    const playlistVideoId =
                        renderer?.videoId ||
                        renderer?.navigationEndpoint?.watchEndpoint?.videoId ||
                        renderer?.navigationEndpoint?.watchEndpoint?.playlistId ||
                        '';

                    const browse = renderer?.shortBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint;
                    const browseId = browse?.browseId;
                    const canonical = browse?.canonicalBaseUrl;
                    const normalizedHandle = normalizeChannelHandle(
                        canonical || renderer?.shortBylineText?.runs?.[0]?.text || ''
                    );
                    if (browseId && normalizedHandle) {
                        this._registerMapping(browseId, normalizedHandle);
                    }

                    if (playlistVideoId && typeof playlistVideoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(playlistVideoId) && browseId && typeof browseId === 'string' && browseId.startsWith('UC')) {
                        this._registerVideoChannelMapping(playlistVideoId, browseId);
                    }
                });
            }
        }

        /**
         * Recursively scan a data tree for video-like renderers and register
         * any UC ID <-> @handle pairs found in their byline navigation endpoints.
         */
        _harvestRendererChannelMappings(root) {

            if (!root || typeof root !== 'object') return;

            const visited = new WeakSet();

            const visit = (node) => {
                if (!node || typeof node !== 'object') return;
                if (visited.has(node)) return;
                visited.add(node);

                this._harvestBrowseEndpoint(node);

                // Identify any video renderer nested under known keys.
                let candidate = node;
                if (candidate.videoRenderer) {
                    candidate = candidate.videoRenderer;
                } else if (candidate.compactVideoRenderer) {
                    candidate = candidate.compactVideoRenderer;
                } else if (candidate.playlistVideoRenderer) {
                    candidate = candidate.playlistVideoRenderer;
                } else if (candidate.lockupViewModel) {
                    candidate = candidate.lockupViewModel;
                } else if (candidate.videoWithContextRenderer) {
                    candidate = candidate.videoWithContextRenderer;
                } else if (candidate.richItemRenderer?.content?.videoRenderer) {
                    candidate = candidate.richItemRenderer.content.videoRenderer;
                } else if (candidate.richItemRenderer?.content?.videoWithContextRenderer) {
                    candidate = candidate.richItemRenderer.content.videoWithContextRenderer;
                } else if (candidate.richItemRenderer?.content?.lockupViewModel) {
                    candidate = candidate.richItemRenderer.content.lockupViewModel;
                } else if (candidate.content?.videoRenderer) {
                    candidate = candidate.content.videoRenderer;
                } else if (candidate.content?.videoWithContextRenderer) {
                    candidate = candidate.content.videoWithContextRenderer;
                } else if (candidate.content?.lockupViewModel) {
                    candidate = candidate.content.lockupViewModel;
                }

                this._harvestFromRendererByline(candidate);
                this._harvestVideoOwnerFromRenderer(candidate);
                this._harvestShortOwner(node);

                for (const key in node) {
                    if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
                    const value = node[key];
                    if (value && typeof value === 'object') {
                        visit(value);
                    }
                }
            };

            visit(root);
        }

        /**
         * Shorts name their channel in a few places the page already sends: a reelItemRenderer's
         * reel player header, a reelWatchEndpoint's overlay (header or channel bar), and a Shorts
         * lockup's avatar. Learn videoId -> channel from each, so a shelf Short that names no channel
         * can still be matched in allow mode. Only the owner's own browse endpoint is read: never a
         * title, a sound pivot or another link in the overlay.
         */
        _harvestShortOwner(node) {
            if (!node || typeof node !== 'object') return;
            const reel = node.reelItemRenderer && typeof node.reelItemRenderer === 'object' ? node.reelItemRenderer : null;
            const endpoint = node.reelWatchEndpoint && typeof node.reelWatchEndpoint === 'object'
                ? node.reelWatchEndpoint
                : reel?.navigationEndpoint?.reelWatchEndpoint;
            const lockup = node.shortsLockupViewModel || node.shortsLockupViewModelV2 || null;
            const videoId = [reel?.videoId, endpoint?.videoId, lockup?.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId]
                .find(value => typeof value === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(value)) || '';
            if (!videoId) return;
            const owners = [];
            const overlay = endpoint?.overlay?.reelPlayerOverlayRenderer;
            if (overlay) {
                owners.push(overlay.reelPlayerHeaderSupportedRenderers?.reelPlayerHeaderRenderer?.channelNavigationEndpoint?.browseEndpoint);
                const items = overlay.metapanel?.reelMetapanelViewModel?.metadataItems;
                for (const item of Array.isArray(items) ? items : []) {
                    const bar = item?.reelChannelBarViewModel;
                    if (!bar) continue;
                    for (const run of Array.isArray(bar.channelName?.commandRuns) ? bar.channelName.commandRuns : []) {
                        owners.push(run?.onTap?.innertubeCommand?.browseEndpoint);
                    }
                    owners.push(bar.channelAvatar?.avatarViewModel?.endpoint?.innertubeCommand?.browseEndpoint);
                    owners.push(bar.onTap?.innertubeCommand?.browseEndpoint);
                }
            }
            if (lockup) {
                owners.push(lockup.belowThumbnailMetadata?.avatar?.avatarViewModel?.endpoint?.innertubeCommand?.browseEndpoint);
            }
            const owner = owners.find(browse => typeof browse?.browseId === 'string' && /^UC[\w-]{22}$/.test(browse.browseId));
            if (!owner) return;
            this._registerVideoChannelMapping(videoId, owner.browseId);
            const handle = typeof owner.canonicalBaseUrl === 'string' ? normalizeChannelHandle(owner.canonicalBaseUrl) : '';
            if (handle) this._registerMapping(owner.browseId, handle);
        }

        _harvestVideoOwnerFromRenderer(renderer) {
            if (!renderer || typeof renderer !== 'object') return;

            const videoId = renderer.videoId || renderer.contentId || renderer.navigationEndpoint?.watchEndpoint?.videoId || '';
            if (!videoId || typeof videoId !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return;

            const ownerId =
                renderer?.kidsVideoOwnerExtension?.externalChannelId ||
                renderer?.kidsVideoOwnerExtension?.channelId ||
                '';

            if (ownerId && typeof ownerId === 'string' && ownerId.startsWith('UC')) {
                this._registerVideoChannelMapping(videoId, ownerId);
                return;
            }

            const byline = renderer.shortBylineText || renderer.longBylineText || renderer.ownerText;
            const browseId = byline?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || '';
            if (browseId && typeof browseId === 'string' && browseId.startsWith('UC')) {
                this._registerVideoChannelMapping(videoId, browseId);
                return;
            }

            const lockupBrowse = renderer?.metadata?.lockupMetadataViewModel?.image?.decoratedAvatarViewModel?.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint;
            const lockupBrowseId = lockupBrowse?.browseId;
            if (lockupBrowseId && typeof lockupBrowseId === 'string' && lockupBrowseId.startsWith('UC')) {
                this._registerVideoChannelMapping(videoId, lockupBrowseId);
                const canonical = lockupBrowse?.canonicalBaseUrl || '';
                const normalized = typeof canonical === 'string' ? normalizeChannelHandle(canonical) : '';
                if (normalized) {
                    this._registerMapping(lockupBrowseId, normalized);
                }
            }
        }

        _registerVideoChannelMapping(videoId, channelId) {
            if (!videoId || !channelId) return;

            if (!this.settings || typeof this.settings !== 'object') {
                this.settings = {};
            }
            if (!this.settings.videoChannelMap || typeof this.settings.videoChannelMap !== 'object') {
                this.settings.videoChannelMap = {};
            }
            const current = this.settings.videoChannelMap;
            if (current && current[videoId] === channelId) return;

            current[videoId] = channelId;
            queueVideoChannelMapping(videoId, channelId);
        }

        _registerVideoMetaMapping(videoId, meta) {
            if (!videoId || !meta || typeof meta !== 'object') return;

            if (!this.settings || typeof this.settings !== 'object') {
                this.settings = {};
            }
            if (!this.settings.videoMetaMap || typeof this.settings.videoMetaMap !== 'object') {
                this.settings.videoMetaMap = {};
            }
            const current = this.settings.videoMetaMap;
            const existing = current[videoId] && typeof current[videoId] === 'object'
                ? current[videoId]
                : {};
            const merged = { ...existing };
            const incomingLengthSeconds = meta.lengthSeconds;
            if ((typeof meta.viewCount === 'string' || typeof meta.viewCount === 'number')
                && /^\d+$/.test(String(meta.viewCount)) && Number.isSafeInteger(Number(meta.viewCount))) {
                merged.viewCount = String(meta.viewCount);
                merged.isLive = meta.isLive === true;
            }
            const incomingPublishDate = typeof meta.publishDate === 'string' ? meta.publishDate.trim() : '';
            const incomingUploadDate = typeof meta.uploadDate === 'string' ? meta.uploadDate.trim() : '';
            const incomingCategory = typeof meta.category === 'string' ? meta.category.trim() : '';
            const incomingLanguageCode = normalizeVideoLanguageCode(meta.languageCode) || (meta.languageCode === 'und' ? 'und' : '');
            const incomingLanguageSource = typeof meta.languageSource === 'string' ? meta.languageSource.trim() : '';
            const incomingLanguageConfidence = ['high', 'medium', 'unknown'].includes(meta.languageConfidence)
                ? meta.languageConfidence
                : '';
            const incomingTitle = typeof meta.title === 'string' ? meta.title.trim() : '';
            const incomingChannelId = typeof meta.channelId === 'string' && /^UC[a-zA-Z0-9_-]{22}$/.test(meta.channelId.trim())
                ? meta.channelId.trim()
                : '';
            const incomingChannelName = typeof meta.channelName === 'string' ? meta.channelName.trim() : '';
            const incomingChannelHandle = typeof meta.channelHandle === 'string' ? meta.channelHandle.trim() : '';
            const incomingShortDescription = typeof meta.shortDescription === 'string' ? meta.shortDescription.trim() : '';
            const incomingKeywords = Array.isArray(meta.keywords)
                ? meta.keywords.map(value => typeof value === 'string' ? value.trim() : '').filter(Boolean)
                : [];
            if (incomingLengthSeconds !== null && incomingLengthSeconds !== undefined && incomingLengthSeconds !== '') {
                merged.lengthSeconds = incomingLengthSeconds;
            }
            if (incomingPublishDate) merged.publishDate = incomingPublishDate;
            if (incomingUploadDate) merged.uploadDate = incomingUploadDate;
            if (incomingCategory) merged.category = incomingCategory;
            if (incomingLanguageCode) merged.languageCode = incomingLanguageCode;
            if (incomingLanguageSource) merged.languageSource = incomingLanguageSource;
            if (incomingLanguageConfidence) merged.languageConfidence = incomingLanguageConfidence;
            if (incomingTitle) merged.title = incomingTitle;
            if (incomingChannelId) merged.channelId = incomingChannelId;
            if (incomingChannelName) merged.channelName = incomingChannelName;
            if (incomingChannelHandle) merged.channelHandle = incomingChannelHandle;
            if (meta.identityVerified === true) merged.identityVerified = true;
            if (meta.textVerified === true) merged.textVerified = true;
            if (incomingShortDescription) merged.shortDescription = incomingShortDescription;
            if (incomingKeywords.length > 0) merged.keywords = incomingKeywords;
            const same =
                (existing.viewCount === merged.viewCount)
                && (existing.isLive === merged.isLive)
                && (existing.lengthSeconds === merged.lengthSeconds)
                && (existing.publishDate === merged.publishDate)
                && (existing.uploadDate === merged.uploadDate)
                && (existing.category === merged.category)
                && (existing.languageCode === merged.languageCode)
                && (existing.languageSource === merged.languageSource)
                && (existing.languageConfidence === merged.languageConfidence)
                && (existing.title === merged.title)
                && (existing.channelId === merged.channelId)
                && (existing.channelName === merged.channelName)
                && (existing.channelHandle === merged.channelHandle)
                && (existing.identityVerified === merged.identityVerified)
                && (existing.textVerified === merged.textVerified)
                && (existing.shortDescription === merged.shortDescription)
                && JSON.stringify(existing.keywords || []) === JSON.stringify(merged.keywords || []);
            if (same) return;

            current[videoId] = merged;
            queueVideoMetaMapping(videoId, merged);
        }

        /**
         * Given a normalized video renderer object, extract channel browseId and
         * canonicalBaseUrl/@handle from its byline/owner fields and register
         * a mapping when possible.
         */
        _harvestFromRendererByline(renderer) {
            if (!renderer || typeof renderer !== 'object') return;

            const byline = renderer.shortBylineText || renderer.longBylineText || renderer.ownerText;
            if (!byline || !Array.isArray(byline.runs)) return;

            for (const run of byline.runs) {
                if (!run || typeof run !== 'object') continue;

                const browse = run.navigationEndpoint?.browseEndpoint;
                if (!browse) continue;

                const browseId = browse.browseId;
                if (!browseId || typeof browseId !== 'string' || !browseId.startsWith('UC')) continue;

                let handle = null;
                let customUrl = null;

                const canonical = browse.canonicalBaseUrl || browse.canonicalUrl || browse.url;
                if (typeof canonical === 'string') {
                    // Check for @handle
                    const normalized = normalizeChannelHandle(canonical);
                    if (normalized) {
                        handle = normalized;
                    }
                    // Check for /c/Name or /user/Name customUrl
                    if (!handle) {
                        if (canonical.startsWith('/c/')) {
                            const slug = canonical.split('/')[2];
                            if (slug) customUrl = `c/${slug.split('?')[0].split('#')[0]}`;
                        } else if (canonical.startsWith('/user/')) {
                            const slug = canonical.split('/')[2];
                            if (slug) customUrl = `user/${slug.split('?')[0].split('#')[0]}`;
                        }
                    }
                }

                if (!handle && typeof run.text === 'string') {
                    const normalized = normalizeChannelHandle(run.text);
                    if (normalized) handle = normalized;
                }

                // Register handle → UC ID mapping
                if (handle) {
                    this._registerMapping(browseId, handle);
                }
                // Register customUrl → UC ID mapping for c/Name channels
                if (customUrl) {
                    this._registerCustomUrlMapping(browseId, customUrl);
                }
            }
        }

        /**
         * Register a bidirectional mapping between UC ID and handle
         */
        _registerMapping(id, handle) {
            if (!id || !handle) return;

            if (!this.settings || typeof this.settings !== 'object') {
                this.settings = {};
            }
            if (!this.settings.channelMap || typeof this.settings.channelMap !== 'object') {
                this.settings.channelMap = {};
            }

            // Keys are lowercase for case-insensitive lookup
            // Values preserve ORIGINAL case from YouTube
            const keyId = id.toLowerCase();
            const keyHandle = handle.toLowerCase();

            // Only save if this is a new mapping
            if (this.channelMap[keyId] !== handle) {
                this.channelMap[keyId] = handle;      // UC... -> @BTS (original case)
                this.channelMap[keyHandle] = id;      // @bts -> UCLkAepWjdylmXSltofFvsYQ (original case)
                this.settings.channelMap[keyId] = handle;
                this.settings.channelMap[keyHandle] = id;
                this.channelIndexesDirty = true;

                postLogToBridge('log', `🧠 LEARNED MAPPING: ${id} <-> ${handle}`);

                // Send to background via content_bridge to persist in storage
                try {
                    window.postMessage({
                        type: 'FilterTube_UpdateChannelMap',
                        payload: [{ id: id, handle: handle }],  // Send original case
                        source: 'filter_logic'
                    }, '*');
                } catch (e) {
                    console.warn('FilterTube: Failed to send channel map update', e);
                }
            }
        }

        /**
         * Register a mapping between customUrl (c/Name or user/Name) and UC ID
         */
        _registerCustomUrlMapping(id, customUrl) {
            if (!id || !customUrl) return;

            if (!this.settings || typeof this.settings !== 'object') {
                this.settings = {};
            }
            if (!this.settings.channelMap || typeof this.settings.channelMap !== 'object') {
                this.settings.channelMap = {};
            }

            // Normalize customUrl: decode and lowercase for key
            let normalizedCustomUrl = customUrl.toLowerCase();
            try {
                normalizedCustomUrl = decodeURIComponent(normalizedCustomUrl).toLowerCase();
            } catch (e) {
                // ignore
            }

            // Only save if this is a new mapping
            if (this.channelMap[normalizedCustomUrl] !== id) {
                this.channelMap[normalizedCustomUrl] = id;  // c/name -> UC... (original case)
                this.settings.channelMap[normalizedCustomUrl] = id;
                this.channelIndexesDirty = true;

                postLogToBridge('log', `🧠 LEARNED CUSTOM URL MAPPING: ${customUrl} -> ${id}`);

                // Send to background via content_bridge to persist in storage
                try {
                    window.postMessage({
                        type: 'FilterTube_UpdateCustomUrlMap',
                        payload: { customUrl: normalizedCustomUrl, id: id },
                        source: 'filter_logic'
                    }, '*');
                } catch (e) {
                    console.warn('FilterTube: Failed to send custom URL map update', e);
                }
            }
        }

        /**
         * Debug logging function
         */
        _log(message, ...args) {
            const enabled = (() => {
                try {
                    return !!window.__filtertubeDebug || document.documentElement?.getAttribute('data-filtertube-debug') === 'true';
                } catch (e) {
                    return !!this.debugEnabled;
                }
            })();
            if (enabled) {
                console.log(`FilterTube (Filter):`, message, ...args);
            }
        }

        _logWhitelistDecision(reason, details = {}) {
            try {
                if (this.settings?.listMode !== 'whitelist') return;
                const debugEnabled = (() => {
                    try {
                        return !!window.__filtertubeDebug || document.documentElement?.getAttribute('data-filtertube-debug') === 'true';
                    } catch (e) {
                        return !!window.__filtertubeDebug;
                    }
                })();
                if (!debugEnabled) return;
                console.log('FilterTube Whitelist (JSON):', {
                    reason,
                    ...details
                });
            } catch (e) {
            }
        }

        _unwrapRendererForFiltering(item, rendererType) {
            if (!item || typeof item !== 'object') {
                return { item, rendererType, wrapperRendererType: null };
            }

            if (rendererType === 'richItemRenderer') {
                const content = item.content;
                if (content && typeof content === 'object') {
                    const preferredNestedRenderers = [
                        'videoRenderer',
                        'videoWithContextRenderer',
                        'compactVideoRenderer',
                        'gridVideoRenderer',
                        'playlistVideoRenderer',
                        'playlistPanelVideoRenderer',
                        'lockupViewModel',
                        'shortsLockupViewModel',
                        'shortsLockupViewModelV2',
                        'reelItemRenderer',
                        'backstagePostThreadRenderer',
                        'backstagePostRenderer',
                        'channelRenderer',
                        'gridChannelRenderer',
                        'radioRenderer',
                        'compactRadioRenderer',
                        'playlistRenderer',
                        'compactPlaylistRenderer'
                    ];

                    for (const nestedRendererType of preferredNestedRenderers) {
                        if (content[nestedRendererType] && typeof content[nestedRendererType] === 'object') {
                            return {
                                item: content[nestedRendererType],
                                rendererType: nestedRendererType,
                                wrapperRendererType: rendererType
                            };
                        }
                    }
                }
            }

            return { item, rendererType, wrapperRendererType: null };
        }

        _paths(value) {
            if (!value) return [];
            return Array.isArray(value) ? value : [value];
        }

        _collectTextFromPaths(item, paths) {
            const collected = [];
            const seen = new Set();
            for (const path of this._paths(paths)) {
                let text = '';
                if (path === 'metadataRows') {
                    text = flattenMetadataRowsContainer(item?.metadataRows);
                } else {
                    const value = getByPath(item, path);
                    const looksLikeMetadataRows = Array.isArray(value) && value.some(row => row && typeof row === 'object' && (row.metadataParts || row.text || row.title || row.subtitle));
                    text = looksLikeMetadataRows || (value && typeof value === 'object' && !Array.isArray(value) && (value.metadataRows || value.rows))
                        ? flattenMetadataRowsContainer(value)
                        : flattenText(value);
                }
                if (!text || typeof text !== 'string') continue;
                const normalized = text.trim();
                if (!normalized) continue;
                const key = normalized.toLowerCase();
                if (seen.has(key)) continue;
                seen.add(key);
                collected.push(normalized);
            }
            return collected;
        }

        _extractVideoId(item, rules) {
            const paths = rules && rules.videoId ? this._paths(rules.videoId) : [];
            const directCandidates = [
                item?.videoId,
                item?.contentId,
                item?.encryptedVideoId,
                item?.navigationEndpoint?.watchEndpoint?.videoId,
                item?.secondaryNavigationEndpoint?.watchEndpoint?.videoId,
                item?.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.videoId,
                item?.onTap?.innertubeCommand?.watchEndpoint?.videoId,
                item?.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId
            ];
            for (const path of paths) {
                directCandidates.push(getByPath(item, path));
            }
            for (const candidate of directCandidates) {
                if (typeof candidate === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
                    return candidate;
                }
            }
            return '';
        }

        _extractPlaylistId(item) {
            const candidates = [
                item?.playlistId,
                item?.navigationEndpoint?.watchEndpoint?.playlistId,
                item?.secondaryNavigationEndpoint?.watchEndpoint?.playlistId,
                item?.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.playlistId,
                item?.onTap?.innertubeCommand?.watchEndpoint?.playlistId
            ];
            for (const candidate of candidates) {
                if (typeof candidate === 'string' && candidate.trim()) {
                    return candidate.trim();
                }
            }
            return '';
        }

        _emptyChannelInfo() {
            return { name: '', id: '', handle: '', customUrl: '', logo: '' };
        }

        _hasChannelPolicyRules(listMode = '') {
            const hasBlockChannels = Array.isArray(this.settings.filterChannels) && this.settings.filterChannels.length > 0;
            const hasWhitelistChannels = listMode === 'whitelist' && Array.isArray(this.settings.whitelistChannels) && this.settings.whitelistChannels.length > 0;
            return hasBlockChannels || hasWhitelistChannels;
        }

        _buildCandidate(item, rendererType, wrapperRendererType = null, options = {}) {
            const rules = FILTER_RULES[rendererType] || {};
            const title = this._extractTitle(item, rules);
            const shouldExtractSearchMetadata = options && options.extractSearchMetadata === true;
            let description = shouldExtractSearchMetadata ? this._extractDescription(item, rules) : '';
            const shouldExtractChannelIdentity = options && options.extractChannelIdentity === true;
            const channelInfo = shouldExtractChannelIdentity
                ? this._extractChannelInfo(item, rules)
                : this._emptyChannelInfo();
            const collaborators = Array.isArray(channelInfo) ? channelInfo : [channelInfo].filter(Boolean);
            const videoId = this._extractVideoId(item, rules);
            const cachedVideoMeta = shouldExtractSearchMetadata && videoId && this.settings?.videoMetaMap?.[videoId] && typeof this.settings.videoMetaMap[videoId] === 'object'
                ? this.settings.videoMetaMap[videoId]
                : null;
            if (!description && typeof cachedVideoMeta?.shortDescription === 'string') {
                description = cachedVideoMeta.shortDescription.trim();
            }
            const playlistId = this._extractPlaylistId(item);
            // Search metadata is comparatively expensive to collect and is not
            // consulted by channel/video-ID/content policies. Keep the full
            // extraction path only when a keyword policy (or debug tracing)
            // can actually consume it.
            const channelNameParts = shouldExtractSearchMetadata ? this._collectTextFromPaths(item, rules.channelName) : [];
            const durationParts = shouldExtractSearchMetadata ? this._collectTextFromPaths(item, rules.duration) : [];
            const publishedTimeParts = shouldExtractSearchMetadata ? this._collectTextFromPaths(item, rules.publishedTime) : [];
            const viewCountParts = shouldExtractSearchMetadata ? this._collectTextFromPaths(item, rules.viewCount) : [];
            const metadataRowParts = shouldExtractSearchMetadata ? this._collectTextFromPaths(item, rules.metadataRows) : [];
            const commentTextParts = shouldExtractSearchMetadata ? this._collectTextFromPaths(item, rules.commentText) : [];
            const extendedMetadataParts = shouldExtractSearchMetadata
                ? this._collectTextFromPaths(item, [
                    'metadataText.simpleText',
                    'metadataText.runs',
                    'detailedMetadataSnippets.0.snippetText.simpleText',
                    'detailedMetadataSnippets.0.snippetText.runs',
                    'videoDetails.shortDescription',
                    'videoDetails.keywords',
                    'microformat.playerMicroformatRenderer.description.simpleText',
                    'microformat.playerMicroformatRenderer.description.runs',
                    'playerResponse.videoDetails.shortDescription',
                    'playerResponse.videoDetails.keywords',
                    'playerResponse.microformat.playerMicroformatRenderer.description.simpleText',
                    'playerResponse.microformat.playerMicroformatRenderer.description.runs',
                    'accessibility.accessibilityData.label',
                    'accessibilityText'
                ])
                : [];
            const metadataParts = [
                ...channelNameParts,
                ...durationParts,
                ...publishedTimeParts,
                ...viewCountParts,
                ...metadataRowParts,
                ...commentTextParts,
                ...extendedMetadataParts
            ];
            const channel = collaborators[0] || { name: '', id: '', handle: '', customUrl: '', logo: '' };
            const lowerTitle = title.toLowerCase();
            const isMix = (
                rendererType === 'radioRenderer' ||
                rendererType === 'compactRadioRenderer' ||
                (playlistId && playlistId.startsWith('RD')) ||
                /^mix\s*[-:]/i.test(title) ||
                lowerTitle.includes('youtube mix')
            );
            const isShort = (
                rendererType === 'reelItemRenderer' ||
                rendererType === 'shortsLockupViewModel' ||
                rendererType === 'shortsLockupViewModelV2'
            );
            const isComment = rendererType.includes('comment') || rendererType.includes('Comment');
            const isPlaylist = (
                rendererType.includes('Playlist') ||
                rendererType === 'playlistRenderer' ||
                rendererType === 'gridPlaylistRenderer' ||
                Boolean(playlistId)
            );

            return {
                rendererType,
                wrapperRendererType,
                surface: '',
                videoId,
                playlistId,
                title,
                description,
                tags: shouldExtractSearchMetadata
                    ? [
                        ...this._collectTextFromPaths(item, ['videoDetails.keywords', 'playerResponse.videoDetails.keywords']),
                        ...(Array.isArray(cachedVideoMeta?.keywords) ? cachedVideoMeta.keywords : [])
                    ]
                    : [],
                metadataText: metadataParts.join(' ').trim(),
                durationText: durationParts.join(' '),
                publishedTimeText: publishedTimeParts.join(' '),
                viewCountText: viewCountParts.join(' '),
                channel,
                collaborators,
                isMix,
                isShort,
                isPlaylist,
                isComment,
                isStructural: WHITELIST_CONTAINER_RENDERERS.has(rendererType) || CHIP_RENDERERS.has(rendererType)
            };
        }

        /**
         * Android NativeOwnedFilterDecider lines 884-999: a video whose channel isn't known yet.
         * Returns 'block', 'allow', 'wait' (hidden: the data-level filter can't hold a card back, so
         * waiting means removing it; the page scan re-decides when the channel arrives) or null
         * (the channel is known, or the extension keeps its own fallback: an unmatched card in
         * block mode with a weak solo identity still shows, since the site may never name it).
         */
        _pendingChannelIdentityDecision(item, candidate, collaborators, context) {
            const Identity = window.FilterTubeIdentity;
            if (!Identity || typeof Identity.decidePendingChannelIdentity !== 'function') return null;
            const { listMode, videoId, skipKeywordFiltering, rules, rendererType } = context;
            if (!videoId || candidate.isPlaylist || candidate.isStructural || candidate.isMix) return null;
            const allowMode = listMode === 'whitelist';
            const filterChannels = Array.isArray(this.settings.filterChannels) ? this.settings.filterChannels : [];
            const whitelistChannels = Array.isArray(this.settings.whitelistChannels) ? this.settings.whitelistChannels : [];
            const hasChannelRules = filterChannels.length > 0 || whitelistChannels.length > 0;
            if (!hasChannelRules && !(allowMode && candidate.isShort)) return null;
            const layered = this.settings.listLayered === true;
            const blockedVideo = this.blockedVideoIdSet.has(videoId);
            const allowedVideo = this.allowedVideoIdSet.has(videoId);
            // Video ids decide before the channel (layered: a blocked id hides at once).
            if (blockedVideo || (!layered && allowedVideo)) return null;
            const bylineLabel = [item?.shortBylineText, item?.longBylineText, item?.ownerText]
                .map(text => flattenText(text)).filter(Boolean).join(' ');
            const strength = Identity.channelIdentityStrength(collaborators, {
                indexes: [this.filterChannelIndex, this.whitelistChannelIndex],
                channelMap: this.channelMap,
                expectedCollaboratorCount: Identity.collapsedCollaboratorExpectedCount(bylineLabel)
            });
            if (strength === 'strong') return null;
            // On a creator's own page the page names the channel for its shelves (the app's channel
            // page carries it on every card); the extension's creator-page fallback below decides.
            if (strength === 'weak' && this.pageChannelMeta) {
                try {
                    const path = document.location?.pathname || '';
                    if (/^\/(@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)(?:\/|$)/i.test(path)) return null;
                } catch (e) {
                }
            }
            const keywordMatch = (keywords) => {
                if (skipKeywordFiltering || !Array.isArray(keywords) || keywords.length === 0) return false;
                const textToSearch = this._candidateSearchText(candidate);
                return keywords.some(keywordRegex =>
                    this._regexMatches(keywordRegex, this._keywordText(keywordRegex, candidate, textToSearch)) &&
                    this._keywordDateFilterAllows(keywordRegex, candidate, item, rules, rendererType));
            };
            const decision = Identity.decidePendingChannelIdentity({
                layered,
                allowMode,
                isShort: candidate.isShort === true,
                blockedKeyword: keywordMatch(this.settings.filterKeywords),
                allowedKeyword: keywordMatch(this.settings.whitelistKeywords),
                blockedChannelName: Identity.matchesChannelNameRows(collaborators, this.filterChannelIndex),
                allowedChannelName: Identity.matchesChannelNameRows(collaborators, this.whitelistChannelIndex),
                allowedVideo,
                // Android mainBlockedChannelKeys: channel rows other than BlockTube name rows.
                hasBlockedChannelRules: filterChannels.some(entry => entry && entry.source !== 'blocktube-channel-name')
            });
            if (decision !== 'wait') return decision;
            // A collaboration still loading waits in every mode; a weak solo card waits under allow
            // mode or layered rules, and otherwise keeps the extension's own fallback.
            return (strength === 'resolving' || allowMode || layered) ? 'wait' : null;
        }

        _candidateSearchText(candidate) {
            if (!candidate || typeof candidate !== 'object') return '';
            const channelText = (candidate.collaborators || [])
                .map(channel => [channel?.name, channel?.handle, channel?.customUrl, channel?.id].filter(Boolean).join(' '))
                .filter(Boolean)
                .join(' ');
            return [
                candidate.title,
                candidate.description,
                Array.isArray(candidate.tags) ? candidate.tags.join(' ') : '',
                candidate.metadataText,
                channelText
            ].filter(Boolean).join(' ').trim();
        }

        _extractAutoplayEndpointVideoId(endpoint) {
            const candidates = [
                endpoint?.watchEndpoint?.videoId,
                endpoint?.command?.watchEndpoint?.videoId,
                endpoint?.innertubeCommand?.watchEndpoint?.videoId
            ];
            for (const candidate of candidates) {
                if (typeof candidate === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
                    return candidate;
                }
            }
            return '';
        }

        _autoplayEndpointCandidate(endpoint, endpointKey = '') {
            const videoId = this._extractAutoplayEndpointVideoId(endpoint);
            const mappedChannelId = videoId && this.settings.videoChannelMap
                ? this.settings.videoChannelMap[videoId]
                : '';
            const channel = mappedChannelId && typeof mappedChannelId === 'string'
                ? { name: '', id: mappedChannelId, handle: '', customUrl: '', logo: '' }
                : this._emptyChannelInfo();

            return {
                rendererType: endpointKey || 'autoplayEndpoint',
                wrapperRendererType: 'watchAutoplaySet',
                surface: 'watch-autoplay-endpoint',
                videoId,
                playlistId: endpoint?.watchEndpoint?.playlistId || endpoint?.watchPlaylistEndpoint?.playlistId || '',
                title: '',
                description: '',
                tags: [],
                metadataText: '',
                durationText: '',
                publishedTimeText: '',
                viewCountText: '',
                channel,
                collaborators: [channel],
                isMix: false,
                isShort: false,
                isPlaylist: false,
                isComment: false,
                isStructural: false
            };
        }

        _shouldBlockAutoplayEndpoint(endpoint, endpointKey = '') {
            if (!endpoint || typeof endpoint !== 'object') return false;
            const candidate = this._autoplayEndpointCandidate(endpoint, endpointKey);
            const videoId = candidate.videoId;
            if (!videoId) return false;
            if (this.askParentPassVideoIdSet.has(videoId)) return false;

            const listMode = (this.settings.listMode === 'whitelist') ? 'whitelist' : 'blocklist';
            const collaborators = candidate.collaborators;

            if (listMode === 'whitelist') {
                const whitelistChannels = Array.isArray(this.settings.whitelistChannels) ? this.settings.whitelistChannels : [];
                const whitelistKeywords = Array.isArray(this.settings.whitelistKeywords) ? this.settings.whitelistKeywords : [];
                const hasChannelRules = whitelistChannels.length > 0;
                const hasKeywordRules = whitelistKeywords.length > 0;

                if (!hasChannelRules && !hasKeywordRules) {
                    this._logWhitelistDecision('block:autoplay_endpoint_no_whitelist_rules', { endpointKey, videoId });
                    return true;
                }

                if (hasChannelRules) {
                    for (const collaborator of collaborators) {
                        if (collaborator && (collaborator.id || collaborator.handle || collaborator.customUrl || collaborator.name)) {
                            if (this._matchesAnyChannel(collaborator, whitelistChannels, this.whitelistChannelIndex)) {
                                this._logWhitelistDecision('allow:autoplay_endpoint_matched_channel', {
                                    endpointKey,
                                    videoId,
                                    matched: collaborator.id || collaborator.handle || collaborator.customUrl || collaborator.name || ''
                                });
                                return false;
                            }
                        }
                    }
                }

                if (hasKeywordRules) {
                    const textToSearch = this._candidateSearchText(candidate);
                    for (const keywordRegex of whitelistKeywords) {
                        if (this._regexMatches(keywordRegex, this._keywordText(keywordRegex, candidate, textToSearch)) && this._keywordDateFilterAllows(keywordRegex, candidate, null, null, 'autoplayEndpoint')) {
                            this._logWhitelistDecision('allow:autoplay_endpoint_matched_keyword', {
                                endpointKey,
                                videoId,
                                keyword: keywordRuleLabel(keywordRegex)
                            });
                            return false;
                        }
                    }
                }

                this._logWhitelistDecision('block:autoplay_endpoint_no_match', { endpointKey, videoId });
                return true;
            }

            if (Array.isArray(this.settings.filterChannels) && this.settings.filterChannels.length > 0) {
                for (const collaborator of collaborators) {
                    if (collaborator && (collaborator.id || collaborator.handle || collaborator.customUrl || collaborator.name)) {
                        if (this._matchesAnyChannel(collaborator, this.settings.filterChannels, this.filterChannelIndex)) {
                            this._log(`🚫 Blocking autoplay endpoint ${endpointKey}: ${videoId}`);
                            return true;
                        }
                    }
                }
            }

            return false;
        }

        _shouldDropAutoplayEndpointSet(obj) {
            if (!hasAutoplayEndpointKey(obj)) return false;

            // End-screen visibility controls do not disable native queue
            // navigation. Individual endpoints still pass the rules below.
            if (this.settings.disableAutoplay) {
                this._log('🚫 Removing watch autoplay endpoint set due to disable autoplay setting');
                return true;
            }
            return false;
        }

        // Issue #82: a blocked autoplay/Next endpoint used to be deleted, so
        // YouTube fell back to its own pick, which was often blocked too.
        // For ordinary (non-playlist) autoplay, point the endpoint at the
        // first related video in this same response that passes the full
        // renderer rule check (channels, keywords, content filters).
        _isPlaylistAutoplayEndpoint(endpoint) {
            if (!endpoint || typeof endpoint !== 'object') return true;
            if (endpoint.watchPlaylistEndpoint) return true;
            const watchEndpoints = [
                endpoint.watchEndpoint,
                endpoint.command?.watchEndpoint,
                endpoint.innertubeCommand?.watchEndpoint
            ].filter(Boolean);
            if (watchEndpoints.some(watch => watch.playlistId)) return true;
            const url = String(endpoint.commandMetadata?.webCommandMetadata?.url || '');
            return /[?&]list=/.test(url);
        }

        _autoplayResponseRoot() {
            const data = this._autoplayReplacementRoot;
            if (!data || typeof data !== 'object') return null;
            // get_watch responses are arrays whose entry carries watchNextResponse.
            if (Array.isArray(data)) {
                return data.find(entry => entry?.watchNextResponse)?.watchNextResponse || null;
            }
            return data.watchNextResponse || data;
        }

        _autoplayReplacementPool() {
            if (this._autoplayPool) return this._autoplayPool;
            const pool = [];
            const seen = new Set();
            const root = this._autoplayResponseRoot();
            const watchNext = root?.contents?.twoColumnWatchNextResults || root?.contents?.singleColumnWatchNextResults;
            // Playlist watch pages keep their playlist order; never replace there.
            if (!watchNext || watchNext.playlist?.playlist) {
                this._autoplayPool = pool;
                return pool;
            }
            const sources = [watchNext.secondaryResults, watchNext.results];
            const visit = (node, depth) => {
                if (!node || typeof node !== 'object' || depth > 10 || pool.length >= 40) return;
                if (Array.isArray(node)) {
                    for (const child of node) visit(child, depth + 1);
                    return;
                }
                for (const rendererType of AUTOPLAY_POOL_RENDERERS) {
                    const renderer = node[rendererType];
                    if (!renderer || typeof renderer !== 'object') continue;
                    const endpoint = rendererType === 'lockupViewModel'
                        ? renderer.rendererContext?.commandContext?.onTap?.innertubeCommand
                        : renderer.navigationEndpoint;
                    const videoId = rendererType === 'lockupViewModel'
                        ? (renderer.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' ? endpoint?.watchEndpoint?.videoId || renderer.contentId : '')
                        : (renderer.videoId || endpoint?.watchEndpoint?.videoId);
                    if (typeof videoId !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) continue;
                    // Shorts, Mixes and playlist lockups are not autoplay successors.
                    if (!endpoint?.watchEndpoint || endpoint.watchEndpoint.playlistId || seen.has(videoId)) continue;
                    seen.add(videoId);
                    pool.push({ videoId, rendererType, renderer, endpoint });
                }
                for (const [key, value] of Object.entries(node)) {
                    if (key === 'autoplay' || key === 'playlist' || AUTOPLAY_POOL_RENDERERS.has(key)) continue;
                    if (value && typeof value === 'object') visit(value, depth + 1);
                }
            };
            for (const source of sources) visit(source, 0);
            this._autoplayPool = pool;
            return pool;
        }

        _autoplayPoolEntryAllowed(entry) {
            const cache = this._autoplayPoolDecisions || (this._autoplayPoolDecisions = new Map());
            if (cache.has(entry.videoId)) return cache.get(entry.videoId);
            let allowed = false;
            try {
                allowed = !this._shouldBlock(entry.renderer, entry.rendererType);
            } catch (e) {
                allowed = false;
            }
            cache.set(entry.videoId, allowed);
            return allowed;
        }

        _rewriteAutoplayEndpoint(endpoint, fromVideoId, entry) {
            const next = JSON.parse(JSON.stringify(endpoint));
            for (const holder of [next, next.command, next.innertubeCommand]) {
                if (!holder || typeof holder !== 'object' || !holder.watchEndpoint) continue;
                const watch = holder.watchEndpoint;
                watch.videoId = entry.videoId;
                delete watch.playlistId;
                delete watch.index;
                delete watch.startTimeSeconds;
                const meta = holder.commandMetadata?.webCommandMetadata;
                if (meta && typeof meta.url === 'string') {
                    meta.url = fromVideoId && meta.url.includes(fromVideoId)
                        ? meta.url.split(fromVideoId).join(entry.videoId)
                        : `/watch?v=${entry.videoId}`;
                }
            }
            if (!next.watchEndpoint && !next.command?.watchEndpoint && !next.innertubeCommand?.watchEndpoint) {
                return JSON.parse(JSON.stringify(entry.endpoint));
            }
            return next;
        }

        /**
         * Returns the endpoint to keep for a blocked autoplay/Next entry, or
         * null when it should be removed (the pre-#82 behavior).
         */
        _replacementForBlockedAutoplayEndpoint(endpoint, endpointKey) {
            if (endpointKey === 'previousButtonVideo') return null;
            if (this.settings.enabled === false || this.settings.disableAutoplay) return null;
            if (this._isPlaylistAutoplayEndpoint(endpoint)) return null;
            const blockedVideoId = this._extractAutoplayEndpointVideoId(endpoint);
            const currentVideoId = this._autoplayResponseRoot()?.currentVideoEndpoint?.watchEndpoint?.videoId || '';
            for (const entry of this._autoplayReplacementPool()) {
                if (entry.videoId === currentVideoId) continue;
                if (!this._autoplayPoolEntryAllowed(entry)) continue;
                // Whitelist mode can reject an endpoint only because its owner is
                // not yet mapped; a fully described related card proves otherwise.
                if (entry.videoId === blockedVideoId) {
                    if (this.settings.listMode === 'whitelist') return endpoint;
                    continue;
                }
                this._log(`🔁 Replacing blocked ${endpointKey} ${blockedVideoId} with ${entry.videoId}`);
                return this._rewriteAutoplayEndpoint(endpoint, blockedVideoId, entry);
            }
            return null;
        }

        /** The text a keyword is matched against: the title alone for title-only (study) rows. */
        _keywordText(regex, candidate, fullText) {
            if (regex && regex.__filtertubeTitleOnly === true) return String(candidate?.title || '');
            return fullText;
        }

        _regexMatches(regex, text) {
            if (!regex || !text) return false;
            try {
                regex.lastIndex = 0;
                return regex.test(text);
            } catch (e) {
                return false;
            } finally {
                try {
                    regex.lastIndex = 0;
                } catch (e) {
                }
            }
        }

        _parseKeywordDateBoundary(value, endOfDay = false) {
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

        _getCurrentWatchVideoId() {
            try {
                const location = globalThis?.location;
                const path = String(location?.pathname || '');
                if (!path.startsWith('/watch')) return '';
                const params = new URLSearchParams(location?.search || '');
                const videoId = params.get('v') || '';
                return /^[a-zA-Z0-9_-]{11}$/.test(videoId) ? videoId : '';
            } catch (e) {
                return '';
            }
        }

        _extractKeywordTimestampFromVideoMeta(videoId) {
            if (!videoId || !this.settings.videoMetaMap || !this.settings.videoMetaMap[videoId]) {
                return null;
            }

            const meta = this.settings.videoMetaMap[videoId];
            const candidates = [meta?.uploadDate, meta?.publishDate];
            for (const raw of candidates) {
                const ms = this._parseKeywordDateBoundary(raw, false);
                if (ms !== null) return ms;
            }
            return null;
        }

        _extractKeywordPublishTimestamp(keywordRegex, candidate, item, rules, rendererType) {
            if (!keywordRegex?.__filtertubeDateFilter?.enabled) return null;

            const videoId = typeof candidate?.videoId === 'string' ? candidate.videoId : '';
            const isComment = candidate?.isComment === true || String(rendererType || '').toLowerCase().includes('comment');
            if (isComment) {
                const currentWatchVideoId = this._getCurrentWatchVideoId();
                const timestamp = this._extractKeywordTimestampFromVideoMeta(currentWatchVideoId) ??
                    this._extractKeywordTimestampFromVideoMeta(videoId);
                return timestamp;
            }

            const videoMetaTimestamp = this._extractKeywordTimestampFromVideoMeta(videoId);
            if (videoMetaTimestamp !== null) {
                return videoMetaTimestamp;
            }

            const relativeText = typeof candidate?.publishedTimeText === 'string' ? candidate.publishedTimeText : '';
            if (relativeText) {
                const timestamp = this._parseRelativeTimeToTimestamp(relativeText);
                if (timestamp !== null) return timestamp;
            }

            if (item && rules) {
                return this._extractPublishedTime(item, rules, rendererType);
            }

            return null;
        }

        _keywordDateFilterAllows(keywordRegex, candidate, item, rules, rendererType) {
            const dateFilter = keywordRegex?.__filtertubeDateFilter;
            if (!dateFilter?.enabled) return true;

            const timestamp = this._extractKeywordPublishTimestamp(keywordRegex, candidate, item, rules, rendererType);
            if (timestamp === null) return false;

            const fromMs = this._parseKeywordDateBoundary(dateFilter.fromDate, false);
            const toMs = this._parseKeywordDateBoundary(dateFilter.toDate, true);
            if (dateFilter.condition === 'before') {
                return toMs !== null && timestamp <= toMs;
            }
            if (dateFilter.condition === 'between') {
                const lower = fromMs !== null ? fromMs : Number.NEGATIVE_INFINITY;
                const upper = toMs !== null ? toMs : Number.POSITIVE_INFINITY;
                return timestamp >= lower && timestamp <= upper;
            }
            return fromMs !== null && timestamp >= fromMs;
        }

        /**
         * Check if an item should be blocked based on filter rules
         */
        _shouldBlock(item, rendererType, channelShelfOwner = null) {
            if (!item || typeof item !== 'object') return false;

            const originalRendererType = rendererType;
            const unwrappedRenderer = this._unwrapRendererForFiltering(item, rendererType);
            item = unwrappedRenderer.item;
            rendererType = unwrappedRenderer.rendererType;

            if (CHIP_RENDERERS.has(rendererType)) {
                return false;
            }

            const rules = FILTER_RULES[rendererType];
            if (!rules) {
                // Log unrecognized renderer types for debugging
                if (this.debugEnabled && (rendererType.endsWith('Renderer') || rendererType.endsWith('ViewModel'))) {
                    this._log(`⚠️ No rules for renderer type: ${rendererType}`);
                }
                return false;
            }

            const listMode = (this.settings.listMode === 'whitelist') ? 'whitelist' : 'blocklist';
            const needsChannelIdentity = this._hasChannelPolicyRules(listMode);
            const needsSearchMetadata = this.debugEnabled || this._searchFiltersApply() || [
                this.settings.filterKeywords,
                this.settings.whitelistKeywords,
                this.settings.filterKeywordsComments
            ].some(list => Array.isArray(list) && list.length > 0);
            const candidate = this._buildCandidate(item, rendererType, unwrappedRenderer.wrapperRendererType, {
                // Allow mode always reads the channel: a Short shows only once its channel is known.
                extractChannelIdentity: needsChannelIdentity || listMode === 'whitelist',
                extractSearchMetadata: needsSearchMetadata
            });
            const title = candidate.title;
            let channelInfo = candidate.collaborators.length > 1 ? candidate.collaborators : candidate.channel;
            const description = candidate.description;
            const videoId = candidate.videoId;
            const skipKeywordFiltering = CHANNEL_ONLY_RENDERERS.has(rendererType);
            const isCommentRenderer = candidate.isComment;

            // Shorts: if no channel identity present, try videoChannelMap (populated when user blocked Shorts)
            if (
                (!channelInfo.id && !channelInfo.handle && !channelInfo.customUrl) &&
                videoId &&
                this.settings.videoChannelMap &&
                this.settings.videoChannelMap[videoId]
            ) {
                channelInfo.id = this.settings.videoChannelMap[videoId];
                candidate.channel = channelInfo;
                candidate.collaborators = [channelInfo];
            }

            // A channel's own upload shelf can omit bylines on its immediate
            // video cards. Its explicit channel browse endpoint is a scoped
            // fallback, never a replacement for a card's own known owner.
            if (needsChannelIdentity && channelShelfOwner && CHANNEL_SHELF_VIDEO_RENDERERS.has(rendererType)
                && videoId && !candidate.isPlaylist && !candidate.isComment && !candidate.isShort
                && !Array.isArray(channelInfo)
                && !this._hasChannelShelfCardOwner(item, channelInfo)) {
                channelInfo = { ...this._emptyChannelInfo(), id: channelShelfOwner.id };
                candidate.channel = channelInfo;
                candidate.collaborators = [channelInfo];
            }

            // Handle collaboration videos (channelInfo is an array)
            const isCollaboration = Array.isArray(channelInfo);
            const collaborators = isCollaboration ? channelInfo : [channelInfo];

            // Register mappings for all extracted channel info (including customUrl → UC ID)
            for (const collaborator of collaborators) {
                if (collaborator.id && collaborator.handle) {
                    this._registerMapping(collaborator.id, collaborator.handle);
                }
                if (collaborator.id && collaborator.customUrl) {
                    this._registerCustomUrlMapping(collaborator.id, collaborator.customUrl);
                }
            }

            // Log extraction results for debugging
            if (this.debugEnabled && (title || (channelInfo && (Array.isArray(channelInfo) || channelInfo.name || channelInfo.id)) || description)) {
                const descPreview = description ? description.substring(0, 50) + '...' : '';
                if (isCollaboration) {
                    const channelNames = collaborators.map(c => c.name || c.handle || c.id).join(' & ');
                    this._log(`📋 Extracted COLLABORATION - Title: "${title}", Channels: "${channelNames}", Type: ${rendererType}`);
                } else {
                    this._log(`📋 Extracted - Title: "${title}", ID: "${channelInfo.id}", Desc: "${descPreview}", Type: ${rendererType}`);
                }
            }

            // Send collaboration data to Main World for caching
            if (isCollaboration && videoId && collaborators.length > 1) {
                try {
                    window.postMessage({
                        type: 'FilterTube_CacheCollaboratorInfo',
                        payload: {
                            videoId: videoId,
                            collaborators: collaborators
                        },
                        source: 'filter_logic'
                    }, '*');
                    postLogToBridge('log', `📤 Sent collaboration data to Main World for caching: ${videoId}`);
                } catch (e) {
                    postLogToBridge('warn', 'Failed to send collaboration data to Main World:', e);
                }
            }

            // Shorts filtering
            if (this.settings.hideAllShorts && (rendererType === 'reelItemRenderer' || rendererType === 'shortsLockupViewModel' || rendererType === 'shortsLockupViewModelV2')) {
                this._log(`🚫 Blocking Shorts: ${title || 'Unknown'}`);
                return true;
            }

            if (!isCommentRenderer && this._blocksBySearchFilters(item, rules, rendererType, candidate)) {
                this._log(`🚫 Search filters: ${title || 'Unknown'}`);
                return true;
            }

            try {
                const path = document.location?.pathname || '';
                if (path === '/feed/channels') {
                    return false;
                }
                if (
                    path === '/results' && (
                        rendererType === 'secondarySearchContainerRenderer'
                    )
                ) {
                    return false;
                }
            } catch (e) {
            }

            // A parent's "Allow once" lets the asked video through before any list rule (Android
            // NativeOwnedFilterDecider: "allowed once by a parent"); surface switches above still hide.
            if (!isCommentRenderer && videoId && this.askParentPassVideoIdSet.has(videoId)) {
                this._logWhitelistDecision('allow:ask_parent_pass', { rendererType, originalRendererType, title });
                return false;
            }

            // A card whose channel isn't known yet decides like the app (Android
            // NativeOwnedFilterDecider, "channel identity pending"); see decidePendingChannelIdentity.
            if (!isCommentRenderer) {
                const pendingDecision = this._pendingChannelIdentityDecision(item, candidate, collaborators, {
                    listMode, videoId, skipKeywordFiltering, rules, rendererType
                });
                if (pendingDecision === 'block' || pendingDecision === 'wait') {
                    this._logWhitelistDecision(`${pendingDecision}:channel_identity_pending`, { rendererType, originalRendererType, title });
                    return true;
                }
                if (pendingDecision === 'allow') {
                    this._logWhitelistDecision('allow:channel_identity_pending', { rendererType, originalRendererType, title });
                    return this._blocksByContentRules(item, rules, rendererType);
                }
            }

            // Block and allow rules stay active together. The profile mode only
            // supplies the fallback decision when neither side matches.
            if (!isCommentRenderer) {
                // What matched, for the debug log only (the user's rule, never a compiled pattern).
                let matchedRule = '';
                const matchSpecificity = (channels, channelIndex, keywords) => {
                    matchedRule = '';
                    for (const collaborator of collaborators) {
                        if (
                            collaborator &&
                            (collaborator.name || collaborator.id || collaborator.handle || collaborator.customUrl) &&
                            this._matchesAnyChannel(collaborator, channels, channelIndex)
                        ) {
                            matchedRule = `channel ${collaborator.name || collaborator.handle || collaborator.id || collaborator.customUrl}`;
                            return 2;
                        }
                    }
                    if (!skipKeywordFiltering && Array.isArray(keywords) && keywords.length > 0) {
                        const textToSearch = this._candidateSearchText(candidate);
                        for (const keywordRegex of keywords) {
                            if (
                                this._regexMatches(keywordRegex, this._keywordText(keywordRegex, candidate, textToSearch)) &&
                                this._keywordDateFilterAllows(keywordRegex, candidate, item, rules, rendererType)
                            ) {
                                matchedRule = `keyword ${keywordRuleLabel(keywordRegex)}`;
                                return 1;
                            }
                        }
                    }
                    return 0;
                };

                const blockSpecificity = videoId && this.blockedVideoIdSet.has(videoId)
                    ? 3
                    : matchSpecificity(
                        Array.isArray(this.settings.filterChannels) ? this.settings.filterChannels : [],
                        this.filterChannelIndex,
                        Array.isArray(this.settings.filterKeywords) ? this.settings.filterKeywords : []
                    );
                const blockedRule = blockSpecificity === 3 ? `video ${videoId}` : matchedRule;
                const allowSpecificity = videoId && this.allowedVideoIdSet.has(videoId)
                    ? 3
                    : matchSpecificity(
                        Array.isArray(this.settings.whitelistChannels) ? this.settings.whitelistChannels : [],
                        this.whitelistChannelIndex,
                        Array.isArray(this.settings.whitelistKeywords) ? this.settings.whitelistKeywords : []
                    );

                if (blockSpecificity > 0 || allowSpecificity > 0) {
                    // Higher target specificity wins; allow wins an equal-specificity tie.
                    // Layered rules ("Only these" plus the block list): any block match subtracts.
                    const allowWins = this.settings.listLayered === true
                        ? blockSpecificity === 0 && allowSpecificity > 0
                        : allowSpecificity >= blockSpecificity && allowSpecificity > 0;
                    if (allowWins) {
                        this._logWhitelistDecision('allow:dual_rule_precedence', {
                            rendererType,
                            originalRendererType,
                            title,
                            allowSpecificity,
                            blockSpecificity
                        });
                        // An exact allowed video ID keeps its precedence; a channel/keyword allow
                        // still passes through content filters, as in the DOM and external layers.
                        return allowSpecificity < 3 && this._blocksByContentRules(item, rules, rendererType);
                    }
                    this._log(`🚫 Blocking by ${blockedRule || 'a block rule'}: "${title || rendererType}"`);
                    return true;
                }
            }

            if (listMode === 'whitelist' && !isCommentRenderer) {
                if (WHITELIST_CONTAINER_RENDERERS.has(rendererType)) {
                    return false;
                }
                // Watch page scaffolding: these renderers often lack sufficient channel identity
                // for whitelist evaluation, but removing them breaks the watch page UI (description,
                // action buttons, channel row, and comment composer rendering).
                if (rendererType === 'videoPrimaryInfoRenderer' || rendererType === 'videoSecondaryInfoRenderer') {
                    return false;
                }
                const whitelistChannels = Array.isArray(this.settings.whitelistChannels) ? this.settings.whitelistChannels : [];
                const whitelistKeywords = Array.isArray(this.settings.whitelistKeywords) ? this.settings.whitelistKeywords : [];

                const hasChannelRules = whitelistChannels.length > 0;
                const hasKeywordRules = !skipKeywordFiltering && whitelistKeywords.length > 0;
                const hasStableChannelIdentity = collaborators.some(collaborator => Boolean(
                    collaborator && (collaborator.id || collaborator.handle || collaborator.customUrl)
                ));
                const hasNameSignal = collaborators.some(collaborator => Boolean(
                    collaborator && typeof collaborator.name === 'string' && collaborator.name.trim()
                ));
                const isShortsLikeRenderer = (
                    rendererType === 'reelItemRenderer' ||
                    rendererType === 'shortsLockupViewModel' ||
                    rendererType === 'shortsLockupViewModelV2'
                );

                if (videoId && this.kidsFallbackAllowedVideoIdSet?.has(videoId)) {
                    this._logWhitelistDecision('allow:kids_allowed_video', {
                        rendererType,
                        originalRendererType,
                        title
                    });
                    return this._blocksByContentRules(item, rules, rendererType);
                }

                if (!hasChannelRules && !hasKeywordRules) {
                    this._logWhitelistDecision('block:no_whitelist_rules', {
                        rendererType,
                        originalRendererType,
                        title
                    });
                    return true;
                }

                if (hasChannelRules) {
                    for (const collaborator of collaborators) {
                        if (collaborator && (collaborator.name || collaborator.id || collaborator.handle || collaborator.customUrl)) {
                            if (this._matchesAnyChannel(collaborator, whitelistChannels, this.whitelistChannelIndex)) {
                                this._logWhitelistDecision('allow:matched_channel', {
                                    rendererType,
                                    originalRendererType,
                                    title,
                                    matched: collaborator.handle || collaborator.customUrl || collaborator.id || collaborator.name || '',
                                    collaborator
                                });
                                return this._blocksByContentRules(item, rules, rendererType);
                            }
                        }
                    }
                }

                if (hasKeywordRules) {
                    const textToSearch = this._candidateSearchText(candidate);
                    for (const keywordRegex of whitelistKeywords) {
                        if (this._regexMatches(keywordRegex, this._keywordText(keywordRegex, candidate, textToSearch)) && this._keywordDateFilterAllows(keywordRegex, candidate, item, rules, rendererType)) {
                            this._logWhitelistDecision('allow:matched_keyword', {
                                rendererType,
                                originalRendererType,
                                title,
                                keyword: keywordRuleLabel(keywordRegex)
                            });
                            return this._blocksByContentRules(item, rules, rendererType);
                        }
                    }
                }

                const shouldTryCreatorPageFallback = hasChannelRules && !hasStableChannelIdentity && (
                    !hasNameSignal ||
                    isShortsLikeRenderer
                );

                if (shouldTryCreatorPageFallback) {
                    try {
                        const path = document.location?.pathname || '';
                        const isCreatorPage = /^\/(@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)(?:\/|$)/i.test(path);
                        if (isCreatorPage && this.pageChannelMeta) {
                            if (this._matchesAnyChannel(this.pageChannelMeta, whitelistChannels, this.whitelistChannelIndex)) {
                                this._logWhitelistDecision('allow:creator_page_whitelisted', {
                                    rendererType,
                                    originalRendererType,
                                    title,
                                    pageChannel: this.pageChannelMeta
                                });
                                return this._blocksByContentRules(item, rules, rendererType);
                            }
                        }
                    } catch (e) {
                    }
                    this._logWhitelistDecision('block:unresolved_identity', {
                        rendererType,
                        originalRendererType,
                        title,
                        videoId,
                        collaborators
                    });
                    return true;
                }

                this._logWhitelistDecision('block:no_whitelist_match', {
                    rendererType,
                    originalRendererType,
                    title,
                    videoId,
                    collaborators
                });
                return true;
            }

            // Channel filtering with comprehensive matching
            // For collaboration videos, block if ANY of the collaborators match a filter
            if (this.settings.filterChannels.length > 0) {
                for (const collaborator of collaborators) {
                    if (collaborator.name || collaborator.id || collaborator.handle || collaborator.customUrl) {
                        if (this._matchesAnyChannel(collaborator, this.settings.filterChannels, this.filterChannelIndex)) {
                            if (isCollaboration) {
                                this._log(`🚫 Blocking COLLABORATION video: "${title}" (collaborator "${collaborator.name || collaborator.handle || collaborator.id}" matched filter)`);
                            } else {
                                this._log(`🚫 Blocking channel: ${collaborator.name || collaborator.id || collaborator.handle} (matched channel index)`);
                            }
                            return true;
                        }
                    }
                }
            }

            // Keyword filtering (check title AND description)
            if (!isCommentRenderer && !skipKeywordFiltering && this.settings.filterKeywords.length > 0) {
                const textToSearch = this._candidateSearchText(candidate);

                for (const keywordRegex of this.settings.filterKeywords) {
                    if (this._regexMatches(keywordRegex, this._keywordText(keywordRegex, candidate, textToSearch)) && this._keywordDateFilterAllows(keywordRegex, candidate, item, rules, rendererType)) {
                        let matchLocation = '';
                        if (this._regexMatches(keywordRegex, title)) matchLocation += 'title';
                        if (this._regexMatches(keywordRegex, description)) {
                            matchLocation += matchLocation ? '+desc' : 'desc';
                        }
                        if (!matchLocation && this._regexMatches(keywordRegex, candidate.metadataText)) {
                            matchLocation = 'json';
                        }

                        this._log(`🚫 Blocking by keyword in ${matchLocation}: "${title.substring(0, 30)}..." (matched: ${keywordRuleLabel(keywordRegex)})`);
                        return true;
                    }
                }
            }

            // Comment filtering
            if (rendererType.includes('comment') || rendererType.includes('Comment')) {
                if (this.settings.hideAllComments) {
                    this._log(`🚫 Blocking comment (hideAllComments enabled)`);
                    return true;
                }

                const commentText = rules.commentText ? getTextFromPaths(item, Array.isArray(rules.commentText) ? rules.commentText : [rules.commentText]) : '';

                const commentKeywords = Array.isArray(this.settings.filterKeywordsComments)
                    ? this.settings.filterKeywordsComments
                    : this.settings.filterKeywords;

                // Apply keyword filters to comments
                if (commentText && commentKeywords.length > 0) {
                    for (const keywordRegex of commentKeywords) {
                        if (this._regexMatches(keywordRegex, commentText) && this._keywordDateFilterAllows(keywordRegex, candidate, item, rules, rendererType)) {
                            this._log(`🚫 Blocking comment by keyword ${keywordRuleLabel(keywordRegex)}: ${commentText.substring(0, 50)}...`);
                            return true;
                        }
                    }
                }

                // Apply channel filters to comment authors
                // For comments, channelInfo should always be a single object, not an array
                const commentChannelInfo = isCollaboration ? collaborators[0] : channelInfo;
                if ((commentChannelInfo.name || commentChannelInfo.id || commentChannelInfo.handle || commentChannelInfo.customUrl) && this.settings.filterChannels.length > 0) {
                    if (this._matchesAnyChannel(commentChannelInfo, this.settings.filterChannels, this.filterChannelIndex)) {
                        this._log(`🚫 Blocking comment by author: ${commentChannelInfo.name || commentChannelInfo.id || commentChannelInfo.handle}`);
                        return true;
                    }
                }

                // Allowed-only mode flips comments as it flips cards (Android commentHidden): only a
                // comment from an allowed author or with an allowed word shows; with layered rules a
                // blocked word in the comment still hides it.
                if (listMode === 'whitelist' && rules.commentText) {
                    const allowChannels = Array.isArray(this.settings.whitelistChannels) ? this.settings.whitelistChannels : [];
                    const allowKeywords = Array.isArray(this.settings.whitelistKeywords) ? this.settings.whitelistKeywords : [];
                    const hasAuthor = !!(commentChannelInfo && (commentChannelInfo.name || commentChannelInfo.id || commentChannelInfo.handle || commentChannelInfo.customUrl));
                    const authorAllowed = hasAuthor && allowChannels.length > 0
                        && this._matchesAnyChannel(commentChannelInfo, allowChannels, this.whitelistChannelIndex);
                    const textAllowed = !!commentText && allowKeywords.some(keywordRegex => this._regexMatches(keywordRegex, commentText));
                    if (!authorAllowed && !textAllowed) {
                        this._log('🚫 Blocking comment (allowed only: author and words not on the allowed list)');
                        return true;
                    }
                    if (this.settings.listLayered === true && commentText) {
                        const blockKeywords = Array.isArray(this.settings.filterKeywords) ? this.settings.filterKeywords : [];
                        if (blockKeywords.some(keywordRegex => this._regexMatches(keywordRegex, commentText))) {
                            this._log('🚫 Blocking comment (layered: blocked word)');
                            return true;
                        }
                    }
                }
            }

            // Content filters (duration, upload date) - applied after channel/keyword filtering
            if (!isCommentRenderer) {
                if (this._blocksByContentRules(item, rules, rendererType)) {
                    return true;
                }
            }

            return false;
        }

        // Content, category and language filters narrow whatever the list rules
        // admit, in both list modes: an allow-only match is still subject to
        // minimum views, duration, upload date and the other content filters.
        _blocksByContentRules(item, rules, rendererType) {
            return this._checkContentFilters(item, rules, rendererType)
                || this._checkCategoryFilters(item, rules, rendererType)
                || this._checkLanguageFilters(item, rules, rendererType);
        }

        _checkCategoryFilters(item, rules, rendererType) {
            const cf = this.settings.categoryFilters;
            if (!cf || cf.enabled !== true) return false;

            const selected = Array.isArray(cf.selected)
                ? cf.selected.map(v => (typeof v === 'string' ? v.trim().toLowerCase() : '')).filter(Boolean)
                : [];
            if (selected.length === 0) return false;
            const selectedSet = new Set(selected);

            const isVideoRenderer = [
                'videoRenderer', 'compactVideoRenderer', 'gridVideoRenderer',
                'playlistVideoRenderer', 'watchCardCompactVideoRenderer', 'videoWithContextRenderer',
                'endScreenVideoRenderer', 'richItemRenderer', 'lockupViewModel',
                'shortsLockupViewModel', 'shortsLockupViewModelV2', 'reelItemRenderer',
                'richGridMedia', 'channelVideoPlayerRenderer', 'playlistPanelVideoRenderer',
            ].includes(rendererType);
            if (!isVideoRenderer) return false;

            if (rendererType === 'lockupViewModel') {
                const isCollectionLockup = Boolean(
                    getByPath(item, 'contentImage.collectionThumbnailViewModel') ||
                    getByPath(item, 'rendererContext.commandContext.onTap.innertubeCommand.watchEndpoint.playlistId')
                );
                if (isCollectionLockup) return false;
            }

            const tryResolveVideoId = () => {
                const videoIdPaths = rules && rules.videoId
                    ? (Array.isArray(rules.videoId) ? rules.videoId : [rules.videoId])
                    : [];
                for (const path of videoIdPaths) {
                    const candidate = getByPath(item, path);
                    if (candidate && typeof candidate === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
                        return candidate;
                    }
                }
                return '';
            };

            const videoId = tryResolveVideoId();
            if (!videoId) return false;

            const meta = (this.settings.videoMetaMap && this.settings.videoMetaMap[videoId]) ? this.settings.videoMetaMap[videoId] : null;
            const categoryRaw = (meta && typeof meta.category === 'string') ? meta.category.trim() : '';

            if (!categoryRaw) {
                // Browse/Search JSON usually omits the official category. Do not
                // fan out Player requests for every renderer in the response;
                // the DOM viewport observer hydrates only cards the user is near.
                return false;
            }

            const categoryKey = categoryRaw.toLowerCase();
            const mode = cf.mode === 'allow' ? 'allow' : 'block';

            if (mode === 'allow') {
                return !selectedSet.has(categoryKey);
            }
            return selectedSet.has(categoryKey);
        }

        _checkLanguageFilters(item, rules, rendererType) {
            const filters = this.settings.languageFilters;
            if (!filters || filters.enabled !== true) return false;

            const selected = Array.isArray(filters.selected)
                ? filters.selected.map(value => normalizeVideoLanguageCode(value).split('-')[0]).filter(Boolean)
                : [];
            if (selected.length === 0) return false;
            const selectedSet = new Set(selected);

            const isVideoRenderer = [
                'videoRenderer', 'compactVideoRenderer', 'gridVideoRenderer',
                'playlistVideoRenderer', 'watchCardCompactVideoRenderer', 'videoWithContextRenderer',
                'endScreenVideoRenderer', 'richItemRenderer', 'lockupViewModel',
                'shortsLockupViewModel', 'shortsLockupViewModelV2', 'reelItemRenderer',
                'richGridMedia', 'channelVideoPlayerRenderer', 'playlistPanelVideoRenderer'
            ].includes(rendererType);
            if (!isVideoRenderer) return false;

            if (rendererType === 'lockupViewModel') {
                const isCollectionLockup = Boolean(
                    getByPath(item, 'contentImage.collectionThumbnailViewModel') ||
                    getByPath(item, 'rendererContext.commandContext.onTap.innertubeCommand.watchEndpoint.playlistId')
                );
                if (isCollectionLockup) return false;
            }

            const videoIdPaths = rules && rules.videoId
                ? (Array.isArray(rules.videoId) ? rules.videoId : [rules.videoId])
                : [];
            let videoId = '';
            for (const path of videoIdPaths) {
                const candidate = getByPath(item, path);
                if (typeof candidate === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
                    videoId = candidate;
                    break;
                }
            }
            if (!videoId) return false;

            const rawCode = this.settings.videoMetaMap?.[videoId]?.languageCode;
            if (typeof rawCode !== 'string' || !rawCode.trim()) return false;
            const code = rawCode.trim().toLowerCase() === 'und'
                ? 'und'
                : normalizeVideoLanguageCode(rawCode).split('-')[0];
            if (!code) return false;
            // Unknown is not evidence of a mismatch. In allow-only mode the
            // DOM metadata queue may resolve this renderer later; removing it
            // from a /next continuation here would make the rail permanently
            // blank and gives the later resolver nothing to update.
            if (code === 'und') return false;

            const matches = selectedSet.has(code);
            return filters.mode === 'allow' ? !matches : matches;
        }

        /**
         * Extract title with fallback methods
         */
        _extractTitle(item, rules) {
            if (!rules.title) return '';

            const titlePaths = Array.isArray(rules.title) ? rules.title : [rules.title];
            for (const path of titlePaths) {
                const title = getTextFromPaths(item, [path]);
                if (title) return title;
            }

            // Additional fallback attempts for title
            const fallbackPaths = [
                'title.simpleText',
                'title.runs.0.text',
                'headline.simpleText',
                'accessibilityText',
                'text.simpleText'
            ];

            return getTextFromPaths(item, fallbackPaths);
        }

        /**
         * Extract description with fallback methods
         */
        _extractDescription(item, rules) {
            if (!rules.description && !rules.metadataRows) return '';

            if (rules.description) {
                const descPaths = Array.isArray(rules.description) ? rules.description : [rules.description];
                for (const path of descPaths) {
                    const desc = getTextFromPaths(item, [path]);
                    if (desc) return desc;
                }
            }

            if (rules.metadataRows) {
                const metadataPaths = Array.isArray(rules.metadataRows) ? rules.metadataRows : [rules.metadataRows];
                const metadataText = getMetadataRowsText(item, metadataPaths);
                if (metadataText) return metadataText;
            }

            // Additional fallback attempts for description
            const fallbackPaths = [
                'snippetText.runs',
                'snippetText.simpleText',
                'metadataText.simpleText',
                'expandedDescriptionBodyText.simpleText',
                'microformat.playerMicroformatRenderer.description.simpleText',
                'microformat.playerMicroformatRenderer.description.runs',
                'videoDetails.shortDescription',
                'playerResponse.microformat.playerMicroformatRenderer.description.simpleText',
                'playerResponse.microformat.playerMicroformatRenderer.description.runs',
                'playerResponse.videoDetails.shortDescription'
            ];

            return getTextFromPaths(item, fallbackPaths);
        }

        /**
         * Parse duration string (e.g., "1:38:14" or "2:47") to seconds
         */
        _parseDurationToSeconds(durationText) {
            if (durationText === null || durationText === undefined) return null;

            const raw = String(durationText).trim();
            if (!raw) return null;

            // Support raw seconds like "317"
            if (/^\d+$/.test(raw)) {
                const seconds = parseInt(raw, 10);
                return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
            }

            // Support "H:MM:SS" or "M:SS" (tolerate 1-2 digit segments)
            const match = raw.match(/^(\d{1,4}):([0-5]?\d)(?::([0-5]?\d))?$/);
            if (match) {
                const first = parseInt(match[1], 10);
                const second = parseInt(match[2], 10);
                const third = match[3] !== undefined ? parseInt(match[3], 10) : null;
                if (!Number.isFinite(first) || !Number.isFinite(second)) return null;
                if (third !== null && !Number.isFinite(third)) return null;
                if (second >= 60) return null;
                if (third !== null && third >= 60) return null;
                if (third !== null) return first * 3600 + second * 60 + third;
                return first * 60 + second;
            }

            // Support accessibility labels like "3 minutes, 55 seconds"
            const labelSeconds = this._parseAriaLabelDurationSeconds(raw);
            return labelSeconds > 0 ? labelSeconds : null;
        }

        _parseAriaLabelDurationSeconds(ariaLabel) {
            if (!ariaLabel || typeof ariaLabel !== 'string') return 0;
            let totalSeconds = 0;
            const hoursMatch = ariaLabel.match(/(\d+)\s*hour/i);
            if (hoursMatch) totalSeconds += parseInt(hoursMatch[1], 10) * 3600;
            const minutesMatch = ariaLabel.match(/(\d+)\s*minute/i);
            if (minutesMatch) totalSeconds += parseInt(minutesMatch[1], 10) * 60;
            const secondsMatch = ariaLabel.match(/(\d+)\s*second/i);
            if (secondsMatch) totalSeconds += parseInt(secondsMatch[1], 10);
            return Number.isFinite(totalSeconds) ? totalSeconds : 0;
        }

        /**
         * Parse relative time string (e.g., "5 years ago", "3 months ago") to approximate timestamp
         */
        _parseRelativeTimeToTimestamp(timeText) {
            if (!timeText || typeof timeText !== 'string') return null;
            const text = timeText.toLowerCase().trim();
            const now = Date.now();
            const msPerDay = 24 * 60 * 60 * 1000;

            const patterns = [
                { regex: /(\d+)\s+year/, multiplier: 365 * msPerDay },
                { regex: /(\d+)\s+month/, multiplier: 30 * msPerDay },
                { regex: /(\d+)\s+week/, multiplier: 7 * msPerDay },
                { regex: /(\d+)\s+day/, multiplier: msPerDay },
                { regex: /(\d+)\s+hour/, multiplier: 60 * 60 * 1000 },
                { regex: /(\d+)\s+minute/, multiplier: 60 * 1000 },
                { regex: /(\d+)\s+second/, multiplier: 1000 }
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

            if (text.includes('just now') || text.includes('moments ago')) {
                return now - (60 * 1000);
            }
            if (text.includes('yesterday')) {
                return now - msPerDay;
            }

            return null;
        }

        /**
         * Extract video duration in seconds from item using rules
         */
        _extractDuration(item, rules, rendererType = '', depth = 0) {
            if (!item || typeof item !== 'object') return null;
            if (depth > 3) return null;

            const tryResolveVideoId = () => {
                const videoIdPaths = rules && rules.videoId
                    ? (Array.isArray(rules.videoId) ? rules.videoId : [rules.videoId])
                    : [];
                for (const path of videoIdPaths) {
                    const candidate = getByPath(item, path);
                    if (typeof candidate === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) return candidate;
                }

                const directCandidates = [
                    item.videoId,
                    item.contentId,
                    item.encryptedVideoId,
                    item?.navigationEndpoint?.watchEndpoint?.videoId,
                    item?.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.videoId,
                    item?.onTap?.innertubeCommand?.watchEndpoint?.videoId
                ];
                for (const candidate of directCandidates) {
                    if (typeof candidate === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) return candidate;
                }

                // playlistRenderer/gridPlaylistRenderer-like: try the first nested video entry
                const videos = Array.isArray(item.videos) ? item.videos : null;
                if (videos && videos.length > 0) {
                    const first = videos[0];
                    const nestedCandidates = [
                        first?.childVideoRenderer?.videoId,
                        first?.childVideoRenderer?.navigationEndpoint?.watchEndpoint?.videoId,
                        first?.playlistVideoRenderer?.videoId,
                        first?.playlistVideoRenderer?.navigationEndpoint?.watchEndpoint?.videoId,
                        first?.videoRenderer?.videoId,
                        first?.videoRenderer?.navigationEndpoint?.watchEndpoint?.videoId
                    ];
                    for (const candidate of nestedCandidates) {
                        if (typeof candidate === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) return candidate;
                    }
                }
                return '';
            };

            const readNumericSeconds = (value) => {
                if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
                if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
                    const parsed = parseInt(value.trim(), 10);
                    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
                }
                return null;
            };

            // Numeric duration fields (common across some renderers)
            const numericCandidates = [
                item.lengthInSeconds,
                item.lengthSeconds,
                item.length_seconds
            ];
            for (const candidate of numericCandidates) {
                const asSeconds = readNumericSeconds(candidate);
                if (asSeconds) return asSeconds;
            }

            // videoDetails/microformat fallbacks (watch/player payloads, prefetch blobs)
            const nestedLengthCandidates = [
                item?.videoDetails?.lengthSeconds,
                item?.microformat?.playerMicroformatRenderer?.lengthSeconds,
                item?.playerResponse?.videoDetails?.lengthSeconds,
                item?.playerResponse?.microformat?.playerMicroformatRenderer?.lengthSeconds
            ];
            for (const candidate of nestedLengthCandidates) {
                const asSeconds = readNumericSeconds(candidate);
                if (asSeconds) return asSeconds;
            }

            // Rules-based lookup (fast path)
            const durationPaths = rules && rules.duration
                ? (Array.isArray(rules.duration) ? rules.duration : [rules.duration])
                : [];
            for (const path of durationPaths) {
                const text = getTextFromPaths(item, [path]);
                if (!text) continue;
                const seconds = this._parseDurationToSeconds(text);
                if (seconds !== null) return seconds;
            }

            // Common renderer shapes: lengthText.{simpleText|runs}
            const lengthText = flattenText(item.lengthText);
            if (lengthText) {
                const seconds = this._parseDurationToSeconds(lengthText);
                if (seconds !== null) return seconds;
            }

            // videoRenderer-like: thumbnailOverlays[] => thumbnailOverlayTimeStatusRenderer.text
            const thumbnailOverlays = item.thumbnailOverlays;
            if (Array.isArray(thumbnailOverlays)) {
                for (const overlay of thumbnailOverlays) {
                    const timeStatus = overlay?.thumbnailOverlayTimeStatusRenderer;
                    if (timeStatus?.text) {
                        const text = flattenText(timeStatus.text);
                        const seconds = this._parseDurationToSeconds(text);
                        if (seconds !== null) return seconds;
                    }
                }
            }

            const scanThumbnailViewModelOverlays = (thumbnailViewModel) => {
                const overlays = thumbnailViewModel?.overlays;
                if (!Array.isArray(overlays)) return null;

                for (const overlay of overlays) {
                    // Overlay badge view model: thumbnailBadges[]
                    const overlayBadge = overlay?.thumbnailOverlayBadgeViewModel;
                    if (overlayBadge) {
                        const thumbnailBadges = Array.isArray(overlayBadge.thumbnailBadges)
                            ? overlayBadge.thumbnailBadges
                            : (overlayBadge.thumbnailBadgeViewModel ? [{ thumbnailBadgeViewModel: overlayBadge.thumbnailBadgeViewModel }] : []);

                        for (const badge of thumbnailBadges) {
                            const vm = badge?.thumbnailBadgeViewModel;
                            const text = vm?.text ? flattenText(vm.text) : '';
                            const seconds = this._parseDurationToSeconds(text);
                            if (seconds !== null) return seconds;

                            const label = vm?.rendererContext?.accessibilityContext?.label;
                            const labelSeconds = this._parseDurationToSeconds(label);
                            if (labelSeconds !== null) return labelSeconds;
                        }
                    }

                    // Bottom overlay view model: badges[]
                    const bottomOverlay = overlay?.thumbnailBottomOverlayViewModel;
                    if (bottomOverlay && Array.isArray(bottomOverlay.badges)) {
                        for (const badge of bottomOverlay.badges) {
                            const vm = badge?.thumbnailBadgeViewModel;
                            const text = vm?.text ? flattenText(vm.text) : '';
                            const seconds = this._parseDurationToSeconds(text);
                            if (seconds !== null) return seconds;

                            const label = vm?.rendererContext?.accessibilityContext?.label;
                            const labelSeconds = this._parseDurationToSeconds(label);
                            if (labelSeconds !== null) return labelSeconds;
                        }
                    }
                }

                return null;
            };

            // lockupViewModel-like: contentImage.*.thumbnailViewModel.overlays[]
            const contentImage = item.contentImage;
            if (contentImage && typeof contentImage === 'object') {
                const direct = scanThumbnailViewModelOverlays(contentImage.thumbnailViewModel);
                if (direct) return direct;

                const primary = scanThumbnailViewModelOverlays(contentImage.primaryThumbnail?.thumbnailViewModel);
                if (primary) return primary;

                const collection = scanThumbnailViewModelOverlays(contentImage.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel);
                if (collection) return collection;
            }

            // playlistRenderer/gridPlaylistRenderer: fall back to the first nested video card's duration
            const playlistEntries = Array.isArray(item.videos) ? item.videos : null;
            if (playlistEntries && playlistEntries.length > 0) {
                const first = playlistEntries[0];
                const nested =
                    first?.childVideoRenderer ||
                    first?.playlistVideoRenderer ||
                    first?.compactVideoRenderer ||
                    first?.videoRenderer ||
                    first?.gridVideoRenderer ||
                    null;
                if (nested && typeof nested === 'object') {
                    const seconds = this._extractDuration(nested, BASE_VIDEO_RULES, 'nestedVideo', depth + 1);
                    if (seconds !== null) return seconds;
                }
            }

            // Wrapper renderers: unwrap and retry (home/search often wrap videoRenderer inside content)
            const unwrapContainer = item.content && typeof item.content === 'object' ? item.content : null;
            if (unwrapContainer) {
                // Prefer known keys first
                const knownKeys = [
                    'videoRenderer',
                    'compactVideoRenderer',
                    'gridVideoRenderer',
                    'playlistVideoRenderer',
                    'playlistPanelVideoRenderer',
                    'watchCardCompactVideoRenderer',
                    'endScreenVideoRenderer',
                    'lockupViewModel',
                    'richGridMedia'
                ];

                for (const key of knownKeys) {
                    if (!unwrapContainer[key]) continue;
                    const nested = unwrapContainer[key];
                    const nestedRules = FILTER_RULES[key] || {};
                    const seconds = this._extractDuration(nested, nestedRules, key, depth + 1);
                    if (seconds !== null) return seconds;
                }

                // Generic: any content child that is a known renderer type
                for (const [key, nested] of Object.entries(unwrapContainer)) {
                    if (!nested || typeof nested !== 'object') continue;
                    if (!FILTER_RULES[key]) continue;
                    const seconds = this._extractDuration(nested, FILTER_RULES[key], key, depth + 1);
                    if (seconds !== null) return seconds;
                }
            }

            // Some renderers may nest lockups directly under item (not under `.content`)
            const directKnownKeys = [
                'videoRenderer',
                'lockupViewModel'
            ];
            for (const key of directKnownKeys) {
                if (!item[key] || typeof item[key] !== 'object') continue;
                const seconds = this._extractDuration(item[key], FILTER_RULES[key] || {}, key, depth + 1);
                if (seconds !== null) return seconds;
            }

            // Last resort: consult learned videoMetaMap (videoId -> lengthSeconds)
            const resolvedVideoId = tryResolveVideoId();
            if (resolvedVideoId && this.settings.videoMetaMap && this.settings.videoMetaMap[resolvedVideoId]) {
                const meta = this.settings.videoMetaMap[resolvedVideoId];
                const asSeconds = readNumericSeconds(meta?.lengthSeconds);
                if (asSeconds) return asSeconds;
            }

            return null;
        }

        /**
         * Extract published time timestamp from item using rules
         */
        _extractPublishedTime(item, rules, rendererType = '', depth = 0) {
            if (!item || typeof item !== 'object') return null;
            if (depth > 3) return null;

            const tryResolveVideoId = () => {
                const videoIdPaths = rules && rules.videoId
                    ? (Array.isArray(rules.videoId) ? rules.videoId : [rules.videoId])
                    : [];
                for (const path of videoIdPaths) {
                    const candidate = getByPath(item, path);
                    if (typeof candidate === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) return candidate;
                }

                const directCandidates = [
                    item.videoId,
                    item.contentId,
                    item.encryptedVideoId,
                    item?.navigationEndpoint?.watchEndpoint?.videoId,
                    item?.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.videoId,
                    item?.onTap?.innertubeCommand?.watchEndpoint?.videoId
                ];
                for (const candidate of directCandidates) {
                    if (typeof candidate === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) return candidate;
                }

                // playlistRenderer/gridPlaylistRenderer-like: try the first nested video entry
                const videos = Array.isArray(item.videos) ? item.videos : null;
                if (videos && videos.length > 0) {
                    const first = videos[0];
                    const nestedCandidates = [
                        first?.childVideoRenderer?.videoId,
                        first?.childVideoRenderer?.navigationEndpoint?.watchEndpoint?.videoId,
                        first?.playlistVideoRenderer?.videoId,
                        first?.playlistVideoRenderer?.navigationEndpoint?.watchEndpoint?.videoId,
                        first?.videoRenderer?.videoId,
                        first?.videoRenderer?.navigationEndpoint?.watchEndpoint?.videoId
                    ];
                    for (const candidate of nestedCandidates) {
                        if (typeof candidate === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) return candidate;
                    }
                }
                return '';
            };

            const timePaths = rules && rules.publishedTime
                ? (Array.isArray(rules.publishedTime) ? rules.publishedTime : [rules.publishedTime])
                : [];

            for (const path of timePaths) {
                const text = getTextFromPaths(item, [path]);
                if (!text) continue;
                const timestamp = this._parseRelativeTimeToTimestamp(text);
                if (timestamp !== null) return timestamp;
            }

            // lockupViewModel and podcast-like: scan metadata rows for "... ago"
            const metadataRoots = [];
            if (item.metadataRows) metadataRoots.push(item.metadataRows);
            const metadataFromRules = rules && rules.metadataRows
                ? getByPath(item, Array.isArray(rules.metadataRows) ? rules.metadataRows[0] : rules.metadataRows)
                : null;
            if (metadataFromRules) metadataRoots.push(metadataFromRules);

            for (const root of metadataRoots) {
                const rows = Array.isArray(root) ? root : (Array.isArray(root?.metadataRows) ? root.metadataRows : null);
                if (!rows) continue;

                for (const row of rows) {
                    const parts = Array.isArray(row?.metadataParts) ? row.metadataParts : null;
                    if (!parts) continue;
                    for (const part of parts) {
                        const text = flattenText(part?.text);
                        if (!text) continue;
                        const timestamp = this._parseRelativeTimeToTimestamp(text);
                        if (timestamp !== null) return timestamp;
                    }
                }
            }

            // Wrapper renderers
            const unwrapContainer = item.content && typeof item.content === 'object' ? item.content : null;
            if (unwrapContainer) {
                for (const [key, nested] of Object.entries(unwrapContainer)) {
                    if (!nested || typeof nested !== 'object') continue;
                    if (!FILTER_RULES[key]) continue;
                    const timestamp = this._extractPublishedTime(nested, FILTER_RULES[key], key, depth + 1);
                    if (timestamp !== null) return timestamp;
                }
            }

            // playlistRenderer/gridPlaylistRenderer: fall back to the first nested video card's published time
            const playlistEntries = Array.isArray(item.videos) ? item.videos : null;
            if (playlistEntries && playlistEntries.length > 0) {
                const first = playlistEntries[0];
                const nested =
                    first?.childVideoRenderer ||
                    first?.playlistVideoRenderer ||
                    first?.compactVideoRenderer ||
                    first?.videoRenderer ||
                    first?.gridVideoRenderer ||
                    null;
                if (nested && typeof nested === 'object') {
                    const timestamp = this._extractPublishedTime(nested, BASE_VIDEO_RULES, 'nestedVideo', depth + 1);
                    if (timestamp !== null) return timestamp;
                }
            }

            if (item.videoRenderer && typeof item.videoRenderer === 'object') {
                const timestamp = this._extractPublishedTime(item.videoRenderer, FILTER_RULES.videoRenderer || {}, 'videoRenderer', depth + 1);
                if (timestamp !== null) return timestamp;
            }

            // Absolute timestamps from player microformat/videoDetails (publishDate/uploadDate)
            const resolvedVideoId = tryResolveVideoId();
            if (resolvedVideoId && this.settings.videoMetaMap && this.settings.videoMetaMap[resolvedVideoId]) {
                const meta = this.settings.videoMetaMap[resolvedVideoId];
                const candidates = [meta?.uploadDate, meta?.publishDate];
                for (const raw of candidates) {
                    if (!raw || typeof raw !== 'string') continue;
                    const ms = new Date(raw).getTime();
                    if (Number.isFinite(ms)) return ms;
                }
            }

            return null;
        }

        /**
         * Check content filters (duration, upload date)
         */
        _extractViewCount(item, rules, rendererType) {
            const parser = window.FilterTubeViewCount;
            if (!parser || !item || /^(?:playlistRenderer|gridPlaylistRenderer|radioRenderer|compactRadioRenderer)$/.test(rendererType)
                || /PLAYLIST|ALBUM|PODCAST/.test(String(item.contentType || ''))) return null;
            const overlays = Array.isArray(item.thumbnailOverlays) ? item.thumbnailOverlays : [];
            const badges = Array.isArray(item.badges) ? item.badges : [];
            const isLive = item.isLive === true || item.isLiveContent === true || !!item.upcomingEventData
                || item.videoDetails?.isLive === true || item.videoDetails?.isLiveContent === true
                || overlays.some(row => /LIVE|UPCOMING/.test(String(row?.thumbnailOverlayTimeStatusRenderer?.style || '')))
                || badges.some(row => /LIVE|UPCOMING/.test(String(row?.metadataBadgeRenderer?.style || '')));
            if (isLive) return null;
            const paths = [
                'viewCount', 'videoDetails.viewCount', 'playerResponse.videoDetails.viewCount',
                'viewCountText.simpleText', 'viewCountText.runs.0.text',
                'viewCountText.accessibility.accessibilityData.label',
                'shortViewCountText.simpleText', 'shortViewCountText.runs.0.text',
                'shortViewCountText.accessibility.accessibilityData.label',
                'content.videoRenderer.viewCountText.simpleText', 'content.videoRenderer.shortViewCountText.simpleText'
            ];
            for (const path of paths) {
                const value = path.split('.').reduce((node, key) => node?.[key], item);
                const parsed = parser.parse(value);
                if (parsed) return parsed;
            }
            // Modern card rows and Shorts captions can also contain dates and
            // creator names. Each part must explicitly identify lifetime views.
            const parts = [item.overlayMetadata?.secondaryText?.content, item.belowThumbnailMetadata?.secondaryText?.content];
            const rows = item.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows;
            for (const row of Array.isArray(rows) ? rows : []) {
                for (const part of Array.isArray(row.metadataParts) ? row.metadataParts : []) parts.push(part?.text?.content);
            }
            for (const value of parts) {
                const parsed = parser.parse(value, { requireLabel: true });
                if (parsed) return parsed;
            }
            return null;
        }

        // Search filters run only on the results page and only on videos.
        _searchFiltersApply() {
            const engine = window.FilterTubeSearchFilters;
            if (!engine || !engine.isActive(this.settings.searchFilters)) return false;
            try { return document.location?.pathname === '/results'; } catch (e) { return false; }
        }

        _extractWatchedPercent(item) {
            if (!item || typeof item !== 'object') return null;
            const overlays = Array.isArray(item.thumbnailOverlays) ? item.thumbnailOverlays : [];
            for (const ov of overlays) {
                const pct = ov?.thumbnailOverlayResumePlaybackRenderer?.percentDurationWatched;
                if (typeof pct === 'number' && Number.isFinite(pct) && pct >= 0) return pct;
            }
            const vmOverlays = item?.contentImage?.thumbnailViewModel?.overlays;
            if (Array.isArray(vmOverlays)) {
                for (const ov of vmOverlays) {
                    const pct = ov?.thumbnailBottomOverlayViewModel?.progressBar?.thumbnailOverlayProgressBarViewModel?.startPercent;
                    if (typeof pct === 'number' && Number.isFinite(pct) && pct >= 0) return pct;
                }
            }
            return null;
        }

        _isChannelSubscribed(channelId) {
            if (this.settings?.activeProfileKind === 'child' || this.settings?.askParentChild === true) {
                return null;
            }
            const rawList = this.settings?.subscribedChannelIds || (typeof window !== 'undefined' ? window.__filtertubeSubscribedChannelIds : null);
            if (!rawList) return null;
            const hasEntries = rawList instanceof Set ? rawList.size > 0 : (Array.isArray(rawList) && rawList.length > 0);
            if (!hasEntries) return null;
            const id = typeof channelId === 'string' ? channelId.trim().toLowerCase() : '';
            if (!id) return null;
            if (rawList instanceof Set) return rawList.has(id);
            return rawList.some(v => typeof v === 'string' && v.trim().toLowerCase() === id);
        }

        _searchFilterRecord(item, rules, rendererType, candidate) {
            const engine = window.FilterTubeSearchFilters;
            const isShort = SEARCH_SHORT_RENDERERS.has(rendererType)
                || !!item?.navigationEndpoint?.reelWatchEndpoint;
            const views = this._extractViewCount(item, rules, rendererType);
            const badges = Array.isArray(item?.ownerBadges) ? item.ownerBadges : [];
            // Exact dates come from the shared watch-metadata cache (player microformat).
            const videoId = candidate?.videoId || '';
            const meta = videoId && this.settings.videoMetaMap ? this.settings.videoMetaMap[videoId] : null;
            const exactPublished = meta ? engine.parseDate(String(meta.publishDate || meta.uploadDate || '')) : null;
            const metaLikes = meta && meta.likeCount !== undefined ? engine.parseCount(meta.likeCount) : null;
            const percentDurationWatched = this._extractWatchedPercent(item);
            const channelId = candidate?.channel?.id || '';
            return {
                title: candidate?.title || '',
                description: candidate?.description || null,
                channelName: candidate?.channel?.name || '',
                channelHandle: candidate?.channel?.handle || '',
                channelId,
                durationSeconds: this._extractDuration(item, rules, rendererType),
                viewCount: views && typeof views.count === 'number' ? views.count
                    : (views && typeof views.lowerBound === 'number' ? views.lowerBound : null),
                publishedAtMs: exactPublished ?? this._extractPublishedTime(item, rules, rendererType),
                publishedExact: exactPublished !== null,
                likeCount: metaLikes,
                isShort,
                percentDurationWatched,
                watched: percentDurationWatched !== null ? percentDurationWatched > 0 : null,
                isSubscribed: this._isChannelSubscribed(channelId),
                verified: badges.length ? badges.some(b => /VERIFIED/.test(b?.metadataBadgeRenderer?.style || '')) : null,
                subscriberCount: null,
                _engine: engine
            };
        }

        _recordMoreFiltersHidden(candidate, blocked) {
            try {
                const root = typeof document !== 'undefined' ? document.documentElement : null;
                const href = typeof document !== 'undefined' ? (document.location?.href || '') : '';
                if (!root || !href) return;
                if (this._searchMoreHiddenUrl !== href) {
                    this._searchMoreHiddenUrl = href;
                    this._searchMoreHiddenIds = new Set();
                    this._searchCheckedIds = new Set();
                    this._searchMatchedIds = new Set();
                    this._searchScanPages = 0;
                    this._searchLastPageBatchTs = 0;
                    root.setAttribute('data-ft-search-more-hidden-url', href);
                    root.setAttribute('data-ft-search-more-hidden', '0');
                    root.setAttribute('data-ft-search-checked', '0');
                    root.setAttribute('data-ft-search-matched', '0');
                    root.setAttribute('data-ft-search-pages', '0');
                }
                const now = Date.now();
                if (!this._searchLastPageBatchTs || now - this._searchLastPageBatchTs > 350) {
                    this._searchScanPages += 1;
                    this._searchLastPageBatchTs = now;
                    root.setAttribute('data-ft-search-pages', String(this._searchScanPages));
                }
                const key = candidate?.videoId || candidate?.title || `idx-${this._searchCheckedIds.size}`;
                if (!this._searchCheckedIds.has(key)) {
                    this._searchCheckedIds.add(key);
                    root.setAttribute('data-ft-search-checked', String(this._searchCheckedIds.size));
                }
                if (blocked) {
                    if (!this._searchMoreHiddenIds.has(key)) {
                        this._searchMoreHiddenIds.add(key);
                        root.setAttribute('data-ft-search-more-hidden', String(this._searchMoreHiddenIds.size));
                    }
                    if (this._searchMatchedIds.has(key)) {
                        this._searchMatchedIds.delete(key);
                        root.setAttribute('data-ft-search-matched', String(this._searchMatchedIds.size));
                    }
                } else if (!this._searchMatchedIds.has(key) && !this._searchMoreHiddenIds.has(key)) {
                    this._searchMatchedIds.add(key);
                    root.setAttribute('data-ft-search-matched', String(this._searchMatchedIds.size));
                }
            } catch (_) { }
        }

        _blocksBySearchFilters(item, rules, rendererType, candidate) {
            if (!SEARCH_FILTER_RENDERERS.has(rendererType) || !this._searchFiltersApply()) return false;
            const record = this._searchFilterRecord(item, rules, rendererType, candidate);
            const blocked = !record._engine.matches(record, this.settings.searchFilters, Date.now());
            this._recordMoreFiltersHidden(candidate, blocked);
            return blocked;
        }

        // Reorders video results inside each search section; other rows stay put.
        _sortSearchResults(node, depth = 0) {
            if (!node || typeof node !== 'object' || depth > 40) return;
            if (Array.isArray(node)) {
                node.forEach(child => this._sortSearchResults(child, depth + 1));
                return;
            }
            const list = node.itemSectionRenderer?.contents || node.appendContinuationItemsAction?.continuationItems;
            if (Array.isArray(list)) this._sortSearchList(list);
            for (const key of Object.keys(node)) {
                const child = node[key];
                if (child && typeof child === 'object') this._sortSearchResults(child, depth + 1);
            }
        }

        _sortSearchList(list) {
            const engine = window.FilterTubeSearchFilters;
            const slots = [];
            const records = [];
            list.forEach((entry, index) => {
                const type = entry && typeof entry === 'object' ? Object.keys(entry)[0] : null;
                if (!type || !SEARCH_FILTER_RENDERERS.has(type)) return;
                const rules = FILTER_RULES[type] || {};
                const candidate = this._buildCandidate(entry[type], type, null, { extractChannelIdentity: false, extractSearchMetadata: false });
                slots.push(index);
                records.push(this._searchFilterRecord(entry[type], rules, type, candidate));
            });
            if (slots.length < 2) return;
            const order = engine.order(records, this.settings.searchFilters, Date.now());
            const sorted = order.map(i => list[slots[i]]);
            slots.forEach((slot, i) => { list[slot] = sorted[i]; });
        }

        _checkContentFilters(item, rules, rendererType) {
            const cf = this.settings.contentFilters;

            // DEBUG: Log content filter check
            this._log('[FilterTube] _checkContentFilters called for ' + rendererType + ', cf.duration:', cf ? cf.duration : null);

            if (!cf) {
                this._log('[FilterTube] contentFilters is null/undefined, skipping');
                return false;
            }

            const isVideoRenderer = [
                'videoRenderer', 'compactVideoRenderer', 'gridVideoRenderer',
                'playlistVideoRenderer', 'watchCardCompactVideoRenderer', 'videoWithContextRenderer',
                'endScreenVideoRenderer', 'richItemRenderer', 'lockupViewModel',
                'shortsLockupViewModel', 'shortsLockupViewModelV2', 'reelItemRenderer',
                'richGridMedia', 'channelVideoPlayerRenderer', 'playlistPanelVideoRenderer',
                'playlistRenderer', 'gridPlaylistRenderer', 'radioRenderer', 'compactRadioRenderer'
            ].includes(rendererType);

            if (!isVideoRenderer) return false;

            if (cf.views?.enabled === true && window.FilterTubeViewCount?.shouldBlock(this._extractViewCount(item, rules, rendererType), cf.views)) {
                this._log('🚫 Blocking by minimum views filter');
                return true;
            }

            // Duration filter
            if (cf.duration && cf.duration.enabled) {
                const durationSeconds = this._extractDuration(item, rules, rendererType);
                this._log('[FilterTube] Duration filter ENABLED for ' + rendererType + ': condition=' + cf.duration.condition + ', minMinutes=' + cf.duration.minMinutes);
                this._log('[FilterTube] Extracted duration: ' + durationSeconds + ' seconds (' + (durationSeconds ? (durationSeconds/60).toFixed(1) : 'null') + ' min)');
                
                if (durationSeconds !== null) {
                    const durationMinutes = durationSeconds / 60;
                    const condition = cf.duration.condition || 'between';

                    const parseRangeValue = (value) => {
                        if (typeof value !== 'string') return null;
                        const trimmed = value.trim();
                        const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
                        if (!match) return null;
                        const a = parseFloat(match[1]);
                        const b = parseFloat(match[2]);
                        if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
                        return { min: a, max: b };
                    };

                    let min = Number(
                        cf.duration.minMinutes ??
                        cf.duration.minutes ??
                        cf.duration.valueMinutes ??
                        cf.duration.minutesMin ??
                        cf.duration.value ??
                        0
                    );
                    let max = Number(
                        cf.duration.maxMinutes ??
                        cf.duration.minutesMax ??
                        cf.duration.valueMinutesMax ??
                        0
                    );

                    if (!Number.isFinite(min)) min = 0;
                    if (!Number.isFinite(max)) max = 0;

                    if ((min <= 0 || max <= 0) && typeof cf.duration.value === 'string') {
                        const parsed = parseRangeValue(cf.duration.value);
                        if (parsed) {
                            if (min <= 0) min = parsed.min;
                            if (max <= 0) max = parsed.max;
                        }
                    }

                    if (max > 0 && min > max) {
                        const tmp = min;
                        min = max;
                        max = tmp;
                    }

                    let matches = false;
                    const mode = (cf.duration.mode === 'allow' || cf.duration.mode === 'block') ? cf.duration.mode : 'block';
                    if (condition === 'longer') {
                        matches = durationMinutes > min;
                        this._log('[FilterTube] Checking: ' + durationMinutes.toFixed(1) + ' > ' + min + ' = ' + matches);
                    } else if (condition === 'shorter') {
                        matches = durationMinutes < min;
                        this._log('[FilterTube] Checking: ' + durationMinutes.toFixed(1) + ' < ' + min + ' = ' + matches);
                    }

                    let shouldBlock = false;
                    if (condition === 'between') {
                        if (max > 0) {
                            const insideRange = durationMinutes >= min && durationMinutes <= max;
                            // The existing UI/default means "only between";
                            // imported BlockTube block ranges explicitly set
                            // mode=block and mean "block between" instead.
                            const rangeMode = cf.duration.mode === 'block' ? 'block' : 'allow';
                            shouldBlock = rangeMode === 'block' ? insideRange : !insideRange;
                            this._log('[FilterTube] Checking: ' + (rangeMode === 'block' ? 'inside' : 'outside') + ' range ' + min + '-' + max + ' for ' + durationMinutes.toFixed(1) + ' = ' + shouldBlock);
                        }
                    } else {
                        shouldBlock = mode === 'allow' ? !matches : matches;
                    }

                    if (shouldBlock) {
                        this._log('[FilterTube] BLOCKING by duration filter: ' + durationMinutes.toFixed(1) + ' min (' + condition + ')');
                        return true;
                    }
                }
            }

            // Upload date filter
            if (cf.uploadDate?.enabled) {
                const publishTimestamp = this._extractPublishedTime(item, rules, rendererType);
                if (publishTimestamp !== null) {
                    const condition = cf.uploadDate.condition || 'newer';
                    let shouldBlock = false;

                    const parseDateMs = (value) => {
                        if (!value || typeof value !== 'string') return null;
                        const ms = new Date(value).getTime();
                        return Number.isFinite(ms) ? ms : null;
                    };

                    if (condition === 'newer') {
                        // "Only past X days" - block videos OLDER than the cutoff
                        const cutoffMs = parseDateMs(cf.uploadDate.fromDate);
                        if (cutoffMs !== null) shouldBlock = publishTimestamp < cutoffMs;
                    } else if (condition === 'older') {
                        // "Block older than X" - block videos OLDER than the cutoff
                        const cutoffMs = parseDateMs(cf.uploadDate.toDate);
                        if (cutoffMs !== null) shouldBlock = publishTimestamp < cutoffMs;
                    } else if (condition === 'between') {
                        // "Between X and Y" - block videos OUTSIDE the range
                        let fromMs = parseDateMs(cf.uploadDate.fromDate);
                        let toMs = parseDateMs(cf.uploadDate.toDate);
                        if (fromMs !== null && toMs !== null) {
                            if (fromMs > toMs) {
                                const tmp = fromMs;
                                fromMs = toMs;
                                toMs = tmp;
                            }
                            shouldBlock = publishTimestamp < fromMs || publishTimestamp > toMs;
                        }
                    }

                    if (shouldBlock) {
                        this._log(`🚫 Blocking by upload date filter (${condition})`);
                        return true;
                    }
                }
            }

            // Uppercase title filter (AI slop detection)
            if (cf.uppercase?.enabled) {
                const title = this._extractTitle(item, rules);
                if (title && this._checkUppercaseTitle(title, cf.uppercase)) {
                    this._log(`🚫 Blocking by uppercase title filter`);
                    return true;
                }
            }

            return false;
        }

        /**
         * Check if title contains uppercase words (AI slop detection)
         */
        _checkUppercaseTitle(title, settings) {
            if (!title || typeof title !== 'string') return false;
            const mode = settings.mode || 'single_word';
            const minLength = settings.minWordLength || 2;

            // Remove punctuation for word extraction
            const cleanTitle = title.replace(/[^\w\s]/g, ' ');
            const words = cleanTitle.split(/\s+/).filter(w => w.length >= minLength);

            if (mode === 'all_caps' || mode === 'both') {
                // Check if entire title is all caps (ignoring non-letters)
                const lettersOnly = title.replace(/[^a-zA-Z]/g, '');
                if (lettersOnly.length > 3 && lettersOnly === lettersOnly.toUpperCase()) {
                    return true;
                }
            }

            if (mode === 'single_word' || mode === 'both') {
                // Check for single uppercase words
                for (const word of words) {
                    const lettersOnly = word.replace(/[^a-zA-Z]/g, '');
                    if (lettersOnly.length >= minLength &&
                        lettersOnly === lettersOnly.toUpperCase() &&
                        lettersOnly.length === word.length) {
                        return true;
                    }
                }
            }

            return false;
        }

        /**
         * Extract comprehensive channel information
         * For collaboration videos, returns an array of all collaborating channels
         */
        _extractChannelInfo(item, rules) {
            const channelInfo = { name: '', id: '', handle: '', customUrl: '', logo: '' };

            // PRIORITY: Avatar stack collaborations (e.g., lockupViewModel/watch-next-feed)
            // Some surfaces represent collaborations via avatarStackViewModel rather than showDialogCommand.
            // If we can extract multiple browseEndpoints, treat as a collaboration.
            try {
                const extractFromAvatarStack = (stack) => {
                    const avatars = stack?.avatars;
                    if (!Array.isArray(avatars) || avatars.length === 0) return [];
                    const collaborators = [];
                    const seen = new Set();

                    for (const entry of avatars) {
                        const vm = entry?.avatarViewModel || entry?.avatar || entry;
                        const endpoint =
                            vm?.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint ||
                            vm?.onTap?.innertubeCommand?.browseEndpoint ||
                            entry?.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint ||
                            null;

                        const browseId = endpoint?.browseId;
                        const canonicalBaseUrl = endpoint?.canonicalBaseUrl || vm?.commandMetadata?.webCommandMetadata?.url || '';

                        const collab = { name: '', id: '', handle: '', customUrl: '', logo: '' };
                        if (browseId && typeof browseId === 'string' && browseId.startsWith('UC')) {
                            collab.id = browseId;
                        }

                        const logoUrl =
                            vm?.avatarViewModel?.image?.sources?.[0]?.url ||
                            vm?.image?.sources?.[0]?.url ||
                            entry?.avatarViewModel?.image?.sources?.[0]?.url ||
                            entry?.image?.sources?.[0]?.url ||
                            '';
                        if (logoUrl && typeof logoUrl === 'string') {
                            collab.logo = logoUrl;
                        }

                        if (canonicalBaseUrl && typeof canonicalBaseUrl === 'string') {
                            if (canonicalBaseUrl.startsWith('/@')) {
                                const normalized = normalizeChannelHandle(canonicalBaseUrl);
                                if (normalized) collab.handle = normalized;
                            } else if (canonicalBaseUrl.startsWith('/c/')) {
                                const slug = canonicalBaseUrl.split('/')[2];
                                if (slug) collab.customUrl = 'c/' + slug.split(/[?#]/)[0];
                            } else if (canonicalBaseUrl.startsWith('/user/')) {
                                const slug = canonicalBaseUrl.split('/')[2];
                                if (slug) collab.customUrl = 'user/' + slug.split(/[?#]/)[0];
                            }
                        }

                        const a11y = entry?.a11yLabel || vm?.a11yLabel || vm?.accessibilityText || '';
                        if (typeof a11y === 'string' && a11y.trim()) {
                            const cleaned = a11y.replace(/\bgo to channel\b/i, '').trim();
                            if (cleaned && !cleaned.startsWith('@')) {
                                collab.name = cleaned;
                            }
                        }

                        const key = (collab.id || collab.handle || collab.customUrl || '').toLowerCase();
                        if (!key || seen.has(key)) continue;
                        seen.add(key);
                        collaborators.push(collab);
                    }

                    return collaborators;
                };

                const visited = new WeakSet();
                const scanForStack = (node, depth = 0) => {
                    if (!node || typeof node !== 'object' || visited.has(node) || depth > 10) return null;
                    visited.add(node);

                    if (node.avatarStackViewModel) {
                        const extracted = extractFromAvatarStack(node.avatarStackViewModel);
                        if (extracted.length > 1) return extracted;
                    }

                    if (Array.isArray(node)) {
                        for (const child of node.slice(0, 25)) {
                            const found = scanForStack(child, depth + 1);
                            if (found) return found;
                        }
                        return null;
                    }

                    for (const key in node) {
                        if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
                        const value = node[key];
                        if (!value || typeof value !== 'object') continue;
                        const found = scanForStack(value, depth + 1);
                        if (found) return found;
                    }
                    return null;
                };

                const avatarStackCollaborators = scanForStack(item);
                if (Array.isArray(avatarStackCollaborators) && avatarStackCollaborators.length > 1) {
                    return avatarStackCollaborators;
                }
            } catch (e) {
            }

            // PRIORITY: Check for collaboration video (showDialogCommand in byline)
            const bylineText = item.shortBylineText || item.longBylineText;

            // DEBUG: Log when we're checking byline
            if (bylineText) {
                const bylineTextContent = flattenText(bylineText);
                if (bylineTextContent && (bylineTextContent.includes(' and ') || bylineTextContent.includes(' & '))) {
                    postLogToBridge('log', '[COLLAB DEBUG] Found potential collaboration byline:', bylineTextContent);
                    postLogToBridge('log', '[COLLAB DEBUG] Byline has runs?', !!bylineText.runs, 'runs length:', bylineText.runs?.length);
                }
            }

            if (bylineText?.runs) {
                for (const run of bylineText.runs) {
                    // DEBUG: Log run structure
                    if (run.text && (run.text.includes(' and ') || run.text.includes(' & '))) {
                        postLogToBridge('log', '[COLLAB DEBUG] Checking run with text:', run.text);
                        postLogToBridge('log', '[COLLAB DEBUG] Has navigationEndpoint?', !!run.navigationEndpoint);
                        postLogToBridge('log', '[COLLAB DEBUG] Has showDialogCommand?', !!run.navigationEndpoint?.showDialogCommand);
                    }

                    // Look for showDialogCommand which indicates a collaboration video
                    const showDialogCommand = run.navigationEndpoint?.showDialogCommand;
                    if (showDialogCommand) {
                        postLogToBridge('log', '🎯 Detected COLLABORATION video via showDialogCommand in filter_logic');

                        // Extract all collaborating channels from listItems
                        const listItems = showDialogCommand?.panelLoadingStrategy?.inlineContent?.dialogViewModel?.customContent?.listViewModel?.listItems;

                        if (listItems && Array.isArray(listItems)) {
                            const collaborators = [];

                            for (const item of listItems) {
                                const listItemViewModel = item.listItemViewModel;
                                if (listItemViewModel) {
                                    const browseEndpoint = listItemViewModel.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint;
                                    const title = listItemViewModel.title?.content;

                                    if (browseEndpoint) {
                                        const browseId = browseEndpoint.browseId;
                                        const canonicalBaseUrl = browseEndpoint.canonicalBaseUrl;

                                        let collabChannelInfo = { name: title || '', id: '', handle: '', customUrl: '', logo: '' };

                                        const dialogLogoUrl =
                                            listItemViewModel.leadingElement?.avatarViewModel?.image?.sources?.[0]?.url ||
                                            listItemViewModel.leadingElement?.thumbnailViewModel?.image?.sources?.[0]?.url ||
                                            listItemViewModel.leadingElement?.image?.sources?.[0]?.url ||
                                            listItemViewModel.leadingElement?.avatar?.avatarViewModel?.image?.sources?.[0]?.url ||
                                            '';
                                        if (dialogLogoUrl && typeof dialogLogoUrl === 'string') {
                                            collabChannelInfo.logo = dialogLogoUrl;
                                        }

                                        // Extract handle or customUrl from canonicalBaseUrl
                                        if (canonicalBaseUrl) {
                                            if (canonicalBaseUrl.startsWith('/@')) {
                                                const normalized = normalizeChannelHandle(canonicalBaseUrl);
                                                if (normalized) {
                                                    collabChannelInfo.handle = normalized;
                                                }
                                            } else if (canonicalBaseUrl.startsWith('/c/')) {
                                                const slug = canonicalBaseUrl.split('/')[2];
                                                if (slug) {
                                                    collabChannelInfo.customUrl = 'c/' + slug;
                                                }
                                            } else if (canonicalBaseUrl.startsWith('/user/')) {
                                                const slug = canonicalBaseUrl.split('/')[2];
                                                if (slug) {
                                                    collabChannelInfo.customUrl = 'user/' + slug;
                                                }
                                            }
                                        }

                                        // Extract UC ID
                                        if (browseId?.startsWith('UC')) {
                                            collabChannelInfo.id = browseId;
                                        }

                                        if (collabChannelInfo.handle || collabChannelInfo.id || collabChannelInfo.customUrl) {
                                            collaborators.push(collabChannelInfo);
                                            postLogToBridge('log', '✅ Extracted collaborator in filter_logic:', collabChannelInfo);

                                            // Register mapping for this collaborator
                                            if (collabChannelInfo.id && collabChannelInfo.handle) {
                                                this._registerMapping(collabChannelInfo.id, collabChannelInfo.handle);
                                            }
                                            // Also register customUrl → UC ID mapping
                                            if (collabChannelInfo.id && collabChannelInfo.customUrl) {
                                                this._registerCustomUrlMapping(collabChannelInfo.id, collabChannelInfo.customUrl);
                                            }
                                        }
                                    }
                                }
                            }

                            if (collaborators.length > 1) {
                                postLogToBridge('log', '🎉 Found', collaborators.length, 'collaborating channels:', collaborators);

                                // Send collaboration data to Main World for caching
                                // Note: We need the videoId to cache this, but we don't have it here
                                // The videoId will be available in _shouldBlock, so we'll send it from there

                                // Return an array of all collaborators for special handling
                                return collaborators;
                            } else if (collaborators.length === 1) {
                                // Single channel, not a collaboration
                                postLogToBridge('log', '⚠️ Only 1 collaborator found, treating as single channel');
                                return collaborators[0];
                            }
                        } else {
                            postLogToBridge('log', '⚠️ showDialogCommand found but no listItems');
                        }
                    }
                }
            }

            // Extract using rules
            if (rules.channelName) {
                const paths = Array.isArray(rules.channelName) ? rules.channelName : [rules.channelName];
                channelInfo.name = getTextFromPaths(item, paths);
            }

            if (rules.channelId) {
                for (const path of this._paths(rules.channelId)) {
                    const value = getByPath(item, path);
                    if (typeof value === 'string' && value.trim()) {
                        channelInfo.id = value.trim();
                        break;
                    }
                }
            }

            if (rules.channelHandle) {
                const handlePaths = Array.isArray(rules.channelHandle) ? rules.channelHandle : [rules.channelHandle];
                channelInfo.handle = extractChannelHandleFromPaths(item, handlePaths);
            }

            // Watch page lockupViewModel: capture channel avatar/logo
            if (!channelInfo.logo) {
                const lockupLogoUrl =
                    getByPath(item, 'metadata.lockupMetadataViewModel.image.decoratedAvatarViewModel.avatar.avatarViewModel.image.sources.0.url') ||
                    getByPath(item, 'metadata.lockupMetadataViewModel.image.decoratedAvatarViewModel.avatar.image.sources.0.url') ||
                    '';
                if (lockupLogoUrl && typeof lockupLogoUrl === 'string') {
                    channelInfo.logo = lockupLogoUrl;
                }
            }

            // Additional fallback extraction attempts
            if (!channelInfo.name || !channelInfo.id) {
                // Try common paths for channel data
                const fallbackNamePaths = [
                    'shortBylineText.runs.0.text',
                    'longBylineText.runs.0.text',
                    'ownerText.runs.0.text',
                    'authorText.simpleText',
                    'ownerBadges.metadataBadgeRenderer.tooltip'
                ];

                const fallbackIdPaths = [
                    'shortBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId',
                    'longBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId',
                    'ownerText.runs.0.navigationEndpoint.browseEndpoint.browseId',
                    'authorEndpoint.browseEndpoint.browseId',
                    'channelId'
                ];

                if (!channelInfo.name) {
                    channelInfo.name = getTextFromPaths(item, fallbackNamePaths);
                }

                if (!channelInfo.id) {
                    channelInfo.id = getTextFromPaths(item, fallbackIdPaths);
                }

                if (!channelInfo.handle || !channelInfo.customUrl) {
                    const fallbackHandlePaths = [
                        'shortBylineText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                        'longBylineText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                        'ownerText.runs.0.navigationEndpoint.browseEndpoint.canonicalBaseUrl',
                        'navigationEndpoint.browseEndpoint.canonicalBaseUrl'
                    ];

                    // Try to extract handle or customUrl from canonicalBaseUrl
                    for (const path of fallbackHandlePaths) {
                        const canonicalBaseUrl = getByPath(item, path);
                        if (canonicalBaseUrl && typeof canonicalBaseUrl === 'string') {
                            if (!channelInfo.handle && canonicalBaseUrl.startsWith('/@')) {
                                const normalized = normalizeChannelHandle(canonicalBaseUrl);
                                if (normalized) {
                                    channelInfo.handle = normalized;
                                }
                            } else if (!channelInfo.customUrl && (canonicalBaseUrl.startsWith('/c/') || canonicalBaseUrl.startsWith('/user/'))) {
                                // Use extractCustomUrlFromPath if available, otherwise fallback
                                if (typeof window.FilterTubeIdentity?.extractCustomUrlFromPath === 'function') {
                                    channelInfo.customUrl = window.FilterTubeIdentity.extractCustomUrlFromPath(canonicalBaseUrl);
                                } else {
                                    const parts = canonicalBaseUrl.split('/');
                                    const type = parts[1]; // 'c' or 'user'
                                    const slug = parts[2] ? parts[2].split(/[?#]/)[0] : '';
                                    if (slug) channelInfo.customUrl = `${type}/${slug}`;
                                }
                            }
                        }
                        // Stop if we have what we need
                        if (channelInfo.handle && channelInfo.customUrl) break;
                    }
                }
            }

            return channelInfo;
        }

        /**
         * Check if a channel matches a filter with comprehensive logic
         * Handles both legacy string filters and new object filters with name/id/handle
         */
        _matchesChannel(filterChannel, channelInfo) {
            if (matchesBlockTubeChannelNameRule(filterChannel, channelInfo)) {
                return true;
            }
            const sharedChannelMatchesFilter = window.FilterTubeIdentity?.channelMatchesFilter;
            if (typeof sharedChannelMatchesFilter === 'function') {
                return sharedChannelMatchesFilter(channelInfo, filterChannel, this.channelMap);
            }
            // Handle new object format: { name, id, handle, customUrl }
            if (typeof filterChannel === 'object' && filterChannel !== null) {
                const filterId = (filterChannel.id || '').toLowerCase();
                const filterHandle = (filterChannel.handle || '').toLowerCase();
                let filterCustomUrl = (filterChannel.customUrl || '').toLowerCase();
                // Decode percent-encoding in customUrl for matching
                try {
                    filterCustomUrl = decodeURIComponent(filterCustomUrl).toLowerCase();
                } catch (e) {
                    // ignore
                }

                // Direct match by UC ID
                if (filterId && channelInfo.id && channelInfo.id.toLowerCase() === filterId) {
                    return true;
                }

                // Direct match by handle
                if (filterHandle && channelInfo.handle && channelInfo.handle.toLowerCase() === filterHandle) {
                    return true;
                }

                // Direct match by customUrl (c/Name or user/Name)
                if (filterCustomUrl && channelInfo.customUrl) {
                    let infoCustomUrl = channelInfo.customUrl.toLowerCase();
                    try {
                        infoCustomUrl = decodeURIComponent(infoCustomUrl).toLowerCase();
                    } catch (e) {
                        // ignore
                    }
                    if (infoCustomUrl === filterCustomUrl) {
                        return true;
                    }
                }

                // Use channelMap to cross-match: if we're blocking UC ID, also block its handle
                if (filterId && channelInfo.handle) {
                    const mappedHandle = this.channelMap[filterId];
                    if (mappedHandle && channelInfo.handle.toLowerCase() === mappedHandle) {
                        return true;
                    }
                }

                // Use channelMap to cross-match: if we're blocking handle, also block its UC ID
                if (filterHandle && channelInfo.id) {
                    const mappedId = this.channelMap[filterHandle];
                    if (mappedId && channelInfo.id.toLowerCase() === mappedId) {
                        return true;
                    }
                }

                // Use channelMap to cross-match: if we're blocking customUrl, match its UC ID
                if (filterCustomUrl && channelInfo.id) {
                    const mappedId = this.channelMap[filterCustomUrl];
                    if (mappedId && channelInfo.id.toLowerCase() === mappedId.toLowerCase()) {
                        return true;
                    }
                }

                // Use channelMap to cross-match: if channelInfo has customUrl, check if its mapped UC ID matches filterId
                if (filterId && channelInfo.customUrl) {
                    let infoCustomUrl = channelInfo.customUrl.toLowerCase();
                    try {
                        infoCustomUrl = decodeURIComponent(infoCustomUrl).toLowerCase();
                    } catch (e) {
                        // ignore
                    }
                    const mappedId = this.channelMap[infoCustomUrl];
                    if (mappedId && mappedId.toLowerCase() === filterId) {
                        return true;
                    }
                }

                return false;
            }

            // Legacy string format
            const filter = String(filterChannel).toLowerCase();

            // Direct handle matching (@username)
            if (filter.startsWith('@')) {
                if (channelInfo.handle && channelInfo.handle.toLowerCase() === filter) {
                    return true;
                }

                // Check channelMap: if filter is a handle, get its UC ID and match
                const mappedId = this.channelMap[filter];
                if (mappedId && channelInfo.id && channelInfo.id.toLowerCase() === mappedId) {
                    return true;
                }

                // Also check if channel name matches without @
                const filterWithoutAt = filter.substring(1);
                if (channelInfo.name && channelInfo.name.toLowerCase() === filterWithoutAt) {
                    return true;
                }
            }

            // Channel ID matching (UC... or channel/UC...)
            if (channelInfo.id) {
                const channelId = channelInfo.id.toLowerCase();

                // Support both "UCxxxxx" and "channel/UCxxxxx" formats
                if (filter.startsWith('channel/')) {
                    const filterIdPart = filter.substring(8); // Remove "channel/" prefix
                    if (channelId === filterIdPart) {
                        return true;
                    }

                    // Check channelMap for cross-matching
                    const mappedHandle = this.channelMap[filterIdPart];
                    if (mappedHandle && channelInfo.handle && channelInfo.handle.toLowerCase() === mappedHandle) {
                        return true;
                    }
                } else if (filter.startsWith('uc')) {
                    if (channelId === filter) {
                        return true;
                    }

                    // Check channelMap: if filter is UC ID, also match its handle
                    const mappedHandle = this.channelMap[filter];
                    if (mappedHandle && channelInfo.handle && channelInfo.handle.toLowerCase() === mappedHandle) {
                        return true;
                    }
                }
            }

            // Reverse check: if channelInfo has handle, check if mapped ID matches filter
            if (channelInfo.handle && filter.startsWith('uc')) {
                const handleLower = channelInfo.handle.toLowerCase();
                const mappedId = this.channelMap[handleLower];
                if (mappedId && mappedId === filter) {
                    return true;
                }
            }

            // Handle c/ChannelName and user/Name strings
            if (filter.includes('/c/') || filter.includes('/user/') || filter.startsWith('c/') || filter.startsWith('user/')) {
                let filterCustom = filter;
                try {
                    if (filter.includes('/c/')) filterCustom = 'c/' + filter.split('/c/')[1].split(/[?#]/)[0];
                    else if (filter.includes('/user/')) filterCustom = 'user/' + filter.split('/user/')[1].split(/[?#]/)[0];
                    filterCustom = decodeURIComponent(filterCustom).toLowerCase().trim();
                } catch (e) {
                    filterCustom = filter.toLowerCase().trim();
                }

                if (channelInfo.customUrl) {
                    let infoCustom = channelInfo.customUrl.toLowerCase().trim();
                    try {
                        infoCustom = decodeURIComponent(infoCustom).toLowerCase().trim();
                    } catch (e) { /* ignore */ }
                    if (infoCustom === filterCustom) return true;
                }

                // Cross-match: if filter is customUrl, check if mapped UC ID matches channelInfo.id
                const mappedId = this.channelMap[filterCustom];
                if (mappedId && channelInfo.id && channelInfo.id.toLowerCase() === mappedId.toLowerCase()) {
                    return true;
                }
            }

            return false;
        }

        _hasChannelShelfCardOwner(item, channelInfo) {
            const populated = (value, depth = 0) => {
                if (value == null) return false;
                if (typeof value === 'string') return value.trim().length > 0;
                if (typeof value !== 'object') return true;
                const values = Object.values(value);
                if (!values.length) return false;
                // Unknown or deeply nested partial owner data is retained,
                // rather than guessing that it belongs to the shelf owner.
                if (depth >= 6) return true;
                return values.some(child => populated(child, depth + 1));
            };
            return ['name', 'id', 'handle', 'customUrl'].some(field => populated(channelInfo?.[field]))
                || ['shortBylineText', 'longBylineText', 'ownerText', 'authorText', 'authorEndpoint', 'channelId']
                .some(field => populated(item[field]));
        }

        // Only explicit, mutually consistent channel endpoints can scope an
        // upload shelf. Text labels and arbitrary descendants are not owners.
        _getChannelShelfOwner(shelf) {
            if (!shelf || typeof shelf !== 'object') return null;
            const header = shelf.header?.shelfHeaderRenderer;
            const endpoints = [shelf.endpoint, shelf.navigationEndpoint, header?.navigationEndpoint,
                ...((Array.isArray(shelf.title?.runs) ? shelf.title.runs : []).map(run => run?.navigationEndpoint)),
                ...((Array.isArray(header?.title?.runs) ? header.title.runs : []).map(run => run?.navigationEndpoint))];
            const ids = endpoints.map(endpoint => endpoint?.browseEndpoint?.browseId).filter(id => typeof id === 'string' && id);
            if (!ids.length || ids.some(id => !/^UC[\w-]{22}$/.test(id)) || new Set(ids).size !== 1) return null;
            return { id: ids[0] };
        }

        _getChannelShelfChildScope(obj, key, scope) {
            if (key === 'shelfRenderer' && this._hasChannelPolicyRules(this.settings.listMode)) {
                const owner = this._getChannelShelfOwner(obj[key]);
                return owner ? { owner, stage: 'shelf' } : null;
            }
            if (!scope) return null;
            if (scope.stage === 'shelf' && key === 'content') return { owner: scope.owner, stage: 'content' };
            if (scope.stage === 'content' && ['horizontalListRenderer', 'verticalListRenderer', 'expandedShelfContentsRenderer'].includes(key)) {
                return { owner: scope.owner, stage: 'list' };
            }
            if (scope.stage === 'list' && key === 'items') return { owner: scope.owner, stage: 'cards' };
            return null;
        }

        /** Recursively filter a YouTube data object without persisting shelf context. */
        filter(obj, path = 'root', channelShelfScope = null) {
            if (!obj || typeof obj !== 'object') {
                return obj;
            }

            // Handle arrays
            if (Array.isArray(obj)) {
                const filtered = [];
                for (let i = 0; i < obj.length; i++) {
                    const childPath = this.debugEnabled ? `${path}[${i}]` : path;
                    const item = this.filter(obj[i], childPath, channelShelfScope?.stage === 'cards' ? channelShelfScope : null);
                    if (item !== null) {
                        filtered.push(item);
                    }
                }
                return filtered;
            }

            const isAutoplayEndpointSet = hasAutoplayEndpointKey(obj);

            if (isAutoplayEndpointSet && this._shouldDropAutoplayEndpointSet(obj)) {
                this.blockedCount++;
                this._log(`✂️ Removed watch autoplay endpoint set at ${path}`);
                return null;
            }

            // Handle objects - check if this object should be filtered
            const rendererTypes = Object.keys(obj).filter(key => (
                key.endsWith('Renderer') ||
                key.endsWith('ViewModel') ||
                NON_SUFFIX_POLICY_RENDERERS.has(key)
            ));

            for (const rendererType of rendererTypes) {
                if (this._shouldBlock(obj[rendererType], rendererType, channelShelfScope?.stage === 'cards' ? channelShelfScope.owner : null)) {
                    this.blockedCount++;
                    this._log(`✂️ Removed ${rendererType} at ${path}`);
                    return null; // Remove this entire object
                }
            }

            // Recursively process all properties
            const result = {};
            for (const [key, value] of Object.entries(obj)) {
                if (AUTOPLAY_ENDPOINT_KEYS.has(key) && this._shouldBlockAutoplayEndpoint(value, key)) {
                    const replacement = this._replacementForBlockedAutoplayEndpoint(value, key);
                    if (replacement) {
                        result[key] = replacement;
                        continue;
                    }
                    this.blockedCount++;
                    const endpointPath = this.debugEnabled ? `${path}.${key}` : path;
                    this._log(`✂️ Removed ${key} endpoint at ${endpointPath}`);
                    continue;
                }
                const childPath = this.debugEnabled ? `${path}.${key}` : path;
                const filteredValue = this.filter(value, childPath, this._getChannelShelfChildScope(obj, key, channelShelfScope));
                if (filteredValue !== null) {
                    result[key] = filteredValue;
                }
            }

            if (isAutoplayEndpointSet && !hasAutoplayEndpointKey(result)) {
                return null;
            }

            return result;
        }

        /**
         * Process YouTube data with filtering
         */
        processData(data, dataName = 'unknown') {
            if (!data) {
                this._log(`⚠️ No data to process for ${dataName}`);
                return data;
            }

            // These fields were constructor-local before the engine became reusable.
            // Reset them for every payload so page metadata never leaks across routes.
            this.pageChannelMeta = null;
            this.blockedCount = 0;
            const perf = window.FilterTubePerfDebug;
            const perfEnabled = perf?.enabled?.() === true;
            const perfStartedAt = perfEnabled ? perf.now() : 0;
            let harvestMs = 0;
            let indexRefreshMs = 0;

            // 1. HARVEST FIRST: Learn ID/Handle mappings before filtering
            const harvestStartedAt = perfEnabled ? perf.now() : 0;
            try {
                this._harvestChannelData(data);
            } catch (e) {
                console.warn('FilterTube: Harvesting failed', e);
            }
            if (perfEnabled) harvestMs = perf.now() - harvestStartedAt;
            const indexStartedAt = perfEnabled ? perf.now() : 0;
            this._refreshChannelFilterIndexesIfNeeded();
            if (perfEnabled) indexRefreshMs = perf.now() - indexStartedAt;

            // Global kill-switch: allow the extension to stay installed but stop mutating YouTube data.
            // We still harvest mappings above so 3-dot menu / resolver stays warm.
            if (this.settings.enabled === false) {
                this._log(`⏸️ Filtering disabled (settings.enabled=false); skipping ${dataName}`);
                return data;
            }

            // 2. THEN FILTER
            this._log(`🔄 Starting to filter ${dataName}`);
            const startTime = Date.now();
            // Autoplay replacement (#82) reads related videos from this payload only.
            this._autoplayReplacementRoot = data;
            this._autoplayPool = null;
            this._autoplayPoolDecisions = null;
            const filtered = this.filter(data);
            if (this._searchFiltersApply() && this.settings.searchFilters?.sortBy && this.settings.searchFilters.sortBy !== 'relevance') {
                try { this._sortSearchResults(filtered); } catch (e) { console.warn('FilterTube: search sort failed', e); }
            }
            this._autoplayReplacementRoot = null;
            this._autoplayPool = null;
            this._autoplayPoolDecisions = null;
            const endTime = Date.now();

            if (perfEnabled) {
                const totalMs = perf.now() - perfStartedAt;
                const filterMs = Math.max(0, totalMs - harvestMs - indexRefreshMs);
                if (totalMs >= 1) {
                    perf.log('json-filter', {
                        dataName,
                        totalMs: Number(totalMs.toFixed(2)),
                        harvestMs: Number(harvestMs.toFixed(2)),
                        indexRefreshMs: Number(indexRefreshMs.toFixed(2)),
                        filterMs: Number(filterMs.toFixed(2)),
                        blocked: this.blockedCount,
                        channelRules: Array.isArray(this.settings.filterChannels) ? this.settings.filterChannels.length : 0,
                        keywordRules: Array.isArray(this.settings.filterKeywords) ? this.settings.filterKeywords.length : 0,
                        contentFilters: {
                            duration: this.settings.contentFilters?.duration?.enabled === true,
                            uploadDate: this.settings.contentFilters?.uploadDate?.enabled === true,
                            uppercase: this.settings.contentFilters?.uppercase?.enabled === true,
                            views: this.settings.contentFilters?.views?.enabled === true,
                            category: this.settings.categoryFilters?.enabled === true,
                            language: this.settings.languageFilters?.enabled === true
                        }
                    });
                }
            }

            this._log(`✅ Filtered ${dataName} in ${endTime - startTime}ms, blocked ${this.blockedCount} items`);

            return filtered;
        }
    }

    // ============================================================================
    // GLOBAL INTERFACE
    // ============================================================================

    const EMPTY_ENGINE_SETTINGS = {};
    let reusableFilter = null;
    let reusableFilterSettings = null;
    let reusableFilterChannelMap = null;

    function getReusableFilter(settings) {
        const sourceSettings = settings && typeof settings === 'object' ? settings : EMPTY_ENGINE_SETTINGS;
        const sourceChannelMap = sourceSettings.channelMap && typeof sourceSettings.channelMap === 'object'
            ? sourceSettings.channelMap
            : null;

        if (
            reusableFilter &&
            reusableFilterSettings === sourceSettings &&
            reusableFilterChannelMap === sourceChannelMap
        ) {
            return reusableFilter;
        }

        reusableFilterSettings = sourceSettings;
        reusableFilterChannelMap = sourceChannelMap;
        const perf = window.FilterTubePerfDebug;
        const perfEnabled = perf?.enabled?.() === true;
        const perfStartedAt = perfEnabled ? perf.now() : 0;
        reusableFilter = new YouTubeDataFilter(sourceSettings);
        if (perfEnabled) {
            perf.log('json-engine-build', {
                durationMs: Number((perf.now() - perfStartedAt).toFixed(2)),
                channelRules: Array.isArray(sourceSettings.filterChannels) ? sourceSettings.filterChannels.length : 0,
                keywordRules: Array.isArray(sourceSettings.filterKeywords) ? sourceSettings.filterKeywords.length : 0,
                allowChannelRules: Array.isArray(sourceSettings.whitelistChannels) ? sourceSettings.whitelistChannels.length : 0,
                allowKeywordRules: Array.isArray(sourceSettings.whitelistKeywords) ? sourceSettings.whitelistKeywords.length : 0
            });
        }
        return reusableFilter;
    }

    // Export the filtering functionality globally
    window.FilterTubeEngine = {
        YouTubeDataFilter,

        // Full processing: harvest + filtering
        processData: function (data, settings, dataName = 'data') {
            const filter = getReusableFilter(settings);
            return filter.processData(data, dataName);
        },

        // Harvest-only entry point used when seed.js wants to learn
        // UC ID <-> @handle mappings from ytInitialData/fetch blobs
        // without mutating the data (e.g., search results, home feed).
        harvestOnly: function (data, settings) {
            if (!data) return;
            try {
                const filter = getReusableFilter(settings);
                filter._harvestChannelData(data);
            } catch (e) {
                console.warn('FilterTube: harvestOnly failed', e);
            }
        }
    };

    postLogToBridge('log', 'Comprehensive filtering engine loaded successfully');

})(); 
