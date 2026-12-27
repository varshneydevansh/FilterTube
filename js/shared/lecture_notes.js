/* Lecture notes (format v1): moments saved from a video, in Study or outside it. Mirrors Android LectureSlides.kt, pure.
 * A slide is kept whole, so fields a newer app added survive every edit, backup and restore. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FilterTubeLectureNotes = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const FORMAT = 'filtertube.lecture-notes';
    const VERSION = 1, MAX_LINE = 2000, MAX_SAID = 1200, MAX_NAME = 300, MAX_RECORD = 64 * 1024;
    const MAX_PICTURE = 2 * 1024 * 1024, MAX_SLIDES = 20000;
    const HASH = /^[0-9a-f]{64}$/, UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
    const clone = value => JSON.parse(JSON.stringify(value));
    const time0 = value => Number.isSafeInteger(value) && value >= 0;

    /** Cuts without splitting a character in two. */
    function clip(value, limit) {
        const text = String(value ?? '').trim();
        if (text.length <= limit) return text;
        const unit = text.charCodeAt(limit - 1);
        return text.slice(0, unit >= 0xd800 && unit <= 0xdbff ? limit - 1 : limit);
    }

    /** A valid slide, or null. Anything from outside comes through here. */
    function of(raw) {
        if (!isObject(raw) || !Number.isInteger(raw.v) || raw.v < 1) return null;
        let copy;
        try { copy = clone(raw); } catch (_) { return null; }
        if (JSON.stringify(copy).length > MAX_RECORD || !UUID.test(copy.id) || !/^[A-Za-z0-9_-]{11}$/.test(copy.videoId)
            || ![copy.atMs, copy.createdMs, copy.editedMs].every(time0)) return null;
        if (copy.v === VERSION) {
            for (const [key, limit] of [['title', MAX_NAME], ['channel', MAX_NAME], ['subject', MAX_NAME], ['line', MAX_LINE], ['said', MAX_SAID]]) {
                if (typeof copy[key] !== 'string' || copy[key].length > limit) return null;
            }
            if (typeof copy.dueDay !== 'string' || !/^(|\d{4}-\d{2}-\d{2})$/.test(copy.dueDay)
                || typeof copy.hard !== 'boolean' || typeof copy.deleted !== 'boolean') return null;
            const pic = copy.pic;
            const side = value => Number.isInteger(value) && value >= 1 && value <= 1280;
            if (isObject(pic) && (!HASH.test(pic.sha256) || !['image/jpeg', 'image/webp'].includes(pic.type)
                || !side(pic.w) || !side(pic.h) || !Number.isInteger(pic.bytes) || pic.bytes < 1 || pic.bytes > MAX_PICTURE)) return null;
        }
        return copy;
    }

    function create({ id, videoId, title, channel, subject, atMs, pic = null, now, study = true, live = false }) {
        return of({ v: VERSION, id, videoId, title: clip(title, MAX_NAME), channel: clip(channel, MAX_NAME), subject: clip(subject, MAX_NAME),
            atMs: Math.max(0, Math.floor(atMs)), line: '', said: '', hard: false, dueDay: '', pic, createdMs: now, editedMs: now, deleted: false,
            from: study ? 'study' : 'watch', ...(live ? { live: true } : {}) });
    }

    /** change: line, said, hard, dueDay, pic+atMs, or deleted (its words and picture go; the record stays so other devices learn of it). */
    function edit(slide, change, now) {
        const next = clone(slide);
        if ('line' in change) next.line = clip(change.line, MAX_LINE);
        if ('said' in change) next.said = clip(change.said, MAX_SAID);
        if ('hard' in change) { next.hard = change.hard === true; if (!next.hard) next.dueDay = ''; }
        if ('dueDay' in change) next.dueDay = String(change.dueDay);
        if ('pic' in change) { next.pic = change.pic; next.atMs = Math.max(0, Math.floor(change.atMs)); }
        if (change.deleted === true) {
            next.deleted = true; next.pic = null; next.hard = false;
            for (const key of ['title', 'channel', 'subject', 'line', 'said', 'dueDay']) next[key] = '';
        }
        next.editedMs = Math.max(now, slide.editedMs + 1);
        return of(next);
    }

    /** Sorted keys, no spaces; only what JSON requires is escaped, so all three apps write the same text. */
    function canonical(value) {
        if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
        if (isObject(value)) return `{${Object.keys(value).sort().map(key => `${quote(key)}:${canonical(value[key])}`).join(',')}}`;
        return typeof value === 'string' ? quote(value) : String(value ?? null);
    }
    function quote(text) {
        return `"${text.replace(/["\\]/g, '\\$&').replace(/[\u0000-\u001f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}"`;
    }

    /** Newest edit wins; the same moment is settled the same way on every device. */
    function merge(a, b) {
        if (a.editedMs !== b.editedMs) return a.editedMs > b.editedMs ? a : b;
        return canonical(a) >= canonical(b) ? a : b;
    }
    function mergeAll(left, right) {
        const all = new Map(left.map(slide => [slide.id, slide]));
        for (const slide of right) all.set(slide.id, all.has(slide.id) ? merge(all.get(slide.id), slide) : slide);
        return Array.from(all.values());
    }

    /** {profileId: [slide]} to the `lectureNotes` backup section; pictures travel apart, named by their hash. */
    function encode(slides) {
        const profiles = {};
        for (const id of Object.keys(slides).sort()) {
            if (slides[id].length) profiles[id] = slides[id].slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(clone);
        }
        return { format: FORMAT, version: 1, profiles };
    }
    /** Throws when the section is not ours; one damaged slide is skipped, never the rest. */
    function decode(raw) {
        if (!isObject(raw) || raw.format !== FORMAT || !(raw.version >= 1) || !isObject(raw.profiles)) throw new Error('Not lecture notes');
        const out = Object.create(null);
        let count = 0;
        for (const [id, list] of Object.entries(raw.profiles)) {
            if (!Array.isArray(list)) throw new Error('Not lecture notes');
            out[id] = list.map(of).filter(Boolean);
            count += out[id].length;
        }
        if (count > MAX_SLIDES) throw new Error('Too many slides');
        return out;
    }

    const shown = slide => slide.v === VERSION && !slide.deleted;
    /** Records from before notes worked on every video were all made in Study. */
    const inStudy = slide => (slide.from ?? 'study') === 'study';
    const blank = slide => !slide.line.trim();
    /** Newest lecture first; its slides in the order they were taught. */
    function lectures(slides, notes = {}) {
        const groups = new Map();
        for (const slide of slides.filter(shown)) groups.set(slide.videoId, [...(groups.get(slide.videoId) || []), slide]);
        return Array.from(groups, ([videoId, all]) => {
            const named = all.slice().sort((a, b) => b.editedMs - a.editedMs);
            const first = key => named.find(slide => slide[key].trim())?.[key] || '';
            return { videoId, title: first('title'), channel: first('channel'), subject: first('subject'), note: String(notes[videoId] || ''),
                slides: all.sort((a, b) => a.atMs - b.atMs || (a.id < b.id ? -1 : 1)),
                hard: all.filter(slide => slide.hard).length, wordless: all.filter(blank).length, newest: Math.max(...all.map(slide => slide.createdMs)) };
        }).sort((a, b) => b.newest - a.newest);
    }
    const subjects = list => Array.from(new Set(list.map(lecture => lecture.subject).filter(Boolean)));

    /** Every word must appear in the lecture's name, teacher, subject or typed note, the slide's own line, or what the teacher said. */
    function find(list, query, { hard = false, subject = null, wordless = false } = {}) {
        const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
        return list.flatMap(lecture => {
            if (subject !== null && lecture.subject !== subject) return [];
            const head = `${lecture.title}\n${lecture.channel}\n${lecture.subject}\n${lecture.note}`.toLowerCase();
            const slides = lecture.slides.filter(slide => (!hard || slide.hard) && (!wordless || blank(slide))
                && words.every(word => head.includes(word) || slide.line.toLowerCase().includes(word) || slide.said.toLowerCase().includes(word)));
            return slides.length ? [{ ...lecture, slides }] : [];
        });
    }
    /** Marked slides that are due: never revised, or their day has come. */
    function due(slides, today) {
        return slides.filter(slide => shown(slide) && slide.hard && slide.dueDay <= today)
            .sort((a, b) => (a.dueDay < b.dueDay ? -1 : a.dueDay > b.dueDay ? 1 : 0) || a.createdMs - b.createdMs || a.atMs - b.atMs);
    }

    /** What captions showed from 10 seconds before the moment to 5 after it. They roll, so repeated words are joined once. */
    function said(seen, atMs) {
        const words = [];
        for (const row of seen) {
            if (row.atMs < atMs - 10000 || row.atMs > atMs + 5000) continue;
            const next = String(row.text || '').split(/\s+/).filter(Boolean);
            let overlap = Math.min(words.length, next.length);
            while (overlap > 0 && !next.slice(0, overlap).every((word, i) => word === words[words.length - overlap + i])) overlap--;
            words.push(...next.slice(overlap));
        }
        return clip(words.join(' '), MAX_SAID);
    }

    /** "24:13", "1:02:09". */
    function time(ms) {
        const all = Math.floor(ms / 1000), hours = Math.floor(all / 3600);
        const rest = `${Math.floor(all / 60) % 60}:${String(all % 60).padStart(2, '0')}`;
        return hours ? `${hours}:${rest.padStart(5, '0')}` : rest;
    }
    const link = slide => `https://www.youtube.com/watch?v=${slide.videoId}&t=${Math.floor(slide.atMs / 1000)}s`;

    /** Both read a small RGBA picture (64 by 36). */
    function isBlack(pixels) {
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] >= 14 || pixels[i + 1] >= 14 || pixels[i + 2] >= 14) return false;
        return true;
    }
    function sameSlide(a, b) {
        if (!a?.length || a.length !== b?.length) return false;
        let changed = 0;
        for (let i = 0; i < a.length; i += 4) {
            if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) changed++;
        }
        return changed * 400 < a.length / 4;
    }
    const isHash = value => HASH.test(value);

    return Object.freeze({ FORMAT, MAX_PICTURE, MAX_LINE, of, create, edit, merge, mergeAll, canonical, encode, decode,
        lectures, subjects, find, due, said, time, link, inStudy, blank, isBlack, sameSlide, isHash });
}));
