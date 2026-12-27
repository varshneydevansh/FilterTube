/* Slide pictures of this browser, named by their SHA-256 (IndexedDB). Used by the worker and My notes only. */
(function (root) {
    'use strict';
    const NAME = 'filtertube_lecture_pictures', STORE = 'pictures';
    let opening = null;
    function open() {
        opening ||= new Promise((resolve, reject) => {
            const request = root.indexedDB.open(NAME, 1);
            request.onupgradeneeded = () => request.result.createObjectStore(STORE);
            request.onsuccess = () => { request.result.onclose = () => { opening = null; }; resolve(request.result); };
            request.onerror = () => { opening = null; reject(request.error); };
        });
        return opening;
    }
    async function run(mode, work) {
        const db = await open();
        return new Promise((resolve, reject) => {
            const change = db.transaction(STORE, mode), request = work(change.objectStore(STORE));
            change.oncomplete = () => resolve(request.result);
            change.onerror = change.onabort = () => reject(change.error || new Error('pictures_unavailable'));
        });
    }
    async function hash(bytes) {
        return Array.from(new Uint8Array(await root.crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('');
    }
    root.FilterTubeLecturePictures = Object.freeze({
        hash,
        get: name => run('readonly', store => store.get(name)),
        put: (name, bytes) => run('readwrite', store => store.put(bytes, name)),
        keys: () => run('readonly', store => store.getAllKeys()),
        remove: name => run('readwrite', store => store.delete(name))
    });
})(typeof globalThis !== 'undefined' ? globalThis : this);
