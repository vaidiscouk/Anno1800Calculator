// Ship choice per route: the cheapest ship type and count (by upkeep) that carries what the route
// has to carry, with a margin, using as few ships as possible (at most 2 per route; a second ship
// counts as 750 extra upkeep), so ports aren't crowded. Influence is ignored (it can be acquired).
//
//   needed t/min   from the load plan: for shared goods what the plan gives, for supply runs what the
//                  destinations need
//   round trip     current ship: measured (its items and real path included). Other types: the same
//                  route scaled by speed; sea ships follow the measured path, airships fly the straight
//                  line between the stops (map positions), converted with a units-per-minute factor
//                  fitted on your own airship routes
//   capacity       slots × tonnes per slot ÷ round trip; a route needs at least one slot per good
//   between regions  each crossing takes a base time (the slowest crossing of that pair seen in the save,
//                  i.e. a ship at 100 % Open Sea Travel Speed) ÷ the ship's Open Sea Travel Speed
//   pier time      tonnes loaded and unloaded per round trip ÷ (PIER_TPM × the ship's Loading Speed);
//                  PIER_TPM is an estimate (t per minute at 100 %) until timed in-game
(function (root) {
    "use strict";
    const SH = (root.AnnoShips || (typeof require === "function" ? require("./ships.js") : null)).SHIPS;
    const WIND = {                                 // average wind factor (between WindMin and WindMax in the game file)
        100438: 1.15, 100441: 1.15, 103108: 1.15, 1010062: 1, 132404: 1, 118718: 1, 100853: 1,
        1654: 1.3, 1655: 1.2, 1058: 1.15, 1059: 1.075, 1060: 1,
    };
    const eff = g => SH[g].speed * (WIND[g] || 1) * (1 + SH[g].fullFactor) / 2;   // loaded half the trip
    const OIL = 1010566;

    function choose(model, plan, opt = {}) {
        const margin = opt.margin || 1.2;
        const PIER_TPM = opt.pierTpm || 400;
        // Fewer ships keep ports clear and routes running smoothly, which earns more than small upkeep
        // savings: at most MAX_SHIPS per route, and each extra ship counts as EXTRA_SHIP of upkeep.
        const MAX_SHIPS = opt.maxShips || 2, EXTRA_SHIP = opt.extraShip != null ? opt.extraShip : 750;
        // base crossing time per pair of regions (either direction)
        const cross = new Map();
        for (const t of model.transfers || []) {
            const k = [t.from, t.to].sort().join(":");
            cross.set(k, Math.max(cross.get(k) || 0, t.min));
        }
        const crossBase = (a, b) => cross.get([a, b].sort().join(":")) || 4.5;
        const isl = new Map(model.islands.map(i => [i.aid, i]));
        const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
        const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

        // measured round trip and straight-line tour for every single-region route
        const info = new Map();
        for (const r of model.routes) {
            if (!r.active || !r.stations || !r.stations.length) continue;
            const st = r.stations.map(s => isl.get(s.aid));
            const sameRegion = st.every(x => x) && new Set(st.map(x => x.sguid)).size === 1;
            let D = null;
            if (sameRegion && st.every(x => x.pos)) { D = 0; for (let i = 0; i < st.length; i++) D += dist(st[i].pos, st[(i + 1) % st.length].pos); }
            let best = null;
            for (const s of st) { const v = (s && s.visits[r.id]) || []; if (v.length >= 3 && (!best || v.length > best.length)) best = v; }
            const gap = best ? med(best.slice(1).map((t, i) => (t - best[i]) / 60000)) : null;
            const n = r.ships.length;
            const types = [...new Set(r.ships.map(s => s.guid))];
            const RT = gap && n ? gap * n : null;              // one ship's round trip
            // crossings per round trip (each change of region, including back to the start)
            let crossMin = 0;
            for (let i = 0; i < st.length; i++) { const a = st[i], b = st[(i + 1) % st.length]; if (a && b && a.sguid !== b.sguid) crossMin += crossBase(a.sguid, b.sguid); }
            info.set(r.id, { r, D, RT, n, type: types.length === 1 && SH[types[0]] ? types[0] : null, sameRegion, crossMin });
        }
        // units per minute per unit of effective speed, fitted separately for sea (real path) and air (straight)
        const fit = air => med([...info.values()].filter(x => x.D && x.RT && x.type && SH[x.type].air === air).map(x => x.D / (x.RT * eff(x.type))));
        const cAir = fit(true), cSea = fit(false);

        // what each route must carry
        const need = new Map();
        for (const L of plan) {
            const x = L.mode === "set" ? L.give : (L.check ? L.check.needAll : 0);
            const e = need.get(L.route.id) || { t: 0, goods: new Set() };
            e.t += x || 0; e.goods.add(L.good); need.set(L.route.id, e);
        }

        const out = [];
        for (const [rid, x] of info) {
            const nd = need.get(rid);
            if (!nd || !x.RT) continue;
            const oil = nd.goods.has(OIL);
            const curUpkeep = x.r.ships.reduce((s, sh) => s + (SH[sh.guid] ? SH[sh.guid].upkeep : 0), 0);
            const curSlots = x.r.ships.length ? Math.min(...x.r.ships.map(s => s.slots)) : 0;
            const curT = x.type ? SH[x.type].t : 50;
            const curCap = x.n * curSlots * curT / x.RT;
            const opts = [];
            for (const g of Object.keys(SH).map(Number)) {
                const s = SH[g];
                if (g === 103108) continue;                         // same as Clipper
                if (!!s.oilOnly !== oil) continue;
                if (s.slots < nd.goods.size) continue;
                let travel, measured = x.type === g;
                if (measured) travel = x.RT;                          // measured: items, path, pier all included
                else if (!x.sameRegion) {
                    if (!x.type) continue;
                    // split the measured trip into time inside regions and open-sea crossings, then rescale each
                    const c = SH[x.type], seaNow = Math.max(0.2 * x.RT, x.RT - x.crossMin / c.openSea);
                    travel = seaNow * eff(x.type) / eff(g) + x.crossMin / s.openSea;
                }
                else if (s.air) { if (!x.D || !cAir) continue; travel = x.D / (cAir * eff(g)); }
                else if (x.type && !SH[x.type].air) travel = x.RT * eff(x.type) / eff(g);   // same sea path, other speed
                else { if (!x.D || !cSea) continue; travel = x.D / (cSea * eff(g)); }
                // pier time: what one ship moves per round trip, loaded once and unloaded once
                let n = 1, rt = travel;
                for (let it = 0; it < 6; it++) {
                    const cap1 = s.slots * s.t / rt;
                    n = Math.max(1, Math.ceil(nd.t * margin / cap1));
                    const perTrip = Math.min(s.slots * s.t, nd.t * margin * rt / n);
                    rt = travel + (measured ? 0 : 2 * perTrip / (PIER_TPM * s.loading));
                }
                const cap1 = s.slots * s.t / rt;
                n = Math.max(1, Math.ceil(nd.t * margin / cap1));
                if (n > MAX_SHIPS) continue;
                opts.push({ guid: g, name: s.name, n, upkeep: n * s.upkeep, score: n * s.upkeep + (n - 1) * EXTRA_SHIP,
                            roundTrip: rt, pier: rt - travel, capacity: n * cap1, measured });
            }
            opts.sort((a, b) => a.score - b.score || b.capacity - a.capacity);
            const best = opts[0];
            out.push({ route: x.r, needT: nd.t, goods: nd.goods.size, current: { ships: x.r.ships, upkeep: curUpkeep, capacity: curCap, roundTrip: x.RT },
                       best, options: opts.slice(0, 4), saving: best ? curUpkeep - best.upkeep : 0,
                       short: curCap < nd.t * 0.95, betweenRegions: !x.sameRegion });
        }
        out.sort((a, b) => (b.short - a.short) || b.saving - a.saving);
        out.fit = { cAir, cSea, cross: Object.fromEntries(cross), pierTpm: PIER_TPM, maxShips: MAX_SHIPS, extraShip: EXTRA_SHIP };
        return out;
    }

    const api = { choose, eff };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoShipChoice = api;
})(typeof window !== "undefined" ? window : globalThis);
