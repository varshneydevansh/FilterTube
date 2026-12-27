/* The save button on the player (Android LectureCapture.kt), isolated content world.
 * One press saves the picture on screen, its moment and what the captions showed; the video never pauses.
 * In a study round the button stays, and the last few seconds are kept in memory only, so a slide that just
 * went by can still be saved. On any other video it comes and goes with the player's own controls and nothing is kept.
 * study_overlay.js says when study starts and ends. */
(function (root) {
    'use strict';
    if (root.FilterTubeLectureCapture || !root.document || !root.FilterTubeLectureNotes) return;
    const notes = root.FilterTubeLectureNotes, doc = root.document;
    const runtime = root.browser?.runtime || root.chrome?.runtime;
    if (!['www.youtube.com', 'm.youtube.com'].includes(root.location?.hostname)) return;
    const SIDE = 1280, EVERY = 2000, KEPT = 3, SHOWN = 5000;
    let on = false, study = false, host = null, shadow = null, timer = null, captionTimer = null, hideTimer = null, busy = false, card = null;
    let frames = [], captions = [], video = '';
    let small = null, watcher = null, watched = null, ending = null;
    /** Saved on this video and still without words: offered once when it ends. */
    const wordless = new Set();

    const t = (key, fallback, values = {}) => {
        const text = root.FilterTubeAdmissionOverlay?.text?.(key, fallback) || fallback;
        return String(text).replace(/\{([a-zA-Z]+)\}/g, (all, name) => name in values ? String(values[name]) : all);
    };
    const many = (key, count, one, other) => {
        let form = count === 1 ? 'one' : 'other';
        try { form = new Intl.PluralRules(root.FilterTubeAdmissionOverlay?.getLanguage?.() || 'en').select(count); } catch (_) { }
        const fallback = count === 1 ? one : other;
        return t(`${key}.${form}`, t(`${key}.other`, fallback), { count });
    };
    const send = message => new Promise(resolve => {
        try { runtime.sendMessage(message, value => resolve(runtime.lastError ? null : value)); } catch (_) { resolve(null); }
    });
    const el = (tag, name, text) => { const node = doc.createElement(tag); if (name) node.className = name; if (text) node.textContent = text; return node; };
    const button = (name, text, press) => { const node = el('button', name, text); node.type = 'button'; node.addEventListener('click', press); return node; };

    const videoId = () => root.location.pathname === '/watch' ? new URLSearchParams(root.location.search).get('v') || '' : '';
    const player = () => doc.getElementById('movie_player') || doc.querySelector('#player-container-id .html5-video-player');
    const screen = () => player()?.querySelector('video') || null;
    const advert = () => !!player()?.classList.contains('ad-showing');
    const live = () => screen()?.duration === Infinity || !!player()?.querySelector('.ytp-time-display.ytp-live');
    /** A short opened on the full player is still a short. */
    const short = () => { const node = screen(); return !!node && node.videoHeight > node.videoWidth && node.duration <= 180; };
    /** Outside Study: any full video, for a grown-up's profile (Android LectureNotesAccess.savesOn). */
    const savesHere = () => study || root.currentSettings?.activeProfileKind === 'account' && root.currentSettings.enabled !== false && !short();
    /** Never an advert, and never a frame that isn't there yet. */
    const ready = node => !!node && node.readyState >= 2 && node.videoWidth > 0 && !advert();

    function draw(canvas) {
        const node = screen();
        if (!ready(node)) return null;
        const scale = Math.min(1, SIDE / Math.max(node.videoWidth, node.videoHeight));
        canvas.width = Math.max(1, Math.round(node.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(node.videoHeight * scale));
        try {
            canvas.getContext('2d', { alpha: false }).drawImage(node, 0, 0, canvas.width, canvas.height);
            small ||= doc.createElement('canvas');
            small.width = 64; small.height = 36;
            const brush = small.getContext('2d', { willReadFrequently: true });
            brush.drawImage(canvas, 0, 0, 64, 36);
            const tiles = brush.getImageData(0, 0, 64, 36).data;
            return notes.isBlack(tiles) ? null : { canvas, tiles, atMs: Math.max(0, Math.round(node.currentTime * 1000)), videoId: videoId() };
        } catch (_) { return null; } // A protected picture: the browser refuses, so there is nothing to save.
    }

    function fresh() { video = videoId(); frames = []; captions = []; wordless.clear(); }
    /** Three frames, two seconds apart, in the same three canvases. Rests while paused, hidden or already open. */
    function keep() {
        if (doc.hidden || card || screen()?.paused) return;
        if (video !== videoId()) fresh();
        const spare = frames.length >= KEPT ? frames.shift().canvas : doc.createElement('canvas');
        const frame = draw(spare);
        if (frame) frames.push(frame);
    }
    function listen() {
        if (doc.hidden) return;
        const text = Array.from(player()?.querySelectorAll('.ytp-caption-segment') || [], node => node.textContent).join(' ').trim();
        if (!text || captions[captions.length - 1]?.text === text) return;
        captions.push({ atMs: Math.round((screen()?.currentTime || 0) * 1000), text });
        if (captions.length > 40) captions.shift();
    }

    async function picture(frame) {
        for (const quality of [0.88, 0.7]) {
            const url = frame.canvas.toDataURL('image/jpeg', quality);
            if (url.length * 3 / 4 < notes.MAX_PICTURE) return url;
        }
        return null;
    }
    const lecture = () => ({
        title: (doc.querySelector('ytd-watch-metadata h1, h1.title, .slim-video-information-title')?.textContent || doc.title.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '')).trim(),
        channel: (doc.querySelector('ytd-watch-metadata ytd-channel-name a, #owner ytd-channel-name a, .slim-owner-channel-name')?.textContent || '').trim()
    });
    async function store(frame, id) {
        const url = frame.canvas ? await picture(frame) : null;
        if (frame.canvas && !url || frame.videoId !== videoId()) return null;
        return send({ action: 'FilterTube_LectureSave', id, videoId: frame.videoId, atMs: frame.atMs, live: live(), ...lecture(),
            ...(url ? { picture: url, width: frame.canvas.width, height: frame.canvas.height } : {}) });
    }
    /** The words arrive a little after the picture: once they have been said. */
    function addWords(id, atMs, forVideo) {
        // Outside Study nothing listens beforehand: only from the press until its words have been said.
        if (!study) { listen(); root.clearInterval(captionTimer); captionTimer = root.setInterval(listen, 500); }
        root.setTimeout(() => {
            if (!study) root.clearInterval(captionTimer);
            const said = forVideo === videoId() || forVideo === video ? notes.said(captions, atMs) : '';
            if (said) void send({ action: 'FilterTube_LectureEdit', id, change: { said } });
        }, 6000);
    }

    async function save() {
        const node = screen();
        if (busy || !node || advert()) return;
        if (video !== videoId()) fresh();
        // Without a picture (a protected video) the moment and its words are still saved.
        const frame = draw(doc.createElement('canvas')) || { canvas: null, tiles: null, atMs: Math.max(0, Math.round(node.currentTime * 1000)), videoId: videoId() };
        busy = true;
        // What was on screen before, without the pictures that show the same slide.
        const earlier = [];
        if (frame.canvas) for (const old of frames.slice().reverse()) {
            if (old.videoId === frame.videoId && old.atMs < frame.atMs && ![frame, ...earlier].some(seen => notes.sameSlide(seen.tiles, old.tiles))) earlier.push(old);
        }
        const done = await store(frame);
        busy = false;
        if (!done?.ok) return say(t('lecture.notSaved', 'That didn\'t save. Check free space and try again.'));
        frames = []; // The card keeps these canvases; the next ones are new.
        addWords(done.id, frame.atMs, frame.videoId);
        wordless.add(done.id);
        if (done.noRoom) frame.canvas = null;
        preview({ note: done.noRoom ? t('lecture.lowSpace', 'Saved without a picture. Your storage is nearly full.')
            : frame.canvas ? '' : t('lecture.noPicture', 'Saved without a picture. This video doesn\'t allow one.'), id: done.id, count: done.count, frame, earlier, hard: false, line: '' });
    }

    const STYLE = `
      :host { all: initial; position: absolute; inset: 0; z-index: 60; pointer-events: none; font: 500 14px/1.4 Roboto, system-ui, sans-serif; color: #fff; }
      * { box-sizing: border-box; font: inherit; }
      button { pointer-events: auto; cursor: pointer; border: 0; color: inherit; }
      button:focus-visible, textarea:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
      .take { position: absolute; inset-inline-end: 16px; top: 50%; margin-top: -24px; width: 48px; height: 48px; border-radius: 50%; display: grid; place-items: center;
        background: rgba(20, 18, 16, .62); opacity: .5; transition: opacity 140ms ease-out, transform 100ms ease-out; }
      .take:hover, .take:focus-visible, .take.done { opacity: 1; }
      .take.away:not(:focus-visible) { opacity: 0; pointer-events: none; }
      .take:active { transform: scale(.94); }
      .take svg { width: 24px; height: 24px; }
      .tip, .look, .card { position: absolute; inset-inline-end: 76px; top: 50%; pointer-events: auto; background: rgba(20, 18, 16, .92); border-radius: 14px; }
      .tip { transform: translateY(-50%); padding: 10px 14px; max-width: 260px; }
      .look { transform: translateY(-50%); padding: 6px; display: flex; align-items: center; gap: 10px; text-align: start; }
      .look canvas { width: 112px; border-radius: 9px; display: block; }
      .look span { padding-inline-end: 10px; }
      .card { transform: translateY(-50%); width: 300px; max-height: calc(100% - 90px); overflow: auto; padding: 12px; display: grid; gap: 10px; }
      .card > canvas { width: 100%; border-radius: 9px; display: block; }
      .top { display: flex; align-items: center; justify-content: space-between; }
      .shut { background: none; width: 32px; height: 32px; border-radius: 50%; font-size: 20px; line-height: 1; }
      .before { display: flex; gap: 8px; }
      .before button { flex: 1; padding: 0; background: none; font-size: 12px; text-align: start; }
      .before canvas { width: 100%; border-radius: 7px; display: block; margin-bottom: 4px; }
      .row { display: flex; gap: 8px; flex-wrap: wrap; }
      .pill { min-height: 36px; padding: 0 14px; border-radius: 18px; background: rgba(255, 255, 255, .14); }
      .pill[aria-pressed=true] { background: #EF9F27; color: #2b1a02; }
      .pill.main { background: #fff; color: #1b1a18; }
      textarea { pointer-events: auto; width: 100%; min-height: 64px; resize: none; border: 0; border-radius: 10px; padding: 10px; background: #fff; color: #1b1a18; font-size: 15px; }
      [hidden] { display: none !important; }
      @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }`;
    const ICON = 'M3.2 8.4V6.6C3.2 5.3 4.2 4.4 5.4 4.4H7.6M16.4 4.4h2.2C19.8 4.4 20.8 5.3 20.8 6.6V8.4M20.8 15.6v1.8C20.8 18.7 19.8 19.6 18.6 19.6H16.4M7.6 19.6H5.4C4.2 19.6 3.2 18.7 3.2 17.4V15.6M12 8.6v6.8M8.6 12h6.8';

    function mount() {
        const target = player();
        if (!on || !target || !videoId() || !savesHere()) return unmount();
        if (host?.isConnected && host.parentNode === target) return;
        unmount();
        host = el('div'); host.id = 'filtertube-lecture-capture';
        // Typing a line must not press the player's keys, and a click here must not pause the lecture.
        for (const type of ['keydown', 'keyup', 'keypress', 'click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend']) host.addEventListener(type, event => event.stopPropagation());
        shadow = host.attachShadow({ mode: 'closed' });
        const take = button('take', '', save);
        take.setAttribute('aria-label', t('lecture.capture', 'Save this moment')); take.title = take.getAttribute('aria-label');
        const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
        svg.setAttribute('viewBox', '0 0 24 24'); path.setAttribute('d', ICON);
        for (const [key, value] of [['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) path.setAttribute(key, value);
        svg.appendChild(path); take.appendChild(svg);
        shadow.append(el('style', '', STYLE), take, el('div', 'at'));
        host.dir = root.FilterTubeAdmissionOverlay?.getDirection?.() || 'ltr';
        target.appendChild(host);
        watcher = new root.MutationObserver(follow);
        watcher.observe(target, { attributes: true, attributeFilter: ['class'] });
        watched = doc.getElementById('player-control-overlay');
        if (watched) watcher.observe(watched, { attributes: true, attributeFilter: ['class'] });
        ending = event => { if (event.target === screen() && !advert()) offerWords(); };
        target.addEventListener('ended', ending, true);
        follow();
        void Promise.resolve(root.FilterTubeAdmissionOverlay?.loadLocale?.()).then(() => { take.title = t('lecture.capture', 'Save this moment'); take.setAttribute('aria-label', take.title); if (host) host.dir = root.FilterTubeAdmissionOverlay?.getDirection?.() || 'ltr'; }).catch(() => {});
    }
    /** Outside Study the button belongs to the player's controls. Over an advert it has no place at all. */
    function follow() {
        const away = advert() || !study && (watched ? !watched.classList.contains('fadein') : !!player()?.classList.contains('ytp-autohide'));
        shadow?.querySelector('.take')?.classList.toggle('away', away);
    }
    /** The video is over: one quiet way to add words to what was saved without any. */
    function offerWords() {
        if (!wordless.size || card || video !== videoId()) return;
        const id = videoId(), text = t('lecture.noWords', 'No words yet: {count}', { count: wordless.size });
        wordless.clear();
        show(button('tip', text, () => { show(null); void send({ action: 'FilterTube_LectureOpen', videoId: id, wordless: true }); }), 12000);
    }
    function unmount() { root.clearTimeout(hideTimer); watcher?.disconnect(); if (ending) host?.parentNode?.removeEventListener('ended', ending, true); watcher = watched = ending = null; host?.remove(); host = null; shadow = null; card = null; }

    function show(node, forMs) {
        root.clearTimeout(hideTimer);
        shadow?.querySelector('.at')?.replaceChildren(...(node ? [node] : []));
        if (forMs) hideTimer = root.setTimeout(() => show(null), forMs);
    }
    function say(text) { const tip = el('div', 'tip', text); tip.setAttribute('role', 'status'); show(tip, SHOWN); }
    function copy(canvas) { const out = doc.createElement('canvas'); out.width = canvas.width; out.height = canvas.height; out.getContext('2d').drawImage(canvas, 0, 0); return out; }

    /** Beside the button for a moment; a press opens the slide. */
    function preview(slide) {
        if (!shadow) return;
        const look = button('look', '', () => open(slide));
        const words = t('lecture.savedAt', 'Saved, {time}', { time: notes.time(slide.frame.atMs) });
        look.setAttribute('aria-label', `${words}. ${t('lecture.openSlide', 'Open this note')}`);
        look.append(...[slide.frame.canvas, el('span', '', slide.note ? `${words}. ${slide.note}` : words)].filter(Boolean));
        show(look, SHOWN);
    }

    function open(slide) {
        card = slide;
        const box = el('div', 'card');
        box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', t('lecture.openSlide', 'Open this note'));
        const close = () => { card = null; show(null); };
        box.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); close(); shadow?.querySelector('.take')?.focus(); } });
        const top = el('div', 'top'), shut = button('shut', '×', close);
        shut.setAttribute('aria-label', t('dashboard.modal.close', 'Close'));
        top.append(el('strong', '', t('lecture.savedAt', 'Saved, {time}', { time: notes.time(slide.frame.atMs) })), shut);
        box.append(...[top, slide.frame.canvas].filter(Boolean));
        if (slide.earlier.length) {
            const before = el('div', 'before');
            for (const frame of slide.earlier) {
                const pick = button('', '', async () => {
                    const done = await store(frame, slide.id);
                    if (!done?.ok) return say(t('lecture.notSaved', 'That didn\'t save. Check free space and try again.'));
                    addWords(slide.id, frame.atMs, frame.videoId);
                    open({ ...slide, frame, earlier: slide.earlier.filter(item => item !== frame).concat(slide.frame).sort((a, b) => b.atMs - a.atMs) });
                });
                const gap = Math.round((slide.frame.atMs - frame.atMs) / 1000);
                pick.append(copy(frame.canvas), gap > 0 ? many('lecture.secondsEarlier', gap, '{count} second earlier', '{count} seconds earlier') : notes.time(frame.atMs));
                before.appendChild(pick);
            }
            box.appendChild(before);
        }
        const row = el('div', 'row'), hard = button('pill', t('lecture.markHard', 'Didn\'t understand'), async () => {
            const result = await send({ action: 'FilterTube_LectureEdit', id: slide.id, change: { hard: !slide.hard } });
            if (result?.ok) { slide.hard = result.slide.hard; hard.setAttribute('aria-pressed', String(slide.hard)); }
        });
        hard.setAttribute('aria-pressed', String(slide.hard));
        const write = el('div'), field = el('textarea'); write.hidden = true; write.style.display = 'grid'; write.style.gap = '8px';
        field.placeholder = t('lecture.lineHint', 'Say it in your own words'); field.maxLength = notes.MAX_LINE; field.value = slide.line;
        field.setAttribute('aria-label', t('lecture.lineTitle', 'Your line'));
        const add = button('pill', slide.line || t('lecture.addLine', 'Add a line'), () => { write.hidden = !write.hidden; if (!write.hidden) field.focus(); });
        write.append(field, button('pill main', t('lecture.lineSave', 'Save line'), async () => {
            const result = await send({ action: 'FilterTube_LectureEdit', id: slide.id, change: { line: field.value } });
            if (result?.ok) { slide.line = result.slide.line; if (slide.line) wordless.delete(slide.id); else wordless.add(slide.id); add.textContent = slide.line || t('lecture.addLine', 'Add a line'); write.hidden = true; add.focus(); }
        }));
        row.append(...(study || slide.hard ? [hard, add] : [add]));
        box.append(row, write, button('pill', t('lecture.count', 'Notes: {count}', { count: slide.count }),
            () => { void send({ action: 'FilterTube_LectureOpen', videoId: slide.frame.videoId }); }));
        show(box);
        shut.focus({ preventScroll: true });
    }

    function setState(state) {
        const round = state?.state === 'STUDY', next = !round || state.lectureSlides !== false;
        if (next === on && round === study) { if (on) mount(); return; }
        on = next; study = round;
        root.clearInterval(timer); root.clearInterval(captionTimer);
        frames = []; captions = [];
        unmount();
        if (!on) return;
        mount();
        const buffer = study && !(root.navigator.deviceMemory < 2);
        timer = root.setInterval(() => { if (doc.hidden) return; mount(); if (buffer) keep(); }, EVERY);
        if (study) captionTimer = root.setInterval(listen, 500);
    }
    root.FilterTubeLectureCapture = Object.freeze({ setState });
}(typeof globalThis !== 'undefined' ? globalThis : this));
