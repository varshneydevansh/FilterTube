// The "Your devices" radar: this browser in the middle, its devices in fixed spots around it.
// Same rules as the app's NearbyRadarSpots: a device keeps its spot while it stays, so adding or
// removing one never moves the others; devices beyond the spots go in the plain list below.
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.FilterTubeDeviceRadar = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const SPOTS = 6;

    function hash(id) {
        let value = 0;
        for (let i = 0; i < id.length; i += 1) value = (Math.imul(value, 31) + id.charCodeAt(i)) | 0;
        return value >>> 0;
    }

    function createSpots() {
        const taken = new Map();
        /** Map of id to spot (0 to 5); ids without a free spot are left out. */
        return function place(ids) {
            const wanted = new Set(ids);
            for (const id of [...taken.keys()]) if (!wanted.has(id)) taken.delete(id);
            for (const id of wanted) {
                if (taken.has(id)) continue;
                const used = new Set(taken.values());
                const start = hash(id) % SPOTS;
                for (let i = 0; i < SPOTS; i += 1) {
                    const spot = (start + i) % SPOTS;
                    if (!used.has(spot)) { taken.set(id, spot); break; }
                }
            }
            return new Map(taken);
        };
    }

    /** The picture for a device, from the name it was saved with. */
    function kindOf(label) {
        const name = String(label || '').toLowerCase();
        if (/\btv\b|television|chromecast|shield|fire ?stick/.test(name)) return 'tv';
        if (/ipad|tablet|\btab\b/.test(name)) return 'tablet';
        if (/chrome|edge|firefox|opera|brave|browser|extension|\bmac|windows|laptop|desktop|\bpc\b/.test(name)) return 'browser';
        return 'phone';
    }

    const places = new WeakMap();

    /** Gives each device button in `strip` its spot and picture; buttons without a spot stay in the list. */
    function arrange(strip) {
        const buttons = Array.from(strip?.children || []);
        const seen = new Map();
        const ids = buttons.map((button) => {
            const id = `${button.dataset.familyDeviceId || ''}|${button.dataset.profileId || ''}`;
            const count = seen.get(id) || 0;
            seen.set(id, count + 1);
            return count ? `${id}|${count}` : id;
        });
        if (!places.has(strip)) places.set(strip, createSpots());
        const spots = places.get(strip)(ids);
        buttons.forEach((button, index) => {
            button.dataset.kind = kindOf(button.querySelector?.('strong')?.textContent);
            if (spots.has(ids[index])) button.dataset.spot = String(spots.get(ids[index]));
        });
    }

    return { SPOTS, createSpots, kindOf, arrange };
}));
