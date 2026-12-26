/* Friends on the dashboard (Android FriendsService + AppControlsFriendsPage, iOS AppControls/Friend*).
 * Adults only, off until the person invites someone or types a code. While a dashboard page is open it waits
 * for friends on the relay and rings each friend with backoff; nothing runs once the page is closed. Every
 * update is encrypted for that one friend before it reaches the relay, which forwards it and stores nothing.
 * The list stays in this browser: it is in no backup and no device sync. */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else { root.FilterTubeFriendsUi = api; api.autoStart(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    const STORE_KEY = 'ftFriendsV1';
    const CALL_MS = 12000;
    const OFFLINE_RETRY_MS = 4000;
    const RING_CHECK_MS = 60000;
    const AFTER_SUCCESS_MS = 10 * 60000;
    const MAX_COMMITS = 3;
    const object = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
    const text = value => (typeof value === 'string' ? value.trim() : '');

    /** After a miss, wait 2, 4, 8 … up to 60 minutes; after an exchange, 10 minutes. */
    function due(nowMs, { lastTry = 0, misses = 0, lastSuccess = 0 } = {}) {
        const wait = misses <= 0 ? 0 : Math.min(3600000, 120000 * 2 ** Math.min(misses - 1, 5));
        return nowMs - lastSuccess >= AFTER_SUCCESS_MS && nowMs - lastTry >= wait;
    }

    /**
     * deps: { read() -> { profileId: book }, write(all), ownDays() -> { profileId, adult, days, profileIds },
     * lock(name, fn), Protocol?, Doorbell?, onChange?, now?, wait? }. One friends list per adult profile.
     */
    function createFriends(deps) {
        const P = deps.Protocol || root.FilterTubeFriendProtocol;
        const Doorbell = deps.Doorbell || root.FilterTubeManagedDoorbell;
        const now = () => (deps.now ? deps.now() : Date.now());
        const wait = deps.wait || (ms => new Promise(resolve => setTimeout(resolve, ms)));
        const lock = deps.lock || ((name, fn) => fn());
        const tries = new Map();
        const state = { ready: false, adult: false, profileId: '', book: null, days: [] };
        let listener = null;
        let listenerFor = '';
        let stopped = false;

        const today = () => {
            const d = new Date(now());
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        };
        const changed = () => { try { deps.onChange?.(); } catch (e) { } };

        /** Read afresh for every exchange, so another profile's numbers are never sent after a switch. */
        async function load() {
            const [own, all] = await Promise.all([deps.ownDays(), deps.read()]);
            const profileId = text(own?.profileId);
            const adult = own?.ok !== false && own?.adult === true && Boolean(profileId);
            const book = adult ? P.normalizeBook(object(all)[profileId]) : null;
            if (profileId !== state.profileId) tries.clear();
            Object.assign(state, { ready: true, adult, profileId, book, days: adult && Array.isArray(own.days) ? own.days : [] });
            return state;
        }

        /** One change at a time across every open dashboard. `change` may return null to change nothing. */
        async function update(change, { create = false } = {}) {
            const next = await lock('ft-friends-book', async () => {
                const { adult, profileId } = await load();
                if (!adult) return null;
                const all = object(await deps.read());
                const book = P.normalizeBook(all[profileId]) || (create ? { v: 1, ...await P.newIdentity(), name: '', paused: false, friends: [] } : null);
                const out = book && change(book);
                if (!out) return null;
                state.book = out;
                await deps.write({ ...all, [profileId]: out });
                return out;
            });
            changed();
            return next;
        }

        const ownName = book => book.name || 'Friend';
        const stats = (type, book, friend) => P.statsMessage(type, book.id, friend.id, friend.key, ownName(book), state.days, now());
        const byHash = async (book, from) => {
            for (const friend of book.friends) if (await P.hash(friend.id) === from) return friend;
            return null;
        };

        async function onRing(payload, reply) {
            const { book } = await load();
            const message = P.parse(payload);
            if (!book || message?.type !== P.TYPE.STATS) return;
            const friend = await byHash(book, message.from);
            const body = friend && await P.openStats(message, friend.key, friend.id, book.id, today());
            if (!body) return;
            const next = await update(b => P.receive(b, friend.id, body, now(), today()));
            if (!next) return;
            tries.set(friend.id, { lastTry: now(), misses: 0, lastSuccess: now() });
            reply(next.paused ? await P.pausedMessage(next.id) : await stats(P.TYPE.REPLY, next, friend));
        }

        async function ring(friendId, attempt = 1) {
            const { book } = await load();
            const friend = book?.friends.find(f => f.id === friendId);
            if (!friend || book.paused || stopped) return;
            const result = await Doorbell.call({
                remoteDeviceId: `friend:${friend.id}`, fromDeviceId: `friend-tag:${book.id}`, timeoutMs: CALL_MS,
                converse: async ({ send, next }) => {
                    send(await stats(P.TYPE.STATS, book, friend));
                    for (let raw = await next(); raw; raw = await next()) {
                        const message = P.parse(raw);
                        if (message?.type === P.TYPE.REPLY || message?.type === P.TYPE.PAUSED) return { ok: true, message };
                    }
                    return { ok: false, reason: 'failed' };
                }
            });
            if (result.reason === 'offline' && attempt === 1) {
                // The friend's phone waits again a moment after each caller leaves; try once more.
                await wait(OFFLINE_RETRY_MS);
                return ring(friendId, 2);
            }
            if (!result.ok) { tries.set(friendId, { ...tries.get(friendId), misses: (tries.get(friendId)?.misses || 0) + 1 }); return; }
            tries.set(friendId, { lastTry: now(), misses: 0, lastSuccess: now() });
            const { message } = result;
            if (message.type !== P.TYPE.REPLY || message.from !== await P.hash(friend.id)) return;
            const body = await P.openStats(message, friend.key, friend.id, book.id, today());
            if (body) await update(b => P.receive(b, friend.id, body, now(), today()));
        }

        function stopListening() { listener?.stop(); listener = null; listenerFor = ''; }

        async function reload() { await load(); changed(); }

        /** Waits for friends and rings the ones that are due. Safe to call often; only the hosting page connects. */
        async function connect() {
            if (stopped) return;
            if (deps.hosting && !deps.hosting()) { await reload(); return; }
            const { book } = await load();
            changed();
            const wanted = book?.friends.length ? book.id : '';
            if (listenerFor !== wanted) stopListening();
            if (!wanted) return;
            if (!listener) {
                listenerFor = book.id;
                listener = Doorbell.listen({ ownDeviceId: `friend:${book.id}`, tagId: `friend-tag:${book.id}`, onSignal: (payload, reply) => onRing(payload, reply) });
            }
            if (book.paused) return;
            await Promise.all(book.friends.filter(f => due(now(), tries.get(f.id))).map(f => {
                tries.set(f.id, { ...tries.get(f.id), lastTry: now() });
                return ring(f.id).catch(() => {});
            }));
        }

        async function pairKey(book, hello) {
            return hello.friendId === book.id ? null : P.deriveKey(book.priv, hello.pub, book.id, hello.friendId);
        }

        async function startPairing() {
            const book = await update(b => b, { create: true });
            if (!book) return { error: 'child' };
            return book.friends.length >= P.LIMITS.friends ? { error: 'full' } : { book };
        }

        /** Opens a one-time invite: { code, stop } or { error }. onProposal({ friendId, name, code, key }) fires when someone joins. */
        async function invite({ onProposal, onError }) {
            const { book, error } = await startPairing();
            if (error) return { error };
            const code = P.newInvite();
            let commits = 0;
            let commit = null;
            let mine = null;
            let over = false;
            const host = Doorbell.listen({
                ownDeviceId: `friend-invite:${code}`, tagId: `friend-tag:${book.id}`,
                onSignal: async (payload, reply) => {
                    const message = over ? null : P.parse(payload);
                    if (message?.type === P.TYPE.COMMIT) {
                        // A few tries for a dropped connection; not enough to hunt for matching digits.
                        if (++commits > MAX_COMMITS) { over = true; host.stop(); onError('failed'); return; }
                        commit = message.hash;
                        mine = P.newHello(book);
                        reply(P.helloMessage(mine));
                        return;
                    }
                    if (message?.type !== P.TYPE.HELLO || !message.box || !mine) return;
                    const inviter = mine;
                    if (await P.commitment(message.hello) !== commit) return;
                    const key = await pairKey(book, message.hello);
                    const name = key && await P.openName(key, inviter, message.hello, false, message.box);
                    if (!name || over || inviter !== mine) return;
                    const answer = P.pairedMessage(await P.sealName(key, inviter, message.hello, true, ownName(book)));
                    const digits = await P.checkCode(inviter, message.hello);
                    if (over) return;
                    over = true;
                    reply(answer);
                    // The answer goes out before this end closes.
                    wait(1500).then(() => host.stop());
                    onProposal({ friendId: message.hello.friendId, name, code: digits, key });
                }
            });
            return { code, stop: () => { over = true; host.stop(); } };
        }

        /** Joins a friend's invite: { proposal } or { error }. */
        async function accept(rawCode) {
            const code = P.normalizeInvite(rawCode);
            if (!code) return { error: 'code' };
            const { book, error } = await startPairing();
            if (error) return { error };
            return new Promise(resolve => {
                let answered = false;
                Doorbell.call({
                    remoteDeviceId: `friend-invite:${code}`, fromDeviceId: `friend-tag:${book.id}`, timeoutMs: CALL_MS,
                    converse: async ({ send, next }) => {
                        if (answered) return { ok: true };
                        const mine = P.newHello(book);
                        send(await P.commitMessage(mine));
                        let theirs = null;
                        let key = null;
                        for (let raw = await next(); raw; raw = await next()) {
                            const message = P.parse(raw);
                            if (message?.type === P.TYPE.HELLO && !theirs) {
                                key = await pairKey(book, message.hello);
                                if (!key) return { ok: false, reason: 'failed' };
                                theirs = message.hello;
                                send(P.helloMessage(mine, await P.sealName(key, theirs, mine, false, ownName(book))));
                            } else if (message?.type === P.TYPE.PAIRED && theirs) {
                                // The inviter leaves right after this, which would otherwise end the call as "peer left".
                                answered = true;
                                const name = await P.openName(key, theirs, mine, true, message.box);
                                resolve(name ? { proposal: { friendId: theirs.friendId, name, code: await P.checkCode(theirs, mine), key } } : { error: 'failed' });
                                return { ok: true };
                            }
                        }
                        return { ok: false, reason: 'failed' };
                    }
                }).then(result => { if (!answered) resolve({ error: result?.reason === 'offline' ? 'offline' : 'failed' }); });
            });
        }

        /** The person confirmed that both sides show the same digits. False when the list is full. */
        async function confirm({ friendId, name, key }) {
            const next = await update(b => P.addFriend(b, { id: friendId, name, key, pairedAt: now(), last: 0, sent: 0, days: [] }));
            if (!next) return false;
            tries.delete(friendId);
            void connect();
            return true;
        }

        const setName = name => update(b => ({ ...b, name: P.cleanName(name) }), { create: true });
        const setPaused = async paused => { await update(b => ({ ...b, paused })); if (!paused) void connect(); };
        /** Removes the friend and every number stored from them. */
        const remove = async friendId => { await update(b => ({ ...b, friends: b.friends.filter(f => f.id !== friendId) })); void connect(); };
        /** Lists of profiles that no longer exist go too. */
        const prune = () => lock('ft-friends-book', async () => {
            const own = await deps.ownDays();
            const ids = Array.isArray(own?.profileIds) ? own.profileIds : [];
            const all = object(await deps.read());
            const kept = Object.fromEntries(Object.entries(all).filter(([id]) => id === 'default' || ids.includes(id)));
            if (ids.length && Object.keys(kept).length < Object.keys(all).length) await deps.write(kept);
        });
        return { state, today, connect, reload, invite, accept, confirm, setName, setPaused, remove, prune, stop: () => { stopped = true; stopListening(); } };
    }

    // ---- The page ----

    let friends = null;
    let mode = 'fewest';
    let mounted = null;

    function t(key, fallback, values = {}) {
        try {
            const localized = root.FilterTubeUiLocalization?.text?.(key, values);
            if (typeof localized === 'string' && localized.trim()) return localized;
        } catch (e) { }
        return String(fallback).replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match));
    }
    const language = () => text(root.FilterTubeUiLocalization?.locale) || text(root.navigator?.language) || 'en';
    function el(tag, className, content) {
        const node = root.document.createElement(tag);
        if (className) node.className = className;
        if (content !== undefined) node.textContent = String(content);
        return node;
    }
    function button(label, className, onClick) {
        const node = el('button', className, label);
        node.type = 'button';
        node.addEventListener('click', onClick);
        return node;
    }
    const named = (tag, className, name) => { const node = el(tag, className, name); node.dir = 'auto'; return node; };
    const toast = message => root.UIComponents?.showUndoBar?.({ message, onUndo: null, holdMs: 4000 });

    function number(value) {
        try { return new Intl.NumberFormat(language(), { maximumFractionDigits: 1 }).format(value); } catch (e) { return String(value); }
    }
    function ageText(at) {
        if (!at) return t('friends.never', 'No update yet');
        const minutes = Math.floor((Date.now() - at) / 60000);
        if (minutes < 1) return t('friends.updatedNow', 'Updated just now');
        const [value, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
        let when = `${value} ${unit}`;
        try { when = new Intl.RelativeTimeFormat(language(), { numeric: 'auto' }).format(-value, unit); } catch (e) { }
        return t('friends.lastUpdate', 'Last update {when}', { when });
    }
    const ERRORS = {
        child: ['friends.errorChild', 'Friends is for adult profiles.'],
        full: ['friends.errorFull', 'You already have 10 friends.'],
        offline: ['friends.errorOffline', 'Couldn’t find that code. Is your friend’s invite still open?'],
        code: ['friends.errorCode', 'Invite codes have 8 letters and numbers.'],
        failed: ['friends.errorFailed', 'Couldn’t connect. Try again.']
    };
    const errorText = error => t(...(ERRORS[error] || ERRORS.failed));

    /** The dashboard's paper sheet: { body, close }. onClose runs once, however it closes. */
    function openSheet(title, onClose) {
        const back = root.document.activeElement;
        root.document.querySelector('body > .ft-sheet-scrim')?.remove();
        const scrim = el('div', 'ft-sheet-scrim');
        const sheet = el('section', 'ft-sheet ft-friends-sheet');
        sheet.setAttribute('role', 'dialog');
        sheet.setAttribute('aria-modal', 'true');
        sheet.setAttribute('aria-label', title);
        let closed = false;
        const close = () => {
            if (closed) return;
            closed = true;
            scrim.remove();
            root.document.removeEventListener('keydown', onKey, true);
            try { (back?.isConnected ? back : mounted?.querySelector('button'))?.focus(); } catch (e) { }
            onClose?.();
        };
        const onKey = event => {
            if (!scrim.isConnected) { close(); return; }
            if (event.key === 'Escape') { event.preventDefault(); close(); return; }
            if (event.key !== 'Tab') return;
            const stops = [...sheet.querySelectorAll('button:not([disabled]), input')];
            const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
            if (root.document.activeElement === edge || !sheet.contains(root.document.activeElement)) {
                event.preventDefault();
                (event.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
            }
        };
        root.document.addEventListener('keydown', onKey, true);
        scrim.addEventListener('mousedown', event => { if (event.target === scrim) close(); });
        const body = el('div', 'ft-friends-sheet__body');
        sheet.append(el('h4', 'ft-sheet__title', title), body);
        scrim.appendChild(sheet);
        root.document.body.appendChild(scrim);
        return { body, close };
    }

    /** One text field with its own error line. submit(value) resolves to an error text, or nothing when done. */
    function askText({ title, label, value = '', maxLength, action, code = false, submit }) {
        const sheet = openSheet(title);
        const form = el('form', 'ft-friends-form');
        const input = el('input', `text-input${code ? ' ft-friends-code-input' : ''}`);
        input.type = 'text';
        input.value = value;
        input.maxLength = maxLength;
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.placeholder = label;
        input.setAttribute('aria-label', label);
        if (code) input.dir = 'ltr';
        const error = el('p', 'ft-friends-error');
        error.setAttribute('role', 'alert');
        const go = el('button', 'btn-primary', action);
        go.type = 'submit';
        const actions = el('div', 'ft-study-actions');
        actions.append(go, button(t('dashboard.modal.cancel', 'Cancel'), 'btn-secondary', sheet.close));
        input.addEventListener('input', () => { error.textContent = ''; });
        form.addEventListener('submit', async event => {
            event.preventDefault();
            if (go.disabled || !text(input.value)) return;
            go.disabled = true;
            const problem = await submit(input.value, sheet);
            go.disabled = false;
            if (problem) { error.textContent = problem; input.focus(); }
        });
        form.append(input, error, actions);
        sheet.body.appendChild(form);
        input.focus();
    }

    function withName(then) {
        if (friends.state.book?.name) { then(); return; }
        askText({
            title: t('friends.yourName', 'Your name for friends'), label: t('friends.yourName', 'Your name for friends'),
            maxLength: 24, action: t('dashboard.modal.continue', 'Continue'),
            submit: async (value, sheet) => {
                const book = await friends.setName(value);
                if (!book) return errorText('child');
                if (!book.name) return t('friends.yourName', 'Your name for friends');
                sheet.close();
                then();
                return '';
            }
        });
    }

    async function startInvite() {
        let pairing = null;
        let closed = false;
        const title = t('friends.inviteTitle', 'Your invite code');
        const sheet = openSheet(title, () => { closed = true; pairing?.stop?.(); });
        const status = el('p', 'ft-friends-error');
        status.setAttribute('role', 'alert');
        pairing = await friends.invite({
            onProposal: proposal => { pairing = null; sheet.close(); confirmSheet(proposal); },
            onError: error => { status.textContent = errorText(error); }
        });
        if (closed) { pairing?.stop?.(); return; }
        if (pairing.error) { status.textContent = errorText(pairing.error); sheet.body.append(status, button(t('dashboard.modal.close', 'Close'), 'btn-secondary', sheet.close)); return; }
        const code = `${pairing.code.slice(0, 4)}-${pairing.code.slice(4)}`;
        const shown = el('p', 'ft-friends-code', code);
        shown.dir = 'ltr';
        const share = button(t('friends.share', 'Share code'), 'btn-primary', async () => {
            const message = t('friends.shareText', 'Add me as a friend in FilterTube with this code: {code}', { code });
            try {
                if (root.navigator.share) await root.navigator.share({ text: message });
                else { await root.navigator.clipboard.writeText(message); toast(message); }
            } catch (e) { root.getSelection?.()?.selectAllChildren(shown); }
        });
        const actions = el('div', 'ft-study-actions');
        actions.append(share, button(t('dashboard.modal.cancel', 'Cancel'), 'btn-secondary', sheet.close));
        sheet.body.append(shown, el('p', 'ft-study-muted', t('friends.inviteBody', 'Ask your friend to open Friends, tap “I have a code” and type this. Keep this screen open.')), status, actions);
        share.focus();
    }

    function enterCode() {
        askText({
            title: t('friends.enterCode', 'I have a code'), label: t('friends.codeHint', 'Invite code'), maxLength: 12, code: true,
            action: t('friends.join', 'Join'),
            submit: async (value, sheet) => {
                const { proposal, error } = await friends.accept(value);
                if (error) return errorText(error);
                sheet.close();
                confirmSheet(proposal);
                return '';
            }
        });
    }

    function confirmSheet(proposal) {
        const code = `${proposal.code.slice(0, 3)} ${proposal.code.slice(3)}`;
        const sheet = openSheet(t('friends.checkTitle', 'Check code'));
        const shown = el('p', 'ft-friends-code', code);
        shown.dir = 'ltr';
        const yes = button(t('friends.checkYes', 'Same code'), 'btn-primary', async () => {
            yes.disabled = true;
            const ok = await friends.confirm(proposal);
            sheet.close();
            toast(ok ? t('friends.added', '{name} added', { name: proposal.name }) : errorText('full'));
        });
        const actions = el('div', 'ft-study-actions');
        actions.append(yes, button(t('friends.checkNo', 'Different'), 'btn-secondary', sheet.close));
        sheet.body.append(shown, el('p', 'ft-study-muted', t('friends.checkBody', 'Does {name} see {code} on their phone too?', { name: proposal.name, code })), actions);
        yes.focus();
    }

    function removeSheet(friend) {
        const sheet = openSheet(t('friends.remove', 'Remove'));
        const actions = el('div', 'ft-study-actions');
        const no = button(t('dashboard.modal.cancel', 'Cancel'), 'btn-secondary', sheet.close);
        actions.append(button(t('friends.remove', 'Remove'), 'btn-primary', async () => { await friends.remove(friend.id); sheet.close(); }), no);
        sheet.body.append(el('p', '', t('friends.removeConfirmWeb', 'Remove {name} and delete their numbers from this browser?', { name: friend.name })), actions);
        no.focus();
    }

    function whatTheySee() {
        const box = el('details', 'ft-friends-see');
        box.append(el('summary', '', t('friends.whatTheySee', 'What friends see')),
            el('p', 'ft-study-muted', t('friends.whatTheySeeBody', 'Your name and, for each of the last 14 days, your number of short videos, your focus minutes and your streak. Never your apps, websites, videos or limits.')),
            el('p', 'ft-study-muted', t('friends.encryptedWeb', 'Encrypted in this browser. Only your friends can open it.')));
        return box;
    }

    const inviteActions = () => {
        const actions = el('div', 'ft-study-actions');
        actions.append(button(t('friends.invite', 'Invite a friend'), 'btn-primary', () => withName(startInvite)),
            button(t('friends.enterCode', 'I have a code'), 'btn-secondary', () => withName(enterCode)));
        return actions;
    };

    function board(book) {
        const box = el('div', 'ft-app-controls-subcard');
        const fewest = mode === 'fewest';
        const list = root.FilterTubeFriendProtocol.ranking(t('friends.you', 'You'), friends.state.days, book.friends, friends.today(), mode);
        const chips = el('div', 'ft-study-segmented');
        chips.setAttribute('role', 'group');
        for (const [id, label] of [['fewest', t('friends.fewest', 'Fewest short videos')], ['focus', t('friends.mostFocus', 'Most focus time')]]) {
            const chip = button(label, `ft-study-segmented__item${mode === id ? ' is-on' : ''}`, () => { mode = id; paint(); });
            chip.dataset.ftFriendsMode = id;
            chip.setAttribute('aria-pressed', String(mode === id));
            chips.appendChild(chip);
        }
        box.append(el('strong', '', t('friends.thisWeek', 'This week')), chips);
        if (fewest && list.ranked.length) box.appendChild(el('p', 'ft-study-muted', t('friends.averageNote', 'Average short videos per counted day')));
        const valueOf = e => (fewest ? e.perDayTenths / 10 : e.focusMinutes);
        const most = Math.max(1, ...list.ranked.map(valueOf));
        const rows = el('ol', 'ft-friends-rows');
        for (const e of list.ranked) {
            const row = el('li', `ft-friends-row${e.isYou ? ' is-you' : ''}`);
            const head = el('div', 'ft-friends-row__head');
            head.append(named('span', 'ft-friends-row__name', `${e.rank}. ${e.name}`),
                el('span', 'ft-friends-row__value', fewest ? number(valueOf(e)) : t('friends.minutes', '{minutes} min', { minutes: number(e.focusMinutes) })));
            const track = el('div', 'ft-friends-row__track');
            const fill = el('div', 'ft-friends-row__fill');
            fill.style.width = `${Math.round((valueOf(e) / most) * 100)}%`;
            track.appendChild(fill);
            row.append(head, track);
            if (fewest) row.appendChild(el('span', 'ft-study-muted', t('appControls.countedDays', 'Counted on {counted} of {days} days', { counted: e.countedDays, days: 7 })));
            rows.appendChild(row);
        }
        if (list.ranked.length) box.appendChild(rows);
        for (const e of list.notCounted.filter(x => x.partialTenths !== null)) {
            box.appendChild(named('p', '', t('friends.filterTubeOnly', '{name}: {count} a day, counted in FilterTube only, so not ranked', { name: e.name, count: number(e.partialTenths / 10) })));
        }
        const apart = (note, items, line) => {
            if (!items.length) return;
            box.appendChild(el('p', 'ft-study-muted', note));
            for (const e of items) box.appendChild(named('p', 'ft-friends-apart', line(e)));
        };
        apart(t('friends.notCountedWeek', 'Not counted this week, so not ranked'), list.notCounted.filter(x => x.partialTenths === null), e => e.name);
        apart(t('friends.notRanked', 'Not updated today, so not ranked'), list.stale, e => `${e.name} · ${ageText(e.last)}`);
        box.appendChild(el('p', 'ft-study-muted', t('friends.syncNoteWeb', 'Updates while this dashboard and your friend’s app are both open.')));
        return box;
    }

    function pauseRow(book) {
        const row = el('label', 'ft-study-row ft-friends-pause');
        const copy = el('div', '');
        copy.append(el('strong', '', t('friends.pause', 'Pause sharing')), el('p', 'ft-study-muted', t('friends.pauseBody', 'Friends keep the last update they got from you.')));
        const input = el('input', 'ft-switch');
        input.type = 'checkbox';
        input.checked = book.paused;
        input.setAttribute('role', 'switch');
        input.setAttribute('aria-label', t('friends.pause', 'Pause sharing'));
        input.addEventListener('change', () => { void friends.setPaused(input.checked); });
        row.append(copy, input);
        return row;
    }

    function manage(book) {
        const box = el('div', 'ft-app-controls-subcard');
        box.appendChild(el('strong', '', t('friends.manage', 'Manage friends')));
        for (const friend of [...book.friends].sort((a, b) => a.name.localeCompare(b.name))) {
            const row = el('div', 'ft-study-row');
            const copy = el('div', '');
            copy.append(named('strong', '', friend.name), el('p', 'ft-study-muted', ageText(friend.last)));
            const drop = button(t('friends.remove', 'Remove'), 'btn-secondary', () => removeSheet(friend));
            drop.setAttribute('aria-label', `${t('friends.remove', 'Remove')}: ${friend.name}`);
            row.append(copy, drop);
            box.appendChild(row);
        }
        return box;
    }

    function paint() {
        const card = mounted;
        if (!card || !friends) return;
        const { ready, adult, book } = friends.state;
        card.hidden = !ready || !adult;
        if (card.hidden) return;
        const see = card.querySelector('.ft-friends-see')?.open === true;
        const focused = card.contains(root.document.activeElement) ? root.document.activeElement : null;
        const chosen = focused?.dataset?.ftFriendsMode;
        const onPause = focused?.type === 'checkbox';
        card.replaceChildren(el('h4', 'ft-study-card__title', t('friends.title', 'Friends')));
        if (!book?.friends.length) card.append(el('p', 'ft-study-muted', t('friends.empty', 'Invite a friend to compare short videos and focus time. Only people you invite see your numbers.')), inviteActions(), whatTheySee());
        else card.append(board(book), inviteActions(), whatTheySee(), pauseRow(book), manage(book));
        if (see) card.querySelector('.ft-friends-see').open = true;
        if (chosen) card.querySelector(`[data-ft-friends-mode="${chosen}"]`)?.focus();
        else if (onPause) card.querySelector('.ft-friends-pause input')?.focus();
    }

    /** The Friends card for the Study and focus page; it repaints itself when an update arrives. */
    function card() {
        if (!friends) return null;
        const first = !mounted;
        const see = mounted?.querySelector('.ft-friends-see')?.open === true;
        mounted = el('section', 'ft-home-card ft-friends-card');
        mounted.setAttribute('data-ft-friends', 'true');
        paint();
        if (see) { const box = mounted.querySelector('.ft-friends-see'); if (box) box.open = true; }
        if (first) void friends.reload();
        return mounted;
    }

    function autoStart() {
        const api = root.browser?.storage ? root.browser : root.chrome;
        if (!root.document || !api?.storage?.local || !root.FilterTubeFriendProtocol || !root.FilterTubeManagedDoorbell || friends) return;
        let release = null;
        friends = createFriends({
            read: async () => (await api.storage.local.get([STORE_KEY]))?.[STORE_KEY],
            write: value => api.storage.local.set({ [STORE_KEY]: value }),
            ownDays: async () => { try { return await api.runtime.sendMessage({ action: 'FilterTube_FriendsOwnDays' }); } catch (e) { return null; } },
            lock: (name, fn) => (root.navigator?.locks ? root.navigator.locks.request(name, fn) : fn()),
            hosting: () => release !== null,
            onChange: paint
        });
        // Only one open dashboard waits on the relay; the others show what it stores.
        const run = async () => {
            const closed = new Promise(resolve => { release = resolve; });
            await friends.prune();
            void friends.connect();
            const timer = setInterval(() => { void friends.connect(); }, RING_CHECK_MS);
            await closed;
            clearInterval(timer);
        };
        const start = () => (root.navigator?.locks ? root.navigator.locks.request('ft-friends-host', run) : run());
        void Promise.resolve(start()).catch(() => {});
        api.storage.onChanged?.addListener?.((changes, area) => {
            if (area === 'local' && (changes[STORE_KEY] || changes.ftProfilesV4)) void friends.connect();
        });
        root.addEventListener?.('pagehide', () => { friends.stop(); release?.(); });
    }

    return Object.freeze({ STORE_KEY, due, createFriends, card, autoStart });
}));
