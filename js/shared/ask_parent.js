// js/shared/ask_parent.js
//
// Ask a parent: the pure parts, ported from the Android app (AskParent.kt;
// docs/app/family/ASK_A_PARENT.md in the app repository). Clock-driven and storage-free, so the
// background, the pages and the tests share one copy:
//
// - ask(): a child asks to watch a video or a channel, with an optional reason chip and a one-line
//   note. Limits: 3 open asks, a 60-second gap, 5 an hour, 60 minutes after "Not now" for the same
//   thing, and asks expire after 6 hours. An ask never decides itself.
// - answerPayload() / askingPayload() / parseAnswer() / checkAnswer(): a parent's answer from another
//   device, the same `filtertube.ask.v1` body the app signs with the parent's Family (managed)
//   Ed25519 key and sends in the `signed` list of a `study_family` Nanah message.
// - canDecide() / canDecideRemote(): who may answer on this device.
// - addPass() / allowsVideo(): "Allow once": the asked video plays for 6 hours, exactly like a
//   parent's allowed-video rule.
// - routes(): same device first, then the next connection to the parent's device.
//
// Exposed as `FilterTubeAskParent` on window/self, and as a CommonJS module for tests.
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.FilterTubeAskParent = api;
}(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : globalThis), function () {
    'use strict';

    const KIND_VIDEO = 'video';
    const KIND_CHANNEL = 'channel';
    const BLOCKED_CHANNEL = 'channel';
    const BLOCKED_ALLOW_LIST = 'allow_list';
    const BLOCKED_OTHER = 'other';
    const STATUS_OPEN = 'open';
    const STATUS_ALLOWED = 'allowed';
    const STATUS_DECLINED = 'declined';
    const STATUS_EXPIRED = 'expired';
    const STATUS_CANCELLED = 'cancelled';
    const DECISION_ONCE = 'once';
    const DECISION_CHANNEL = 'channel';
    const DECISION_NO = 'no';
    const REASONS = Object.freeze(['school', 'once', 'other']);
    const STATUSES = new Set([STATUS_OPEN, STATUS_ALLOWED, STATUS_DECLINED, STATUS_EXPIRED, STATUS_CANCELLED]);
    const DECISIONS = new Set([DECISION_ONCE, DECISION_CHANNEL, DECISION_NO]);

    const MAX_OPEN = 3;
    const MIN_GAP_MS = 60 * 1000;
    const MAX_PER_HOUR = 5;
    const HOUR_MS = 60 * 60 * 1000;
    const AFTER_NO_MS = 60 * 60 * 1000;
    const TTL_MS = 6 * HOUR_MS;
    const PASS_MS = 6 * HOUR_MS;
    const KEEP_MS = 24 * HOUR_MS;
    const MAX_KEPT = 30;
    const NOTE_MAX = 80;
    const REPLY_MAX = 120;
    const TITLE_MAX = 120;
    const NAME_MAX = 40;
    /** StudyFamilyClock.SKEW_MILLIS */
    const SKEW_MS = 5 * 60 * 1000;
    /** AskParentCheck.MAX_AGE_MILLIS */
    const ANSWER_MAX_AGE_MS = 2 * HOUR_MS;
    const ANSWER_TYPE = 'filtertube.ask.v1';
    const ANSWER_KIND = 'answer';
    const ASKING_KIND = 'asking';

    const ID = /^[A-Za-z0-9_.:-]{6,96}$/;
    const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/;
    const CHANNEL_ID = /^[A-Za-z0-9_@.-]{2,64}$/;

    const text = value => (typeof value === 'string' ? value : '');
    const finite = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
    const validId = value => ID.test(text(value));
    const validVideoId = value => VIDEO_ID.test(text(value));
    const validChannelId = value => CHANNEL_ID.test(text(value));

    /** StudyIds.random: prefix, a dash and 20 hex characters. */
    function randomId(prefix) {
        const bytes = new Uint8Array(10);
        const cryptoApi = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto : null;
        if (cryptoApi) cryptoApi.getRandomValues(bytes);
        else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
        return `${prefix}-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
    }

    /** AskParentRules.cleanLine: trimmed, one line, at most [max] whole code points. */
    function cleanLine(value, max) {
        const line = Array.from(text(value).replace(/\s+/g, ' ').trim()).filter(ch => ch.codePointAt(0) >= 32);
        return line.length <= max ? line.join('') : line.slice(0, max).join('').trim();
    }

    function isOpenAt(ask, now) {
        return ask.status === STATUS_OPEN && now < ask.expiresAt;
    }

    function targetKey(ask) {
        return ask.kind === KIND_VIDEO ? `v:${ask.videoId}` : `c:${ask.channelId}`;
    }

    /** "Always allow this channel" is offered only when a channel rule kept it out. */
    function channelAnswerable(ask) {
        return !!ask.channelId && (ask.kind === KIND_CHANNEL || ask.blockedBy === BLOCKED_CHANNEL);
    }

    /** ParentAsk.from: a stored or received ask, or null. */
    function fromJson(json) {
        if (!json || typeof json !== 'object') return null;
        const id = text(json.id).trim();
        const child = text(json.childProfileId).trim();
        const kind = json.kind === KIND_VIDEO || json.kind === KIND_CHANNEL ? json.kind : '';
        if (!validId(id) || !child || child.length > 128 || !kind) return null;
        const videoId = validVideoId(text(json.videoId).trim()) ? text(json.videoId).trim() : null;
        const channelId = validChannelId(text(json.channelId).trim()) ? text(json.channelId).trim() : null;
        if (kind === KIND_VIDEO && !videoId) return null;
        if (kind === KIND_CHANNEL && !channelId) return null;
        const createdAt = finite(json.createdAt);
        const expiresAt = finite(json.expiresAt);
        if (!createdAt || createdAt <= 0 || !expiresAt || expiresAt <= createdAt || expiresAt - createdAt > TTL_MS) return null;
        if (!STATUSES.has(json.status)) return null;
        const title = cleanLine(json.title, TITLE_MAX);
        if (!title) return null;
        return {
            id, childProfileId: child, kind, videoId, channelId, title,
            channelName: cleanLine(json.channelName, TITLE_MAX),
            blockedBy: json.blockedBy === BLOCKED_CHANNEL || json.blockedBy === BLOCKED_ALLOW_LIST ? json.blockedBy : BLOCKED_OTHER,
            reason: REASONS.includes(json.reason) ? json.reason : '',
            note: cleanLine(json.note, NOTE_MAX),
            createdAt, expiresAt, status: json.status,
            decidedAt: finite(json.decidedAt),
            decision: DECISIONS.has(json.decision) ? json.decision : null,
            reply: cleanLine(json.reply, REPLY_MAX),
            parentName: cleanLine(json.parentName, NAME_MAX)
        };
    }

    /** ParentAsk.toJson: the stored shape. */
    function toJson(ask) {
        const out = { id: ask.id, childProfileId: ask.childProfileId, kind: ask.kind };
        if (ask.videoId) out.videoId = ask.videoId;
        if (ask.channelId) out.channelId = ask.channelId;
        Object.assign(out, {
            title: ask.title, channelName: ask.channelName || '', blockedBy: ask.blockedBy || BLOCKED_OTHER,
            reason: ask.reason || '', note: ask.note || '', createdAt: ask.createdAt, expiresAt: ask.expiresAt, status: ask.status
        });
        if (ask.decidedAt != null) out.decidedAt = ask.decidedAt;
        if (ask.decision != null) out.decision = ask.decision;
        if (ask.reply) out.reply = ask.reply;
        if (ask.parentName) out.parentName = ask.parentName;
        return out;
    }

    /** ParentAsk.wireJson: what crosses to the parent. No decision fields, so a child can't pre-answer. */
    function wireJson(ask) {
        const out = toJson(ask);
        delete out.decidedAt; delete out.decision; delete out.reply; delete out.parentName;
        out.status = STATUS_OPEN;
        return out;
    }

    function listFrom(raw) {
        return (Array.isArray(raw) ? raw : []).map(fromJson).filter(Boolean);
    }

    /** Expires open asks past their time and drops old ones. Never allows: open only becomes expired. */
    function normalize(list, now) {
        const seen = new Set();
        return listFrom(list)
            .map(ask => (ask.status === STATUS_OPEN && now >= ask.expiresAt ? { ...ask, status: STATUS_EXPIRED } : ask))
            .filter(ask => now - ask.createdAt < KEEP_MS && ask.createdAt <= now + SKEW_MS)
            .filter(ask => (seen.has(ask.id) ? false : (seen.add(ask.id), true)))
            .slice(-MAX_KEPT);
    }

    function open(list, now, childProfileId = null) {
        return normalize(list, now).filter(ask => isOpenAt(ask, now) && (childProfileId == null || ask.childProfileId === childProfileId));
    }

    /** What the child is asking about. AskTarget.video / AskTarget.channel. */
    function videoTarget(videoId, title, channelId, channelName, blockedBy) {
        return { kind: KIND_VIDEO, title, videoId, channelId: channelId || null, channelName: channelName || '', blockedBy: blockedBy || BLOCKED_OTHER };
    }

    function channelTarget(channelId, name) {
        return { kind: KIND_CHANNEL, title: name, videoId: null, channelId, channelName: name, blockedBy: BLOCKED_CHANNEL };
    }

    /**
     * AskParentRules.create. Returns {type:'created', ask, list} | {type:'already_open', ask} |
     * {type:'too_many'} | {type:'wait', at} | {type:'recently_declined', at} | {type:'asking_off'} |
     * {type:'invalid'}.
     */
    function create(list, childProfileId, target, reason, note, now, id, askingOff = false) {
        if (askingOff) return { type: 'asking_off' };
        const t = target && typeof target === 'object' ? target : {};
        const videoOk = t.kind === KIND_VIDEO && validVideoId(t.videoId);
        const channelOk = t.kind === KIND_CHANNEL && validChannelId(t.channelId);
        const title = cleanLine(t.title, TITLE_MAX);
        if ((!videoOk && !channelOk) || !title || !text(childProfileId).trim()) return { type: 'invalid' };
        const ask = {
            id, childProfileId, kind: t.kind, videoId: videoOk ? t.videoId : null,
            channelId: validChannelId(t.channelId) ? t.channelId : null, title,
            channelName: cleanLine(t.channelName, TITLE_MAX),
            blockedBy: t.blockedBy === BLOCKED_CHANNEL || t.blockedBy === BLOCKED_ALLOW_LIST ? t.blockedBy : BLOCKED_OTHER,
            reason: REASONS.includes(reason) ? reason : '', note: cleanLine(note, NOTE_MAX),
            createdAt: now, expiresAt: now + TTL_MS, status: STATUS_OPEN, decidedAt: null, decision: null, reply: '', parentName: ''
        };
        const current = normalize(list, now);
        const mine = current.filter(item => item.childProfileId === childProfileId);
        const already = mine.find(item => isOpenAt(item, now) && targetKey(item) === targetKey(ask));
        if (already) return { type: 'already_open', ask: already };
        const declined = mine.filter(item => targetKey(item) === targetKey(ask) && item.status === STATUS_DECLINED && item.decidedAt != null).pop();
        if (declined && now < declined.decidedAt + AFTER_NO_MS) return { type: 'recently_declined', at: declined.decidedAt + AFTER_NO_MS };
        if (mine.filter(item => isOpenAt(item, now)).length >= MAX_OPEN) return { type: 'too_many' };
        if (mine.length) {
            const last = Math.max(...mine.map(item => item.createdAt));
            if (now - last < MIN_GAP_MS) return { type: 'wait', at: last + MIN_GAP_MS };
        }
        const thisHour = mine.filter(item => now - item.createdAt < HOUR_MS).sort((a, b) => a.createdAt - b.createdAt);
        if (thisHour.length >= MAX_PER_HOUR) return { type: 'wait', at: thisHour[0].createdAt + HOUR_MS };
        return { type: 'created', ask, list: [...current, ask].slice(-MAX_KEPT) };
    }

    /** AskParentRules.decide. {type:'decided', ask, list} | {type:'not_open'} | {type:'invalid'}. */
    function decide(list, askId, decision, reply, parentName, now) {
        if (!DECISIONS.has(decision)) return { type: 'invalid' };
        const current = normalize(list, now);
        const ask = current.find(item => item.id === askId);
        if (!ask || !isOpenAt(ask, now)) return { type: 'not_open' };
        if (decision === DECISION_CHANNEL && !ask.channelId) return { type: 'invalid' };
        if (decision === DECISION_ONCE && ask.kind !== KIND_VIDEO) return { type: 'invalid' };
        const decided = {
            ...ask, status: decision === DECISION_NO ? STATUS_DECLINED : STATUS_ALLOWED, decidedAt: now, decision,
            reply: cleanLine(reply, REPLY_MAX), parentName: cleanLine(parentName, NAME_MAX)
        };
        return { type: 'decided', ask: decided, list: current.map(item => (item.id === askId ? decided : item)) };
    }

    function cancel(list, askId, now) {
        return normalize(list, now).map(ask => (ask.id === askId && isOpenAt(ask, now)
            ? { ...ask, status: STATUS_CANCELLED, decidedAt: now } : ask));
    }

    /** The parent's copy of a child's asks: what arrived, minus what's known. Never decided by the child. */
    function receive(local, incoming, childProfileId, now) {
        const known = new Set(normalize(local, now).map(ask => ask.id));
        const fresh = listFrom(incoming)
            .filter(ask => ask.childProfileId === childProfileId && ask.status === STATUS_OPEN && !known.has(ask.id))
            .map(ask => ({ ...ask, decidedAt: null, decision: null, reply: '', parentName: '' }));
        return normalize([...normalize(local, now), ...fresh], now);
    }

    // ---- Who may answer on this device ----------------------------------------------------------

    /**
     * AskParentAuthority.canDecide: never a child profile; only the master (default) profile or the
     * child's own parent; with a PIN, only while the unlock is current.
     */
    function canDecide(active, child, pinRequired, unlocked) {
        if (!active || !child) return false;
        if (active.type === 'child') return false;
        if (active.id === child.id) return false;
        const manages = active.id === 'default' || child.parentProfileId === active.id;
        return manages && (!pinRequired || unlocked);
    }

    function canDecideRemote(active, pinRequired, unlocked) {
        return !!active && active.type !== 'child' && (!pinRequired || unlocked);
    }

    // ---- Signed answers --------------------------------------------------------------------------

    /** NanahAutoSyncStore.canonical: keys sorted, no spaces. */
    function canonical(value) {
        if (value === null || value === undefined) return 'null';
        if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
        if (typeof value === 'object') {
            return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
        }
        return JSON.stringify(value);
    }

    function answerPayload(childProfileId, parentProfileId, askId, decision, reply, parentName, issuedAt, nonce) {
        return canonical({
            type: ANSWER_TYPE, kind: ANSWER_KIND, childProfileId, parentProfileId, askId, decision,
            reply: cleanLine(reply, REPLY_MAX), parentName: cleanLine(parentName, NAME_MAX), issuedAt, nonce
        });
    }

    function askingPayload(childProfileId, parentProfileId, on, issuedAt, nonce) {
        return canonical({ type: ANSWER_TYPE, kind: ASKING_KIND, childProfileId, parentProfileId, asking: on === true, issuedAt, nonce });
    }

    function isAskPayload(payload) {
        try { return JSON.parse(payload).type === ANSWER_TYPE; } catch (e) { return false; }
    }

    /** AskParentAnswerBody.parse. */
    function parseAnswer(payload) {
        let json;
        try { json = JSON.parse(payload); } catch (e) { return null; }
        if (!json || json.type !== ANSWER_TYPE) return null;
        if (json.kind !== ANSWER_KIND && json.kind !== ASKING_KIND) return null;
        if (typeof json.childProfileId !== 'string' || typeof json.parentProfileId !== 'string') return null;
        if (finite(json.issuedAt) === null || !validId(json.nonce)) return null;
        return {
            kind: json.kind, childProfileId: json.childProfileId, parentProfileId: json.parentProfileId,
            issuedAt: json.issuedAt, nonce: json.nonce,
            askId: text(json.askId) || null, decision: text(json.decision) || null,
            reply: cleanLine(json.reply, REPLY_MAX), parentName: cleanLine(json.parentName, NAME_MAX),
            askingOn: typeof json.asking === 'boolean' ? json.asking : null
        };
    }

    function base64UrlToBytes(value) {
        const clean = text(value).replace(/-/g, '+').replace(/_/g, '/');
        const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
        try {
            const binary = typeof atob === 'function' ? atob(padded) : Buffer.from(padded, 'base64').toString('binary');
            return Uint8Array.from(binary, ch => ch.charCodeAt(0));
        } catch (e) {
            return null;
        }
    }

    function bytesToBase64Url(bytes) {
        let binary = '';
        for (const byte of bytes) binary += String.fromCharCode(byte);
        const base64 = typeof btoa === 'function' ? btoa(binary) : Buffer.from(binary, 'binary').toString('base64');
        return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    /**
     * AskParentCheck.check. `verify(publicKeyJwk, messageBytes, signatureBytes)` resolves true or
     * false. Resolves {ok:true, body} or {ok:false, reason}.
     */
    async function checkAnswer(childProfileId, message, signer, seenNonces, asks, now, verify) {
        const body = parseAnswer(text(message?.payload));
        if (!body) return { ok: false, reason: 'malformed' };
        const signature = base64UrlToBytes(message?.signature);
        let verified = false;
        if (signature && signature.length === 64) {
            try { verified = await verify(signer.publicKeyJwk, new TextEncoder().encode(message.payload), signature); } catch (e) { verified = false; }
        }
        if (!verified) return { ok: false, reason: 'bad_signature' };
        if (body.parentProfileId !== signer.parentProfileId) return { ok: false, reason: 'not_this_parent' };
        if (body.childProfileId !== childProfileId) return { ok: false, reason: 'other_child' };
        if (body.issuedAt > now + SKEW_MS || now - body.issuedAt > ANSWER_MAX_AGE_MS) return { ok: false, reason: 'stale' };
        if (seenNonces && (seenNonces.has ? seenNonces.has(body.nonce) : seenNonces.includes(body.nonce))) return { ok: false, reason: 'replayed' };
        if (body.kind === ANSWER_KIND) {
            const ask = normalize(asks, now).find(item => item.id === body.askId && item.childProfileId === childProfileId);
            if (!ask) return { ok: false, reason: 'unknown_ask' };
            if (!isOpenAt(ask, now)) return { ok: false, reason: 'not_open' };
            if (!DECISIONS.has(body.decision)) return { ok: false, reason: 'invalid_decision' };
        } else if (body.askingOn === null) {
            return { ok: false, reason: 'malformed' };
        }
        return { ok: true, body };
    }

    // ---- Passes ("Allow once") -------------------------------------------------------------------

    function passesFrom(raw) {
        return (Array.isArray(raw) ? raw : []).filter(pass => pass && typeof pass === 'object'
            && text(pass.profileId) && validVideoId(pass.videoId) && finite(pass.until) !== null)
            .map(pass => ({ profileId: pass.profileId, videoId: pass.videoId, until: pass.until, askId: text(pass.askId) }));
    }

    function addPass(list, pass, now) {
        return [...passesFrom(list).filter(item => now < item.until && !(item.profileId === pass.profileId && item.videoId === pass.videoId)), pass].slice(-40);
    }

    function allowsVideo(list, profileId, videoId, now) {
        if (!profileId || !videoId) return false;
        return passesFrom(list).some(pass => pass.profileId === profileId && pass.videoId === videoId && now < pass.until);
    }

    /** "Allow once" and "Always allow this channel" both let the asked video play now. */
    function passFor(ask, now) {
        if (!ask || ask.decision === DECISION_NO || !ask.videoId) return null;
        return { profileId: ask.childProfileId, videoId: ask.videoId, until: now + PASS_MS, askId: ask.id };
    }

    // ---- Delivery --------------------------------------------------------------------------------

    /**
     * AskParentDelivery.routes, without nearby discovery (the extension's Nanah sessions choose
     * nearby or the relay themselves): 'same_device', then 'relay' when a parent link exists, else 'none'.
     */
    function routes(parentHere, parentDeviceCount) {
        const out = [];
        if (parentHere) out.push('same_device');
        if (parentDeviceCount > 0) out.push('relay');
        if (!out.length) out.push('none');
        return out;
    }

    // ---- Ask for time (Android StudyFamily.kt) -----------------------------------------------------
    // A child asks for 10, 20 or 30 more minutes with an optional reason; one request waits at a time
    // and runs out after 30 minutes. Only a parent's decision grants: on this device, or from the
    // parent's device as a `filtertube.study.grant.v1` body signed with the parent's Family key (the
    // same signed format the apps send). While a grant runs the profile's normal rules apply. The
    // child's device reports its requests in a `filtertube.study.report.v1` report.

    const TIME_MINUTES = Object.freeze([10, 20, 30]);
    const TIME_REASON_MAX = 80;
    const TIME_TTL_MS = 30 * 60 * 1000;
    const TIME_KEEP_MS = 24 * HOUR_MS;
    const TIME_MAX_KEPT = 20;
    const TIME_PENDING = 'pending';
    const TIME_GRANTED = 'granted';
    const TIME_DECLINED = 'declined';
    const TIME_EXPIRED = 'expired';
    const TIME_CANCELLED = 'cancelled';
    const TIME_STATUSES = new Set([TIME_PENDING, TIME_GRANTED, TIME_DECLINED, TIME_EXPIRED, TIME_CANCELLED]);
    /** StudyGrants.MAX_MINUTES */
    const GRANT_MAX_MINUTES = 60;
    const GRANT_KEEP_MS = 24 * HOUR_MS;
    const GRANT_SOURCES = new Set(['parent_here', 'code', 'signed']);
    const GRANT_TYPE = 'filtertube.study.grant.v1';
    /** StudyGrantCheck.MAX_AGE_MILLIS */
    const GRANT_MAX_AGE_MS = 2 * HOUR_MS;
    const SIGNED_PAYLOAD_MAX = 2048;
    const REPORT_TYPE = 'filtertube.study.report.v1';
    const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

    /** StudyTimeRequest.from */
    function timeRequestFrom(json) {
        if (!json || typeof json !== 'object') return null;
        const id = text(json.id).trim();
        const child = text(json.childProfileId).trim();
        if (!validId(id) || !child || child.length > 128) return null;
        const minutes = finite(json.minutes);
        if (!TIME_MINUTES.includes(minutes)) return null;
        const createdAt = finite(json.createdAt);
        const expiresAt = finite(json.expiresAt);
        if (!createdAt || createdAt <= 0 || !expiresAt || expiresAt <= createdAt || expiresAt - createdAt > TIME_TTL_MS) return null;
        if (!TIME_STATUSES.has(json.status)) return null;
        const decidedBy = text(json.decidedBy).trim();
        return {
            id, childProfileId: child, minutes, reason: cleanLine(json.reason, TIME_REASON_MAX), createdAt, expiresAt,
            status: json.status, decidedAt: finite(json.decidedAt), decidedBy: decidedBy && decidedBy.length <= 128 ? decidedBy : null
        };
    }

    /** StudyTimeRequest.toJson */
    function timeRequestToJson(request) {
        const out = { id: request.id, childProfileId: request.childProfileId, minutes: request.minutes, reason: request.reason || '',
            createdAt: request.createdAt, expiresAt: request.expiresAt, status: request.status };
        if (request.decidedAt != null) out.decidedAt = request.decidedAt;
        if (request.decidedBy) out.decidedBy = request.decidedBy;
        return out;
    }

    const isTimePendingAt = (request, now) => request.status === TIME_PENDING && now < request.expiresAt;

    /** StudyRequests.normalize: expires pending requests past their time; never grants. */
    function normalizeTimeRequests(list, now) {
        const seen = new Set();
        return (Array.isArray(list) ? list : []).map(timeRequestFrom).filter(Boolean)
            .map(request => (request.status === TIME_PENDING && now >= request.expiresAt ? { ...request, status: TIME_EXPIRED } : request))
            .filter(request => now - request.createdAt < TIME_KEEP_MS && request.createdAt <= now + SKEW_MS)
            .filter(request => (seen.has(request.id) ? false : (seen.add(request.id), true)))
            .slice(-TIME_MAX_KEPT);
    }

    function pendingTimeRequests(list, now, childProfileId = null) {
        return normalizeTimeRequests(list, now).filter(request => isTimePendingAt(request, now)
            && (childProfileId == null || request.childProfileId === childProfileId));
    }

    /** StudyRequests.create: {type:'created', request, list} | {type:'already_waiting', request} | {type:'invalid_minutes'}. */
    function createTimeRequest(list, childProfileId, minutes, reason, now, id) {
        if (!TIME_MINUTES.includes(minutes)) return { type: 'invalid_minutes' };
        const current = normalizeTimeRequests(list, now);
        const waiting = current.find(request => request.childProfileId === childProfileId && isTimePendingAt(request, now));
        if (waiting) return { type: 'already_waiting', request: waiting };
        const request = { id, childProfileId, minutes, reason: cleanLine(reason, TIME_REASON_MAX), createdAt: now,
            expiresAt: now + TIME_TTL_MS, status: TIME_PENDING, decidedAt: null, decidedBy: null };
        return { type: 'created', request, list: [...current, request].slice(-TIME_MAX_KEPT) };
    }

    /** StudyRequests.decide: only a request still pending now can be answered. */
    function decideTimeRequest(list, requestId, grant, now, parentId) {
        const current = normalizeTimeRequests(list, now);
        const request = current.find(item => item.id === requestId);
        if (!request || !isTimePendingAt(request, now)) return { type: 'not_pending' };
        const decided = { ...request, status: grant ? TIME_GRANTED : TIME_DECLINED, decidedAt: now, decidedBy: parentId || null };
        return { type: 'decided', request: decided, list: current.map(item => (item.id === requestId ? decided : item)) };
    }

    function cancelTimeRequest(list, requestId, now) {
        return normalizeTimeRequests(list, now).map(request => (request.id === requestId && isTimePendingAt(request, now)
            ? { ...request, status: TIME_CANCELLED, decidedAt: now } : request));
    }

    /** The child's latest request, for its status line ("Waiting for Mum", "Mum said not now"). */
    function latestTimeRequest(list, childProfileId, now) {
        return normalizeTimeRequests(list, now).filter(request => request.childProfileId === childProfileId).pop() || null;
    }

    /** StudyRequests.merge: a decision always beats "pending"; nothing turns back into pending. */
    function mergeTimeRequests(local, incoming, now) {
        const out = new Map();
        [...normalizeTimeRequests(local, now), ...normalizeTimeRequests(incoming, now)].sort((a, b) => a.createdAt - b.createdAt)
            .forEach(next => {
                const current = out.get(next.id);
                if (!current || current.status === TIME_PENDING) out.set(next.id, next);
            });
        return normalizeTimeRequests([...out.values()].map(timeRequestToJson), now);
    }

    /** StudyGrant.from */
    function grantFrom(json) {
        if (!json || typeof json !== 'object') return null;
        const id = text(json.id).trim();
        const profileId = text(json.profileId).trim();
        const minutes = finite(json.minutes);
        const startsAt = finite(json.startsAt);
        if (!validId(id) || !profileId || profileId.length > 128) return null;
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > GRANT_MAX_MINUTES || !startsAt || startsAt <= 0) return null;
        if (!GRANT_SOURCES.has(json.source)) return null;
        return { id, profileId, minutes, startsAt, source: json.source,
            parentProfileId: text(json.parentProfileId).trim() || null, requestId: text(json.requestId).trim() || null };
    }

    const grantEndsAt = grant => grant.startsAt + grant.minutes * 60 * 1000;

    /** StudyGrants.active: the grant running now for this profile (the one that ends last). */
    function activeGrant(list, profileId, now) {
        return (Array.isArray(list) ? list : []).map(grantFrom).filter(Boolean)
            .filter(grant => grant.profileId === profileId && now >= grant.startsAt && now < grantEndsAt(grant))
            .sort((a, b) => grantEndsAt(b) - grantEndsAt(a))[0] || null;
    }

    /** StudyGrants.add: once by id; a grant that arrives while another runs starts when that one ends. */
    function addGrant(list, grant, now) {
        const current = (Array.isArray(list) ? list : []).map(grantFrom).filter(Boolean);
        const next = grantFrom(grant);
        if (!next || current.some(item => item.id === next.id)) return null;
        const running = activeGrant(current, next.profileId, now);
        const placed = running && next.startsAt < grantEndsAt(running) ? { ...next, startsAt: grantEndsAt(running) } : next;
        return [...current.filter(item => now - grantEndsAt(item) < GRANT_KEEP_MS), placed].slice(-40);
    }

    /** StudySignedMessage.grantPayload: sorted keys, no spaces, `requestId` null when none. */
    function grantPayload(childProfileId, parentProfileId, minutes, issuedAt, nonce, requestId) {
        return canonical({ type: GRANT_TYPE, childProfileId, parentProfileId, minutes, issuedAt, nonce, requestId: requestId || null });
    }

    function isGrantPayload(payload) {
        try { return JSON.parse(payload).type === GRANT_TYPE; } catch (e) { return false; }
    }

    /** StudySignedMessage.body for a grant. */
    function parseGrant(payload) {
        if (text(payload).length > SIGNED_PAYLOAD_MAX) return null;
        let json;
        try { json = JSON.parse(payload); } catch (e) { return null; }
        if (!json || json.type !== GRANT_TYPE) return null;
        if (typeof json.childProfileId !== 'string' || typeof json.parentProfileId !== 'string') return null;
        if (finite(json.issuedAt) === null || !validId(json.nonce)) return null;
        return { type: GRANT_TYPE, childProfileId: json.childProfileId, parentProfileId: json.parentProfileId, issuedAt: json.issuedAt,
            nonce: json.nonce, minutes: finite(json.minutes), requestId: json.requestId == null ? null : (text(json.requestId) || null) };
    }

    /** StudyGrantCheck.check: signed by the child's Family parent, fresh, never seen. {ok, body} | {ok:false, reason}. */
    async function checkGrant(childProfileId, message, signer, seenNonces, now, verify) {
        const body = parseGrant(text(message?.payload));
        if (!body) return { ok: false, reason: 'malformed' };
        const signature = /^[A-Za-z0-9_-]{86}$/.test(text(message?.signature)) ? base64UrlToBytes(message.signature) : null;
        let verified = false;
        if (signature && signature.length === 64) {
            try { verified = await verify(signer.publicKeyJwk, new TextEncoder().encode(message.payload), signature); } catch (e) { verified = false; }
        }
        if (!verified) return { ok: false, reason: 'bad_signature' };
        if (body.parentProfileId !== signer.parentProfileId) return { ok: false, reason: 'not_this_parent' };
        if (body.childProfileId !== childProfileId) return { ok: false, reason: 'other_child' };
        if (!Number.isInteger(body.minutes) || body.minutes < 1 || body.minutes > GRANT_MAX_MINUTES) return { ok: false, reason: 'invalid_minutes' };
        if (body.issuedAt > now + SKEW_MS || now - body.issuedAt > GRANT_MAX_AGE_MS) return { ok: false, reason: 'stale' };
        if (seenNonces && (seenNonces.has ? seenNonces.has(body.nonce) : seenNonces.includes(body.nonce))) return { ok: false, reason: 'replayed' };
        return { ok: true, body };
    }

    /** StudyChildReport.weekStart: the Monday that starts this week, in this device's zone. */
    function weekStart(now) {
        const day = new Date(now);
        day.setHours(12, 0, 0, 0);
        day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
        const pad = value => String(value).padStart(2, '0');
        return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
    }

    /** StudyChildReport.accessibilityOffPeriods: up to 24 [{ startedAt, endedAt? }] intervals. */
    function normalizeAccessibilityOffPeriods(list) {
        if (!Array.isArray(list)) return [];
        const out = [];
        for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            const startedAt = finite(item.startedAt);
            if (!startedAt || startedAt <= 0) continue;
            const rawEnded = finite(item.endedAt);
            const endedAt = rawEnded && rawEnded >= startedAt ? rawEnded : null;
            out.push(endedAt != null ? { startedAt, endedAt } : { startedAt });
            if (out.length >= 24) break;
        }
        return out;
    }

    const APP_CONTROLS_GRANT_TYPE = 'filtertube.appcontrols.grant.v1';
    const APP_CONTROLS_GRANT_MINUTES = [5, 15, 30, 60];
    const APP_CONTROLS_TARGET_RE = /^[a-z0-9._-]{2,128}$/;
    const APP_CONTROLS_TTL_MS = 30 * 60 * 1000;
    const APP_CONTROLS_USAGE_MAX_DAYS = 7;
    const APP_CONTROLS_USAGE_MAX_TARGETS = 12;

    function normalizeAppControlsTarget(target) {
        const value = text(target).trim().toLowerCase();
        return APP_CONTROLS_TARGET_RE.test(value) ? value : '';
    }

    function normalizeAppControlsUsageDays(days) {
        const byDate = new Map();
        for (const item of Array.isArray(days) ? days : []) {
            if (!item || typeof item !== 'object') continue;
            const date = text(item.date).trim();
            if (!DAY_KEY.test(date)) continue;
            const rawPlatforms = item.platforms && typeof item.platforms === 'object' && !Array.isArray(item.platforms) ? item.platforms : {};
            const entries = [];
            for (const [rawKey, rawStats] of Object.entries(rawPlatforms)) {
                const key = normalizeAppControlsTarget(rawKey);
                if (!key) continue;
                const s = rawStats && typeof rawStats === 'object' ? rawStats : {};
                entries.push([key, {
                    videos: Math.max(0, Math.trunc(Number(s.videos) || 0)),
                    minutes: Math.max(0, Math.trunc(Number(s.minutes) || 0)),
                    opens: Math.max(0, Math.trunc(Number(s.opens) || 0)),
                    blocks: Math.max(0, Math.trunc(Number(s.blocks) || 0))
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
            const capped = entries.slice(0, APP_CONTROLS_USAGE_MAX_TARGETS);
            const platforms = {};
            let computedTotal = 0;
            for (const [key, stats] of capped) {
                platforms[key] = stats;
                computedTotal += stats.minutes;
            }
            const parsedTotal = finite(item.totalMinutes);
            const totalMinutes = truncated
                ? computedTotal
                : (parsedTotal !== null && parsedTotal >= 0 ? Math.trunc(parsedTotal) : computedTotal);
            byDate.set(date, { date, platforms, totalMinutes });
        }
        return Array.from(byDate.values())
            .sort((a, b) => a.date.localeCompare(b.date))
            .slice(-APP_CONTROLS_USAGE_MAX_DAYS);
    }

    function appControlsRequestFrom(json) {
        if (!json || typeof json !== 'object') return null;
        const id = text(json.id);
        const childProfileId = text(json.childProfileId).trim();
        const target = normalizeAppControlsTarget(json.target);
        const minutes = Math.trunc(Number(json.minutes) || 0);
        const createdAt = finite(json.createdAt);
        const expiresAt = finite(json.expiresAt);
        const status = text(json.status) || TIME_PENDING;
        if (!validId(id) || !childProfileId || childProfileId.length > 128 || !target) return null;
        if (!APP_CONTROLS_GRANT_MINUTES.includes(minutes) || createdAt === null || expiresAt === null || expiresAt <= createdAt) return null;
        if (![TIME_PENDING, TIME_GRANTED, TIME_DECLINED, TIME_EXPIRED, TIME_CANCELLED].includes(status)) return null;
        return {
            id,
            childProfileId,
            target,
            targetLabel: cleanLine(json.targetLabel, 80) || target,
            minutes,
            reason: cleanLine(json.reason, TIME_REASON_MAX),
            createdAt,
            expiresAt,
            status,
            decidedAt: finite(json.decidedAt),
            decidedBy: text(json.decidedBy).trim() || null
        };
    }

    function appControlsRequestToJson(request) {
        const out = {
            id: request.id,
            childProfileId: request.childProfileId,
            target: request.target,
            targetLabel: request.targetLabel || request.target,
            minutes: request.minutes,
            reason: request.reason || '',
            createdAt: request.createdAt,
            expiresAt: request.expiresAt,
            status: request.status
        };
        if (request.decidedAt !== null && request.decidedAt !== undefined) out.decidedAt = request.decidedAt;
        if (request.decidedBy) out.decidedBy = request.decidedBy;
        return out;
    }

    function normalizeAppControlsRequests(list, now) {
        const seen = new Map();
        for (const item of Array.isArray(list) ? list : []) {
            const parsed = appControlsRequestFrom(item);
            if (!parsed) continue;
            const status = parsed.status === TIME_PENDING && now >= parsed.expiresAt ? TIME_EXPIRED : parsed.status;
            if (now - parsed.createdAt > KEEP_MS) continue;
            seen.set(parsed.id, { ...parsed, status });
        }
        return Array.from(seen.values()).sort((a, b) => a.createdAt - b.createdAt).slice(-TIME_MAX_KEPT);
    }

    function pendingAppControlsRequests(list, now) {
        return normalizeAppControlsRequests(list, now).filter(item => item.status === TIME_PENDING && now < item.expiresAt);
    }

    function createAppControlsRequest(list, { childProfileId, target, targetLabel, minutes, reason }, now) {
        const child = text(childProfileId).trim();
        const normTarget = normalizeAppControlsTarget(target);
        const mins = Math.trunc(Number(minutes) || 0);
        if (!child || !normTarget || !APP_CONTROLS_GRANT_MINUTES.includes(mins)) {
            return { type: 'invalid', list: normalizeAppControlsRequests(list, now) };
        }
        const normalized = normalizeAppControlsRequests(list, now);
        const existing = normalized.find(item => item.childProfileId === child && item.target === normTarget && item.status === TIME_PENDING && now < item.expiresAt);
        if (existing) {
            return { type: 'already_open', request: existing, list: normalized };
        }
        const request = {
            id: randomId('ac'),
            childProfileId: child,
            target: normTarget,
            targetLabel: cleanLine(targetLabel, 80) || normTarget,
            minutes: mins,
            reason: cleanLine(reason, TIME_REASON_MAX),
            createdAt: now,
            expiresAt: now + APP_CONTROLS_TTL_MS,
            status: TIME_PENDING,
            decidedAt: null,
            decidedBy: null
        };
        return { type: 'created', request, list: [...normalized, request].slice(-TIME_MAX_KEPT) };
    }

    function cancelAppControlsRequest(list, requestId, now) {
        const id = text(requestId);
        const normalized = normalizeAppControlsRequests(list, now);
        let changed = null;
        const next = normalized.map(item => {
            if (item.id !== id || item.status !== TIME_PENDING) return item;
            changed = { ...item, status: TIME_CANCELLED, decidedAt: now };
            return changed;
        });
        return changed ? { type: 'cancelled', request: changed, list: next } : { type: 'not_pending', list: normalized };
    }

    function decideAppControlsRequest(list, requestId, grant, now, parentId) {
        const id = text(requestId);
        const normalized = normalizeAppControlsRequests(list, now);
        let changed = null;
        const next = normalized.map(item => {
            if (item.id !== id || item.status !== TIME_PENDING) return item;
            changed = { ...item, status: grant ? TIME_GRANTED : TIME_DECLINED, decidedAt: now, decidedBy: text(parentId).trim() || null };
            return changed;
        });
        return changed ? { type: 'decided', request: changed, list: next } : { type: 'not_pending', list: normalized };
    }

    function appControlsGrantPayload(childProfileId, parentId, target, minutes, issuedAt, expiresAt, nonce, requestId = null) {
        const normTarget = normalizeAppControlsTarget(target);
        const mins = Math.trunc(Number(minutes) || 0);
        const body = {
            type: APP_CONTROLS_GRANT_TYPE,
            childProfileId: text(childProfileId).trim(),
            parentId: text(parentId).trim(),
            target: normTarget,
            minutes: APP_CONTROLS_GRANT_MINUTES.includes(mins) ? mins : 15,
            issuedAt,
            expiresAt,
            nonce
        };
        const cleanReq = text(requestId).trim();
        if (cleanReq) body.requestId = cleanReq;
        return canonical(body);
    }

    function isAppControlsGrantPayload(payload) {
        return text(payload).includes(`"${APP_CONTROLS_GRANT_TYPE}"`);
    }

    function parseAppControlsGrant(payload) {
        if (text(payload).length > SIGNED_PAYLOAD_MAX) return null;
        let json;
        try { json = JSON.parse(payload); } catch (e) { return null; }
        if (!json || json.type !== APP_CONTROLS_GRANT_TYPE) return null;
        const childProfileId = text(json.childProfileId).trim();
        const parentId = text(json.parentId).trim();
        const target = normalizeAppControlsTarget(json.target);
        const minutes = Math.trunc(Number(json.minutes) || 0);
        const issuedAt = finite(json.issuedAt);
        const expiresAt = finite(json.expiresAt);
        const nonce = text(json.nonce);
        if (!childProfileId || !parentId || !target || !APP_CONTROLS_GRANT_MINUTES.includes(minutes)
            || issuedAt === null || expiresAt === null || expiresAt <= issuedAt || !validId(nonce)) return null;
        return {
            type: APP_CONTROLS_GRANT_TYPE,
            childProfileId,
            parentId,
            target,
            minutes,
            issuedAt,
            expiresAt,
            nonce,
            requestId: json.requestId == null ? null : (text(json.requestId).trim() || null)
        };
    }

    async function checkAppControlsGrant(childProfileId, message, signer, seenNonces, now, verify, opts = {}) {
        if (opts?.strictModeActive === true) return { ok: false, reason: 'strict_mode' };
        if (opts?.quickLockActive === true) return { ok: false, reason: 'quick_lock' };
        const rawPayload = text(message?.payload);
        const body = parseAppControlsGrant(rawPayload);
        if (!body) return { ok: false, reason: 'malformed' };
        if (body.childProfileId !== childProfileId) return { ok: false, reason: 'wrong_child' };
        if (!signer?.parentProfileId || body.parentId !== signer.parentProfileId) return { ok: false, reason: 'wrong_parent' };
        if (opts?.expectedTarget) {
            const expectedTarget = normalizeAppControlsTarget(opts.expectedTarget);
            if (!expectedTarget || body.target !== expectedTarget) return { ok: false, reason: 'wrong_target' };
        }
        if (body.expiresAt <= now) return { ok: false, reason: 'expired' };
        if (body.issuedAt > now + 10 * 60 * 1000) return { ok: false, reason: 'future' };
        if (seenNonces instanceof Set ? seenNonces.has(body.nonce) : Array.isArray(seenNonces) && seenNonces.includes(body.nonce)) {
            return { ok: false, reason: 'replayed' };
        }
        const signature = /^[A-Za-z0-9_-]{86}$/.test(text(message?.signature)) ? base64UrlToBytes(message.signature) : null;
        let verified = false;
        if (signature && signature.length === 64 && typeof verify === 'function') {
            try { verified = await verify(signer.publicKeyJwk, new TextEncoder().encode(rawPayload), signature); } catch (e) { verified = false; }
        }
        if (!verified) return { ok: false, reason: 'bad_signature' };
        return { ok: true, body };
    }

    const APP_GROUP_SUMMARY_KNOWN = new Set([
        'id', 'name', 'packages', 'mode', 'dailyLimitMinutes',
        'scheduleStartMinute', 'scheduleEndMinute', 'scheduleDaysOfWeek',
        'usedMinutesToday', 'blocked'
    ]);

    function normalizeAppGroupSummary(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const id = text(raw.id).trim().slice(0, 64);
        if (!id) return null;
        const name = text(raw.name).replace(/\s+/g, ' ').trim().slice(60) || id;
        const packages = Array.from(new Set(
            (Array.isArray(raw.packages) ? raw.packages : []).slice(0, 64).map(p => text(p).trim().toLowerCase()).filter(Boolean)
        ));
        const mode = text(raw.mode).trim() || 'block';
        const out = {};
        for (const [k, v] of Object.entries(raw)) {
            if (!APP_GROUP_SUMMARY_KNOWN.has(k)) out[k] = v;
        }
        out.id = id;
        out.name = name;
        out.packages = packages;
        out.mode = mode;
        const limit = finite(raw.dailyLimitMinutes);
        if (limit && limit > 0) out.dailyLimitMinutes = Math.trunc(limit);
        const startMin = finite(raw.scheduleStartMinute);
        if (startMin !== null && startMin >= 0 && startMin <= 1439) out.scheduleStartMinute = Math.trunc(startMin);
        const endMin = finite(raw.scheduleEndMinute);
        if (endMin !== null && endMin >= 0 && endMin <= 1439) out.scheduleEndMinute = Math.trunc(endMin);
        const days = Array.from(new Set(
            (Array.isArray(raw.scheduleDaysOfWeek) ? raw.scheduleDaysOfWeek : [])
                .map(Number).filter(d => Number.isInteger(d) && d >= 1 && d <= 7)
        )).sort((a, b) => a - b);
        if (days.length) out.scheduleDaysOfWeek = days;
        out.usedMinutesToday = Math.max(0, Math.trunc(Number(raw.usedMinutesToday) || 0));
        out.blocked = raw.blocked === true;
        return out;
    }

    function normalizeAppGroupSummaries(list) {
        return (Array.isArray(list) ? list : []).map(normalizeAppGroupSummary).filter(Boolean).slice(0, 24);
    }

    /**
     * StudyChildReport.ScrollBattleSummary: today's short videos and the streak. `todayShortVideos` is left
     * out when the day was not counted, so a parent sees "Not counted" and never a false 0.
     */
    function normalizeScrollBattle(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !DAY_KEY.test(text(raw.date))) return null;
        const whole = value => Math.max(0, Math.trunc(Number(value) || 0));
        const { todayShortVideos, ...rest } = raw;
        const streakDays = whole(raw.streakDays);
        return {
            ...rest,
            ...(typeof todayShortVideos === 'number' && Number.isFinite(todayShortVideos) ? { todayShortVideos: whole(todayShortVideos) } : {}),
            streakDays,
            bestStreakDays: Math.max(streakDays, whole(raw.bestStreakDays)),
            streakPaused: raw.streakPaused === true && streakDays > 0
        };
    }

    /**
     * StudyChildReport.toJson: totals only (minutes per day this week, never titles), the child's time
     * requests and when a parent's lock ends. The extension keeps no per-channel time, so `channels` is empty.
     */
    function reportJson({ childProfileId, generatedAt, dayMinutes = {}, requests = [], appControlsRequests = [], appControlsUsage = [], appGroups = [], streaks = [], scrollBattle = null, lockEndsAt = null, appControlsAccessibilityOffAt = null, accessibilityOffPeriods = [] }) {
        const days = {};
        for (const [day, minutes] of Object.entries(dayMinutes && typeof dayMinutes === 'object' ? dayMinutes : {})) {
            const value = Math.max(0, Math.min(24 * 60, Math.trunc(Number(minutes) || 0)));
            if (DAY_KEY.test(day) && value > 0) days[day] = value;
        }
        const out = { type: REPORT_TYPE, childProfileId, generatedAt, weekStart: weekStart(generatedAt), dayMinutes: days, channels: [],
            requests: normalizeTimeRequests(requests, generatedAt).filter(request => request.childProfileId === childProfileId).map(timeRequestToJson) };
        const acReqs = pendingAppControlsRequests(appControlsRequests, generatedAt)
            .filter(request => request.childProfileId === childProfileId).map(appControlsRequestToJson);
        if (acReqs.length) out.appControlsRequests = acReqs;
        const normalizedUsage = normalizeAppControlsUsageDays(appControlsUsage);
        if (normalizedUsage.length) out.appControlsUsage = normalizedUsage;
        const normalizedGroups = normalizeAppGroupSummaries(appGroups);
        if (normalizedGroups.length) out.appGroups = normalizedGroups;
        const normalizedStreaks = (Array.isArray(streaks) ? streaks : []).filter(s => s && typeof s === 'object').slice(0, 24);
        if (normalizedStreaks.length) out.streaks = normalizedStreaks;
        const battle = normalizeScrollBattle(scrollBattle);
        if (battle) out.scrollBattle = battle;
        if (Number.isFinite(lockEndsAt)) out.lockEndsAt = lockEndsAt;
        const cleanPeriods = normalizeAccessibilityOffPeriods(accessibilityOffPeriods);
        const effectiveOffAt = (Number.isFinite(appControlsAccessibilityOffAt) && appControlsAccessibilityOffAt > 0)
            ? appControlsAccessibilityOffAt
            : (cleanPeriods.length ? cleanPeriods[cleanPeriods.length - 1].startedAt : null);
        if (effectiveOffAt != null) out.appControlsAccessibilityOffAt = effectiveOffAt;
        if (cleanPeriods.length) out.accessibilityOffPeriods = cleanPeriods;
        return out;
    }

    /** StudyChildReport.from: what a parent's device keeps of a child's report. */
    function reportFrom(json) {
        if (!json || typeof json !== 'object' || json.type !== REPORT_TYPE) return null;
        const child = text(json.childProfileId).trim();
        if (!child || child.length > 128 || !DAY_KEY.test(text(json.weekStart))) return null;
        const dayMinutes = {};
        for (const [day, minutes] of Object.entries(json.dayMinutes && typeof json.dayMinutes === 'object' ? json.dayMinutes : {}).slice(0, 7)) {
            if (DAY_KEY.test(day)) dayMinutes[day] = Math.max(0, Math.min(24 * 60, Math.trunc(Number(minutes) || 0)));
        }
        const requests = (Array.isArray(json.requests) ? json.requests : []).map(timeRequestFrom).filter(Boolean)
            .filter(request => request.childProfileId === child).slice(0, TIME_MAX_KEPT);
        const appControlsRequests = (Array.isArray(json.appControlsRequests) ? json.appControlsRequests : [])
            .map(appControlsRequestFrom).filter(Boolean)
            .filter(request => request.childProfileId === child).slice(0, TIME_MAX_KEPT);
        const appControlsUsage = normalizeAppControlsUsageDays(json.appControlsUsage);
        const accessibilityOffAt = finite(json.appControlsAccessibilityOffAt);
        const accessibilityOffPeriods = normalizeAccessibilityOffPeriods(json.accessibilityOffPeriods);
        const effectiveOffAt = accessibilityOffAt && accessibilityOffAt > 0
            ? accessibilityOffAt
            : (accessibilityOffPeriods.length ? accessibilityOffPeriods[accessibilityOffPeriods.length - 1].startedAt : null);
        const appGroups = Array.isArray(json.appGroups) ? json.appGroups
            : (Array.isArray(json.appControlsGroups) ? json.appControlsGroups : []);
        const streaks = Array.isArray(json.streaks) ? json.streaks
            : (Array.isArray(json.appControlsStreaks) ? json.appControlsStreaks : []);
        const out = { type: REPORT_TYPE, childProfileId: child, generatedAt: finite(json.generatedAt) || 0, weekStart: json.weekStart,
            dayMinutes, requests: requests.map(timeRequestToJson),
            appControlsRequests: appControlsRequests.map(appControlsRequestToJson),
            appControlsUsage,
            lockEndsAt: finite(json.lockEndsAt),
            appControlsAccessibilityOffAt: effectiveOffAt, accessibilityOffPeriods };
        if (appGroups.length) out.appGroups = appGroups.slice(0, 24);
        if (streaks.length) out.streaks = streaks.slice(0, 24);
        const battle = normalizeScrollBattle(json.scrollBattle);
        if (battle) out.scrollBattle = battle;
        return out;
    }

    return Object.freeze({
        TIME_MINUTES, TIME_REASON_MAX, TIME_TTL_MS, TIME_PENDING, TIME_GRANTED, TIME_DECLINED, TIME_EXPIRED, TIME_CANCELLED,
        GRANT_MAX_MINUTES, GRANT_TYPE, REPORT_TYPE,
        APP_CONTROLS_GRANT_TYPE, APP_CONTROLS_GRANT_MINUTES, APP_CONTROLS_TTL_MS,
        APP_CONTROLS_USAGE_MAX_DAYS, APP_CONTROLS_USAGE_MAX_TARGETS,
        normalizeAppControlsTarget, normalizeAppControlsUsageDays,
        appControlsRequestFrom, appControlsRequestToJson, normalizeAppControlsRequests, pendingAppControlsRequests,
        createAppControlsRequest, cancelAppControlsRequest, decideAppControlsRequest,
        appControlsGrantPayload, isAppControlsGrantPayload, parseAppControlsGrant, checkAppControlsGrant,
        timeRequestFrom, timeRequestToJson, normalizeTimeRequests, pendingTimeRequests, createTimeRequest, decideTimeRequest,
        cancelTimeRequest, latestTimeRequest, mergeTimeRequests, isTimePendingAt,
        grantFrom, grantEndsAt, activeGrant, addGrant, grantPayload, isGrantPayload, parseGrant, checkGrant, weekStart, reportJson, reportFrom,
        KIND_VIDEO, KIND_CHANNEL, BLOCKED_CHANNEL, BLOCKED_ALLOW_LIST, BLOCKED_OTHER,
        STATUS_OPEN, STATUS_ALLOWED, STATUS_DECLINED, STATUS_EXPIRED, STATUS_CANCELLED,
        DECISION_ONCE, DECISION_CHANNEL, DECISION_NO, REASONS, ANSWER_TYPE,
        MAX_OPEN, MIN_GAP_MS, MAX_PER_HOUR, AFTER_NO_MS, TTL_MS, PASS_MS, KEEP_MS, NOTE_MAX, REPLY_MAX, TITLE_MAX,
        validId, validVideoId, validChannelId, randomId, cleanLine, isOpenAt, targetKey, channelAnswerable,
        fromJson, toJson, wireJson, listFrom, normalize, open, videoTarget, channelTarget, create, decide, cancel, receive,
        canDecide, canDecideRemote, canonical, answerPayload, askingPayload, isAskPayload, parseAnswer, checkAnswer,
        base64UrlToBytes, bytesToBase64Url, passesFrom, addPass, allowsVideo, passFor, routes
    });
}));
