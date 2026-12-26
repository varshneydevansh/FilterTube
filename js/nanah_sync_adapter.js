(function (global) {
    'use strict';

    const APP_ID = 'filtertube';
    const PAYLOAD_VERSION = 'v3';
    const MANAGED_POLICY_ENVELOPE_TYPE = 'filtertube_managed_policy';
    const MANAGED_MAILBOX_ITEM_SCHEMA = 'filtertube_managed_mailbox_item';
    const MANAGED_MAILBOX_CIPHER_SUITE = 'aes-kw+a256gcm';
    const MANAGED_ACTION_HISTORY_SCHEMA = 'filtertube_managed_action_history';
    const MANAGED_ACTION_HISTORY_LIMIT = 500;
    const MANAGED_POLICY_ALLOWED_SCOPES = [
        'main',
        'kids',
        'videos',
        'keywords',
        'channels',
        'viewing_space',
        'time_limits',
        // Study mode (3.6.2). A parent sends these only to a child that advertises STUDY_CAPABILITY;
        // they ride on the time_limits permission and never join a link's allowedScopes.
        'study',
        'focus_lock',
        'schedule'
    ];
    const MANAGED_STUDY_SCOPES = ['study', 'focus_lock', 'schedule'];
    const STUDY_CAPABILITY = 'filtertube.study.v1';
    const APP_CONTROLS_CAPABILITY = 'filtertube.appcontrols.v1';
    const APP_CONTROLS_GRANT_CAPABILITY = 'filtertube.appcontrols.grant.v1';
    const STUDY_CARRIER_PERMISSION = 'time_limits';
    const DEFAULT_DEVICE_CAPABILITIES = [
        'sync.send',
        'sync.receive',
        'control.propose',
        STUDY_CAPABILITY,
        APP_CONTROLS_CAPABILITY,
        APP_CONTROLS_GRANT_CAPABILITY
    ];

    /** Feature handshake: check whether a remote peer descriptor or capability array advertises a capability. */
    function peerSupportsCapability(peerOrCaps, capability) {
        const target = normalizeString(capability);
        if (!target) return false;
        const caps = Array.isArray(peerOrCaps)
            ? peerOrCaps
            : safeArray(safeObject(peerOrCaps).capabilities || safeObject(peerOrCaps).remoteCapabilities);
        return caps.some(item => normalizeString(item) === target);
    }

    /** The signer and receiver both know this scope (nanah_managed_live_policy.js asks before sending). */
    function supportsManagedPolicyScope(scope) {
        return !!normalizeManagedPolicyScope(scope);
    }

    // Study payloads are checked and applied here so every app that copies this adapter can receive
    // them without the extension's study model. The shape is profile.study version 1 (study_model.js).
    const STUDY_PACK_ID = /^[A-Za-z0-9_.-]{1,64}$/;
    const STUDY_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

    // SEAMLESS_SYNC_SPEC.md §9: keys the study scope models; any other key travels in `extra`, except
    // the ones reserved for another scope (timetable rides on schedule).
    const STUDY_KNOWN_KEYS = ['version', 'activePackIds', 'packEdits', 'focus', 'plan', 'lock', 'savedListMode',
        'breakMode', 'progress', 'weekView', 'packCopies', 'packChannelsOnly'];
    const STUDY_RESERVED_EXTRA_KEYS = { timetable: 'schedule' };
    const STUDY_FORBIDDEN_KEYS = ['__proto__', 'prototype', 'constructor'];

    function studyPlainObject(value) {
        return !!value && typeof value === 'object' && !Array.isArray(value);
    }

    function studyPlanValid(plan) {
        const root = safeObject(plan);
        return STUDY_TIME.test(normalizeString(root.start)) && STUDY_TIME.test(normalizeString(root.end));
    }

    function validateManagedStudyPayload(scope, payload) {
        const root = safeObject(payload);
        const has = key => Object.prototype.hasOwnProperty.call(root, key);
        if (scope === 'study') {
            if (!Array.isArray(root.activePackIds) || root.activePackIds.some(id => !STUDY_PACK_ID.test(normalizeString(id)))) return 'invalid_study_payload';
            if (has('packEdits') && (!root.packEdits || typeof root.packEdits !== 'object' || Array.isArray(root.packEdits))) return 'invalid_study_payload';
            if (has('focus') && (!root.focus || typeof root.focus !== 'object' || Array.isArray(root.focus))) return 'invalid_study_payload';
            if (has('weekView') && root.weekView !== null && typeof root.weekView !== 'boolean') return 'invalid_study_payload';
            if (has('packCopies')) {
                const copies = root.packCopies;
                if (!studyPlainObject(copies)) return 'invalid_study_payload';
                const ids = Object.keys(copies);
                if (ids.length > 64 || ids.some(id => !STUDY_PACK_ID.test(id) || !studyPlainObject(copies[id]))) return 'invalid_study_payload';
            }
            if (has('packChannelsOnly') && root.packChannelsOnly !== null && typeof root.packChannelsOnly !== 'boolean') return 'invalid_study_payload';
            if (has('extra')) {
                if (!studyPlainObject(root.extra)) return 'invalid_study_payload';
                const keys = Object.keys(root.extra);
                if (keys.length > 32 || keys.some(key => STUDY_KNOWN_KEYS.includes(key) || STUDY_RESERVED_EXTRA_KEYS[key]
                    || STUDY_FORBIDDEN_KEYS.includes(key))) return 'invalid_study_payload';
            }
            return '';
        }
        if (scope === 'schedule') {
            if (!has('plan') || (root.plan !== null && !studyPlanValid(root.plan))) return 'invalid_schedule_payload';
            if (has('breakMode') && !['rest', 'normal'].includes(root.breakMode)) return 'invalid_schedule_payload';
            if (has('timetable') && root.timetable !== null && !studyPlainObject(root.timetable)) return 'invalid_schedule_payload';
            return '';
        }
        if (!has('lock') || (root.lock !== null && !normalizeString(safeObject(root.lock).sessionId))) return 'invalid_focus_lock_payload';
        return '';
    }

    function managedStudyScopeAllowed(allowedScopes) {
        return safeArray(allowedScopes).map(scope => normalizeString(scope).toLowerCase())
            .some(scope => scope === STUDY_CARRIER_PERMISSION || scope === 'active' || scope === 'full');
    }

    /**
     * Applies one signed parent payload to the child's study object. The parent is the authority for what
     * it sent; the child keeps its own progress and saved list mode. A lock or plan one parent set can only
     * be changed or ended by that parent.
     */
    function applyManagedStudyPolicy(profile, scope, payload, envelope) {
        const root = safeObject(payload);
        const parentId = normalizeString(safeObject(envelope).sourceProfileId) || null;
        const current = safeObject(profile.study);
        const base = {
            version: 1, activePackIds: [], packEdits: {}, focus: { roundMinutes: 25, breakMinutes: 5, dailyGoalMinutes: 120 },
            plan: null, lock: null, savedListMode: null, breakMode: 'rest', progress: {}, weekView: null, ...current
        };
        const owner = value => normalizeString(safeObject(value).setByParentId);
        const model = global.FilterTubeStudyModel;
        let next;
        if (scope === 'study') {
            const has = key => Object.prototype.hasOwnProperty.call(root, key);
            const incomingExtra = has('extra') ? safeObject(root.extra) : null;
            const hasAppControls = !!incomingExtra && Object.prototype.hasOwnProperty.call(incomingExtra, 'appControls');
            const currentAppControls = base.appControls;
            const currentAppControlsOwner = owner(currentAppControls);
            const incomingAppControls = hasAppControls ? incomingExtra.appControls : undefined;
            const appControlsChanged = hasAppControls
                && stableManagedNanahJson(currentAppControls ?? null) !== stableManagedNanahJson(incomingAppControls ?? null);
            if (appControlsChanged && currentAppControlsOwner && currentAppControlsOwner !== parentId) {
                throw new Error('Another parent set this study appControls');
            }
            const nextExtra = incomingExtra ? { ...incomingExtra } : {};
            if (appControlsChanged && studyPlainObject(incomingAppControls)) {
                const incomingOwner = owner(incomingAppControls);
                if (incomingOwner && incomingOwner !== parentId) {
                    throw new Error('Managed study appControls owner changed');
                }
                if (!incomingOwner) {
                    nextExtra.appControls = { ...incomingAppControls, setByParentId: parentId };
                }
            }
            if (appControlsChanged && currentAppControlsOwner && currentAppControlsOwner === parentId
                && model && typeof model.appControlsTighter === 'function'
                && !model.appControlsTighter(currentAppControls, nextExtra.appControls, Date.now())) {
                throw new Error('Managed study appControls can only tighten');
            }
            const activePackIds = Array.from(new Set(root.activePackIds.map(normalizeString)));
            next = {
                ...base,
                // Unknown study keys pass through as sent; the child's own other keys stay.
                ...(incomingExtra ? nextExtra : {}),
                activePackIds,
                packEdits: has('packEdits') ? safeObject(root.packEdits) : base.packEdits,
                focus: has('focus') ? safeObject(root.focus) : base.focus,
                weekView: typeof root.weekView === 'boolean' ? root.weekView : base.weekView
            };
            if (has('packCopies')) {
                // The parent's copies for its packs; a copy the child already had stays only for an active
                // pack the parent sent none for (Android StudyMerge replace).
                const sent = safeObject(root.packCopies);
                const kept = {};
                for (const [id, copy] of Object.entries(safeObject(base.packCopies))) {
                    if (activePackIds.includes(id) && !Object.prototype.hasOwnProperty.call(sent, id)) kept[id] = copy;
                }
                const copies = { ...sent, ...kept };
                if (Object.keys(copies).length) next.packCopies = copies; else delete next.packCopies;
            }
            if (has('packChannelsOnly')) {
                // An explicit off (false) reaches the child; null returns to the default.
                if (typeof root.packChannelsOnly === 'boolean') next.packChannelsOnly = root.packChannelsOnly;
                else delete next.packChannelsOnly;
            }
        } else if (scope === 'schedule') {
            if (owner(base.plan) && owner(base.plan) !== parentId) throw new Error('Another parent set this study plan');
            if (owner(base.timetable) && owner(base.timetable) !== parentId
                && Object.prototype.hasOwnProperty.call(root, 'timetable')) {
                throw new Error('Another parent set this study timetable');
            }
            next = {
                ...base,
                plan: root.plan === null ? null : { ...safeObject(root.plan), setByParentId: parentId },
                breakMode: root.breakMode === 'normal' || root.breakMode === 'rest' ? root.breakMode : base.breakMode
            };
            // study.timetable is reserved for this scope (the planned Study timetable).
            if (Object.prototype.hasOwnProperty.call(root, 'timetable')) {
                // Like the plan, a parent's timetable names that parent (unknown keys at every level kept).
                if (root.timetable === null) delete next.timetable;
                else next.timetable = { ...safeObject(root.timetable), setByParentId: parentId };
            }
        } else {
            if (owner(base.lock) && owner(base.lock) !== parentId) throw new Error('Another parent set this study lock');
            const lock = safeObject(root.lock);
            next = {
                ...base,
                lock: root.lock === null ? null : {
                    ...lock,
                    sessionKind: ['self_control', 'hard_whitelist'].includes(lock.sessionKind) ? lock.sessionKind : 'hard_whitelist',
                    // A parent-set session is always Locked.
                    mode: 'locked',
                    setByParentId: parentId
                }
            };
        }
        // Tighten only (Android StudyTighten): while another parent's plan or lock holds this profile,
        // this parent's study change may only make study stricter.
        const owners = [owner(base.plan), owner(base.lock)].filter(Boolean);
        if (owners.length && !owners.includes(parentId) && model && typeof model.tightenAllowed === 'function'
            && !model.tightenAllowed(base, next)) {
            throw new Error('Another parent set this study plan; only stricter changes apply');
        }
        return { ...profile, study: model && typeof model.normalizeStudy === 'function' ? model.normalizeStudy(next) : next };
    }

    function normalizeString(value) {
        return typeof value === 'string' ? value.trim() : '';
    }

    function normalizeScope(scope) {
        const raw = normalizeString(scope).toLowerCase();
        if (raw === 'main' || raw === 'kids' || raw === 'active' || raw === 'full') {
            return raw;
        }
        return 'active';
    }

    function normalizeManagedPolicyScope(scope) {
        const raw = normalizeString(scope).toLowerCase();
        return MANAGED_POLICY_ALLOWED_SCOPES.includes(raw) ? raw : '';
    }

    function safeObject(value) {
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    }

    function safeArray(value) {
        return Array.isArray(value) ? value : [];
    }

    const relayHostTasks = new WeakMap();

    function hostSessionWhenReady(client, { timeoutMs = 15000 } = {}) {
        if (!client || typeof client.host !== 'function' || typeof client.on !== 'function') {
            return Promise.reject(new Error('nanah_host_client_unavailable'));
        }
        if (relayHostTasks.has(client)) return relayHostTasks.get(client);
        const transport = client.transport;
        if (!transport || typeof transport.connectSocket !== 'function') {
            return Promise.reject(new Error('nanah_host_readiness_unavailable'));
        }
        const originalConnectSocket = transport.connectSocket;
        let expected = {};
        let socket = null;
        let hostingActive = true;
        let resolveReady;
        let rejectReady;
        const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
        const onMessage = event => {
            let message;
            try { message = safeObject(JSON.parse(String(event.data))); } catch (_) { return; }
            if (message.type === 'session_ready'
                && message.code === expected.code && message.sessionId === expected.sessionId) {
                resolveReady();
            } else if (message.type === 'error') {
                rejectReady(new Error(normalizeString(message.error) || 'nanah_host_registration_failed'));
            }
        };
        const onClose = () => rejectReady(new Error('nanah_host_registration_closed'));
        const onError = () => rejectReady(new Error('nanah_host_registration_failed'));
        const unsubscribe = client.on('code', result => { expected = safeObject(result); });
        const connectWithReadiness = async function (...args) {
            socket = await originalConnectSocket.apply(this, args);
            if (!hostingActive) {
                try { socket.close(); } catch (_) {}
                throw new Error('nanah_host_registration_cancelled');
            }
            socket.addEventListener('message', onMessage);
            socket.addEventListener('close', onClose);
            socket.addEventListener('error', onError);
            return socket;
        };
        transport.connectSocket = connectWithReadiness;
        const timeout = global.setTimeout(() => rejectReady(new Error('nanah_host_registration_timeout')),
            Math.max(1000, Math.min(30000, Number(timeoutMs) || 15000)));
        const task = (async () => {
            try {
                const [result] = await Promise.all([Promise.resolve().then(() => client.host()), ready]);
                return result;
            } catch (error) {
                try { await client.close(); } catch (_) {}
                throw error;
            } finally {
                hostingActive = false;
                global.clearTimeout(timeout);
                if (typeof unsubscribe === 'function') unsubscribe();
                socket?.removeEventListener('message', onMessage);
                socket?.removeEventListener('close', onClose);
                socket?.removeEventListener('error', onError);
                if (transport.connectSocket === connectWithReadiness) transport.connectSocket = originalConnectSocket;
                relayHostTasks.delete(client);
            }
        })();
        relayHostTasks.set(client, task);
        return task;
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

    function validationResult(reason, extra = {}) {
        return { accepted: false, reason, ...extra };
    }

    function getManagedPayloadScopeFamily(payload) {
        const root = safeObject(payload);
        const explicitScope = normalizeManagedPolicyScope(root.scope);
        if (explicitScope) return explicitScope;
        const operations = safeArray(root.operations);
        const firstOperation = normalizeString(operations[0]?.op).toLowerCase();
        if (firstOperation.includes('keyword')) return 'keywords';
        if (firstOperation.includes('channel')) return 'channels';
        if (firstOperation.includes('video')) return 'videos';
        if (Object.prototype.hasOwnProperty.call(root, 'dailyBudgetMinutes') || root.timeLimitPolicy) return 'time_limits';
        if (
            root.viewingSpace
            || Object.prototype.hasOwnProperty.call(root, 'allowMain')
            || Object.prototype.hasOwnProperty.call(root, 'allowKids')
            || Object.prototype.hasOwnProperty.call(root, 'defaultLaunchTarget')
        ) {
            return 'viewing_space';
        }
        return '';
    }

    function validateManagedPayloadScope(scope, payload) {
        const family = getManagedPayloadScopeFamily(payload);
        if (!family) return validationResult('payload_scope_unknown');
        if (family !== scope) return validationResult('payload_scope_mismatch');
        if (MANAGED_STUDY_SCOPES.includes(scope)) {
            const reason = validateManagedStudyPayload(scope, payload);
            return reason ? validationResult(reason) : null;
        }
        const root = safeObject(payload);
        const operations = safeArray(root.operations);
        if (scope === 'keywords' && operations.some(operation => !normalizeString(operation?.op).toLowerCase().includes('keyword'))) {
            return validationResult('payload_scope_mismatch');
        }
        if (scope === 'channels' && operations.some(operation => !normalizeString(operation?.op).toLowerCase().includes('channel'))) {
            return validationResult('payload_scope_mismatch');
        }
        if (scope === 'videos' && operations.some(operation => !normalizeString(operation?.op).toLowerCase().includes('video'))) {
            return validationResult('payload_scope_mismatch');
        }
        if (scope === 'keywords') {
            const decision = validateManagedRulePayload(root, ['keywords', 'blockedKeywords', 'whitelistKeywords'], hasManagedKeywordRuleValue, 'invalid_keyword_payload');
            if (decision) return decision;
        }
        if (scope === 'channels') {
            const decision = validateManagedRulePayload(root, ['channels', 'blockedChannels', 'whitelistChannels'], hasManagedChannelRuleValue, 'invalid_channel_payload');
            if (decision) return decision;
        }
        if (scope === 'videos') {
            const decision = validateManagedRulePayload(root, ['videoIds', 'videos'], hasManagedVideoRuleValue, 'invalid_video_payload');
            if (decision) return decision;
        }
        if (
            scope === 'time_limits'
            && !(Number.isInteger(root.dailyBudgetMinutes) && root.dailyBudgetMinutes >= 0)
            && !root.timeLimitPolicy
        ) {
            return validationResult('invalid_time_limit_payload');
        }
        if (
            scope === 'viewing_space'
            && !(root.viewingSpace
                || Object.prototype.hasOwnProperty.call(root, 'allowMain')
                || Object.prototype.hasOwnProperty.call(root, 'allowKids')
                || Object.prototype.hasOwnProperty.call(root, 'defaultLaunchTarget'))
        ) {
            return validationResult('invalid_viewing_space_payload');
        }
        return null;
    }

    function validateManagedRulePayload(payload, listFields, hasRuleValue, invalidReason) {
        const root = safeObject(payload);
        const operations = safeArray(root.operations);
        if (operations.some(operation => !hasRuleValue(operation))) {
            return validationResult(invalidReason);
        }
        const directFields = listFields.filter(field => Object.prototype.hasOwnProperty.call(root, field));
        const directEntries = directFields.flatMap(field => safeArray(root[field]));
        if (directEntries.some(entry => !hasRuleValue(entry))) {
            return validationResult(invalidReason);
        }
        if (operations.length > 0 || directEntries.length > 0) return null;
        if (managedRulePayloadIsReplace(root)) return null;
        return validationResult('empty_rule_payload');
    }

    function managedRulePayloadIsReplace(payload) {
        const root = safeObject(payload);
        const raw = normalizeString(root.strategy || root.applyMode || root.mode).toLowerCase();
        return root.replace === true || raw === 'replace';
    }

    function hasManagedKeywordRuleValue(value) {
        const root = safeObject(value);
        const candidate = safeObject(root.keyword || root.entry);
        return !!normalizeString(candidate.word || root.word || root.value);
    }

    function hasManagedChannelRuleValue(value) {
        const root = safeObject(value);
        const candidate = safeObject(root.channel || root.entry);
        return !!(
            normalizeString(candidate.id || root.id || root.channelId)
            || normalizeString(candidate.handle || root.handle)
            || normalizeString(candidate.customUrl || root.customUrl)
            || normalizeString(candidate.name || root.name || root.value)
        );
    }

    function hasManagedVideoRuleValue(value) {
        const root = safeObject(value);
        return !!normalizeString(root.videoId || root.id || root.value);
    }

    function validateManagedIntegrityBinding(envelope) {
        const signed = safeObject(safeObject(envelope.integrity).signedFields);
        if (Object.keys(signed).length === 0) return validationResult('missing_integrity_binding');
        for (const field of ['linkId', 'scope', 'targetProfileId', 'sourceDeviceId', 'targetDeviceId', 'revision', 'policyHash']) {
            if (signed[field] !== envelope[field]) return validationResult(`integrity_${field}_mismatch`);
        }
        if (signed.payloadScope !== getManagedPayloadScopeFamily(envelope.payload)) {
            return validationResult('integrity_payload_scope_mismatch');
        }
        if (Object.prototype.hasOwnProperty.call(signed, 'payloadSha256')
            && !isManagedPayloadSha256(signed.payloadSha256)) return validationResult('integrity_payload_digest_invalid');
        return null;
    }

    function isManagedPayloadSha256(value) {
        return typeof value === 'string' && /^sha256:[A-Za-z0-9_-]{43}$/.test(value);
    }

    async function digestManagedPolicyPayload(payload) {
        const subtle = global.crypto?.subtle;
        if (!subtle || typeof subtle.digest !== 'function' || typeof global.TextEncoder !== 'function') {
            throw new Error('Managed policy integrity requires WebCrypto SHA-256 and TextEncoder.');
        }
        const bytes = new global.TextEncoder().encode(stableManagedNanahJson(safeObject(payload)));
        const digest = await subtle.digest('SHA-256', bytes);
        return `sha256:${encodeManagedNanahBase64Url(digest)}`;
    }

    function stableManagedNanahJson(value) {
        if (Array.isArray(value)) {
            return `[${value.map(stableManagedNanahJson).join(',')}]`;
        }
        if (value && typeof value === 'object') {
            return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableManagedNanahJson(value[key])}`).join(',')}}`;
        }
        return JSON.stringify(value);
    }

    function buildManagedPolicyHash(prefix, seed) {
        const source = JSON.stringify(seed);
        let hash = 0;
        for (let index = 0; index < source.length; index += 1) {
            hash = ((hash << 5) - hash + source.charCodeAt(index)) | 0;
        }
        return `${prefix}-${Math.abs(hash).toString(16)}`;
    }

    function buildManagedPolicyPayloadHash(envelope) {
        const root = safeObject(envelope);
        const seed = {
            linkId: normalizeString(root.linkId),
            scope: normalizeManagedPolicyScope(root.scope),
            targetProfileId: normalizeString(root.targetProfileId),
            sourceProfileId: normalizeString(root.sourceProfileId),
            sourceDeviceId: normalizeString(root.sourceDeviceId),
            targetDeviceId: normalizeString(root.targetDeviceId),
            payload: safeObject(root.payload)
        };
        return buildManagedPolicyHash('remote-managed-policy', stableManagedNanahJson(seed));
    }

    function decodeManagedNanahBase64Url(value) {
        const raw = normalizeString(value);
        if (!raw || typeof global.atob !== 'function') return null;
        const base64 = raw.replace(/-/g, '+').replace(/_/g, '/');
        const padded = `${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`;
        try {
            const binary = global.atob(padded);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i += 1) {
                bytes[i] = binary.charCodeAt(i);
            }
            return bytes;
        } catch (e) {
            return null;
        }
    }

    function encodeManagedNanahBase64Url(value) {
        const bytes = value instanceof Uint8Array ? value : new Uint8Array(value || []);
        if (!bytes.length || typeof global.btoa !== 'function') return '';
        let binary = '';
        for (let index = 0; index < bytes.length; index += 1) {
            binary += String.fromCharCode(bytes[index]);
        }
        return global.btoa(binary)
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/g, '');
    }

    function getManagedNanahSourcePublicKeyJwk(trustedLink) {
        const trusted = safeObject(trustedLink);
        const policy = safeObject(trusted.policy);
        const jwk = safeObject(trusted.sourcePublicKeyJwk || policy.sourcePublicKeyJwk || policy.publicKeyJwk);
        return Object.keys(jwk).length > 0 ? jwk : null;
    }

    function buildManagedPolicySignedFields(envelope) {
        const root = safeObject(envelope);
        return {
            linkId: normalizeString(root.linkId),
            scope: normalizeManagedPolicyScope(root.scope),
            targetProfileId: normalizeString(root.targetProfileId),
            sourceDeviceId: normalizeString(root.sourceDeviceId),
            targetDeviceId: normalizeString(root.targetDeviceId),
            revision: normalizeNonNegativeInteger(root.revision) || 0,
            policyHash: normalizeString(root.policyHash),
            payloadScope: getManagedPayloadScopeFamily(root.payload)
        };
    }

    async function createManagedNanahSigningKeyPair(options = {}) {
        const subtle = global.crypto?.subtle;
        if (!subtle || typeof subtle.generateKey !== 'function' || typeof subtle.exportKey !== 'function') {
            throw new Error('Managed Nanah signing requires WebCrypto key generation');
        }
        const keyVersion = normalizeNonNegativeInteger(options.managedKeyVersion || options.keyVersion || options.sourceKeyVersion) || 1;
        const keyId = normalizeString(options.managedPublicKeyId || options.sourcePublicKeyId || options.publicKeyId)
            || `managed-${generateId()}`;
        const generated = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
        const publicKeyJwk = await subtle.exportKey('jwk', generated.publicKey);
        const privateKeyJwk = await subtle.exportKey('jwk', generated.privateKey);
        return {
            managedPublicKeyId: keyId,
            managedPublicKeyJwk: publicKeyJwk,
            managedKeyVersion: keyVersion,
            sourcePublicKeyId: keyId,
            sourcePublicKeyJwk: publicKeyJwk,
            keyVersion,
            privateKeyJwk,
            algorithm: 'ed25519',
            createdAt: Date.now()
        };
    }

    async function signManagedPolicyEnvelope(envelope, privateKeyJwk) {
        const root = safeObject(envelope);
        const keyJwk = safeObject(privateKeyJwk || root.privateKeyJwk);
        const subtle = global.crypto?.subtle;
        if (!subtle || typeof subtle.importKey !== 'function' || typeof subtle.sign !== 'function') {
            throw new Error('Managed Nanah signing requires WebCrypto signing support');
        }
        if (!Object.keys(keyJwk).length) {
            throw new Error('Managed Nanah signing requires a private key');
        }
        if (typeof global.TextEncoder !== 'function') {
            throw new Error('Managed Nanah signing requires TextEncoder');
        }
        const signedFields = buildManagedPolicySignedFields(root);
        signedFields.payloadSha256 = await digestManagedPolicyPayload(root.payload);
        const bindingDecision = validateManagedIntegrityBinding({
            ...root,
            integrity: {
                signedFields
            }
        });
        if (bindingDecision) {
            throw new Error(`Managed Nanah signing refused: ${bindingDecision.reason}`);
        }
        const key = await subtle.importKey('jwk', keyJwk, { name: 'Ed25519' }, false, ['sign']);
        const data = new global.TextEncoder().encode(stableManagedNanahJson(signedFields));
        const signature = await subtle.sign({ name: 'Ed25519' }, key, data);
        const { privateKeyJwk: _discardPrivateKey, ...publicEnvelope } = root;
        return {
            ...publicEnvelope,
            integrity: {
                algorithm: 'ed25519',
                signedFields,
                signature: encodeManagedNanahBase64Url(signature)
            }
        };
    }

    async function verifyManagedNanahPolicyIntegritySignature(envelope, trustedLink) {
        const root = safeObject(envelope);
        const integrity = safeObject(root.integrity);
        const algorithm = normalizeString(integrity.algorithm).toLowerCase();
        if (algorithm !== 'ed25519') return { verified: false, reason: 'unsupported_signature_algorithm' };
        const publicKeyJwk = getManagedNanahSourcePublicKeyJwk(trustedLink);
        if (!publicKeyJwk) return { verified: false, reason: 'missing_public_key_material' };
        const subtle = global.crypto?.subtle;
        if (!subtle || typeof subtle.importKey !== 'function' || typeof subtle.verify !== 'function') {
            return { verified: false, reason: 'webcrypto_unavailable' };
        }
        if (typeof global.TextEncoder !== 'function') return { verified: false, reason: 'text_encoder_unavailable' };
        const signature = decodeManagedNanahBase64Url(integrity.signature);
        if (!signature) return { verified: false, reason: 'signature_decode_failed' };
        try {
            const key = await subtle.importKey('jwk', publicKeyJwk, { name: 'Ed25519' }, false, ['verify']);
            const signedFields = safeObject(integrity.signedFields);
            // Legacy signatures retain their exact bytes. When the new optional
            // field exists it is mandatory to validate; never fall back after a
            // malformed, changed or stripped digest fails its signed binding.
            if (Object.prototype.hasOwnProperty.call(signedFields, 'payloadSha256')) {
                if (!isManagedPayloadSha256(signedFields.payloadSha256)) return { verified: false, reason: 'payload_digest_invalid' };
                const digest = await digestManagedPolicyPayload(root.payload);
                if (digest !== signedFields.payloadSha256) return { verified: false, reason: 'payload_digest_mismatch' };
            }
            const data = new global.TextEncoder().encode(stableManagedNanahJson(signedFields));
            const verified = await subtle.verify({ name: 'Ed25519' }, key, signature, data);
            return verified
                ? { verified: true, verifier: 'webcrypto_ed25519' }
                : { verified: false, reason: 'signature_invalid' };
        } catch (e) {
            return { verified: false, reason: 'signature_verifier_error' };
        }
    }

    function managedPolicyProfileMap(context) {
        return safeObject(context.profiles || safeObject(context.profilesV4).profiles);
    }

    function getAcceptedManagedPolicyState(context) {
        const accepted = safeObject(context.accepted);
        if (Number.isInteger(accepted.revision) && normalizeString(accepted.policyHash)) return accepted;
        return null;
    }

    function normalizeMailboxTimestampMs(value) {
        const integer = normalizeNonNegativeInteger(value);
        if (integer !== null) return integer;
        const normalized = normalizeString(value);
        if (!normalized) return null;
        const parsed = Date.parse(normalized);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
    }

    function getManagedMailboxCrypto() {
        const cryptoApi = global.crypto;
        const subtle = cryptoApi?.subtle;
        if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function' || !subtle) {
            throw new Error('Managed mailbox encryption requires WebCrypto.');
        }
        if (typeof global.TextEncoder !== 'function' || typeof global.TextDecoder !== 'function') {
            throw new Error('Managed mailbox encryption requires TextEncoder/TextDecoder.');
        }
        return { cryptoApi, subtle };
    }

    function getManagedMailboxWrappingKeySource(options = {}) {
        const root = safeObject(options);
        const trustedLink = safeObject(root.trustedLink);
        const policy = safeObject(trustedLink.policy);
        return {
            cryptoKey: root.mailboxWrappingKey || root.wrappingKey || trustedLink.mailboxWrappingKey || policy.mailboxWrappingKey || null,
            jwk: safeObject(root.mailboxWrappingKeyJwk || root.wrappingKeyJwk || trustedLink.mailboxWrappingKeyJwk || policy.mailboxWrappingKeyJwk),
            rawBase64Url: normalizeString(
                root.mailboxWrappingKeyBase64Url
                || root.wrappingKeyBase64Url
                || trustedLink.mailboxWrappingKeyBase64Url
                || policy.mailboxWrappingKeyBase64Url
            )
        };
    }

    async function importManagedMailboxWrappingKey(options = {}, usages = ['wrapKey']) {
        const { subtle } = getManagedMailboxCrypto();
        const source = getManagedMailboxWrappingKeySource(options);
        if (source.cryptoKey && typeof source.cryptoKey === 'object' && source.cryptoKey.type && source.cryptoKey.algorithm) {
            return source.cryptoKey;
        }
        if (Object.keys(source.jwk).length > 0) {
            return subtle.importKey('jwk', source.jwk, { name: 'AES-KW' }, false, usages);
        }
        const rawBytes = decodeManagedNanahBase64Url(source.rawBase64Url);
        if (rawBytes) {
            return subtle.importKey('raw', rawBytes, { name: 'AES-KW' }, false, usages);
        }
        throw new Error('Managed mailbox encryption requires a mailbox wrapping key.');
    }

    function buildManagedMailboxAdditionalData(source) {
        const root = safeObject(source);
        return {
            schema: MANAGED_MAILBOX_ITEM_SCHEMA,
            version: 1,
            linkId: normalizeString(root.linkId),
            targetProfileId: normalizeString(root.targetProfileId),
            sourceDeviceId: normalizeString(root.sourceDeviceId),
            targetDeviceId: normalizeString(root.targetDeviceId),
            sourceProfileId: normalizeString(root.sourceProfileId),
            scope: normalizeManagedPolicyScope(root.scope),
            revision: normalizeNonNegativeInteger(root.revision) || 0,
            policyHash: normalizeString(root.policyHash),
            sourcePublicKeyId: normalizeString(root.sourcePublicKeyId),
            keyVersion: normalizeNonNegativeInteger(root.keyVersion) || 0
        };
    }

    function managedMailboxKeyAgreementId(envelope, options = {}) {
        const root = safeObject(envelope);
        const optionRoot = safeObject(options);
        const trustedLink = safeObject(optionRoot.trustedLink);
        return normalizeString(optionRoot.keyAgreementId || optionRoot.mailboxKeyAgreementId || trustedLink.mailboxKeyAgreementId)
            || [
                safeManagedMailboxIdPart(root.linkId || trustedLink.id || trustedLink.linkId),
                safeManagedMailboxIdPart(root.targetProfileId || trustedLink.targetProfileId),
                safeManagedMailboxIdPart(root.sourcePublicKeyId || trustedLink.sourcePublicKeyId),
                safeManagedMailboxIdPart(String(root.keyVersion || trustedLink.keyVersion || 1))
            ].join(':');
    }

    async function digestManagedMailboxCiphertextHash(bytes) {
        const { subtle } = getManagedMailboxCrypto();
        if (typeof subtle.digest !== 'function') {
            throw new Error('Managed mailbox encryption requires digest support.');
        }
        const digest = await subtle.digest('SHA-256', bytes);
        return `sha256:${encodeManagedNanahBase64Url(digest)}`;
    }

    function constantTimeStringEqual(left, right) {
        const a = normalizeString(left);
        const b = normalizeString(right);
        let diff = a.length ^ b.length;
        const maxLength = Math.max(a.length, b.length);
        for (let index = 0; index < maxLength; index += 1) {
            diff |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
        }
        return diff === 0;
    }

    function validateManagedReceiverLocalOwnership(envelope, trustedLink, profiles) {
        // Remote sourceProfileId stays pinned to the signer. A receiver-local grant
        // separately records which local account approved control of this child.
        // Older links retain their original same-ID authority requirement.
        const trusted = safeObject(trustedLink);
        const grantedParentId = normalizeString(trusted.localParentProfileId || safeObject(trusted.policy).localParentProfileId);
        const localParentId = grantedParentId || normalizeString(envelope.sourceProfileId);
        const parent = safeObject(profiles[localParentId]);
        const parentType = normalizeString(parent.type).toLowerCase();
        const grantOwnerIsChild = parentType === 'child'
            || (parentType !== 'account' && !!normalizeString(parent.parentProfileId));
        if (!Object.keys(parent).length || (grantedParentId ? grantOwnerIsChild : parent.type === 'child')) {
            return validationResult('source_not_parent_authority');
        }
        const target = safeObject(profiles[envelope.targetProfileId]);
        if (!Object.keys(target).length || target.type !== 'child') {
            return validationResult('target_not_protected_child');
        }
        if (normalizeString(target.parentProfileId) !== localParentId) {
            return validationResult('source_not_bound_to_target');
        }
        return null;
    }

    function validateManagedPolicyEnvelope(envelope, context = {}) {
        const root = safeObject(envelope);
        const trustedLink = safeObject(context.trustedLink);
        if (!root || Object.keys(root).length === 0) return validationResult('missing_envelope');
        if (root.type !== MANAGED_POLICY_ENVELOPE_TYPE) return validationResult('wrong_type');
        for (const field of [
            'linkId',
            'scope',
            'targetProfileId',
            'sourceProfileId',
            'sourceDeviceId',
            'targetDeviceId',
            'revision',
            'policyHash',
            'sourcePublicKeyId',
            'keyVersion',
            'integrity',
            'payload'
        ]) {
            if (root[field] === undefined || root[field] === null || root[field] === '') {
                return validationResult(`missing_${field}`);
            }
        }

        const scope = normalizeManagedPolicyScope(root.scope);
        if (!scope) return validationResult('scope_not_allowed');
        if (!Number.isInteger(root.revision) || root.revision <= 0) return validationResult('invalid_revision');
        if (!Number.isInteger(root.keyVersion) || root.keyVersion <= 0) return validationResult('invalid_keyVersion');
        if (!root.integrity?.algorithm || !root.integrity?.signature) return validationResult('missing_integrity');

        const payloadDecision = validateManagedPayloadScope(scope, root.payload);
        if (payloadDecision) return payloadDecision;
        const integrityDecision = validateManagedIntegrityBinding(root);
        if (integrityDecision) return integrityDecision;
        if (root.policyHash !== buildManagedPolicyPayloadHash(root)) {
            return validationResult('policy_hash_mismatch');
        }

        if (trustedLink.type !== 'managed_link') return validationResult('link_not_managed');
        if (trustedLink.localRole !== 'replica' || trustedLink.remoteRole !== 'source') return validationResult('wrong_link_roles');
        if (trustedLink.revoked) return validationResult('link_revoked');
        if (trustedLink.keyRevoked) return validationResult('key_revoked');
        if (trustedLink.stalePairing) return validationResult('stale_pairing');
        if (root.linkId !== trustedLink.id && root.linkId !== trustedLink.linkId) return validationResult('wrong_link_id');
        if (root.sourceDeviceId !== trustedLink.sourceDeviceId) return validationResult('wrong_source_device');
        if (safeArray(context.duplicateDeviceIds).includes(root.sourceDeviceId)) return validationResult('duplicate_source_device_id');
        const localDeviceId = normalizeString(context.targetDeviceId || context.localDeviceId || context.deviceId);
        if (!localDeviceId) return validationResult('missing_target_device_context');
        if (root.targetDeviceId !== localDeviceId) return validationResult('wrong_target_device');
        if (root.sourceProfileId !== trustedLink.sourceProfileId) return validationResult('wrong_source_profile');
        if (root.targetProfileId !== trustedLink.targetProfileId) return validationResult('wrong_target_profile');
        const linkAllowedScopes = [...safeArray(trustedLink.allowedScopes), ...safeArray(safeObject(trustedLink.policy).allowedScopes)];
        const scopeAllowed = MANAGED_STUDY_SCOPES.includes(scope)
            ? managedStudyScopeAllowed(linkAllowedScopes)
            : linkAllowedScopes.includes(scope);
        if (!scopeAllowed) {
            return validationResult('scope_not_allowed');
        }
        if (root.sourcePublicKeyId !== trustedLink.sourcePublicKeyId) return validationResult('wrong_public_key');
        if (root.keyVersion !== trustedLink.keyVersion) return validationResult('wrong_key_version');

        const profiles = managedPolicyProfileMap(context);
        const ownershipDecision = validateManagedReceiverLocalOwnership(root, trustedLink, profiles);
        if (ownershipDecision) return ownershipDecision;

        if (context.signatureVerified !== true && context.integrityVerified !== true) {
            const verifier = context.verifyIntegritySignature || context.verifyManagedPolicySignature;
            if (typeof verifier !== 'function') return validationResult('missing_signature_verifier');
            const verification = verifier({
                envelope: root,
                integrity: safeObject(root.integrity),
                signedFields: safeObject(root.integrity?.signedFields),
                payloadScope: getManagedPayloadScopeFamily(root.payload),
                trustedLink
            });
            if (verification && typeof verification.then === 'function') {
                return validationResult('async_signature_verifier_unsupported');
            }
            const verificationObject = safeObject(verification);
            const verified = verification === true || verificationObject.verified === true || verificationObject.accepted === true;
            if (!verified) {
                return validationResult(normalizeString(verificationObject.reason) || 'signature_invalid');
            }
        }

        const accepted = getAcceptedManagedPolicyState(context);
        if (accepted) {
            if (root.revision < accepted.revision) return validationResult('stale_revision');
            if (root.revision === accepted.revision && root.policyHash !== accepted.policyHash) {
                return validationResult('equal_revision_hash_conflict');
            }
            if (root.revision === accepted.revision
                && normalizeString(accepted.payloadSha256) !== normalizeString(safeObject(root.integrity?.signedFields).payloadSha256)) {
                return validationResult('equal_revision_hash_conflict');
            }
            if (root.revision === accepted.revision && root.policyHash === accepted.policyHash) {
                return {
                    accepted: true,
                    decision: 'idempotent_same_hash',
                    scope,
                    targetProfileId: root.targetProfileId,
                    revision: root.revision,
                    policyHash: root.policyHash
                };
            }
        }

        return {
            accepted: true,
            decision: 'accept_newer_revision',
            scope,
            targetProfileId: root.targetProfileId,
            revision: root.revision,
            policyHash: root.policyHash
        };
    }

    function getManagedMailboxEnvelope(item) {
        const root = safeObject(item);
        return safeObject(root.decryptedEnvelope || root.envelope || root.managedPolicyEnvelope);
    }

    function validateManagedMailboxBinding(item, envelope) {
        const root = safeObject(item);
        const policy = safeObject(envelope);
        for (const field of [
            'linkId',
            'targetProfileId',
            'sourceDeviceId',
            'targetDeviceId',
            'sourceProfileId',
            'scope',
            'revision',
            'policyHash',
            'sourcePublicKeyId',
            'keyVersion'
        ]) {
            if (root[field] !== policy[field]) {
                return validationResult(`ciphertext_binding_${field}_mismatch`, { ackState: 'rejected' });
            }
        }
        return null;
    }

    function safeManagedMailboxIdPart(value) {
        const normalized = normalizeString(value)
            .replace(/[^a-zA-Z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '');
        return normalized.slice(0, 64) || 'unknown';
    }

    function assertNoManagedMailboxPlaintextKeys(item) {
        const serialized = stableManagedNanahJson(item);
        const plaintextKeyPattern = /"(?:payload|operations|keywords|blockedKeywords|whitelistKeywords|channels|blockedChannels|whitelistChannels|videoIds|privateKeyJwk|decryptedEnvelope|managedPolicyEnvelope|envelope)"\s*:/;
        if (plaintextKeyPattern.test(serialized)) {
            throw new Error('Managed mailbox storage item refused plaintext policy fields.');
        }
    }

    function buildManagedMailboxStorageItem(envelope, sealedPayload = {}, options = {}) {
        const root = safeObject(envelope);
        const sealed = safeObject(sealedPayload);
        const optionRoot = safeObject(options);
        if (!root || Object.keys(root).length === 0) {
            throw new Error('Managed mailbox storage item requires a signed envelope.');
        }
        if (root.type !== MANAGED_POLICY_ENVELOPE_TYPE) {
            throw new Error('Managed mailbox storage item requires a managed policy envelope.');
        }
        const scope = normalizeManagedPolicyScope(root.scope);
        if (!scope) {
            throw new Error('Managed mailbox storage item requires a managed policy scope.');
        }
        const revision = normalizeNonNegativeInteger(root.revision);
        if (revision === null) {
            throw new Error('Managed mailbox storage item requires a revision.');
        }
        const keyVersion = normalizeNonNegativeInteger(root.keyVersion);
        if (!keyVersion) {
            throw new Error('Managed mailbox storage item requires a key version.');
        }
        for (const field of ['linkId', 'targetProfileId', 'sourceDeviceId', 'targetDeviceId', 'sourceProfileId', 'policyHash', 'sourcePublicKeyId']) {
            if (!normalizeString(root[field])) {
                throw new Error(`Managed mailbox storage item requires ${field}.`);
            }
        }
        for (const field of ['cipherSuite', 'keyAgreementId', 'encryptedDek', 'nonce', 'ciphertext', 'ciphertextHash']) {
            if (!normalizeString(sealed[field])) {
                throw new Error(`Managed mailbox storage item requires ${field}.`);
            }
        }

        const createdAtMs = normalizeMailboxTimestampMs(optionRoot.createdAtMs ?? optionRoot.createdAt) ?? Date.now();
        const expiresAtMs = normalizeMailboxTimestampMs(optionRoot.expiresAtMs ?? optionRoot.expiresAt);
        if (expiresAtMs !== null && expiresAtMs <= createdAtMs) {
            throw new Error('Managed mailbox storage item expiry must be after creation.');
        }

        const item = {
            schema: MANAGED_MAILBOX_ITEM_SCHEMA,
            version: 1,
            mailboxItemId: normalizeString(optionRoot.mailboxItemId || sealed.mailboxItemId)
                || [
                    'mbx',
                    safeManagedMailboxIdPart(root.linkId),
                    safeManagedMailboxIdPart(root.targetProfileId),
                    safeManagedMailboxIdPart(scope),
                    safeManagedMailboxIdPart(String(revision)),
                    safeManagedMailboxIdPart(root.policyHash)
                ].join('_'),
            linkId: normalizeString(root.linkId),
            targetProfileId: normalizeString(root.targetProfileId),
            sourceDeviceId: normalizeString(root.sourceDeviceId),
            targetDeviceId: normalizeString(root.targetDeviceId),
            sourceProfileId: normalizeString(root.sourceProfileId),
            scope,
            revision,
            policyHash: normalizeString(root.policyHash),
            ...(isManagedPayloadSha256(safeObject(root.integrity?.signedFields).payloadSha256)
                ? { payloadSha256: root.integrity.signedFields.payloadSha256 } : {}),
            sourcePublicKeyId: normalizeString(root.sourcePublicKeyId),
            keyVersion,
            cipherSuite: normalizeString(sealed.cipherSuite),
            keyAgreementId: normalizeString(sealed.keyAgreementId),
            encryptedDek: normalizeString(sealed.encryptedDek),
            nonce: normalizeString(sealed.nonce),
            ciphertext: normalizeString(sealed.ciphertext),
            ciphertextHash: normalizeString(sealed.ciphertextHash),
            createdAtMs,
            ackState: 'pending'
        };
        if (expiresAtMs !== null) item.expiresAtMs = expiresAtMs;
        assertNoManagedMailboxPlaintextKeys(item);
        return item;
    }

    async function sealManagedMailboxEnvelope(envelope, options = {}) {
        const root = safeObject(envelope);
        if (!root || Object.keys(root).length === 0) {
            throw new Error('Managed mailbox seal requires a signed envelope.');
        }
        const { cryptoApi, subtle } = getManagedMailboxCrypto();
        const wrappingKey = await importManagedMailboxWrappingKey(options, ['wrapKey']);
        const dataKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
        const nonce = options.nonceBytes
            ? new Uint8Array(options.nonceBytes)
            : cryptoApi.getRandomValues(new Uint8Array(12));
        if (nonce.length !== 12) {
            throw new Error('Managed mailbox seal requires a 12 byte nonce.');
        }

        const additionalData = new global.TextEncoder().encode(stableManagedNanahJson(buildManagedMailboxAdditionalData(root)));
        const plaintext = new global.TextEncoder().encode(stableManagedNanahJson(root));
        const ciphertext = new Uint8Array(await subtle.encrypt(
            { name: 'AES-GCM', iv: nonce, additionalData },
            dataKey,
            plaintext
        ));
        const encryptedDek = new Uint8Array(await subtle.wrapKey('raw', dataKey, wrappingKey, 'AES-KW'));
        return buildManagedMailboxStorageItem(root, {
            cipherSuite: MANAGED_MAILBOX_CIPHER_SUITE,
            keyAgreementId: managedMailboxKeyAgreementId(root, options),
            encryptedDek: encodeManagedNanahBase64Url(encryptedDek),
            nonce: encodeManagedNanahBase64Url(nonce),
            ciphertext: encodeManagedNanahBase64Url(ciphertext),
            ciphertextHash: await digestManagedMailboxCiphertextHash(ciphertext)
        }, options);
    }

    async function openManagedMailboxStorageItem(item, options = {}) {
        const root = safeObject(item);
        if (root.schema !== MANAGED_MAILBOX_ITEM_SCHEMA) {
            throw new Error('Managed mailbox open requires a mailbox storage item.');
        }
        if (normalizeString(root.cipherSuite) !== MANAGED_MAILBOX_CIPHER_SUITE) {
            throw new Error('Managed mailbox open refused unsupported cipher suite.');
        }
        const { subtle } = getManagedMailboxCrypto();
        const wrappingKey = await importManagedMailboxWrappingKey(options, ['unwrapKey']);
        const encryptedDek = decodeManagedNanahBase64Url(root.encryptedDek);
        const nonce = decodeManagedNanahBase64Url(root.nonce);
        const ciphertext = decodeManagedNanahBase64Url(root.ciphertext);
        if (!encryptedDek || !nonce || nonce.length !== 12 || !ciphertext) {
            throw new Error('Managed mailbox open requires complete ciphertext metadata.');
        }
        const expectedHash = normalizeString(root.ciphertextHash);
        const actualHash = await digestManagedMailboxCiphertextHash(ciphertext);
        if (!expectedHash || !constantTimeStringEqual(expectedHash, actualHash)) {
            throw new Error('Managed mailbox open refused ciphertext hash mismatch.');
        }

        try {
            const dataKey = await subtle.unwrapKey(
                'raw',
                encryptedDek,
                wrappingKey,
                'AES-KW',
                { name: 'AES-GCM', length: 256 },
                false,
                ['decrypt']
            );
            const additionalData = new global.TextEncoder().encode(stableManagedNanahJson(buildManagedMailboxAdditionalData(root)));
            const plaintext = await subtle.decrypt(
                { name: 'AES-GCM', iv: nonce, additionalData },
                dataKey,
                ciphertext
            );
            const decryptedEnvelope = safeObject(JSON.parse(new global.TextDecoder().decode(plaintext)));
            const bindingDecision = validateManagedMailboxBinding(root, decryptedEnvelope);
            if (bindingDecision) {
                throw new Error(`Managed mailbox open refused ${bindingDecision.reason}.`);
            }
            return {
                ...root,
                decryptedEnvelope
            };
        } catch (e) {
            if (normalizeString(e?.message).startsWith('Managed mailbox open refused')) throw e;
            throw new Error('Managed mailbox open failed to decrypt item.');
        }
    }

    function validateManagedMailboxItem(item, context = {}) {
        const root = safeObject(item);
        const trustedLink = safeObject(context.trustedLink);
        if (!root || Object.keys(root).length === 0 || root.schema !== MANAGED_MAILBOX_ITEM_SCHEMA) {
            return validationResult('missing_mailbox_item', { ackState: 'rejected' });
        }
        if (root.version !== 1) return validationResult('wrong_mailbox_version', { ackState: 'rejected' });
        if (trustedLink.type !== 'managed_link') return validationResult('missing_trusted_link', { ackState: 'rejected' });
        if (trustedLink.localRole !== 'replica' || trustedLink.remoteRole !== 'source') {
            return validationResult('wrong_link_roles', { ackState: 'rejected' });
        }
        if (trustedLink.revoked) return validationResult('link_revoked', { ackState: 'revoked' });
        if (trustedLink.keyRevoked) return validationResult('key_revoked', { ackState: 'revoked' });

        const expiresAtMs = normalizeMailboxTimestampMs(root.expiresAtMs || root.expiresAt);
        const nowMs = normalizeMailboxTimestampMs(context.nowMs) || Date.now();
        if (expiresAtMs !== null && expiresAtMs <= nowMs) {
            return validationResult('mailbox_item_expired', { ackState: 'expired' });
        }
        for (const field of ['mailboxItemId', 'linkId', 'targetProfileId', 'sourceDeviceId', 'targetDeviceId', 'sourceProfileId', 'scope', 'revision', 'policyHash', 'sourcePublicKeyId', 'keyVersion']) {
            if (root[field] === undefined || root[field] === null || root[field] === '') {
                return validationResult(`missing_${field}`, { ackState: 'rejected' });
            }
        }
        if (!root.ciphertext || !root.encryptedDek || !root.nonce) {
            return validationResult('missing_ciphertext', { ackState: 'rejected' });
        }
        if (root.linkId !== trustedLink.id && root.linkId !== trustedLink.linkId) {
            return validationResult('wrong_link_id', { ackState: 'rejected' });
        }
        if (root.targetProfileId !== trustedLink.targetProfileId) {
            return validationResult('wrong_target_profile', { ackState: 'rejected' });
        }
        if (root.sourceDeviceId !== trustedLink.sourceDeviceId) {
            return validationResult('wrong_source_device', { ackState: 'rejected' });
        }
        if (root.sourceProfileId !== trustedLink.sourceProfileId) {
            return validationResult('wrong_source_profile', { ackState: 'rejected' });
        }
        const scope = normalizeManagedPolicyScope(root.scope);
        const mailboxAllowedScopes = [...safeArray(trustedLink.allowedScopes), ...safeArray(safeObject(trustedLink.policy).allowedScopes)];
        // Study scopes never join allowedScopes: they ride on time_limits, as in validateManagedPolicyEnvelope.
        if (!scope || !(MANAGED_STUDY_SCOPES.includes(scope)
            ? managedStudyScopeAllowed(mailboxAllowedScopes) : mailboxAllowedScopes.includes(scope))) {
            return validationResult('scope_not_allowed', { ackState: 'rejected' });
        }
        if (root.sourcePublicKeyId !== trustedLink.sourcePublicKeyId) {
            return validationResult('wrong_public_key', { ackState: 'rejected' });
        }
        if (root.keyVersion !== trustedLink.keyVersion) {
            return validationResult('wrong_key_version', { ackState: 'rejected' });
        }
        const envelope = getManagedMailboxEnvelope(root);
        if (!envelope || Object.keys(envelope).length === 0) {
            return validationResult('missing_managed_policy_envelope', { ackState: 'rejected' });
        }
        const bindingDecision = validateManagedMailboxBinding(root, envelope);
        if (bindingDecision) return bindingDecision;
        const envelopeDecision = validateManagedPolicyEnvelope(envelope, context);
        if (envelopeDecision.accepted !== true) {
            const ackState = envelopeDecision.reason === 'equal_revision_hash_conflict'
                ? 'conflict'
                : (envelopeDecision.reason === 'link_revoked' || envelopeDecision.reason === 'key_revoked' ? 'revoked' : 'rejected');
            return {
                ...envelopeDecision,
                ackState,
                mailboxItemId: normalizeString(root.mailboxItemId)
            };
        }
        return {
            ...envelopeDecision,
            accepted: true,
            ackState: 'delivered',
            mailboxItemId: normalizeString(root.mailboxItemId),
            envelope
        };
    }

    function validateManagedLocalNetworkCandidate(candidate, context = {}) {
        const root = safeObject(candidate);
        const peer = safeObject(root.peer || root.discoveredPeer || root.discovery);
        const trustedLinkSource = Object.prototype.hasOwnProperty.call(root, 'trustedLink')
            ? root.trustedLink
            : context.trustedLink;
        const trustedLink = safeObject(trustedLinkSource);
        const envelope = safeObject(root.envelope || root.managedPolicyEnvelope || root.policy);
        const duplicateDeviceIds = safeArray(context.duplicateDeviceIds);
        const source = normalizeString(peer.source || root.source).toLowerCase();
        const expiresAt = root.expiresAt === null
            ? null
            : normalizeNonNegativeInteger(root.expiresAt ?? root.expiresAtMs);
        const nowMs = normalizeNonNegativeInteger(context.nowMs ?? context.now) || Date.now();

        if (peer.networkReachable === false || root.networkReachable === false) {
            return validationResult('peer_unreachable', { decision: 'keep_last_valid_policy' });
        }
        if (expiresAt !== null && expiresAt <= nowMs) {
            return validationResult('candidate_expired', { ackState: 'expired', decision: 'keep_last_valid_policy' });
        }
        if (source === 'page_message' || source === 'content_script' || source === 'postmessage') {
            return validationResult('untrusted_message_source');
        }
        if (trustedLink.type !== 'managed_link') return validationResult('discovery_without_pairing');
        if (trustedLink.localRole !== 'replica' || trustedLink.remoteRole !== 'source') {
            return validationResult('wrong_link_roles');
        }
        if (trustedLink.revoked) return validationResult('link_revoked');
        if (trustedLink.keyRevoked) return validationResult('key_revoked');
        if (trustedLink.stalePairing) return validationResult('stale_pairing');
        if (trustedLink.quarantined) return validationResult('trusted_link_quarantined');

        const peerDeviceId = normalizeString(peer.deviceId || peer.sourceDeviceId || root.sourceDeviceId);
        if (!peerDeviceId) return validationResult('missing_discovered_device');
        if (peer.duplicateDeviceId === true || duplicateDeviceIds.includes(peerDeviceId)) {
            return validationResult('duplicate_source_device_id');
        }
        if (peerDeviceId !== trustedLink.sourceDeviceId) return validationResult('discovered_device_mismatch');

        const peerPublicKeyId = normalizeString(peer.publicKeyId || peer.sourcePublicKeyId || peer.managedPublicKeyId);
        if (peerPublicKeyId && peerPublicKeyId !== trustedLink.sourcePublicKeyId) {
            return validationResult('discovered_key_mismatch');
        }
        if (!envelope || Object.keys(envelope).length === 0) {
            return validationResult('missing_managed_policy_envelope');
        }

        return validateManagedPolicyEnvelope(envelope, {
            ...context,
            trustedLink,
            duplicateDeviceIds
        });
    }

    function parsePackedChannelKeywordSource(sourceValue) {
        const raw = normalizeString(sourceValue);
        if (!raw.toLowerCase().startsWith('channel:')) return null;
        const ref = raw.slice(raw.indexOf(':') + 1).split('|')[0].trim().toLowerCase();
        return ref ? { source: 'channel', channelRef: ref } : null;
    }

    function normalizeKeywordEntry(entry) {
        if (typeof entry === 'string') return entry;
        const item = safeObject(entry);
        const word = normalizeString(item.word);
        if (!word) return null;
        const packedSource = parsePackedChannelKeywordSource(item.source);
        const channelRef = normalizeString(item.channelRef) || packedSource?.channelRef || '';
        const source = (item.source === 'channel' || packedSource || channelRef) ? 'channel' : item.source;
        return {
            ...item,
            word,
            source: source === 'channel' ? 'channel' : (normalizeString(source) || 'user'),
            channelRef: source === 'channel' ? (channelRef || null) : null
        };
    }

    function normalizeKeywordList(list) {
        return safeArray(list)
            .map(normalizeKeywordEntry)
            .filter(Boolean);
    }

    // One rule per word and match type, the same identity the Android and iOS merges use.
    // Comments is a setting of that rule, not part of it: apps disagree on whether "off" is
    // stored or omitted, so keying on it kept the same word twice after a merge. The packed
    // source (including any "|label=") never takes part either.
    function keywordKey(entry) {
        const item = typeof entry === 'string' ? { word: entry } : safeObject(entry);
        const word = normalizeString(item.word).replace(/\s+/g, ' ').toLowerCase();
        if (!word) return '';
        const regex = normalizeString(item.matchMode).toLowerCase() === 'regex';
        return [
            word,
            item.exact === true ? '1' : '0',
            item.semantic === true ? '1' : '0',
            regex ? 'regex' : 'literal',
            regex ? normalizeString(item.regexFlags) : ''
        ].join('|');
    }

    function channelKey(entry) {
        const item = safeObject(entry);
        const id = normalizeString(item.id).toLowerCase();
        const handle = normalizeString(item.handle || item.canonicalHandle || item.handleDisplay).toLowerCase();
        const customUrl = normalizeString(item.customUrl).toLowerCase();
        const name = normalizeString(item.name).toLowerCase();
        return id || handle || customUrl || name;
    }

    function mergeKeywordLists(base, incoming) {
        const seen = new Map();
        safeArray(base).forEach((entry) => {
            const normalized = normalizeKeywordEntry(entry);
            const key = keywordKey(normalized);
            if (key) seen.set(key, normalized);
        });
        safeArray(incoming).forEach((entry) => {
            const normalized = normalizeKeywordEntry(entry);
            const key = keywordKey(normalized);
            if (!key) return;
            const local = seen.get(key);
            // An explicit incoming comments value wins; a row that doesn't say keeps this device's choice.
            if (local && typeof local === 'object' && normalized && typeof normalized === 'object'
                && !Object.prototype.hasOwnProperty.call(normalized, 'comments')
                && Object.prototype.hasOwnProperty.call(local, 'comments')) {
                seen.set(key, { ...normalized, comments: local.comments });
                return;
            }
            seen.set(key, normalized);
        });
        return Array.from(seen.values());
    }

    function mergeChannelLists(base, incoming) {
        const seen = new Map();
        safeArray(base).forEach((entry) => {
            const item = safeObject(entry);
            const key = channelKey(item);
            if (key) seen.set(key, item);
        });
        safeArray(incoming).forEach((entry) => {
            const item = safeObject(entry);
            const key = channelKey(item);
            if (key) seen.set(key, item);
        });
        return Array.from(seen.values());
    }

    function mergeStringLists(base, incoming) {
        const seen = new Map();
        safeArray(base).forEach((entry) => {
            const value = normalizeString(entry);
            if (value) seen.set(value.toLowerCase(), value);
        });
        safeArray(incoming).forEach((entry) => {
            const value = normalizeString(entry);
            if (value) seen.set(value.toLowerCase(), value);
        });
        return Array.from(seen.values());
    }

    function normalizeMainProfileAliasFields(main) {
        const out = { ...safeObject(main) };
        const mode = normalizeString(out.mode) === 'whitelist' ? 'whitelist' : 'blocklist';
        out.mode = mode;
        out.channels = safeArray(out.channels);
        out.keywords = safeArray(out.keywords);
        out.whitelistChannels = safeArray(out.whitelistChannels);
        out.whitelistKeywords = safeArray(out.whitelistKeywords);
        if (mode === 'blocklist') {
            out.blockedChannels = out.channels;
            out.blockedKeywords = out.keywords;
        } else {
            out.blockedChannels = [];
            out.blockedKeywords = [];
        }
        return out;
    }

    function applyMainSurfaceData(currentMain, data, replace) {
        const current = safeObject(currentMain);
        const incoming = safeObject(data);
        const incomingMode = normalizeString(incoming.mode);
        const incomingChannels = Array.isArray(incoming.channels) ? incoming.channels : incoming.blockedChannels;
        const incomingKeywords = Array.isArray(incoming.keywords) ? incoming.keywords : incoming.blockedKeywords;
        return normalizeMainProfileAliasFields({
            ...current,
            ...incoming,
            mode: incomingMode === 'whitelist' || (replace && incomingMode === 'blocklist')
                ? incomingMode : (current.mode === 'whitelist' ? 'whitelist' : 'blocklist'),
            channels: replace
                ? safeArray(incomingChannels)
                : mergeChannelLists(current.channels, incomingChannels),
            keywords: replace
                ? normalizeKeywordList(incomingKeywords)
                : mergeKeywordLists(current.keywords, incomingKeywords),
            whitelistChannels: replace
                ? safeArray(incoming.whitelistChannels)
                : mergeChannelLists(current.whitelistChannels, incoming.whitelistChannels),
            whitelistKeywords: replace
                ? normalizeKeywordList(incoming.whitelistKeywords)
                : mergeKeywordLists(current.whitelistKeywords, incoming.whitelistKeywords),
            videoIds: replace
                ? safeArray(incoming.videoIds).map(normalizeString).filter(Boolean)
                : mergeStringLists(current.videoIds, incoming.videoIds)
        });
    }

    function applyKidsSurfaceData(currentKids, data, replace) {
        const current = safeObject(currentKids);
        const incoming = safeObject(data);
        const incomingMode = normalizeString(incoming.mode);
        return {
            ...current,
            ...incoming,
            mode: incomingMode === 'whitelist' || (replace && incomingMode === 'blocklist')
                ? incomingMode : (current.mode === 'whitelist' ? 'whitelist' : 'blocklist'),
            strictMode: Object.prototype.hasOwnProperty.call(incoming, 'strictMode')
                ? incoming.strictMode !== false
                : current.strictMode !== false,
            blockedChannels: replace
                ? safeArray(incoming.blockedChannels)
                : mergeChannelLists(current.blockedChannels, incoming.blockedChannels),
            blockedKeywords: replace
                ? safeArray(incoming.blockedKeywords)
                : mergeKeywordLists(current.blockedKeywords, incoming.blockedKeywords),
            whitelistChannels: replace
                ? safeArray(incoming.whitelistChannels)
                : mergeChannelLists(current.whitelistChannels, incoming.whitelistChannels),
            whitelistKeywords: replace
                ? normalizeKeywordList(incoming.whitelistKeywords)
                : mergeKeywordLists(current.whitelistKeywords, incoming.whitelistKeywords),
            videoIds: replace
                ? safeArray(incoming.videoIds).map(normalizeString).filter(Boolean)
                : mergeStringLists(current.videoIds, incoming.videoIds)
        };
    }

    function withoutStudyLocks(portable) {
        const profiles = safeObject(safeObject(safeObject(portable).profilesV4).profiles);
        Object.values(profiles).forEach((profile) => {
            const study = safeObject(profile).study;
            if (study && typeof study === 'object' && !Array.isArray(study) && Object.prototype.hasOwnProperty.call(study, 'lock')) {
                profile.study = { ...study, lock: null };
            }
        });
        return portable;
    }

    function cloneJson(value) {
        return JSON.parse(JSON.stringify(value));
    }

    // Main's content and category filters live in profile.settings here and in profile.main on the
    // apps; a Main-scope transfer carries them in its data either way.
    const MAIN_FILTER_KEYS = ['contentFilters', 'categoryFilters'];

    function withMainFilters(mainData, profile) {
        const settings = safeObject(safeObject(profile).settings);
        for (const key of MAIN_FILTER_KEYS) {
            const value = Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : mainData[key];
            if (value && typeof value === 'object' && !Array.isArray(value)) mainData[key] = cloneJson(value);
        }
        return mainData;
    }

    async function buildScopedPortablePayload(io, scope) {
        if (typeof io.loadProfilesV4 !== 'function') {
            throw new Error('Profile-scoped Nanah sync requires loadProfilesV4');
        }

        const profilesV4 = safeObject(await io.loadProfilesV4());
        const activeId = normalizeString(profilesV4.activeProfileId) || 'default';
        const activeProfile = safeObject(safeObject(profilesV4.profiles)[activeId]);
        const profileName = normalizeString(activeProfile.name) || activeId;

        if (!activeProfile || Object.keys(activeProfile).length === 0) {
            throw new Error('Active profile is not available');
        }

        if (scope === 'main') {
            return {
                version: PAYLOAD_VERSION,
                meta: {
                    exportType: 'nanah-scope',
                    scope: 'main',
                    profileId: activeId,
                    profileName
                },
                section: 'main',
                profileId: activeId,
                profileName,
                data: withMainFilters(cloneJson(safeObject(activeProfile.main)), activeProfile)
            };
        }

        if (scope === 'kids') {
            return {
                version: PAYLOAD_VERSION,
                meta: {
                    exportType: 'nanah-scope',
                    scope: 'kids',
                    profileId: activeId,
                    profileName
                },
                section: 'kids',
                profileId: activeId,
                profileName,
                data: cloneJson(safeObject(activeProfile.kids))
            };
        }

        throw new Error(`Unsupported scoped payload: ${scope}`);
    }

    /**
     * Profile JSON as content: keys with null or missing values are the same, so a store that drops
     * nulls or writes defaults as absent doesn't read as a different profile.
     */
    function semanticProfileJson(value) {
        if (Array.isArray(value)) return `[${value.map(semanticProfileJson).join(',')}]`;
        if (value && typeof value === 'object') {
            return `{${Object.keys(value).filter(key => value[key] !== null && value[key] !== undefined).sort()
                .map(key => `${JSON.stringify(key)}:${semanticProfileJson(value[key])}`).join(',')}}`;
        }
        return JSON.stringify(value === undefined ? null : value);
    }

    async function requirePersistedProfile(io, saved, profileId, expectedProfile) {
        // FilterTubeIO resolves storage failures instead of throwing. A transport
        // receipt must acknowledge persisted policy, never just a completed call.
        if (!saved || saved.ok !== true) throw new Error('Synced profile could not be saved');
        const persisted = safeObject(await io.loadProfilesV4());
        const actualProfile = safeObject(persisted.profiles)[profileId];
        if (!actualProfile) throw new Error('Synced profile could not be verified after saving');
        // A store that returns the tree it committed (Android's signed-receive lease verifies its own
        // read-back) is the receipt: compare against that, not against this side's pre-save shape, which
        // the store may normalise (field defaults, nulls). A committed write is never reported rejected.
        const committedProfile = safeObject(safeObject(safeObject(saved.profilesV4).profiles)[profileId]);
        const expected = Object.keys(committedProfile).length > 0 ? committedProfile : expectedProfile;
        if (semanticProfileJson(actualProfile) === semanticProfileJson(expected)) return;
        if (Object.keys(committedProfile).length > 0
            && semanticProfileJson(committedProfile) === semanticProfileJson(expectedProfile)) return;
        // Names the first differing path (never values), so a store/adapter shape drift is findable.
        if (global.console && typeof global.console.warn === 'function') {
            global.console.warn('requirePersistedProfile mismatch at ' + firstProfileDiffPath(actualProfile, expected, profileId));
        }
        throw new Error('Synced profile could not be verified after saving');
    }

    function firstProfileDiffPath(actual, expected, path) {
        const a = actual === undefined ? null : actual;
        const b = expected === undefined ? null : expected;
        if (semanticProfileJson(a) === semanticProfileJson(b)) return '';
        if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
            const keys = Array.isArray(a)
                ? Array.from({ length: Math.max(a.length, b.length) }, (_, index) => String(index))
                : Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).sort();
            for (const key of keys) {
                const inner = firstProfileDiffPath(a[key], b[key], `${path}.${key}`);
                if (inner) return inner;
            }
        }
        return `${path} (${a === null ? 'missing' : Array.isArray(a) ? 'array' : typeof a} vs ${b === null ? 'missing' : Array.isArray(b) ? 'array' : typeof b})`;
    }

    /** Main's filters from a Main-scope transfer go to settings, which own them here (not main). */
    function withMainFiltersInSettings(profile, data, replace) {
        const main = { ...safeObject(profile.main) };
        const settings = { ...safeObject(profile.settings) };
        for (const key of MAIN_FILTER_KEYS) {
            if (!Object.prototype.hasOwnProperty.call(safeObject(data), key)) continue;
            const value = cloneJson(safeObject(data[key]));
            settings[key] = replace ? value : { ...safeObject(settings[key]), ...value };
            delete main[key];
        }
        return { ...profile, settings, main };
    }

    /** Weakening a protected profile needs the master PIN or the parent's PIN, as in a backup restore. */
    async function requireScopedWriteAuthorization(io, profilesV4, profiles, auth) {
        if (typeof io.requireWeakeningAuthorization !== 'function') return;
        await io.requireWeakeningAuthorization(profilesV4, { ...profilesV4, profiles }, auth);
    }

    async function applyScopedPortablePayload(io, portable, { strategy = 'merge', targetProfileId = null, beforeProfileWrite = null, auth = null } = {}) {
        if (typeof io.loadProfilesV4 !== 'function' || typeof io.saveProfilesV4 !== 'function') {
            throw new Error('Profile-scoped Nanah sync requires load/saveProfilesV4');
        }

        const root = safeObject(portable);
        const scope = normalizeScope(root.section || safeObject(root.meta).scope);
        if (scope !== 'main' && scope !== 'kids') {
            throw new Error('Invalid profile-scoped Nanah payload');
        }

        const profilesV4 = safeObject(await io.loadProfilesV4());
        const resolvedTargetProfileId = normalizeString(targetProfileId);
        if (!resolvedTargetProfileId) {
            throw new Error('Target profile is required for sync updates.');
        }
        const profiles = {
            ...safeObject(profilesV4.profiles)
        };
        const activeProfile = safeObject(profiles[resolvedTargetProfileId]);
        if (!activeProfile || Object.keys(activeProfile).length === 0) {
            throw new Error('Target profile is not available');
        }

        const data = safeObject(root.data);
        const replace = strategy === 'replace';

        if (scope === 'main') {
            profiles[resolvedTargetProfileId] = withMainFiltersInSettings({
                ...activeProfile,
                main: applyMainSurfaceData(activeProfile.main, data, replace)
            }, data, replace);
        } else {
            profiles[resolvedTargetProfileId] = {
                ...activeProfile,
                kids: applyKidsSurfaceData(activeProfile.kids, data, replace)
            };
        }

        if (typeof beforeProfileWrite === 'function') await beforeProfileWrite(resolvedTargetProfileId);
        await requireScopedWriteAuthorization(io, profilesV4, profiles, auth);
        const saved = await io.saveProfilesV4({
            ...profilesV4,
            profiles
        });
        await requirePersistedProfile(io, saved, resolvedTargetProfileId, profiles[resolvedTargetProfileId]);

        return {
            ok: true,
            scope,
            profileId: resolvedTargetProfileId,
            strategy: replace ? 'replace' : 'merge'
        };
    }

    function managedPayloadSurface(payload, fallback = 'main') {
        const raw = normalizeString(payload.surface || payload.targetSurface || payload.section).toLowerCase();
        return raw === 'kids' ? 'kids' : (fallback === 'kids' ? 'kids' : 'main');
    }

    function managedPayloadListKind(payload, fallback = 'blocklist') {
        const raw = normalizeString(payload.list || payload.targetList || payload.listKind || payload.mode).toLowerCase();
        if (raw.includes('white') || raw === 'allow') return 'whitelist';
        if (raw.includes('block') || raw === 'deny') return 'blocklist';
        return fallback === 'whitelist' ? 'whitelist' : 'blocklist';
    }

    function managedPayloadReplace(payload) {
        const raw = normalizeString(payload.strategy || payload.applyMode || payload.mode).toLowerCase();
        return raw === 'replace' || payload.replace === true;
    }

    function managedOperationKind(operation) {
        const raw = normalizeString(operation?.op || operation?.action).toLowerCase();
        if (raw.includes('remove') || raw.includes('delete')) return 'remove';
        if (raw.includes('replace') || raw.includes('set')) return 'replace';
        return 'add';
    }

    function managedKeywordFromOperation(operation) {
        const item = safeObject(operation);
        const candidate = safeObject(item.keyword || item.entry);
        const word = normalizeString(candidate.word || item.word || item.value);
        if (!word) return null;
        return normalizeKeywordEntry({
            ...candidate,
            word,
            source: normalizeString(candidate.source || item.source) || 'managed'
        });
    }

    function managedChannelFromOperation(operation) {
        const item = safeObject(operation);
        const candidate = safeObject(item.channel || item.entry);
        const channel = {
            ...candidate,
            id: normalizeString(candidate.id || item.id || item.channelId),
            handle: normalizeString(candidate.handle || item.handle),
            customUrl: normalizeString(candidate.customUrl || item.customUrl),
            name: normalizeString(candidate.name || item.name || item.value),
            source: normalizeString(candidate.source || item.source) || 'managed'
        };
        return channelKey(channel) ? channel : null;
    }

    function managedVideoIdFromOperation(operation) {
        const item = safeObject(operation);
        return normalizeString(item.videoId || item.id || item.value);
    }

    function mergeWithFactory(base, incoming, entryFactory, keyFn) {
        const seen = new Map();
        safeArray(base).forEach((entry) => {
            const key = keyFn(entry);
            if (key) seen.set(key, entry);
        });
        safeArray(incoming).forEach((entry) => {
            const normalized = entryFactory(entry);
            const key = keyFn(normalized);
            if (key) seen.set(key, normalized);
        });
        return Array.from(seen.values());
    }

    function removeEntriesByKeys(list, incoming, keyFn) {
        const removeKeys = new Set(safeArray(incoming).map(keyFn).filter(Boolean));
        if (removeKeys.size === 0) return safeArray(list);
        return safeArray(list).filter(entry => !removeKeys.has(keyFn(entry)));
    }

    function applyManagedListPayload(list, payload, entryFactory, keyFn, listFields) {
        const root = safeObject(payload);
        const operations = safeArray(root.operations);
        let next = managedPayloadReplace(root) || operations.some(operation => managedOperationKind(operation) === 'replace')
            ? []
            : safeArray(list);
        const directEntries = listFields.flatMap(field => safeArray(root[field]));
        if (directEntries.length > 0) {
            next = mergeWithFactory(next, directEntries, entryFactory, keyFn);
        }
        for (const operation of operations) {
            const kind = managedOperationKind(operation);
            const entry = entryFactory(operation);
            if (!entry) continue;
            if (kind === 'remove') {
                next = removeEntriesByKeys(next, [entry], keyFn);
            } else {
                next = mergeWithFactory(next, [entry], value => value, keyFn);
            }
        }
        return next;
    }

    function applyManagedKeywordPolicy(profile, payload) {
        const surface = managedPayloadSurface(payload);
        const listKind = managedPayloadListKind(payload);
        if (surface === 'kids') {
            const kids = safeObject(profile.kids);
            const listKey = listKind === 'whitelist' ? 'whitelistKeywords' : 'blockedKeywords';
            return {
                ...profile,
                kids: {
                    ...kids,
                    [listKey]: applyManagedListPayload(kids[listKey], payload, managedKeywordFromOperation, keywordKey, [
                        listKey,
                        listKind === 'whitelist' ? 'keywords' : 'blockedKeywords'
                    ])
                }
            };
        }
        const main = normalizeMainProfileAliasFields(profile.main);
        const listKey = listKind === 'whitelist' ? 'whitelistKeywords' : 'keywords';
        return {
            ...profile,
            main: normalizeMainProfileAliasFields({
                ...main,
                [listKey]: applyManagedListPayload(main[listKey], payload, managedKeywordFromOperation, keywordKey, [
                    listKey,
                    listKind === 'whitelist' ? 'whitelistKeywords' : 'blockedKeywords',
                    'keywords'
                ])
            })
        };
    }

    function applyManagedChannelPolicy(profile, payload) {
        const surface = managedPayloadSurface(payload);
        const listKind = managedPayloadListKind(payload);
        if (surface === 'kids') {
            const kids = safeObject(profile.kids);
            const listKey = listKind === 'whitelist' ? 'whitelistChannels' : 'blockedChannels';
            return {
                ...profile,
                kids: {
                    ...kids,
                    [listKey]: applyManagedListPayload(kids[listKey], payload, managedChannelFromOperation, channelKey, [
                        listKey,
                        listKind === 'whitelist' ? 'channels' : 'blockedChannels'
                    ])
                }
            };
        }
        const main = normalizeMainProfileAliasFields(profile.main);
        const listKey = listKind === 'whitelist' ? 'whitelistChannels' : 'channels';
        return {
            ...profile,
            main: normalizeMainProfileAliasFields({
                ...main,
                [listKey]: applyManagedListPayload(main[listKey], payload, managedChannelFromOperation, channelKey, [
                    listKey,
                    listKind === 'whitelist' ? 'whitelistChannels' : 'blockedChannels',
                    'channels'
                ])
            })
        };
    }

    function applyManagedVideoPolicy(profile, payload) {
        const surface = managedPayloadSurface(payload);
        const target = surface === 'kids' ? safeObject(profile.kids) : safeObject(profile.main);
        const operations = safeArray(payload.operations);
        let next = managedPayloadReplace(payload) || operations.some(operation => managedOperationKind(operation) === 'replace')
            ? []
            : safeArray(target.videoIds);
        next = mergeStringLists(next, safeArray(payload.videoIds || payload.videos));
        for (const operation of operations) {
            const videoId = managedVideoIdFromOperation(operation);
            if (!videoId) continue;
            if (managedOperationKind(operation) === 'remove') {
                next = next.filter(existing => normalizeString(existing).toLowerCase() !== videoId.toLowerCase());
            } else {
                next = mergeStringLists(next, [videoId]);
            }
        }
        if (surface === 'kids') {
            return {
                ...profile,
                kids: {
                    ...target,
                    videoIds: next
                }
            };
        }
        return {
            ...profile,
            main: normalizeMainProfileAliasFields({
                ...target,
                videoIds: next
            })
        };
    }

    function applyManagedViewingSpacePolicy(profile, payload) {
        const current = safeObject(profile.settings);
        const hasMain = Object.prototype.hasOwnProperty.call(payload, 'allowMain')
            || Object.prototype.hasOwnProperty.call(payload, 'allowMainViewing');
        const hasKids = Object.prototype.hasOwnProperty.call(payload, 'allowKids')
            || Object.prototype.hasOwnProperty.call(payload, 'allowKidsViewing');
        const allowMainViewing = hasMain
            ? (Object.prototype.hasOwnProperty.call(payload, 'allowMainViewing') ? payload.allowMainViewing !== false : payload.allowMain !== false)
            : current.allowMainViewing !== false;
        const allowKidsViewing = hasKids
            ? (Object.prototype.hasOwnProperty.call(payload, 'allowKidsViewing') ? payload.allowKidsViewing !== false : payload.allowKids !== false)
            : current.allowKidsViewing !== false;
        if (!allowMainViewing && !allowKidsViewing) {
            throw new Error('Managed viewing-space policy cannot disable every viewing space');
        }
        return {
            ...profile,
            settings: {
                ...current,
                allowMainViewing,
                allowKidsViewing,
                ...(normalizeString(payload.defaultLaunchTarget)
                    ? { defaultLaunchTarget: normalizeString(payload.defaultLaunchTarget) }
                    : {})
            }
        };
    }

    function applyManagedTimeLimitPolicy(profile, payload, envelope) {
        const current = safeObject(profile.settings);
        const incoming = safeObject(payload.timeLimitPolicy || payload);
        const root = safeObject(envelope);
        const now = Date.now();
        const nextPolicy = Object.prototype.hasOwnProperty.call(payload, 'timeLimitPolicy')
            ? incoming
            : (() => {
                const currentPolicy = safeObject(current.timeLimitPolicy);
                const budgetMinutes = normalizeNonNegativeInteger(incoming.dailyBudgetMinutes);
                const budgetSeconds = normalizeNonNegativeInteger(incoming.dailyBudgetSeconds)
                    ?? (budgetMinutes == null ? null : budgetMinutes * 60);
                if (budgetSeconds == null) throw new Error('Managed time-limit policy requires a non-negative budget');
                return {
                    ...currentPolicy,
                    schema: 'filtertube_managed_time_limit',
                    version: 1,
                    enabled: incoming.enabled !== false,
                    timezone: normalizeString(incoming.timezone) || normalizeString(currentPolicy.timezone) || 'UTC',
                    dailyBudgetSeconds: budgetSeconds,
                    surfaceBudgets: safeObject(incoming.surfaceBudgets || currentPolicy.surfaceBudgets || {
                        main: budgetSeconds,
                        kids: budgetSeconds
                    }),
                    countingMode: normalizeString(incoming.countingMode) || normalizeString(currentPolicy.countingMode) || 'active_youtube_tab',
                    activeDeviceBudgetPolicy: normalizeString(incoming.activeDeviceBudgetPolicy)
                        || normalizeString(currentPolicy.activeDeviceBudgetPolicy)
                        || 'single_active_tab_no_double_count',
                    resetPolicy: normalizeString(incoming.resetPolicy) || normalizeString(currentPolicy.resetPolicy) || 'policy_timezone_midnight',
                    graceSeconds: normalizeNonNegativeInteger(incoming.graceSeconds)
                        ?? normalizeNonNegativeInteger(currentPolicy.graceSeconds)
                        ?? 0,
                    parentGrant: safeObject(incoming.parentGrant || currentPolicy.parentGrant || {
                        enabled: false,
                        extraSeconds: 0,
                        expiresAt: null,
                        reason: ''
                    }),
                    policyRevision: normalizeNonNegativeInteger(root.revision) || normalizeNonNegativeInteger(currentPolicy.policyRevision) || 1,
                    policyHash: normalizeString(root.policyHash) || normalizeString(incoming.policyHash) || normalizeString(currentPolicy.policyHash),
                    issuedAt: normalizeNonNegativeInteger(incoming.issuedAt) || now,
                    validFrom: normalizeNonNegativeInteger(incoming.validFrom) || now,
                    validUntil: incoming.validUntil == null ? null : normalizeNonNegativeInteger(incoming.validUntil)
                };
            })();
        if (!normalizeString(nextPolicy.policyHash)) throw new Error('Managed time-limit policy requires policyHash');
        if (!isValidManagedTimeLimitTimezone(nextPolicy.timezone)) throw new Error('Managed time-limit policy requires a valid timezone');
        return {
            ...profile,
            settings: {
                ...current,
                timeLimitPolicy: nextPolicy
            }
        };
    }

    function applyManagedPolicyPayloadToProfile(profile, envelope) {
        const root = safeObject(envelope);
        const scope = normalizeManagedPolicyScope(root.scope);
        const payload = safeObject(root.payload);
        const replace = managedPayloadReplace(payload);
        if (scope === 'main') {
            return {
                ...profile,
                main: applyMainSurfaceData(profile.main, safeObject(payload.data || payload), replace)
            };
        }
        if (scope === 'kids') {
            return {
                ...profile,
                kids: applyKidsSurfaceData(profile.kids, safeObject(payload.data || payload), replace)
            };
        }
        if (scope === 'keywords') return applyManagedKeywordPolicy(profile, payload);
        if (scope === 'channels') return applyManagedChannelPolicy(profile, payload);
        if (scope === 'videos') return applyManagedVideoPolicy(profile, payload);
        if (scope === 'viewing_space') return applyManagedViewingSpacePolicy(profile, payload);
        if (scope === 'time_limits') return applyManagedTimeLimitPolicy(profile, payload, envelope);
        if (MANAGED_STUDY_SCOPES.includes(scope)) return applyManagedStudyPolicy(profile, scope, payload, root);
        throw new Error('Unsupported managed policy scope');
    }

    function withAcceptedManagedPolicyState(profile, envelope) {
        const root = safeObject(envelope);
        const scope = normalizeManagedPolicyScope(root.scope);
        const linkId = normalizeString(root.linkId);
        const existingState = safeObject(profile.managedPolicyState);
        const remotePolicies = safeObject(existingState.remoteManagedPolicies);
        const linkPolicies = safeObject(remotePolicies[linkId]);
        return {
            ...profile,
            managedPolicyState: {
                ...existingState,
                remoteManagedPolicies: {
                    ...remotePolicies,
                    [linkId]: {
                        ...linkPolicies,
                        [scope]: {
                            revision: root.revision,
                            policyHash: normalizeString(root.policyHash),
                            ...(isManagedPayloadSha256(safeObject(root.integrity?.signedFields).payloadSha256)
                                ? { payloadSha256: root.integrity.signedFields.payloadSha256 } : {}),
                            sourceProfileId: normalizeString(root.sourceProfileId),
                            sourceDeviceId: normalizeString(root.sourceDeviceId),
                            sourcePublicKeyId: normalizeString(root.sourcePublicKeyId),
                            keyVersion: root.keyVersion,
                            acceptedAt: Date.now()
                        }
                    }
                }
            }
        };
    }

    function managedPolicyHistoryActionType(decision, transport) {
        const reason = normalizeString(decision?.reason);
        const accepted = decision?.accepted === true && !reason;
        const conflict = reason === 'equal_revision_hash_conflict';
        const channel = normalizeString(transport).toLowerCase();
        if (channel === 'mailbox') {
            if (accepted) return 'remote_policy.mailbox.accept';
            if (conflict) return 'remote_policy.mailbox.conflict';
            if (reason === 'mailbox_item_expired') return 'remote_policy.mailbox.expire';
            if (reason === 'link_revoked' || reason === 'key_revoked') return 'remote_policy.mailbox.revoke';
            return 'remote_policy.mailbox.reject';
        }
        if (channel === 'local_network') {
            if (accepted) return 'remote_policy.accept';
            return conflict ? 'remote_policy.conflict' : 'remote_policy.reject';
        }
        if (accepted) return 'remote_policy.accept';
        return conflict ? 'remote_policy.conflict' : 'remote_policy.reject';
    }

    function managedPolicyHistoryTargetProfileId(context = {}) {
        const trustedLink = safeObject(context.trustedLink);
        const policy = safeObject(trustedLink.policy);
        return normalizeString(trustedLink.targetProfileId || policy.targetProfileId || context.historyTargetProfileId);
    }

    function withManagedPolicyDecisionHistory(profile, envelope, decision, context = {}) {
        if (context.recordHistory !== true) return profile;
        const root = safeObject(envelope);
        const targetProfileId = managedPolicyHistoryTargetProfileId(context);
        const declaredProfileId = normalizeString(profile?.id);
        if (!targetProfileId || (declaredProfileId && declaredProfileId !== targetProfileId)) return profile;
        const reason = normalizeString(decision?.reason);
        const accepted = decision?.accepted === true && !reason;
        const conflict = reason === 'equal_revision_hash_conflict';
        const now = normalizeNonNegativeInteger(context.historyReceivedAt) || Date.now();
        const scope = normalizeManagedPolicyScope(root.scope) || 'sync_policy';
        const transport = normalizeString(context.transport) || 'nanah';
        const revision = normalizeNonNegativeInteger(root.revision);
        const row = {
            rowId: `remote-managed-${transport}-${scope}-${revision || 'none'}-${now}`,
            schema: MANAGED_ACTION_HISTORY_SCHEMA,
            version: 1,
            actorProfileId: normalizeString(root.sourceProfileId) || null,
            actorDeviceId: normalizeString(root.sourceDeviceId) || null,
            targetProfileId,
            trustedLinkId: normalizeString(root.linkId || safeObject(context.trustedLink).linkId || safeObject(context.trustedLink).id) || null,
            actionType: managedPolicyHistoryActionType(decision, transport),
            scope,
            revision: revision || null,
            policyHash: normalizeString(root.policyHash) || null,
            result: accepted ? 'accepted' : (conflict ? 'conflict' : 'rejected'),
            reason: accepted ? null : (reason || 'validation_failed'),
            receivedAt: now,
            issuedAt: normalizeNonNegativeInteger(root.issuedAt) || null,
            orderKey: `${String(revision || 0).padStart(6, '0')}:${now}`,
            summary: {
                redacted: true,
                label: accepted ? `Received remote ${scope} policy` : `Rejected remote ${scope} policy`,
                transport,
                mailboxItemId: normalizeString(context.mailboxItemId || decision?.mailboxItemId) || null,
                applied: decision?.applied === true
            },
            sensitive: true
        };
        const rows = safeArray(profile?.managedActionHistory)
            .filter(item => safeObject(item).schema === MANAGED_ACTION_HISTORY_SCHEMA);
        return {
            ...profile,
            managedActionHistory: [...rows, row].slice(-MANAGED_ACTION_HISTORY_LIMIT)
        };
    }

    async function recordManagedPolicyDecisionHistory(envelope, decision, context = {}) {
        if (context.recordHistory !== true) return false;
        const targetProfileId = managedPolicyHistoryTargetProfileId(context);
        if (!targetProfileId) return false;
        const io = await getIO();
        if (typeof io.loadProfilesV4 !== 'function' || typeof io.saveProfilesV4 !== 'function') return false;
        const profilesV4 = safeObject(await io.loadProfilesV4());
        const profiles = { ...safeObject(profilesV4.profiles) };
        const profile = safeObject(profiles[targetProfileId]);
        if (!profile || Object.keys(profile).length === 0 || profile.type !== 'child') return false;
        profiles[targetProfileId] = withManagedPolicyDecisionHistory(profile, envelope, decision, context);
        const saved = await io.saveProfilesV4({ ...profilesV4, schemaVersion: 4, profiles });
        try {
            await requirePersistedProfile(io, saved, targetProfileId, profiles[targetProfileId]);
        } catch (_) {
            return false;
        }
        return true;
    }

    /** Whether a Self-Control session runs on this device (context.selfControlActive, else the background). */
    async function selfControlSessionActive(context) {
        if (typeof context?.selfControlActive === 'function') {
            try { return (await context.selfControlActive()) === true; } catch (error) { return false; }
        }
        const api = global.chrome?.runtime?.sendMessage ? global.chrome : (global.browser?.runtime?.sendMessage ? global.browser : null);
        if (!api) return false;
        return new Promise(resolve => {
            const timer = setTimeout(() => resolve(false), 1500);
            const done = response => { clearTimeout(timer); resolve(response?.active === true); };
            try {
                const pending = api.runtime.sendMessage({ action: 'FilterTube_GetSelfControlSession' }, response => {
                    if (api.runtime.lastError) { done(null); return; }
                    done(response);
                });
                if (pending && typeof pending.then === 'function') pending.then(done, () => done(null));
            } catch (error) {
                done(null);
            }
        });
    }

    async function applyManagedPolicyEnvelope(envelope, context = {}) {
        const root = safeObject(envelope);
        const verifiedPublicKey = stableManagedNanahJson(getManagedNanahSourcePublicKeyJwk(context?.trustedLink));
        if (!context || Object.keys(safeObject(context)).length === 0) {
            return validationResult('missing_managed_validation_context');
        }
        const validation = validateManagedPolicyEnvelope(root, context);
        if (validation.accepted !== true) {
            await recordManagedPolicyDecisionHistory(root, validation, context);
            return validation;
        }
        if (validation.decision === 'idempotent_same_hash' && typeof context.loadFreshManagedValidationContext !== 'function') {
            const result = {
                ok: true,
                accepted: true,
                decision: 'idempotent_same_hash',
                scope: validation.scope,
                profileId: validation.targetProfileId,
                revision: validation.revision,
                policyHash: validation.policyHash,
                applied: false
            };
            await recordManagedPolicyDecisionHistory(root, result, context);
            return result;
        }

        // A Self-Control session on this device holds every profile as it is (Android
        // AppPreferences.commitProfiles refuses while one runs). A parent's update, a study lock
        // included, waits: it isn't written (the session would revert it) and isn't acknowledged, so
        // it is picked up again after the session ends.
        if (await selfControlSessionActive(context)) {
            return validationResult('self_control_active', {
                ackState: 'pending',
                deferred: true,
                scope: validation.scope,
                profileId: validation.targetProfileId,
                revision: validation.revision,
                policyHash: validation.policyHash
            });
        }

        const io = await getIO();
        if (typeof io.loadProfilesV4 !== 'function' || typeof io.saveProfilesV4 !== 'function') {
            throw new Error('Managed policy apply requires load/saveProfilesV4');
        }
        // Browser receivers resolve current persisted and in-memory trust after
        // signature verification. Standalone callers retain their supplied context.
        let applyContext = context;
        if (typeof context.loadFreshManagedValidationContext === 'function') {
            try {
                applyContext = await context.loadFreshManagedValidationContext(root);
            } catch (error) {
                return validationResult('fresh_trust_unavailable');
            }
            if (!applyContext || Object.keys(safeObject(applyContext)).length === 0) return validationResult('missing_trusted_link');
        }
        const profilesV4 = safeObject(await io.loadProfilesV4());
        const profiles = { ...safeObject(profilesV4.profiles) };
        if (typeof context.loadFreshManagedValidationContext === 'function') {
            try {
                if (typeof applyContext.getCurrentManagedValidationContext === 'function') {
                    applyContext = applyContext.getCurrentManagedValidationContext(root);
                }
            } catch (error) {
                return validationResult('fresh_trust_unavailable');
            }
            if (!applyContext || typeof applyContext.then === 'function') return validationResult('fresh_trust_unavailable');
            const freshTrustedLink = safeObject(applyContext.trustedLink);
            if (Object.keys(freshTrustedLink).length === 0) return validationResult('missing_trusted_link');
            if (verifiedPublicKey !== stableManagedNanahJson(getManagedNanahSourcePublicKeyJwk(freshTrustedLink))) {
                return validationResult('wrong_public_key');
            }
            applyContext = {
                ...context,
                ...applyContext,
                profilesV4,
                profiles,
                signatureVerified: context.signatureVerified,
                integrityVerified: context.integrityVerified,
                verifyIntegritySignature: context.verifyIntegritySignature,
                verifyManagedPolicySignature: context.verifyManagedPolicySignature
            };
            const freshValidation = validateManagedPolicyEnvelope(root, applyContext);
            if (freshValidation.accepted !== true) return freshValidation;
        }
        const targetProfile = safeObject(profiles[root.targetProfileId]);
        const freshOwnershipDecision = validateManagedReceiverLocalOwnership(root, applyContext.trustedLink, profiles);
        if (freshOwnershipDecision) {
            await recordManagedPolicyDecisionHistory(root, freshOwnershipDecision, context);
            return freshOwnershipDecision;
        }
        const latestAccepted = safeObject(safeObject(safeObject(targetProfile.managedPolicyState).remoteManagedPolicies)[root.linkId])[
            normalizeManagedPolicyScope(root.scope)
        ];
        if (Number.isInteger(latestAccepted?.revision)) {
            if (root.revision < latestAccepted.revision) {
                const result = validationResult('stale_revision');
                await recordManagedPolicyDecisionHistory(root, result, context);
                return result;
            }
            if (root.revision === latestAccepted.revision && root.policyHash !== latestAccepted.policyHash) {
                const result = validationResult('equal_revision_hash_conflict');
                await recordManagedPolicyDecisionHistory(root, result, context);
                return result;
            }
            if (root.revision === latestAccepted.revision
                && normalizeString(latestAccepted.payloadSha256) !== normalizeString(safeObject(root.integrity?.signedFields).payloadSha256)) {
                const result = validationResult('equal_revision_hash_conflict');
                await recordManagedPolicyDecisionHistory(root, result, context);
                return result;
            }
            if (root.revision === latestAccepted.revision && root.policyHash === latestAccepted.policyHash) {
                const result = {
                    ok: true,
                    accepted: true,
                    decision: 'idempotent_same_hash',
                    scope: normalizeManagedPolicyScope(root.scope),
                    profileId: root.targetProfileId,
                    revision: root.revision,
                    policyHash: root.policyHash,
                    applied: false
                };
                await recordManagedPolicyDecisionHistory(root, result, context);
                return result;
            }
        }

        const applyResult = {
            ok: true,
            accepted: true,
            decision: validation.decision,
            scope: validation.scope,
            profileId: validation.targetProfileId,
            revision: validation.revision,
            policyHash: validation.policyHash,
            applied: true
        };
        let policyAppliedProfile;
        try {
            policyAppliedProfile = applyManagedPolicyPayloadToProfile(targetProfile, root);
        } catch (error) {
            await recordManagedPolicyDecisionHistory(root, validationResult('managed_payload_apply_failed'), context);
            throw error;
        }
        const updatedProfile = withManagedPolicyDecisionHistory(withAcceptedManagedPolicyState(
            policyAppliedProfile,
            root
        ), root, applyResult, context);
        profiles[root.targetProfileId] = updatedProfile;
        const saved = await io.saveProfilesV4({
            ...profilesV4,
            schemaVersion: 4,
            profiles
        });
        await requirePersistedProfile(io, saved, root.targetProfileId, updatedProfile);
        return applyResult;
    }

    async function applyManagedMailboxItem(item, context = {}) {
        const mailboxDecision = validateManagedMailboxItem(item, context);
        if (mailboxDecision.accepted !== true) {
            await recordManagedPolicyDecisionHistory(getManagedMailboxEnvelope(item), mailboxDecision, context);
            return mailboxDecision;
        }
        if (mailboxDecision.decision === 'idempotent_same_hash') {
            const result = {
                ok: true,
                accepted: true,
                decision: 'idempotent_same_hash',
                scope: mailboxDecision.scope,
                profileId: mailboxDecision.targetProfileId,
                revision: mailboxDecision.revision,
                policyHash: mailboxDecision.policyHash,
                applied: false,
                ackState: 'delivered',
                mailboxItemId: mailboxDecision.mailboxItemId
            };
            await recordManagedPolicyDecisionHistory(getManagedMailboxEnvelope(item), result, context);
            return result;
        }
        const result = await applyManagedPolicyEnvelope(mailboxDecision.envelope, context);
        return {
            ...result,
            ackState: result.accepted === true ? 'delivered' : (result.ackState || mailboxDecision.ackState || 'rejected'),
            mailboxItemId: mailboxDecision.mailboxItemId
        };
    }

    function generateId() {
        if (global.crypto && typeof global.crypto.randomUUID === 'function') {
            return global.crypto.randomUUID();
        }
        return `nanah-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    }

    function summarizePortablePayload(payload, scope) {
        const root = safeObject(payload);
        const meta = safeObject(root.meta);
        const exportType = normalizeString(meta.exportType).toLowerCase();
        const profileName = normalizeString(meta.profileName) || normalizeString(meta.profileId);

        if (scope === 'kids') return 'FilterTube YouTube Kids settings';
        if (scope === 'main') return 'FilterTube main YouTube settings';
        if (scope === 'full' || exportType === 'full') return 'Full FilterTube backup';
        if (scope === 'active' && profileName) return `FilterTube profile: ${profileName}`;
        return 'FilterTube settings';
    }

    async function getIO() {
        const io = global.FilterTubeIO || null;
        if (!io || typeof io.exportV3 !== 'function' || typeof io.importV3 !== 'function') {
            throw new Error('FilterTubeIO export/import is not available');
        }
        return io;
    }

    async function buildPortablePayload({ scope = 'active', auth = null, managedSourceProfileSnapshot = null } = {}) {
        // Only the parent-authorized first managed send may provide a child rules
        // snapshot. Personal copies and full backups retain their active-profile export.
        let managedPortable = null;
        if (managedSourceProfileSnapshot) {
            const snapshot = cloneJson(managedSourceProfileSnapshot);
            const profileId = normalizeString(snapshot.profileId);
            const sourceProfile = safeObject(snapshot.profile);
            const requestedScope = normalizeString(scope).toLowerCase();
            if (!profileId || profileId === 'default' || sourceProfile.type !== 'child'
                || !normalizeString(sourceProfile.parentProfileId)
                || !['active', 'main', 'kids'].includes(requestedScope)) {
                throw new Error('A managed first update requires a selected protected profile and active, Main, or Kids scope.');
            }
            const profileName = normalizeString(sourceProfile.name) || profileId;
            if (requestedScope === 'main' || requestedScope === 'kids') {
                managedPortable = {
                    version: PAYLOAD_VERSION,
                    meta: { exportType: 'nanah-scope', scope: requestedScope, profileId, profileName },
                    section: requestedScope,
                    profileId,
                    profileName,
                    data: safeObject(sourceProfile[requestedScope])
                };
            } else {
                const main = safeObject(sourceProfile.main);
                const kids = safeObject(sourceProfile.kids);
                // Existing v3 profile format, containing this child's rules only.
                // Local PIN verifiers, history and saved trust are not rule settings.
                const profile = {
                    type: 'child', parentProfileId: sourceProfile.parentProfileId, name: profileName,
                    settings: safeObject(sourceProfile.settings), main, kids
                };
                managedPortable = {
                    meta: { version: 3, application: 'FilterTube', exportType: 'profile', profileId, profileName },
                    profilesV4: { schemaVersion: 4, activeProfileId: profileId, profiles: { [profileId]: profile } },
                    settings: {
                        main: { ...safeObject(profile.settings), mode: main.mode, applyKidsRulesOnMain: profile.settings.syncKidsToMain === true },
                        kids: { mode: kids.mode, strictMode: kids.strictMode !== false }
                    },
                    profiles: {
                        main: {
                            channels: safeArray(main.channels || main.blockedChannels), keywords: safeArray(main.keywords || main.blockedKeywords),
                            videoIds: safeArray(main.videoIds || main.blockedVideoIds),
                            whitelistedChannels: safeArray(main.whitelistChannels), whitelistedKeywords: safeArray(main.whitelistKeywords),
                            subscriptions: safeArray(main.subscriptions)
                        },
                        kids: {
                            blockedChannels: safeArray(kids.blockedChannels), blockedKeywords: safeArray(kids.blockedKeywords), videoIds: safeArray(kids.videoIds),
                            whitelistedChannels: safeArray(kids.whitelistChannels), whitelistedKeywords: safeArray(kids.whitelistKeywords), subscriptions: safeArray(kids.subscriptions)
                        }
                    },
                    maps: { channelMap: {} }
                };
            }
        }
        const io = await getIO();
        const normalizedScope = normalizeScope(scope);
        const payload = (normalizedScope === 'main' || normalizedScope === 'kids')
            ? (managedPortable || await buildScopedPortablePayload(io, normalizedScope))
            : (managedPortable || await io.exportV3({ scope: normalizedScope, auth, includeKidsPersonaLinks: true }));
        // Copy once and Merge never send a running study lock (the same rule as the PIN); Move account does.
        if (normalizedScope !== 'full') withoutStudyLocks(payload);
        // The backup-file integrity block does not travel: the pairing authenticates a transfer.
        if (payload && typeof payload === 'object') delete payload.integrity;
        return {
            app: APP_ID,
            scope: normalizedScope,
            payloadVersion: PAYLOAD_VERSION,
            summary: summarizePortablePayload(payload, normalizedScope),
            portable: payload
        };
    }

    async function buildSyncEnvelope({ scope = 'active', auth = null } = {}) {
        const built = await buildPortablePayload({ scope, auth });
        return {
            t: 'app_sync',
            id: generateId(),
            app: APP_ID,
            scope: built.scope,
            payloadVersion: built.payloadVersion,
            payload: JSON.stringify(built.portable)
        };
    }

    async function buildControlProposal({ scope = 'active', strategy = 'merge', auth = null, managedSourceProfileSnapshot = null } = {}) {
        const built = await buildPortablePayload({ scope, auth, managedSourceProfileSnapshot });
        return {
            t: 'control_proposal',
            id: generateId(),
            app: APP_ID,
            mode: 'proposal',
            action: 'filtertube.apply_sync_payload',
            scope: built.scope,
            payloadVersion: built.payloadVersion,
            summary: built.summary,
            payload: JSON.stringify({
                targetScope: built.scope,
                strategy: strategy === 'replace' ? 'replace' : (strategy === 'preview' ? 'preview' : 'merge'),
                portable: built.portable
            })
        };
    }

    function extractPortableFromEnvelope(envelope) {
        const root = safeObject(envelope);
        if (root.type === MANAGED_POLICY_ENVELOPE_TYPE) {
            throw new Error('Managed policy envelopes require validated managed apply flow');
        }
        if (root.t === 'app_sync') {
            return {
                scope: normalizeScope(root.scope),
                portable: JSON.parse(root.payload)
            };
        }
        if (root.t === 'control_proposal') {
            const proposal = safeObject(JSON.parse(root.payload));
            return {
                scope: normalizeScope(proposal.targetScope || root.scope),
                portable: proposal.portable
            };
        }
        throw new Error('Unsupported Nanah envelope for FilterTube');
    }

    async function applyIncomingEnvelope(envelope, { strategy = 'merge', auth = null, scope = null, targetProfileId = null } = {}) {
        const io = await getIO();
        const extracted = extractPortableFromEnvelope(envelope);
        const effectiveScope = normalizeScope(scope || extracted.scope);
        const effectiveStrategy = strategy === 'replace' ? 'replace' : (strategy === 'preview' ? 'preview' : 'merge');
        if (effectiveStrategy === 'preview') {
            return {
                ok: true,
                preview: true,
                scope: effectiveScope,
                portable: extracted.portable,
                summary: summarizePortablePayload(extracted.portable, effectiveScope)
            };
        }
        const binding = { ...safeObject(safeObject(auth).localManagedApplyBinding) };
        const requestedTargetId = normalizeString(targetProfileId);
        if (effectiveScope !== 'full' && !requestedTargetId) {
            throw new Error('Target profile is required for sync updates.');
        }
        async function beforeProfileWrite(actualTargetProfileId) {
            if (typeof io.loadProfilesV4 !== 'function') {
                if (Object.keys(binding).length) throw new Error('Protected-profile authorization cannot be checked.');
                return;
            }
            const latest = safeObject(await io.loadProfilesV4());
            const profiles = safeObject(latest.profiles);
            const actualTargetId = normalizeString(actualTargetProfileId) || requestedTargetId;
            if (effectiveScope !== 'full' && !actualTargetId) {
                throw new Error('Target profile is required for sync updates.');
            }
            const target = safeObject(profiles[actualTargetId]);
            const targetType = normalizeString(target.type).toLowerCase();
            const protectedTarget = targetType === 'child'
                || (targetType !== 'account' && !!normalizeString(target.parentProfileId));
            if (!protectedTarget && !Object.keys(binding).length) return;
            const actorId = normalizeString(latest.activeProfileId) || 'default';
            const ownerId = normalizeString(binding.localParentProfileId);
            const owner = safeObject(profiles[ownerId]);
            const ownerType = normalizeString(owner.type).toLowerCase();
            const actor = safeObject(profiles[actorId]);
            const actorType = normalizeString(actor.type).toLowerCase();
            const actorIsChild = actorType === 'child' || (actorType !== 'account' && !!normalizeString(actor.parentProfileId));
            if (!protectedTarget || actualTargetId !== normalizeString(binding.targetProfileId)
                || (requestedTargetId && actualTargetId !== requestedTargetId)
                || normalizeString(target.parentProfileId) !== ownerId
                || !Object.keys(owner).length || ownerType === 'child'
                || (ownerType !== 'account' && normalizeString(owner.parentProfileId))
                || actorId !== normalizeString(binding.actorProfileId)
                || (actorIsChild ? actorId !== actualTargetId : actorId !== 'default' && actorId !== ownerId)) {
                throw new Error('Parent approval is required or the protected profile changed. Review the update again.');
            }
        }
        await beforeProfileWrite(requestedTargetId);
        if (effectiveScope === 'main' || effectiveScope === 'kids') {
            return applyScopedPortablePayload(io, extracted.portable, {
                strategy: effectiveStrategy,
                targetProfileId,
                beforeProfileWrite,
                auth
            });
        }
        return io.importV3(extracted.portable, {
            strategy: effectiveStrategy,
            scope: effectiveScope,
            auth,
            targetProfileId,
            beforeProfileWrite,
            // Device sync keeps YouTube Kids profile links (as on Android); manual backups never do.
            adoptKidsPersonaLinks: true,
            // Move account carries the study lock; Copy once and Merge never do.
            carryStudyLock: effectiveScope === 'full',
            // A transfer is authenticated by the pairing, not by a backup-file integrity block.
            verifyIntegrity: false
        });
    }

    function getDeviceDescriptor(overrides = {}) {
        const root = safeObject(overrides);
        const label = normalizeString(root.deviceLabel)
            || normalizeString(global.navigator?.userAgentData?.platform)
            || normalizeString(global.navigator?.platform)
            || 'Browser device';
        const platform = normalizeString(root.platform)
            || normalizeString(global.navigator?.userAgentData?.platform)
            || normalizeString(global.navigator?.platform)
            || 'browser';
        const managedPublicKeyId = normalizeString(root.managedPublicKeyId || root.sourcePublicKeyId || root.publicKeyId);
        const managedPublicKeyJwk = safeObject(root.managedPublicKeyJwk || root.sourcePublicKeyJwk || root.publicKeyJwk);
        const managedKeyVersion = normalizeNonNegativeInteger(root.managedKeyVersion || root.keyVersion || root.sourceKeyVersion);
        const descriptor = {
            deviceId: normalizeString(root.deviceId) || generateId(),
            deviceLabel: label,
            app: APP_ID,
            appVersion: normalizeString(root.appVersion) || '',
            platform,
            capabilities: Array.isArray(root.capabilities) && root.capabilities.length > 0
                ? root.capabilities
                : DEFAULT_DEVICE_CAPABILITIES.slice()
        };
        if (managedPublicKeyId && Object.keys(managedPublicKeyJwk).length > 0 && managedKeyVersion > 0) {
            descriptor.managedPublicKeyId = managedPublicKeyId;
            descriptor.managedPublicKeyJwk = managedPublicKeyJwk;
            descriptor.managedKeyVersion = managedKeyVersion;
            descriptor.sourcePublicKeyId = managedPublicKeyId;
            descriptor.sourcePublicKeyJwk = managedPublicKeyJwk;
            descriptor.keyVersion = managedKeyVersion;
        }
        return descriptor;
    }

    const APP_CONTROLS_GRANT_TYPE = APP_CONTROLS_GRANT_CAPABILITY;
    const APP_CONTROLS_GRANT_MINUTES = [5, 15, 30, 60];
    const APP_CONTROLS_GRANT_TARGET = /^[a-z0-9._-]{2,128}$/;

    function normalizeAppControlsGrantTarget(target) {
        const value = normalizeString(target).toLowerCase();
        return APP_CONTROLS_GRANT_TARGET.test(value) ? value : '';
    }

    function buildAppControlsGrantPayload({
        childProfileId,
        parentId,
        target,
        minutes,
        issuedAt,
        expiresAt,
        nonce,
        requestId = null
    } = {}) {
        const child = normalizeString(childProfileId);
        const parent = normalizeString(parentId);
        const normTarget = normalizeAppControlsGrantTarget(target);
        const mins = normalizeNonNegativeInteger(minutes);
        const issued = normalizeNonNegativeInteger(issuedAt);
        const expires = normalizeNonNegativeInteger(expiresAt);
        const cleanNonce = normalizeString(nonce);
        if (!child || !parent || !normTarget || !APP_CONTROLS_GRANT_MINUTES.includes(mins)
            || !issued || !expires || expires <= issued || !cleanNonce) {
            throw new Error('Invalid App controls grant payload');
        }
        const body = {
            type: APP_CONTROLS_GRANT_TYPE,
            childProfileId: child,
            parentId: parent,
            target: normTarget,
            minutes: mins,
            issuedAt: issued,
            expiresAt: expires,
            nonce: cleanNonce
        };
        const cleanRequestId = normalizeString(requestId);
        if (cleanRequestId) body.requestId = cleanRequestId;
        return stableManagedNanahJson(body);
    }

    function parseAppControlsGrantPayload(payload) {
        let obj;
        try {
            obj = typeof payload === 'string' ? safeObject(JSON.parse(payload)) : safeObject(payload);
        } catch (_) {
            return null;
        }
        if (normalizeString(obj.type) !== APP_CONTROLS_GRANT_TYPE) return null;
        const childProfileId = normalizeString(obj.childProfileId);
        const parentId = normalizeString(obj.parentId);
        const target = normalizeAppControlsGrantTarget(obj.target);
        const minutes = normalizeNonNegativeInteger(obj.minutes);
        const issuedAt = normalizeNonNegativeInteger(obj.issuedAt);
        const expiresAt = normalizeNonNegativeInteger(obj.expiresAt);
        const nonce = normalizeString(obj.nonce);
        if (!childProfileId || !parentId || !target || !APP_CONTROLS_GRANT_MINUTES.includes(minutes)
            || !issuedAt || !expiresAt || expiresAt <= issuedAt || !nonce) {
            return null;
        }
        const requestId = normalizeString(obj.requestId) || null;
        return {
            type: APP_CONTROLS_GRANT_TYPE,
            childProfileId,
            parentId,
            target,
            minutes,
            issuedAt,
            expiresAt,
            nonce,
            requestId
        };
    }

    async function signAppControlsGrant(fields, privateKeyJwk) {
        const keyJwk = safeObject(privateKeyJwk);
        const subtle = global.crypto?.subtle;
        if (!subtle || typeof subtle.importKey !== 'function' || typeof subtle.sign !== 'function') {
            throw new Error('App controls grant signing requires WebCrypto signing support');
        }
        if (!Object.keys(keyJwk).length) throw new Error('App controls grant signing requires a private key');
        if (typeof global.TextEncoder !== 'function') throw new Error('App controls grant signing requires TextEncoder');
        const payload = typeof fields === 'string' ? fields : buildAppControlsGrantPayload(fields);
        if (!parseAppControlsGrantPayload(payload)) throw new Error('Invalid App controls grant payload');
        const key = await subtle.importKey('jwk', keyJwk, { name: 'Ed25519' }, false, ['sign']);
        const signature = await subtle.sign({ name: 'Ed25519' }, key, new global.TextEncoder().encode(payload));
        return {
            payload,
            signature: encodeManagedNanahBase64Url(signature)
        };
    }

    async function verifyAppControlsGrant(message, options = {}) {
        const root = safeObject(message);
        const opts = safeObject(options);
        if (opts.strictModeActive === true) return { accepted: false, reason: 'strict_mode' };
        const rawPayload = typeof root.payload === 'string' ? root.payload : '';
        const body = parseAppControlsGrantPayload(rawPayload);
        if (!body) return { accepted: false, reason: 'malformed' };
        const trustedLink = safeObject(opts.trustedLink);
        const expectedParentId = normalizeString(opts.parentId || trustedLink.sourceProfileId || safeObject(trustedLink.policy).sourceProfileId);
        const expectedChildId = normalizeString(opts.childProfileId || trustedLink.targetProfileId || safeObject(trustedLink.policy).targetProfileId);
        if (!expectedParentId || body.parentId !== expectedParentId) return { accepted: false, reason: 'wrong_parent' };
        if (expectedChildId && body.childProfileId !== expectedChildId) return { accepted: false, reason: 'wrong_child' };
        const expectedTarget = normalizeAppControlsGrantTarget(opts.expectedTarget);
        if (opts.expectedTarget && body.target !== expectedTarget) return { accepted: false, reason: 'wrong_target' };
        const nowMs = normalizeNonNegativeInteger(opts.nowMs) || Date.now();
        if (body.expiresAt <= nowMs) return { accepted: false, reason: 'expired' };
        if (body.issuedAt > nowMs + 10 * 60 * 1000) return { accepted: false, reason: 'future' };
        const seen = opts.seenNonces instanceof Set
            ? opts.seenNonces
            : new Set(safeArray(opts.seenNonces).map(normalizeString));
        if (seen.has(body.nonce)) return { accepted: false, reason: 'replayed' };
        const publicKeyJwk = safeObject(opts.publicKeyJwk || getManagedNanahSourcePublicKeyJwk(trustedLink));
        if (!Object.keys(publicKeyJwk).length) return { accepted: false, reason: 'missing_public_key_material' };
        const subtle = global.crypto?.subtle;
        if (!subtle || typeof subtle.importKey !== 'function' || typeof subtle.verify !== 'function') {
            return { accepted: false, reason: 'webcrypto_unavailable' };
        }
        const signature = decodeManagedNanahBase64Url(root.signature);
        if (!signature) return { accepted: false, reason: 'bad_signature' };
        if (typeof global.TextEncoder !== 'function') return { accepted: false, reason: 'text_encoder_unavailable' };
        try {
            const key = await subtle.importKey('jwk', publicKeyJwk, { name: 'Ed25519' }, false, ['verify']);
            const verified = await subtle.verify(
                { name: 'Ed25519' },
                key,
                signature,
                new global.TextEncoder().encode(rawPayload)
            );
            if (!verified) return { accepted: false, reason: 'bad_signature' };
            return { accepted: true, grant: body, verifier: 'webcrypto' };
        } catch (_) {
            return { accepted: false, reason: 'bad_signature' };
        }
    }

    const STUDY_REPORT_TYPE = 'filtertube.study.report.v1';
    const STUDY_DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
    const APP_CONTROLS_USAGE_MAX_DAYS = 7;
    const APP_CONTROLS_USAGE_MAX_TARGETS = 12;

    function normalizeAppControlsUsageDays(days) {
        const byDate = new Map();
        for (const item of safeArray(days)) {
            const obj = safeObject(item);
            const date = normalizeString(obj.date);
            if (!STUDY_DAY_KEY.test(date)) continue;
            const rawPlatforms = safeObject(obj.platforms);
            const entries = [];
            for (const [rawKey, rawStats] of Object.entries(rawPlatforms)) {
                const key = normalizeAppControlsGrantTarget(rawKey);
                if (!key) continue;
                const s = safeObject(rawStats);
                entries.push([key, {
                    videos: normalizeNonNegativeInteger(s.videos) || 0,
                    minutes: normalizeNonNegativeInteger(s.minutes) || 0,
                    opens: normalizeNonNegativeInteger(s.opens) || 0,
                    blocks: normalizeNonNegativeInteger(s.blocks) || 0
                }]);
            }
            entries.sort((a, b) =>
                (b[1].minutes - a[1].minutes)
                || (b[1].videos - a[1].videos)
                || (b[1].blocks - a[1].blocks)
                || (b[1].opens - a[1].opens)
                || a[0].localeCompare(b[0])
            );
            const truncated = entries.length > APP_CONTROLS_USAGE_MAX_TARGETS;
            const cappedEntries = entries.slice(0, APP_CONTROLS_USAGE_MAX_TARGETS);
            const platforms = {};
            let computedTotal = 0;
            for (const [key, stats] of cappedEntries) {
                platforms[key] = stats;
                computedTotal += stats.minutes;
            }
            const parsedTotal = normalizeNonNegativeInteger(obj.totalMinutes);
            const totalMinutes = truncated ? computedTotal : (parsedTotal !== null ? parsedTotal : computedTotal);
            byDate.set(date, { date, platforms, totalMinutes });
        }
        return Array.from(byDate.values())
            .sort((a, b) => a.date.localeCompare(b.date))
            .slice(-APP_CONTROLS_USAGE_MAX_DAYS);
    }

    function reportJson(report) {
        const root = safeObject(report);
        const out = {
            ...root,
            type: STUDY_REPORT_TYPE,
            childProfileId: normalizeString(root.childProfileId),
            generatedAt: normalizeNonNegativeInteger(root.generatedAt) || 0,
            weekStart: normalizeString(root.weekStart),
            dayMinutes: safeObject(root.dayMinutes),
            channels: safeArray(root.channels),
            requests: safeArray(root.requests)
        };
        const usage = normalizeAppControlsUsageDays(root.appControlsUsage);
        if (usage.length > 0) {
            out.appControlsUsage = usage;
        } else {
            delete out.appControlsUsage;
        }
        return out;
    }

    function reportFrom(raw) {
        let obj;
        try {
            obj = typeof raw === 'string' ? safeObject(JSON.parse(raw)) : safeObject(raw);
        } catch (_) {
            return null;
        }
        if (normalizeString(obj.type) !== STUDY_REPORT_TYPE) return null;
        const childProfileId = normalizeString(obj.childProfileId);
        const weekStart = normalizeString(obj.weekStart);
        if (!childProfileId || !STUDY_DAY_KEY.test(weekStart)) return null;
        return {
            ...obj,
            type: STUDY_REPORT_TYPE,
            childProfileId,
            generatedAt: normalizeNonNegativeInteger(obj.generatedAt) || 0,
            weekStart,
            dayMinutes: safeObject(obj.dayMinutes),
            channels: safeArray(obj.channels),
            requests: safeArray(obj.requests),
            appControlsUsage: normalizeAppControlsUsageDays(obj.appControlsUsage)
        };
    }

    global.FilterTubeNanahAdapter = {
        appId: APP_ID,
        payloadVersion: PAYLOAD_VERSION,
        supportedScopes: ['main', 'kids', 'active', 'full'],
        hostSessionWhenReady,
        getDeviceDescriptor,
        summarizePortablePayload,
        buildPortablePayload,
        buildSyncEnvelope,
        buildControlProposal,
        validateManagedPolicyEnvelope,
        validateManagedMailboxItem,
        buildManagedMailboxStorageItem,
        sealManagedMailboxEnvelope,
        openManagedMailboxStorageItem,
        validateManagedLocalNetworkCandidate,
        buildManagedPolicyPayloadHash,
        digestManagedPolicyPayload,
        verifyManagedNanahPolicyIntegritySignature,
        createManagedNanahSigningKeyPair,
        signManagedPolicyEnvelope,
        recordManagedPolicyDecisionHistory,
        applyManagedPolicyEnvelope,
        applyManagedMailboxItem,
        applyIncomingEnvelope,
        extractPortableFromEnvelope,
        supportsManagedPolicyScope,
        peerSupportsCapability,
        managedStudyScopes: MANAGED_STUDY_SCOPES.slice(),
        studyCapability: STUDY_CAPABILITY,
        appControlsCapability: APP_CONTROLS_CAPABILITY,
        appControlsGrantCapability: APP_CONTROLS_GRANT_CAPABILITY,
        appControlsGrantType: APP_CONTROLS_GRANT_TYPE,
        appControlsGrantMinutes: APP_CONTROLS_GRANT_MINUTES.slice(),
        normalizeAppControlsGrantTarget,
        buildAppControlsGrantPayload,
        parseAppControlsGrantPayload,
        signAppControlsGrant,
        verifyAppControlsGrant,
        normalizeAppControlsUsageDays,
        reportJson,
        reportFrom
    };
})(typeof window !== 'undefined' ? window : this);
