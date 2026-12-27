/* Lecture notes in the worker: moments saved from a video, per profile (Android LectureSlideStore, LectureCapture).
 * Words live in storage as the backup section itself; pictures live in IndexedDB. A page can save a slide and edit
 * the ones it just saved; only FilterTube's own pages can read them. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FilterTubeLectureNotesBackground = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const KEY = 'ftLectureNotesV1', NOTES_KEY = 'ftSavedVideoNotesV1', PREFIX = 'FilterTube_Lecture';
    const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

    function create({ api, notes, pictures, getStudyState, getSettings, profileAuthorized, now = Date.now, randomId = () => crypto.randomUUID() }) {
        let line = Promise.resolve();
        /** One change at a time: two tabs saving together never lose a slide. */
        const inOrder = work => { const run = line.then(work, work); line = run.catch(() => {}); return run; };
        const get = keys => new Promise((resolve, reject) => api.storage.local.get(keys, value => api.runtime.lastError ? reject(Error('storage')) : resolve(value || {})));
        const set = value => new Promise((resolve, reject) => api.storage.local.set(value, () => api.runtime.lastError ? reject(Error('storage')) : resolve()));

        async function read() {
            const raw = (await get([KEY]))[KEY];
            return typeof raw === 'string' ? notes.decode(JSON.parse(raw)) : Object.create(null);
        }
        const write = all => set({ [KEY]: JSON.stringify(notes.encode(all)) });

        async function current() {
            const tree = object((await get(['ftProfilesV4'])).ftProfilesV4), id = tree.activeProfileId;
            if (typeof id !== 'string' || !id) throw Error('no_profile');
            return { id, child: object(object(tree.profiles)[id]).type === 'child' };
        }
        const active = async () => (await current()).id;
        /** The video open in the tab now; the sender's address can be the one the page first loaded with. */
        async function videoIn(sender) {
            if (sender?.frameId !== 0 || !Number.isInteger(sender?.tab?.id)) return null;
            const tab = await new Promise(resolve => api.tabs.get(sender.tab.id, value => resolve(api.runtime.lastError ? null : value)));
            try {
                const url = new URL(tab?.url || '');
                return url.protocol === 'https:' && ['www.youtube.com', 'm.youtube.com'].includes(url.hostname) && url.pathname === '/watch' ? url.searchParams.get('v') : null;
            } catch (_) { return null; }
        }
        /** The topic the title names, else the pack being studied. */
        function subjectOf(title, state) {
            const running = (Array.isArray(state.packs) ? state.packs : []).filter(pack => (state.packIds || []).includes(pack.id));
            const say = pack => pack.shortName || pack.names?.en || '';
            const text = ` ${String(title).toLowerCase()} `;
            for (const pack of running) {
                for (const chip of Array.isArray(pack.chips) ? pack.chips : []) {
                    const label = typeof chip === 'string' ? chip : chip?.label || chip?.names?.en || '';
                    if (label.length > 2 && text.includes(label.toLowerCase())) return label;
                }
            }
            return running.length ? say(running[0]) : '';
        }

        async function save(request, sender) {
            const state = await getStudyState();
            const profile = await current(), study = state?.state === 'STUDY';
            // In a round the Study switch decides; outside one, any full video, but never a child's profile (Android LectureNotesAccess.savesOn).
            if (study ? object(object(state.study).focus).slides === false : profile.child) throw Error('not_here');
            const videoId = await videoIn(sender);
            if (!videoId || videoId !== request.videoId || !Number.isFinite(request.atMs)) throw Error('not_this_video');
            const profileId = profile.id;
            // Without a picture (a protected video) the moment and its words are still saved.
            const match = !request.picture && !request.id ? null : /^data:(image\/(?:jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(request.picture || ''));
            if ((request.picture || request.id) && (!match || match[2].length * 3 / 4 > notes.MAX_PICTURE)) throw Error('no_picture');
            const bytes = match && Uint8Array.from(atob(match[2]), c => c.charCodeAt(0));
            const wanted = bytes && { sha256: await pictures.hash(bytes), w: request.width, h: request.height, bytes: bytes.length, type: match[1] };
            return inOrder(async () => {
                const all = await read(), mine = all[profileId] || [];
                const old = request.id ? mine.find(slide => slide.id === request.id && slide.videoId === videoId && !slide.deleted) : null;
                if (request.id && !old) throw Error('gone');
                // The picture first: a slide never points at one that isn't there. With no room for it, the words still save.
                let pic = wanted;
                if (wanted) try { await pictures.put(wanted.sha256, bytes); } catch (error) { if (old) throw error; pic = null; }
                const slide = old ? notes.edit(old, { pic, atMs: request.atMs, ...('said' in request ? { said: request.said } : {}) }, now())
                    : notes.create({ id: randomId(), videoId, title: request.title, channel: request.channel, subject: study ? subjectOf(request.title, state) : '', atMs: request.atMs, pic, now: now(), study, live: request.live === true });
                if (!slide) throw Error('invalid');
                all[profileId] = [...mine.filter(item => item.id !== slide.id), slide];
                await write(all);
                if (old) await dropUnused(all, old.pic?.sha256);
                return { ok: true, id: slide.id, atMs: slide.atMs, noRoom: !!wanted && !pic, count: all[profileId].filter(item => item.videoId === videoId && !item.deleted).length };
            });
        }

        async function dropUnused(all, sha) {
            if (sha && !Object.values(all).some(list => list.some(slide => slide.pic?.sha256 === sha))) await pictures.remove(sha).catch(() => {});
        }

        /** line, said, hard, dueDay, or deleted. Pages pass their video, so they reach only its slides. */
        async function edit(request, sender, extensionPage) {
            const videoId = extensionPage ? null : await videoIn(sender);
            if (!extensionPage && !videoId) throw Error('not_this_video');
            const profileId = await active();
            if (extensionPage && !await profileAuthorized(profileId)) throw Error('profile_locked');
            const change = {};
            for (const key of ['line', 'said', 'hard', ...(extensionPage ? ['dueDay', 'deleted'] : [])]) if (key in object(request.change)) change[key] = request.change[key];
            return inOrder(async () => {
                const all = await read(), mine = all[profileId] || [];
                const old = mine.find(slide => slide.id === request.id && slide.v === 1 && !slide.deleted && (!videoId || slide.videoId === videoId));
                const slide = old && notes.edit(old, change, now());
                if (!slide) throw Error('gone');
                all[profileId] = mine.map(item => item.id === slide.id ? slide : item);
                await write(all);
                if (slide.deleted) await dropUnused(all, old.pic?.sha256);
                return { ok: true, slide };
            });
        }

        /** The profile's lectures, without the ones its filters block (those are counted, not named). */
        async function list() {
            const profileId = await active();
            if (!await profileAuthorized(profileId)) return { ok: false, error: 'profile_locked' };
            const slides = (await read())[profileId] || [];
            const typed = {};
            try {
                for (const row of JSON.parse((await get([NOTES_KEY]))[NOTES_KEY] || '{}').entries || []) {
                    if (row.profileId === profileId) typed[row.videoId] = row.versions.map(version => version.text).filter(Boolean).join('\n\n');
                }
            } catch (_) { /* The slides still open when a typed note can't be read. */ }
            const lectures = notes.lectures(slides, typed), settings = object(await getSettings());
            const shown = lectures.filter(lecture => !blocked(lecture, settings));
            return { ok: true, profileId, lectures: shown, hidden: lectures.length - shown.length };
        }

        /** The one rule: what a filter hides is hidden here too. */
        function blocked(lecture, settings) {
            if (settings.enabled === false || settings.listMode === 'whitelist' && settings.listLayered !== true) return false;
            const words = `${lecture.title}\n${lecture.channel}`;
            const name = lecture.channel.trim().toLowerCase();
            return (Array.isArray(settings.filterKeywords) ? settings.filterKeywords : []).some(rule => {
                try { return !!rule?.pattern && new RegExp(rule.pattern, String(rule.flags || 'i').replace(/[gy]/g, '')).test(words); } catch (_) { return false; }
            }) || !!name && (Array.isArray(settings.filterChannels) ? settings.filterChannels : []).some(rule =>
                [rule, rule?.name, rule?.handle, rule?.handleDisplay].some(value => typeof value === 'string' && value.trim().toLowerCase() === name));
        }

        async function count(request) {
            const mine = (await read())[await active()] || [];
            const shown = mine.filter(slide => slide.v === 1 && !slide.deleted);
            const latest = shown.reduce((best, slide) => !best || slide.createdMs > best.createdMs ? slide : best, null);
            return { ok: true, count: request.videoId ? shown.filter(slide => slide.videoId === request.videoId).length : shown.length, title: latest?.title || '' };
        }

        function handleMessage(request, sender, { extensionPage, youtubeContent }) {
            const action = String(request?.action || '');
            if (!action.startsWith(PREFIX)) return null;
            const run = () => {
                if (action === `${PREFIX}Save` && youtubeContent) return save(request, sender);
                if (action === `${PREFIX}Edit` && (extensionPage || youtubeContent)) return edit(request, sender, extensionPage === true);
                if (extensionPage && action === `${PREFIX}List`) return list();
                if (extensionPage && action === `${PREFIX}Count`) return count(request);
                if ((youtubeContent || extensionPage) && action === `${PREFIX}Open`) {
                    if (!/^[A-Za-z0-9_-]{11}$/.test(request.videoId)) throw Error('not_this_video');
                    api.tabs.create({ url: api.runtime.getURL(`html/lecture-notes.html?v=${request.videoId}${request.wordless === true ? '&blank=1' : ''}`) });
                    return { ok: true };
                }
                throw Error('not_allowed');
            };
            return Promise.resolve().then(run).catch(error => ({ ok: false, error: String(error?.message || 'lecture_failed') }));
        }
        return Object.freeze({ handleMessage, blocked, subjectOf });
    }
    return Object.freeze({ KEY, create });
}));
