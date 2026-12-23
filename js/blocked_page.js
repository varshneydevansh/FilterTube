/* The page a blocked website is replaced with (html/blocked.html). It never holds the address itself:
 * the background keeps it in memory for this tab and answers only this page. */
(function (root) {
    'use strict';
    const doc = root.document;
    const api = root.browser || root.chrome;
    const byId = id => doc.getElementById(id);
    let shown = '';

    function t(key, fallback, values = {}) {
        const localized = root.FilterTubeUiLocalization?.text?.(key, values);
        if (typeof localized === 'string' && localized.trim()) return localized;
        return fallback.replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match));
    }

    function send(message) {
        return new Promise(resolve => {
            try {
                const pending = api.runtime.sendMessage(message, res => { void api.runtime.lastError; resolve(res ?? null); });
                if (pending?.then) pending.then(resolve, () => resolve(null));
            } catch (e) { resolve(null); }
        });
    }

    function button(label, onClick, className = 'btn-secondary') {
        const node = doc.createElement('button');
        node.type = 'button';
        node.className = className;
        node.textContent = label;
        node.addEventListener('click', () => onClick(node));
        return node;
    }

    function titleFor(d) {
        if (d.quickLockRemainingMinutes) return t('appControls.overlay.quickLockTitle', 'Quick Lock is on ({minutes} min left)', { minutes: d.quickLockRemainingMinutes });
        if (d.reason === 'daily_cap') return t('appControls.overlay.dailyLimitReached', 'Daily limit reached ({used}/{cap})', { used: d.todayScrollCount, cap: d.dailyReelCap });
        if (d.groupMode === 'dailyMinutes') return t('appControls.overlay.groupLimitReached', 'Daily limit reached ({used}/{limit} min)', { used: d.usedMinutesToday, limit: d.dailyLimitMinutes });
        if (d.scheduleName) return t('appControls.overlay.scheduleTitle', 'Paused by schedule: {name}', { name: d.scheduleName });
        if (d.groupName) return t('appControls.overlay.groupPausedTitle', 'Paused by group: {name}', { name: d.groupName });
        return t('appControls.overlay.pausedTitle', 'This page is paused by App controls');
    }

    /** "Why are you opening this?" answers stay on this device, in the same place the video site's card uses. */
    async function saveReason(target, code) {
        const all = { ...((await api.storage.local.get(['ftFocusOpenReasonsV1']))?.ftFocusOpenReasonsV1 || {}) };
        all[target] = { ...all[target], [code]: (Number(all[target]?.[code]) || 0) + 1 };
        await api.storage.local.set({ ftFocusOpenReasonsV1: all });
    }

    function renderReasons(state) {
        const box = byId('reasons');
        box.replaceChildren();
        box.hidden = !state.askReason;
        if (box.hidden) return;
        const prompt = doc.createElement('strong');
        prompt.textContent = t('appControls.openReason.prompt', 'Why are you opening this?');
        const row = doc.createElement('div');
        row.className = 'ft-blocked__choices';
        const note = doc.createElement('p');
        note.setAttribute('role', 'status');
        for (const [code, label] of [
            ['bored', t('appControls.openReason.bored', 'Just bored')],
            ['message', t('appControls.openReason.message', 'Checking a message')],
            ['work', t('appControls.openReason.work', 'For work or study')],
            ['break', t('appControls.openReason.break', 'Taking a short break')]
        ]) {
            row.appendChild(button(label, node => {
                for (const other of row.children) { other.disabled = true; }
                node.setAttribute('aria-pressed', 'true');
                note.textContent = t('appControls.openReason.recorded', 'Noted. Take a breath before continuing.');
                saveReason(state.target, code).catch(() => {});
            }));
        }
        box.append(prompt, row, note);
    }

    function renderAsk(state) {
        const box = byId('ask');
        const ask = state.ask || {};
        box.replaceChildren();
        box.hidden = !ask.canAsk;
        if (box.hidden) return;
        const row = doc.createElement('div');
        row.className = 'ft-blocked__ask';
        if (ask.openRequest) {
            const line = doc.createElement('p');
            line.textContent = t('appControls.overlay.askedWaiting', 'Asked. Waiting for {parent}', { parent: ask.parentName || t('appControls.overlay.parentFallback', 'parent') });
            row.appendChild(button(t('appControls.overlay.cancelAsk', 'Cancel'), async node => {
                node.disabled = true;
                await send({ action: 'FilterTube_AskParentAppControlsCancel', requestId: ask.openRequest.id });
                refresh(true);
            }));
            box.append(line, row);
            return;
        }
        const minutes = doc.createElement('select');
        minutes.className = 'text-input';
        for (const value of [5, 15, 30, 60]) {
            const option = new Option(t('askParent.appControlsMinutesOption', '{minutes} min', { minutes: value }), String(value), value === 15, value === 15);
            minutes.appendChild(option);
        }
        const reason = doc.createElement('input');
        reason.className = 'text-input';
        reason.maxLength = 120;
        reason.placeholder = t('appControls.overlay.reasonPlaceholder', 'Short reason (optional)');
        reason.setAttribute('aria-label', reason.placeholder);
        row.append(minutes, reason, button(t('appControls.overlay.sendAsk', 'Send request'), async node => {
            node.disabled = true;
            await send({ action: 'FilterTube_AskParentAppControlsAsk', target: state.target, targetLabel: state.host || state.target, minutes: Number(minutes.value), reason: reason.value.trim() });
            refresh(true);
        }));
        box.appendChild(row);
        minutes.setAttribute('aria-label', t('appControls.overlay.askParent', 'Ask parent'));
    }

    async function refresh(force = false) {
        const state = await send({ action: 'FilterTube_WebControlsBlocked' });
        if (state?.openUrl) { root.location.replace(state.openUrl); return; }
        const decision = state?.decision || {};
        byId('title').textContent = titleFor(decision);
        byId('detail').textContent = state?.host || t('appControls.overlay.defaultDetail', 'Change rules in FilterTube App controls.');
        byId('back').textContent = t('admission.quietBack', 'Go back');
        // The form is rebuilt only when what it offers changed, so a half-typed reason is kept.
        const key = JSON.stringify([state?.target, state?.ask?.canAsk, state?.ask?.openRequest?.id, state?.askReason, root.FilterTubeUiLocalization?.locale]);
        if (!force && key === shown) return;
        shown = key;
        renderReasons(state || {});
        renderAsk(state || {});
    }

    byId('back').addEventListener('click', () => send({ action: 'FilterTube_WebControlsLeave' }));
    api.storage.local.get(['ftThemePreference', 'ftCompanionMode']).then(items => {
        doc.querySelector('.ft-blocked__kriti').hidden = items?.ftCompanionMode === 'off';
    }).catch(() => {});
    root.addEventListener('filtertube-ui-locale-changed', () => refresh(true));
    api.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && (changes.ftProfilesV4 || changes.ftAskParentV1)) refresh();
    });
    root.setInterval(() => { if (!doc.hidden) refresh(); }, 30000);
    refresh(true);
})(window);
