// js/app_controls_web_background.js
//
// App controls for every website, from the background. Content scripts only run on the video site, but
// the `tabs` permission (already granted) shows the address of each tab, so website rules, site groups
// and short-video limits are decided here and a blocked site is replaced by html/blocked.html.
//
// Privacy: storage.local gets daily numbers only (js/shared/web_short_counter.js). The address of a
// blocked or allowed tab and the IDs of videos already counted stay in storage.session, which is memory
// that the browser drops when it closes. Sites no rule names are never recorded at all.
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.FilterTubeAppControlsWebBackground = api;
}(typeof self !== 'undefined' ? self : globalThis, function (root) {
    'use strict';

    const STORE_KEY = 'ftWebShortCounterV1';
    const CLOCK_KEY = 'ftWebDayClockV1';
    const SAVE_CLOCK_MS = 60 * 1000;
    const SESSION_KEY = 'ftWebControlsTabsV1';
    const ALARM = 'filtertube-web-controls-minute';
    const BLOCKED_PAGE = 'html/blocked.html';
    const MAX_SEEN = 400;

    const object = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
    const array = value => (Array.isArray(value) ? value : []);
    const text = value => (typeof value === 'string' ? value.trim() : '');

    /**
     * deps: { api, getSettings() -> { profileId, appControls, context }, askState(target) -> { activeGrant, ... },
     * recordUsage({ target, minutes?, videos?, opens?, blocks? }),
     * networkTime?() -> ms or null, monotonic?() -> { mono, boot }, now?, Web?, Counter?, Clock? }
     */
    function createWebControls(deps) {
        const { api } = deps;
        const Web = deps.Web || root.FilterTubeAppControlsWeb;
        const Counter = deps.Counter || root.FilterTubeWebShortCounter;
        const Clock = deps.Clock || root.FilterTubeWebDayClock;
        const now = () => (typeof deps.now === 'function' ? deps.now() : Date.now());
        // A clock nobody can move, and the worker it belongs to. An injected `now` alone sees no jumps.
        const monotonic = typeof deps.monotonic === 'function' ? deps.monotonic
            : typeof deps.now === 'function' ? () => ({ mono: now(), boot: 'injected' })
                : () => ({ mono: root.performance?.now?.() ?? Date.now(), boot: String(Math.round(root.performance?.timeOrigin || 0)) });
        let clockState;
        let clockSavedAt = 0;
        let queue = Promise.resolve();
        let memory = null;

        /** Promise and callback styles both work; a failure reads as null. */
        function call(target, method, ...args) {
            return new Promise(resolve => {
                if (typeof target?.[method] !== 'function') { resolve(null); return; }
                const done = value => { void api.runtime?.lastError; resolve(value === undefined ? null : value); };
                try {
                    const pending = target[method](...args);
                    if (pending && typeof pending.then === 'function') pending.then(done, () => resolve(null));
                    else done(pending);
                } catch (e) { resolve(null); }
            });
        }

        async function loadTabs() {
            if (memory) return memory;
            const stored = object(object(await call(api.storage.session, 'get', SESSION_KEY))[SESSION_KEY]);
            memory = { allowed: object(stored.allowed), blocked: object(stored.blocked), seen: array(stored.seen), seenDay: text(stored.seenDay) };
            return memory;
        }
        const saveTabs = () => call(api.storage.session, 'set', { [SESSION_KEY]: memory });

        async function loadCounter(profileId) {
            const all = object(object(await call(api.storage.local, 'get', STORE_KEY))[STORE_KEY]);
            return { all, state: Counter.normalizeState(all[profileId]) };
        }
        const saveCounter = (all, profileId, state) => call(api.storage.local, 'set', { [STORE_KEY]: { ...all, [profileId]: state } });

        /** One event at a time, so two tabs never lose a count. */
        function serial(fn) {
            const run = queue.then(fn);
            queue = run.catch(() => {});
            return run;
        }

        /** { now, day }: the trusted time, and a time inside the day that limits run on. */
        async function clockNow(settings) {
            if (!Clock) return { now: now(), day: now() };
            if (clockState === undefined) clockState = object(await call(api.storage.local, 'get', CLOCK_KEY))[CLOCK_KEY];
            const focus = object(settings?.appControls?.focusShield);
            const known = Clock.normalize(clockState);
            const timed = Boolean(known) && (Number(focus.quickLockUntilMs) > known.at || Web.isStrictActive(focus, known.at));
            const read = network => Clock.look(clockState, { wall: now(), ...monotonic(), timed, network });
            let result = read(undefined);
            if (result.ask && settings?.on) result = read(await Promise.resolve(deps.networkTime?.()).then(time => (Number.isFinite(time) ? time : null), () => null));
            clockState = result.state;
            if (result.changed || Math.abs(result.state.at - clockSavedAt) >= SAVE_CLOCK_MS) {
                clockSavedAt = result.state.at;
                await call(api.storage.local, 'set', { [CLOCK_KEY]: clockState });
            }
            return { now: result.nowMs, day: result.dayMs };
        }

        const siteOf = url => (/^https?:/i.test(text(url)) ? Web.parseHostAndPath(url) : null);
        const isVideoSite = host => host === 'youtu.be' || /(^|\.)youtube(kids)?\.com$/.test(host);

        /** The same target the block card on the video site asks a parent about. */
        function targetOf(decision, url) {
            const cleaned = text(decision?.matchedPattern || siteOf(url)?.host).toLowerCase()
                .split('/')[0].replace(/[^a-z0-9._-]/g, '');
            return /^[a-z0-9._-]{2,128}$/.test(cleaned) ? cleaned : (siteOf(url)?.host || '');
        }

        const groupsOf = ac => [...array(object(ac?.focusShield).appGroups), ...array(ac?.appGroups)]
            .map(Web.normalizeAppGroup).filter(group => group?.enabled);
        const groupsFor = (ac, url) => groupsOf(ac).filter(group => group.packages.some(member => Web.matchesGroupMember(url, member)));

        /** True when some rule could ever apply to [url]; only then is time spent there counted. */
        function isGoverned(ac, url) {
            return Boolean(Web.inferShortFormSurface(url)) || groupsFor(ac, url).length > 0
                || [...array(object(ac?.focusShield).websiteRules), ...array(ac?.websiteRules)]
                    .some(rule => Web.matchesPattern(url, rule?.pattern));
        }

        const surfaceKeyOf = url => {
            const inferred = Web.inferShortFormSurface(url);
            return inferred ? `${inferred.platform}.${inferred.surface}`.toLowerCase() : '';
        };

        function decide(settings, state, url, extraVideo, clock) {
            const used = Counter.usageToday(state, clock.day);
            const surface = surfaceKeyOf(url);
            return Web.evaluateWebsite(settings.appControls, url, {
                context: settings.context,
                todayScrollCount: (used.counts[surface] || 0) + (extraVideo ? 1 : 0),
                todayActiveSeconds: used.seconds[surface] || 0,
                groupUsedMinutesById: used.groups,
                nowMs: clock.now
            });
        }

        /** A parent's extra time wins over every block except Quick lock and Strict mode (askState leaves the pass out then). */
        async function withoutGrant(decision, url) {
            if (!decision) return null;
            const ask = object(await deps.askState?.(targetOf(decision, url)));
            return ask.activeGrant ? null : decision;
        }

        const settingsNow = async () => {
            const settings = object(await deps.getSettings());
            return { ...settings, profileId: text(settings.profileId) || 'default', on: Web.isEnabled(settings.appControls) };
        };

        async function checkTab(tab, minute = false) {
            const url = text(tab?.url);
            const site = siteOf(url);
            const settings = await settingsNow();
            const clock = await clockNow(settings);
            const { all, state } = await loadCounter(settings.profileId);
            let dirty = Counter.markCounting(state, settings.on, clock.day);
            if (!settings.on || !site) {
                if (dirty) await saveCounter(all, settings.profileId, state);
                return null;
            }
            const tabs = await loadTabs();
            const videoSite = isVideoSite(site.host);
            const surface = surfaceKeyOf(url);
            const usage = {};
            if (minute) {
                if (surface) Counter.add(state, clock.day, 'seconds', surface, 60);
                for (const group of groupsFor(settings.appControls, url)) Counter.add(state, clock.day, 'groups', group.id, 1);
                dirty = true;
                if (!videoSite) usage.minutes = 1;
            }
            const today = `${settings.profileId}|${Counter.dayKey(clock.day)}`;
            if (tabs.seenDay !== today) { tabs.seenDay = today; tabs.seen = []; }
            const video = tab.active === false ? null : Counter.videoOf(url);
            const videoId = video ? `${video.surface}/${video.id}` : '';
            const isNew = Boolean(video) && !tabs.seen.includes(videoId);
            const decision = await withoutGrant(decide(settings, state, url, isNew, clock), url);
            if (!decision) {
                if (isNew) {
                    Counter.add(state, clock.day, 'counts', video.surface, 1);
                    tabs.seen = [...tabs.seen, videoId].slice(-MAX_SEEN);
                    usage.videos = 1;
                    dirty = true;
                }
                const before = siteOf(tabs.allowed[tab.id])?.host;
                const governed = isGoverned(settings.appControls, url);
                if (!videoSite && governed && before !== site.host) usage.opens = 1;
                tabs.allowed[tab.id] = url;
                delete tabs.blocked[tab.id];
                await saveTabs();
            }
            if (dirty) await saveCounter(all, settings.profileId, state);
            if (Object.keys(usage).length) await deps.recordUsage?.({ target: surface || site.host, ...usage });
            if (decision && !videoSite) await block(tab, url, decision);
            return decision;
        }

        async function block(tab, url, decision) {
            const tabs = await loadTabs();
            const target = targetOf(decision, url);
            tabs.blocked[tab.id] = { url, target, decision: { ...decision, url: undefined } };
            await saveTabs();
            await deps.recordUsage?.({ target, blocks: 1 });
            const page = api.runtime.getURL(BLOCKED_PAGE);
            // A private window can refuse an extension page; an empty tab still keeps the rule.
            if (await call(api.tabs, 'update', tab.id, { url: page }) === null) await call(api.tabs, 'update', tab.id, { url: 'about:blank' });
        }

        async function frontTab() {
            const tab = array(await call(api.tabs, 'query', { active: true, lastFocusedWindow: true }))[0];
            if (!tab) return null;
            const win = tab.windowId === undefined ? null : await call(api.windows, 'get', tab.windowId);
            return win && win.focused === false ? null : tab;
        }

        async function syncAlarm(tab) {
            const settings = await settingsNow();
            const wanted = settings.on && siteOf(tab?.url) && isGoverned(settings.appControls, tab.url);
            const current = await call(api.alarms, 'get', ALARM);
            if (wanted && !current) await call(api.alarms, 'create', ALARM, { delayInMinutes: 1, periodInMinutes: 1 });
            else if (!wanted && current) await call(api.alarms, 'clear', ALARM);
        }

        /** Tells the video site's own block card, which can't see the day's count, what was decided. */
        function tellTab(tab, decision) {
            return call(api.tabs, 'sendMessage', tab.id, { action: 'FilterTube_WebControlsDecision', url: tab.url, decision: decision || null });
        }

        async function visit(tab) {
            const decision = await checkTab(tab);
            if (isVideoSite(siteOf(tab?.url)?.host || '')) await tellTab(tab, decision);
            if (tab?.active !== false) await syncAlarm(tab);
            return decision;
        }

        const onUpdated = (tabId, change, tab) => {
            if (!change?.url && change?.status !== 'loading') return Promise.resolve(null);
            return serial(() => visit({ ...tab, id: tabId, url: change.url || tab?.url }));
        };
        const onActivated = info => serial(async () => {
            const tab = await call(api.tabs, 'get', info?.tabId);
            return tab ? visit(tab) : null;
        });
        const onRemoved = tabId => serial(async () => {
            const tabs = await loadTabs();
            if (!tabs.allowed[tabId] && !tabs.blocked[tabId]) return;
            delete tabs.allowed[tabId];
            delete tabs.blocked[tabId];
            await saveTabs();
        });
        const onAlarm = alarm => (alarm?.name !== ALARM ? Promise.resolve() : serial(async () => {
            const tab = await frontTab();
            const settings = await settingsNow();
            if (tab && settings.on && siteOf(tab.url) && isGoverned(settings.appControls, tab.url)) {
                const decision = await checkTab(tab, true);
                if (isVideoSite(siteOf(tab.url).host)) await tellTab(tab, decision);
            }
            await syncAlarm(tab);
        }));

        /** The Today card: this week's counts, null where a day was not counted. */
        const today = () => serial(async () => {
            const settings = await settingsNow();
            const { day } = await clockNow(settings);
            const { all, state } = await loadCounter(settings.profileId);
            if (Counter.markCounting(state, settings.on, day)) await saveCounter(all, settings.profileId, state);
            const days = Counter.week(state, day);
            return { ok: true, counting: settings.on, today: days[6].count, days };
        });

        /** For the child's report to a parent: today's count, null when it was not counted; undefined when never used here. */
        const reportFor = profileId => serial(async () => {
            const { all, state } = await loadCounter(profileId);
            if (!all[profileId]) return undefined;
            const { day } = await clockNow(await settingsNow());
            const date = Counter.dayKey(day);
            return { date, count: Counter.countOn(state, date, day) };
        });

        /** The last 14 days for Friends, oldest first: { date, count }, count null where a day was not counted. */
        const countsFor = profileId => serial(async () => {
            const { day } = await clockNow(await settingsNow());
            const { state } = await loadCounter(profileId);
            const today = new Date(day);
            return Array.from({ length: Counter.KEEP_DAYS }, (_, i) => {
                const date = Counter.dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - Counter.KEEP_DAYS + 1 + i, 12).getTime());
                return { date, count: Counter.countOn(state, date, day) };
            });
        });

        /** The time a Quick lock or Strict mode ends on: moving the computer's clock doesn't end one early. */
        const lockTime = async () => {
            // Outside the queue and never saved: askState asks this from inside a check that holds the queue.
            if (!Clock) return now();
            const stored = clockState === undefined ? object(await call(api.storage.local, 'get', CLOCK_KEY))[CLOCK_KEY] : clockState;
            const read = network => Clock.look(stored, { wall: now(), ...monotonic(), timed: true, network });
            let result = read(undefined);
            if (result.ask) result = read(await Promise.resolve(deps.networkTime?.()).then(time => (Number.isFinite(time) ? time : null), () => null));
            return result.nowMs;
        };

        /** html/blocked.html: why this tab is blocked, or `openUrl` once nothing blocks it any more. */
        const blockedState = tabId => serial(async () => {
            const entry = (await loadTabs()).blocked[tabId];
            if (!entry) return { ok: true, decision: null };
            const settings = await settingsNow();
            const { state } = await loadCounter(settings.profileId);
            const isNew = Boolean(Counter.videoOf(entry.url));
            const clock = await clockNow(settings);
            const decision = settings.on ? await withoutGrant(decide(settings, state, entry.url, isNew, clock), entry.url) : null;
            if (!decision) return { ok: true, decision: null, openUrl: entry.url };
            const askReason = !decision.quickLockRemainingMinutes && object(settings.appControls.focusShield).openReasonPromptEnabled !== false;
            return { ok: true, decision, askReason, target: entry.target, host: siteOf(entry.url)?.host || '', ask: object(await deps.askState?.(entry.target)) };
        });

        /** "Go back": the last address this tab was allowed to show, or an empty tab. */
        const leave = tabId => serial(async () => {
            const tabs = await loadTabs();
            const url = tabs.allowed[tabId];
            delete tabs.blocked[tabId];
            delete tabs.allowed[tabId];
            await saveTabs();
            const settings = await settingsNow();
            const { state } = await loadCounter(settings.profileId);
            const clock = await clockNow(settings);
            const safe = url && !(settings.on && decide(settings, state, url, false, clock));
            await call(api.tabs, 'update', tabId, { url: safe ? url : 'about:blank' });
            return { ok: true };
        });

        function handleMessage(request, sender, { extensionPage = false, youtubeContent = false } = {}) {
            const tabId = sender?.tab?.id;
            switch (request?.action) {
                case 'FilterTube_WebControlsCheck':
                    if (!youtubeContent || !sender?.tab || sender.frameId) return Promise.resolve({ ok: false, error: 'untrusted_sender' });
                    return serial(() => checkTab(sender.tab)).then(decision => ({ ok: true, url: sender.tab.url, decision: decision || null }));
                case 'FilterTube_WebControlsToday': return extensionPage ? today() : Promise.resolve({ ok: false, error: 'untrusted_sender' });
                case 'FilterTube_WebControlsBlocked': return extensionPage && tabId ? blockedState(tabId) : Promise.resolve({ ok: false, error: 'untrusted_sender' });
                case 'FilterTube_WebControlsLeave': return extensionPage && tabId ? leave(tabId) : Promise.resolve({ ok: false, error: 'untrusted_sender' });
                default: return null;
            }
        }

        /** Rules changed: what is open right now is checked again, so a new block doesn't wait for the next page. */
        const recheck = () => serial(async () => {
            for (const tab of array(await call(api.tabs, 'query', { active: true }))) if (siteOf(tab?.url)) await visit(tab);
        });

        function install() {
            const quiet = fn => (...args) => { Promise.resolve(fn(...args)).catch(() => {}); };
            api.tabs?.onUpdated?.addListener?.(quiet(onUpdated));
            api.tabs?.onActivated?.addListener?.(quiet(onActivated));
            api.tabs?.onRemoved?.addListener?.(quiet(onRemoved));
            api.alarms?.onAlarm?.addListener?.(quiet(onAlarm));
        }

        return { install, onUpdated, onActivated, onRemoved, onAlarm, today, reportFor, countsFor, lockTime, blockedState, leave, recheck, handleMessage };
    }

    return Object.freeze({ STORE_KEY, CLOCK_KEY, SESSION_KEY, ALARM, BLOCKED_PAGE, createWebControls });
}));
