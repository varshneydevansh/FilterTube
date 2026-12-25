/* Videos seen carrying the platform's AI label (Android NativeAiLabelledVideoMemory). The label is only on
 * the watch page, so the ID is remembered to hide the same video in feeds, search and up next too. Kept per
 * profile, newest 2,000, on this device only: never synced, never in a backup. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.FilterTubeAiLabelledVideos = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const KEY = 'ftAiLabelledVideos';
    const MAX = 2000;
    const VIDEO_ID = /^[\w-]{11}$/;

    /** `read(key)` resolves to the stored value; `write(key, value)` saves it. */
    function create({ read, write }) {
        let byProfile = null;
        let loading = null;

        const load = () => loading || (loading = Promise.resolve().then(() => read(KEY)).catch(() => null).then(saved => {
            byProfile = new Map();
            if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
                for (const [profileId, ids] of Object.entries(saved)) {
                    if (Array.isArray(ids)) byProfile.set(profileId, new Set(ids.filter(id => VIDEO_ID.test(id)).slice(-MAX)));
                }
            }
        }));

        /** True when the video is new for this profile. */
        async function remember(profileId, videoId) {
            if (!profileId || !VIDEO_ID.test(videoId || '')) return false;
            await load();
            const ids = byProfile.get(profileId) || new Set();
            if (ids.has(videoId)) return false;
            ids.add(videoId);
            if (ids.size > MAX) ids.delete(ids.values().next().value);
            byProfile.set(profileId, ids);
            await write(KEY, Object.fromEntries([...byProfile].map(([id, set]) => [id, [...set]])));
            return true;
        }

        /** The profile's remembered IDs; empty until load() has finished. */
        const list = profileId => [...(byProfile?.get(profileId) || [])];

        return Object.freeze({ load, remember, list });
    }

    return Object.freeze({ KEY, MAX, create });
}));
