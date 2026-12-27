/* My notes (Android LectureNotesActivity.kt): find a lecture, read its slides, revise, and make a file. */
(async function (root) {
    'use strict';
    const api = root.browser?.runtime ? root.browser : root.chrome;
    const notes = root.FilterTubeLectureNotes, files = root.FilterTubeLectureFiles, pictures = root.FilterTubeLecturePictures;
    const doc = root.document, main = doc.getElementById('notes'), toastNode = doc.getElementById('toast');
    const ui = root.FilterTubeUiLocalization;
    let blankOnly = new URLSearchParams(root.location.search).has('blank');
    let lectures = [], all = [], hidden = 0, query = '', pick = {}, open = new URLSearchParams(root.location.search).get('v'), seek = null, toastTimer = null;
    const urls = new Map();

    const t = (key, values) => { try { return ui.text(`lecture.${key}`, values); } catch (_) { return ''; } };
    const many = (key, count) => { let form = 'other'; try { form = new Intl.PluralRules(ui.locale).select(count); } catch (_) { } return t(`${key}.${form}`, { count }); };
    const send = message => new Promise(resolve => api.runtime.sendMessage(message, value => resolve(api.runtime.lastError ? null : value)));
    function el(tag, name, ...content) { const node = doc.createElement(tag); if (name) node.className = name; node.append(...content.filter(item => item !== null && item !== '')); return node; }
    function button(text, name, press) { const node = el('button', name, text); node.type = 'button'; node.addEventListener('click', press); return node; }
    function toast(text) { toastNode.textContent = text; toastNode.hidden = false; root.clearTimeout(toastTimer); toastTimer = root.setTimeout(() => { toastNode.hidden = true; }, 5000); }
    const count = lecture => { const slides = t('count', { count: lecture.slides.length }); return lecture.hard ? t('slidesHard', { slides, count: lecture.hard }) : slides; };
    const day = (shift = 0) => { const at = new Date(); at.setDate(at.getDate() + shift); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; };
    const name = lecture => lecture.title || t('untitled');

    async function url(pic) {
        if (!pic) return '';
        if (!urls.has(pic.sha256)) {
            const bytes = await pictures.get(pic.sha256).catch(() => null);
            if (!bytes) return '';
            urls.set(pic.sha256, URL.createObjectURL(new Blob([bytes], { type: pic.type })));
        }
        return urls.get(pic.sha256);
    }
    function shot(slide, eager = false) {
        const img = el('img', 'shot');
        img.alt = t('slideAt', { time: notes.time(slide.atMs) }); img.loading = eager ? 'eager' : 'lazy';
        img.ready = url(slide.pic).then(src => { if (src) { img.src = src; return img.decode().catch(() => {}); } });
        return img;
    }

    async function load() {
        const result = await send({ action: 'FilterTube_LectureList' });
        if (!result?.ok) {
            // Behind the profile's PIN: the dashboard is where it is typed.
            root.location.replace(api.runtime.getURL('html/tab-view.html'));
            return false;
        }
        lectures = result.lectures; hidden = result.hidden;
        all = lectures.flatMap(lecture => lecture.slides);
        return true;
    }
    async function change(slide, values) {
        const result = await send({ action: 'FilterTube_LectureEdit', id: slide.id, change: values });
        if (!result?.ok) { toast(t('notSaved')); return false; }
        const lecture = lectures.find(item => item.videoId === slide.videoId);
        lecture.slides = result.slide.deleted ? lecture.slides.filter(item => item.id !== slide.id) : lecture.slides.map(item => item.id === slide.id ? result.slide : item);
        lecture.hard = lecture.slides.filter(item => item.hard).length;
        lecture.wordless = lecture.slides.filter(notes.blank).length;
        lectures = lectures.filter(item => item.slides.length);
        all = lectures.flatMap(item => item.slides);
        return result.slide;
    }

    function top(title, back) {
        doc.title = title;
        const head = el('div', 'top');
        if (back) { const go = button('←', 'back noprint', back); go.setAttribute('aria-label', t('allNotes')); head.append(go); }
        head.append(el('h1', '', title));
        return head;
    }
    function empty(picture, title, body) {
        const img = el('img'); img.src = `../assets/images/mascots/${picture}`; img.alt = '';
        return el('div', 'empty', img, el('h2', '', title), el('p', 'soft', body));
    }
    function go(videoId, slideId = null, blank = false) {
        open = videoId; blankOnly = blank; seek = slideId;
        root.history.pushState(null, '', videoId ? `?v=${videoId}` : root.location.pathname);
        draw(); if (!slideId) root.scrollTo(0, 0);
    }

    // ---- The list ----
    function drawList() {
        const results = el('div', 'list');
        if (!lectures.length) {
            main.replaceChildren(top(t('myNotes')), empty('kriti_notebook.webp', t('emptyTitle'), t('emptyBody')), ...(hidden ? [el('p', 'soft', t('someHidden'))] : []));
            return;
        }
        const search = el('input'); search.type = 'search'; search.placeholder = t('search'); search.value = query; search.setAttribute('aria-label', t('search'));
        search.addEventListener('input', () => { query = search.value; fill(); });
        const chips = el('div', 'chips'), hard = all.filter(slide => slide.hard).length;
        const chip = (text, value) => {
            const node = button(text, 'chip', () => { pick = value; chips.querySelectorAll('.chip').forEach(item => item.setAttribute('aria-pressed', String(item === node))); fill(); });
            node.setAttribute('aria-pressed', String(JSON.stringify(value) === JSON.stringify(pick)));
            chips.append(node);
        };
        chip(t('all'), {});
        if (hard) chip(t('hardCount', { count: hard }), { hard: true });
        const blank = all.filter(notes.blank).length;
        if (blank) chip(t('noWords', { count: blank }), { wordless: true });
        const subjects = notes.subjects(lectures);
        if (subjects.length > 1) subjects.forEach(subject => chip(subject, { subject }));
        const waiting = notes.due(all, day()).length;
        main.replaceChildren(top(t('myNotes')), search, chips, ...(waiting ? [el('div', '', button(many('reviseCount', waiting), 'btn-primary', revise))] : []), results);

        function fill() {
            const found = notes.find(lectures, query, pick), searching = !!query.trim() || !!pick.hard || !!pick.wordless;
            results.replaceChildren();
            if (!found.length) return results.append(empty('kriti_magnifier.webp', t('noneTitle'), t('noneBody')));
            const named = found.some(lecture => lecture.subject);
            for (const subject of new Set(found.map(lecture => lecture.subject))) {
                if (named) results.append(el('h2', '', subject || t('other')));
                for (const lecture of found.filter(item => item.subject === subject)) {
                    const first = lecture.slides[0], whole = lectures.find(item => item.videoId === lecture.videoId);
                    const pictured = searching ? first : lecture.slides.filter(slide => slide.pic).pop();
                    results.append(((row) => { if (pictured?.pic) row.prepend(shot(pictured)); return row; })(
                        button(el('span', '', el('strong', '', name(lecture)), el('span', 'soft', [lecture.channel, count(whole)].filter(Boolean).join(' · ')),
                            searching ? el('span', 'soft', el('br'), `${notes.time(first.atMs)}  ${excerpt(first)}`) : ''), 'lecture paper', () => go(lecture.videoId, searching ? first.id : null, !!pick.wordless))));
                }
            }
            if (hidden) results.append(el('p', 'soft', t('someHidden')));
            if (!searching && !pick.subject) results.append(backup());
        }
        fill();
    }
    /** The words around the one searched for. */
    function excerpt(slide) {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        const text = ([slide.line, slide.said].find(part => words.some(word => part.toLowerCase().includes(word))) || slide.line || slide.said).replace(/\n/g, ' ');
        const at = Math.min(...words.map(word => text.toLowerCase().indexOf(word)).filter(index => index >= 0), Infinity);
        const start = Number.isFinite(at) && at > 30 ? text.indexOf(' ', at - 30) + 1 : 0;
        const cut = text.slice(start > at ? at : start);
        return `${start ? '…' : ''}${cut.slice(0, 140)}${cut.length > 140 ? '…' : ''}`;
    }

    // ---- One lecture ----
    function drawLecture(lecture) {
        const holder = el('div', 'list');
        const choices = el('div', 'files paper noprint'); choices.hidden = true;
        for (const [title, body, make] of [['PDF', t('filePdfBody'), pdf], ['Word', t('fileWordBody'), word]]) {
            choices.append(button(el('span', '', el('strong', '', title), el('span', 'soft', el('br'), body)), '', () => { choices.hidden = true; save.setAttribute('aria-expanded', 'false'); void make(lecture); }));
        }
        const save = button(t('saveFile'), 'btn-secondary noprint', () => { choices.hidden = !choices.hidden; save.setAttribute('aria-expanded', String(!choices.hidden)); });
        save.setAttribute('aria-expanded', 'false');
        const about = el('p', 'soft', [lecture.channel, count(lecture)].filter(Boolean).join(' · '));
        main.replaceChildren(top(name(lecture), () => go(null)), about, el('div', 'noprint', save), choices,
            ...(lecture.note ? [el('section', 'slide paper', el('b', 'soft', t('typedNote')), el('p', 'line', lecture.note))] : []), holder);
        const cards = () => holder.replaceChildren(...lecture.slides.filter(slide => !blankOnly || notes.blank(slide)).map(slideCard));
        // What still needs words, on its own: writing them takes each note off this list.
        if (!lecture.wordless) blankOnly = false;
        if (blankOnly || lecture.wordless && lecture.wordless < lecture.slides.length) {
            const chips = el('div', 'chips noprint');
            for (const [text, on] of [[t('all'), false], [t('noWords', { count: lecture.wordless }), true]]) {
                const chip = button(text, 'chip', () => { blankOnly = on; chips.querySelectorAll('.chip').forEach(item => item.setAttribute('aria-pressed', String(item === chip))); cards(); });
                chip.setAttribute('aria-pressed', String(on === blankOnly)); chips.append(chip);
            }
            holder.before(chips);
        }
        cards();
        const target = seek && holder.querySelector(`[data-id="${seek}"]`); seek = null;
        target?.scrollIntoView({ block: 'center' });
    }
    function play(slide) {
        const link = el('a', 'play', t('playFrom', { time: notes.time(slide.atMs) }));
        link.href = notes.link(slide); link.target = '_blank'; link.rel = 'noopener';
        return link;
    }
    /** Changing one slide redraws that card alone. */
    function slideCard(slide) {
        const card = el('article', 'slide paper'); card.dataset.id = slide.id;
        const replace = next => { const node = slideCard(next); card.replaceWith(node); return node; };
        const line = slide.line ? el('p', 'line', slide.line) : '';
        const field = el('textarea'); field.maxLength = notes.MAX_LINE; field.value = slide.line; field.placeholder = t('lineHint'); field.setAttribute('aria-label', t('lineTitle'));
        const write = el('div', 'list noprint', field, el('div', '', button(t('lineSave'), 'btn-primary', async () => { const next = await change(slide, { line: field.value }); if (next) replace(next).querySelector('.write').focus(); })));
        write.hidden = true;
        const hard = button(t('markHard'), 'chip hard', async () => { const next = await change(slide, { hard: !slide.hard }); if (next) (node => (node.querySelector('.hard') || node.querySelector('.write')).focus())(replace(next)); });
        hard.setAttribute('aria-pressed', String(slide.hard));
        const remove = button('×', 'quiet end', async () => {
            if (!root.confirm(t('deleteSlide', { time: notes.time(slide.atMs) }))) return;
            if (!await change(slide, { deleted: true })) return;
            card.remove(); toast(t('deleted'));
            if (!lectures.some(item => item.videoId === slide.videoId)) go(null);
        });
        remove.setAttribute('aria-label', t('deleteSlide', { time: notes.time(slide.atMs) }));
        card.append(...[slide.pic ? shot(slide) : '', el('div', 'row', play(slide), slide.hard ? el('span', 'soft', t('markedHard')) : ''), slide.live ? el('p', 'soft', t('live')) : '', line,
            slide.said ? el('p', 'said soft', el('b', '', t('teacherSaid')), slide.said) : '', write,
            el('div', 'row noprint', notes.inStudy(slide) || slide.hard ? hard : '', button(slide.line ? t('lineTitle') : t('addLine'), 'chip write', () => { write.hidden = !write.hidden; if (!write.hidden) field.focus(); }), remove)].filter(Boolean));
        return card;
    }

    // ---- Revise ----
    function revise() {
        const waiting = notes.due(all, day()); let index = 0, got = 0;
        const step = () => {
            const slide = waiting[index];
            if (!slide) {
                main.replaceChildren(top(t('reviseDone'), () => go(null)), empty('kriti_thumbsup.webp', t('reviseDone'), waiting.length ? many('reviseResult', got) : t('reviseNone')), el('div', 'row', button(t('allNotes'), 'btn-primary', () => go(null))));
                return;
            }
            const answer = el('div', 'list'); answer.hidden = true;
            answer.append(slide.line ? el('p', 'line', slide.line) : el('p', 'said soft', slide.said));
            const see = slide.line || slide.said ? button(t(slide.line ? 'showLine' : 'showSaid'), 'btn-secondary', () => { answer.hidden = false; see.remove(); }) : '';
            const next = async ok => { if (await change(slide, ok ? { hard: false } : { dueDay: day(1) })) { if (ok) got++; index++; step(); } };
            main.replaceChildren(top(t('revise'), () => go(null)), el('p', 'soft', t('reviseStep', { current: index + 1, total: waiting.length })),
                el('article', 'slide paper', slide.pic ? shot(slide, true) : '', el('h2', '', t('explain')), el('p', 'soft', t(slide.line ? 'explainLine' : 'explainPlay', { time: notes.time(slide.atMs) })), see, answer, el('div', '', play(slide))),
                el('div', 'row', button(t('notYet'), 'btn-secondary', () => next(false)), button(t('gotIt'), 'btn-primary', () => next(true))), el('p', 'soft', t('notYetBody')));
            root.scrollTo(0, 0);
        };
        step();
    }

    // ---- Files ----
    function download(blob, file) { const link = el('a'); link.href = URL.createObjectURL(blob); link.download = file; link.click(); root.setTimeout(() => URL.revokeObjectURL(link.href), 60000); }
    /** The page prints as the notes alone; the browser's own "Save as PDF" keeps every link to its moment. */
    async function pdf(lecture) {
        toast(t('fileMaking'));
        const shots = Array.from(main.querySelectorAll('.shot'));
        shots.forEach(img => { img.loading = 'eager'; });
        await Promise.all(shots.map(img => img.ready));
        toastNode.hidden = true; doc.title = files.fileName(name(lecture), 'pdf').replace(/\.pdf$/, '');
        root.print();
    }
    async function word(lecture) {
        toast(t('fileMaking'));
        try {
            const rows = [];
            for (const slide of lecture.slides) {
                let picture = await pictures.get(slide.pic?.sha256 || '').catch(() => null);
                if (picture && slide.pic.type !== 'image/jpeg') {
                    // Word reads JPEG everywhere.
                    const image = await createImageBitmap(new Blob([picture], { type: slide.pic.type })), canvas = new OffscreenCanvas(image.width, image.height);
                    canvas.getContext('2d').drawImage(image, 0, 0);
                    picture = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: .88 })).arrayBuffer());
                }
                rows.push({ play: t('playFrom', { time: notes.time(slide.atMs) }), link: notes.link(slide), line: slide.line, said: slide.said, hard: slide.hard,
                    picture: picture ? new Uint8Array(picture) : null, width: slide.pic?.w, height: slide.pic?.h });
            }
            download(new Blob(files.word({ title: name(lecture), channel: lecture.channel, note: lecture.note, rows, labels: { said: t('teacherSaid'), hard: t('markedHard'), rtl: doc.documentElement.dir === 'rtl' } }),
                { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), files.fileName(name(lecture), 'docx'));
            toastNode.hidden = true;
        } catch (_) { toast(t('fileFailed')); }
    }

    /** Words are in every backup; the pictures are one file, the same one the apps make and read. */
    function backup() {
        const wanted = () => new Set(all.map(slide => slide.pic?.sha256).filter(Boolean));
        const input = el('input'); input.type = 'file'; input.accept = '.zip,application/zip'; input.hidden = true;
        input.addEventListener('change', async () => {
            const file = input.files[0]; input.value = '';
            if (!file) return;
            const names = wanted(); let restored = 0;
            try {
                await files.unzip(await file.arrayBuffer(), async (entry, bytes) => {
                    const sha = (/(?:^|\/)([0-9a-f]{64})(?:\.\w+)?$/.exec(entry) || [])[1];
                    if (!sha || !names.has(sha) || await pictures.hash(bytes) !== sha) return;
                    await pictures.put(sha, new Uint8Array(bytes)); restored++;
                }, notes.MAX_PICTURE);
            } catch (_) { /* Not a zip: nothing matched. */ }
            toast(restored ? many('picturesRestored', restored) : t('picturesNone'));
            if (restored) drawList();
        });
        const save = async () => {
            const entries = [];
            for (const sha of wanted()) { const bytes = await pictures.get(sha).catch(() => null); if (bytes) entries.push({ name: `${sha}.jpg`, bytes: new Uint8Array(bytes) }); }
            download(new Blob(files.zip(entries), { type: 'application/zip' }), `filtertube-slides-${day()}.zip`);
            toast(many('picturesSaved', entries.length));
        };
        return el('section', 'backup paper', el('h2', '', t('backup')), el('p', 'soft', t('backupBody')),
            el('div', 'row', button(t('picturesSave'), 'btn-secondary', save), button(t('picturesRestore'), 'btn-secondary', () => input.click())), input);
    }

    function draw() {
        const lecture = open && lectures.find(item => item.videoId === open);
        if (lecture) drawLecture(lecture); else drawList();
    }
    root.addEventListener('popstate', () => { open = new URLSearchParams(root.location.search).get('v'); draw(); });

    const saved = await new Promise(resolve => api.storage.local.get(['ftUiLocalePreference', 'ftThemePreference'], value => resolve(value || {})));
    root.FilterTubeSettings?.applyThemePreference?.(saved.ftThemePreference);
    await ui.select(!saved.ftUiLocalePreference || saved.ftUiLocalePreference === 'auto' ? root.navigator.language : saved.ftUiLocalePreference).catch(() => {});
    ui.apply(doc);
    if (await load()) draw();
}(window));
