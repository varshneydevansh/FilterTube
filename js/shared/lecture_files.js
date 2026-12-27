/* Files made from lecture notes: a zip (pictures), and a Word document. Mirrors Android LectureNotesExport.kt. Pure. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FilterTubeLectureFiles = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
    function crc32(bytes) {
        let crc = 0xffffffff;
        for (let i = 0; i < bytes.length; i++) crc = TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
        return (crc ^ 0xffffffff) >>> 0;
    }
    /** Files as they are: pictures are already small. entries: [{name, bytes}]. Returns the parts, for a Blob. */
    function zip(entries) {
        const parts = [], index = [];
        let at = 0;
        const header = (size, fill) => { const bytes = new Uint8Array(size); fill(new DataView(bytes.buffer)); return bytes; };
        for (const { name, bytes } of entries) {
            const label = new TextEncoder().encode(name), crc = crc32(bytes);
            const shared = (view, offset) => {
                view.setUint16(offset, 20, true); view.setUint16(offset + 2, 0x800, true); view.setUint16(offset + 8, 33, true);
                view.setUint32(offset + 10, crc, true); view.setUint32(offset + 14, bytes.length, true); view.setUint32(offset + 18, bytes.length, true);
                view.setUint16(offset + 22, label.length, true);
            };
            const start = at;
            parts.push(header(30, view => { view.setUint32(0, 0x04034b50, true); shared(view, 4); }), label, bytes);
            at += 30 + label.length + bytes.length;
            index.push(header(46, view => { view.setUint32(0, 0x02014b50, true); view.setUint16(4, 20, true); shared(view, 6); view.setUint32(42, start, true); }), label);
        }
        const size = index.reduce((sum, part) => sum + part.length, 0);
        return [...parts, ...index, header(22, view => { view.setUint32(0, 0x06054b50, true); view.setUint16(8, entries.length, true);
            view.setUint16(10, entries.length, true); view.setUint32(12, size, true); view.setUint32(16, at, true); })];
    }
    /** Calls each(name, bytes) for every file in a zip, one at a time. Files over `limit` bytes are passed by. */
    async function unzip(buffer, each, limit) {
        const view = new DataView(buffer), end = buffer.byteLength;
        let tail = end - 22;
        while (tail >= 0 && tail > end - 65558 && view.getUint32(tail, true) !== 0x06054b50) tail--;
        if (tail < 0 || view.getUint32(tail, true) !== 0x06054b50) throw new Error('Not a zip file');
        let at = view.getUint32(tail + 16, true);
        for (let left = view.getUint16(tail + 10, true); left > 0; left--) {
            if (view.getUint32(at, true) !== 0x02014b50) throw new Error('Damaged zip file');
            const method = view.getUint16(at + 10, true), packed = view.getUint32(at + 20, true), full = view.getUint32(at + 24, true);
            const nameSize = view.getUint16(at + 28, true), start = view.getUint32(at + 42, true);
            const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameSize));
            at += 46 + nameSize + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
            if (packed > limit || full > limit) continue;
            const data = new Uint8Array(buffer, start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true), packed);
            if (method === 0) await each(name, data);
            else if (method === 8) {
                // Stops as soon as a file grows past the limit, whatever its header says.
                const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
                const chunks = []; let size = 0;
                for (let step = await reader.read(); !step.done; step = await reader.read()) {
                    size += step.value.length;
                    if (size > limit) { await reader.cancel().catch(() => {}); break; }
                    chunks.push(step.value);
                }
                if (size > limit) continue;
                await each(name, new Uint8Array(await new Blob(chunks).arrayBuffer()));
            }
        }
    }

    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
    const DRAW = 'http://schemas.openxmlformats.org/drawingml/2006';
    const x = text => String(text).replace(/[\u0000-\u0008\u000b-\u001f\ufffe\uffff]/g, '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    /** rows: [{play, link, line, said, hard, picture: bytes|null, width, height}]; labels: {said, hard, rtl}. */
    function word({ title, channel, note, rows, labels }) {
        const files = [];
        const file = (name, text) => files.push({ name, bytes: new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${text}`) });
        const bidi = labels.rtl ? '<w:bidi/>' : '', rtl = labels.rtl ? '<w:rtl/>' : '';
        const run = (text, style) => String(text).split('\n').map(line => `<w:r><w:rPr>${style}${rtl}</w:rPr><w:t xml:space="preserve">${x(line)}</w:t></w:r>`).join('<w:r><w:br/></w:r>');
        const para = (inner, after = 80, keep = false) => `<w:p><w:pPr>${keep ? '<w:keepNext/>' : ''}${bidi}<w:spacing w:after="${after}"/></w:pPr>${inner}</w:p>`;
        const soft = '<w:color w:val="6B625A"/>', brick = '<w:b/><w:color w:val="B3452F"/>';
        let links = '', body = `<w:p><w:pPr><w:pStyle w:val="Heading1"/>${bidi}</w:pPr>${run(title, '')}</w:p>`;
        if (channel) body += para(run(channel, soft), 240);
        if (note) body += para(run(note, '<w:sz w:val="26"/>'), 240);
        rows.forEach((row, i) => {
            links += `<Relationship Id="l${i}" Type="${REL}/hyperlink" Target="${x(row.link)}" TargetMode="External"/>`;
            if (row.picture) {
                links += `<Relationship Id="p${i}" Type="${REL}/image" Target="media/p${i}.jpg"/>`;
                files.push({ name: `word/media/p${i}.jpg`, bytes: row.picture });
                const w = 5760000, h = Math.round(w * row.height / row.width);
                body += para(`<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/><wp:docPr id="${i + 1}" name="p${i}" descr="${x(row.play)}"><a:hlinkClick r:id="l${i}"/></wp:docPr>`
                    + `<a:graphic><a:graphicData uri="${DRAW}/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${i + 1}" name="p${i}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="p${i}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
                    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`, 80, true);
            }
            body += para(`<w:hyperlink r:id="l${i}">${run(row.play, `${brick}<w:u w:val="single"/>`)}</w:hyperlink>${row.hard ? run(`   ·   ${labels.hard}`, brick) : ''}`);
            if (row.line) body += para(run(row.line, '<w:sz w:val="26"/>'));
            if (row.said) body += para(run(labels.said, `<w:b/>${soft}<w:sz w:val="20"/>`), 20, true) + para(run(row.said, soft));
            body += para('', 120);
        });
        const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
        file('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/></Types>`);
        file('_rels/.rels', `<Relationships xmlns="${PKG}"><Relationship Id="d" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`);
        file('word/styles.xml', `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr></w:style></w:styles>`);
        file('word/_rels/document.xml.rels', `<Relationships xmlns="${PKG}"><Relationship Id="s" Type="${REL}/styles" Target="styles.xml"/>${links}</Relationships>`);
        file('word/document.xml', `<w:document xmlns:w="${W}" xmlns:r="${REL}" xmlns:wp="${DRAW}/wordprocessingDrawing" xmlns:a="${DRAW}/main" xmlns:pic="${DRAW}/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="600" w:footer="600" w:gutter="0"/></w:sectPr></w:body></w:document>`);
        // The content types come first, as readers expect.
        return zip([files.find(item => item.name[0] === '['), ...files.filter(item => item.name[0] !== '[')]);
    }
    function fileName(title, extension) {
        const name = String(title).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 60).trim();
        return `${name || 'notes'}.${extension}`;
    }
    return Object.freeze({ crc32, zip, unzip, word, fileName });
}));
