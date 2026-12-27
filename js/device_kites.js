// "Your devices" as a small meadow: Kriti holds a string to each device, and it floats like a kite.
// Same rules as the app's NearbyKiteSpots: a device keeps its spot while it stays, so adding or
// removing one never moves the others; devices beyond the spots go in the plain list below.
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.FilterTubeDeviceKites = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const SPOTS = 5;

    function createSpots() {
        const taken = new Map();
        /** Map of id to spot (0 to 4); ids without a free spot are left out. */
        return function place(ids) {
            const wanted = new Set(ids);
            for (const id of [...taken.keys()]) if (!wanted.has(id)) taken.delete(id);
            for (const id of wanted) {
                if (taken.has(id)) continue;
                const used = new Set(taken.values());
                for (let spot = 0; spot < SPOTS; spot += 1) {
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
    const watched = new WeakSet();

    /** One string from Kriti's hand to a kite's name tag. */
    function stringPath(hand, knot, lean, wide) {
        const dx = knot.x - hand.x;
        return `M${hand.x} ${hand.y}C${hand.x + dx * 0.16 + lean} ${hand.y - (wide ? 56 : 50)} ${knot.x - dx * 0.16 - lean} ${knot.y + (wide ? 44 : 52)} ${knot.x} ${knot.y}`;
    }

    /** Draws the strings where the tags really are; runs again whenever the meadow changes size. */
    function drawStrings(strip) {
        const board = strip.parentElement?.querySelector('.nanah-kite-meadow');
        const svg = board?.querySelector('svg');
        const kriti = board?.querySelector('.nanah-kite-meadow__kriti');
        if (!svg || !kriti) return;
        const area = board.getBoundingClientRect();
        const girl = kriti.getBoundingClientRect();
        const hand = { x: girl.left - area.left + girl.width * 0.92, y: girl.top - area.top + girl.height * 0.3 };
        svg.replaceChildren(...Array.from(strip.querySelectorAll('[data-spot]')).filter(kite => kite.offsetWidth).map((kite) => {
            const box = kite.getBoundingClientRect();
            const line = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
            line.setAttribute('d', stringPath(hand, { x: box.left - area.left + box.width / 2, y: box.bottom - area.top - 4 },
                kite.dataset.spot === '0' ? 11 : 0, area.width > 500));
            line.dataset.selected = kite.dataset.selected || 'false';
            line.dataset.tied = kite.dataset.trustState === 'revoked' ? 'false' : 'true';
            return line;
        }));
    }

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
        if (typeof ResizeObserver !== 'function' || !strip.parentElement) return;
        if (!watched.has(strip)) {
            const observer = new ResizeObserver(() => drawStrings(strip));
            watched.add(strip);
            observer.observe(strip);
            observer.observe(strip.parentElement);
        }
        requestAnimationFrame(() => drawStrings(strip));
    }

    return { SPOTS, createSpots, kindOf, stringPath, arrange };
}));
