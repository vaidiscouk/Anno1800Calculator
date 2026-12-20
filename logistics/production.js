// Production check (part A): for every good, is enough made across the whole empire, and if not,
// how many more buildings and where.
//
// Uses what the save measured, not recipes, wherever it can:
//   made / used       the game's statistics on every island (they already include electricity,
//                     Trade Union items, tractors, fertiliser, newspaper and any input swaps)
//   Tobias            logged Docklands deliveries and collections
//   per building      a new building is assumed to work like the ones of that type already on the
//                     island: base output per minute (calculator data) × their current productivity
// Recipes (calculator data) are only used to say what a new building will also need as input.
(function (root) {
    "use strict";

    // What a building needs on the island (game data, assets.xml): farms a fertility, mines a deposit slot.
    const FERTILITY = {"1010262": 1010571, "1010264": 1010572, "1010265": 1010569, "1010558": 1010581, "100654": 1010570, "100655": 120013, "1010310": 120017, "1010329": 1010573, "1010330": 1010577, "1010331": 1010576, "1010332": 1010575, "1010333": 1010574, "101251": 120039, "101263": 120040, "101270": 120038, "1010339": 120018, "114703": 114236, "112667": 112858, "112673": 112859, "116034": 1010581, "114705": 114236, "112666": 115264, "112674": 112860, "114448": 114343, "114447": 114352, "114450": 114345, "114451": 114347, "114452": 114348, "114453": 114349, "118729": 118727, "5463": 6250, "5814": 6251};
    const SLOT_FOR = {           // deposit-slot GUID -> buildings that sit on it
        1010500: [1010304], 1010501: [1010305], 1010503: [1010307], 1010504: [1010308], 1010505: [1010309],
        1010507: [101311], 101061: [100416, 101267], 101062: [1010561], 102498: [101331], 112691: [112690], 116038: [116029],
    };
    const NEEDS_SLOT = {};
    for (const [slot, fs] of Object.entries(SLOT_FOR)) for (const f of fs) NEEDS_SLOT[f] = +slot;
    const REGION_OF = { 180023: 5000000, 110934: 5000000, 180025: 5000001, 180045: 160001, 112132: 114327 };

    // Where n more buildings of type f can go: islands you own first (free mine slots, or the right
    // fertility), then islands you don't own yet that have it.
    function placeFor(model, f, n) {
        const fert = FERTILITY[f.guid], slot = NEEDS_SLOT[f.guid];
        const okRegion = sg => !f.region || REGION_OF[sg] === f.region;
        const places = [];
        if (!fert && !slot) return { places, unconstrained: true };
        const owned = model.islands.filter(i => i.owned && okRegion(i.sguid));
        const cands = [];
        for (const i of owned) {
            const have = (i.buildings || []).find(b => b.guid === f.guid);
            if (slot) {
                const total = (i.slots && i.slots[slot]) || 0;
                const used = (i.buildings || []).filter(b => (SLOT_FOR[slot] || []).includes(b.guid)).reduce((t, b) => t + b.n, 0);
                if (total - used > 0) cands.push({ island: i, free: total - used, have: have ? have.n : 0, productivity: have && have.productivity });
            } else if ((i.fertility || []).includes(fert)) cands.push({ island: i, free: Infinity, have: have ? have.n : 0, productivity: have && have.productivity });
        }
        cands.sort((a, b) => b.have - a.have || b.free - a.free);
        let left = n;
        for (const c of cands) {
            if (left <= 0) break;
            const k = Math.min(left, c.free);
            places.push({ aid: c.island.aid, island: c.island.name, n: k, free: c.free, have: c.have, productivity: c.productivity });
            left -= k;
        }
        // islands not yet yours that have it
        const fresh = [];
        if (left > 0) for (const mp of model.maps || []) {
            if (!okRegion(mp.sguid)) continue;
            mp.islands.forEach((t, k) => {
                if (t.aid || t.thirdParty) return;
                const cnt = slot ? (t.slots[slot] || 0) : (t.fert.includes(fert) ? Infinity : 0);
                if (cnt > 0) fresh.push({ region: mp.region, template: k, x: Math.round(t.x), z: Math.round(t.z), size: t.cls, free: cnt });
            });
        }
        fresh.sort((a, b) => (b.free === Infinity) - (a.free === Infinity) || b.free - a.free);
        return { places, left, fresh: fresh.slice(0, 4), fertility: fert, slot };
    }

    // params: the calculator's params (factories, products); opt.skip: goods to leave out
    function check(model, params, opt = {}) {
        const skip = new Set(opt.skip || [1010017]);                 // coins
        for (const p of params.products) if (/mail/i.test(p.name || "")) skip.add(p.guid);   // mail isn't a production good
        const F = new Map(params.factories.map(f => [f.guid, f]));
        const makers = new Map();                                     // good -> [factory]
        for (const f of params.factories) for (const o of f.outputs || []) (makers.get(o.Product) || makers.set(o.Product, []).get(o.Product)).push(f);

        const tot = new Map();                                        // good -> totals + per island
        const add = (g, k, x) => { const t = tot.get(g) || tot.set(g, { good: g, made: 0, used: 0, usedNow: 0, tobiasIn: 0, tobiasOut: 0, stock: 0, change: 0, islands: [] }).get(g); t[k] += x; return t; };
        for (const i of model.islands) {
            if (!i.owned) continue;
            for (const c of i.goods) {
                if (skip.has(c.good)) continue;
                const grow = 1 + (i.growth || model.growth || 0) * (opt.horizonMin || 60) / 60;
                add(c.good, "made", c.produced); add(c.good, "used", c.consumed * grow); add(c.good, "usedNow", c.consumed);
                add(c.good, "tobiasIn", c.tobiasIn); add(c.good, "tobiasOut", c.tobiasOut);
                add(c.good, "stock", c.stock);
                const t = add(c.good, "change", c.change);
                if (c.produced > 0.05 || c.consumed > 0.05) t.islands.push({ aid: i.aid, name: i.name, made: c.produced, used: c.consumed });
            }
        }

        const out = [];
        for (const t of tot.values()) {
            const balance = t.made + t.tobiasIn - t.used - t.tobiasOut;
            if (t.made + t.used + t.tobiasIn + t.tobiasOut < 0.1) continue;
            const r = { ...t, balance, advice: [], status: "ok" };
            // where it is made now, with the building type and what one building really does
            const where = [];
            for (const i of model.islands) {
                for (const b of i.buildings || []) {
                    const f = F.get(b.guid);
                    if (!f || !(f.outputs || []).some(o => o.Product === t.good)) continue;
                    const amount = f.outputs.find(o => o.Product === t.good).Amount || 1;
                    // a building held back by missing inputs shows low productivity; a new one is
                    // assumed to run at least at 100 % (boosts above 100 % are kept)
                    const prod = Math.max(1, b.productivity || 0);
                    where.push({ aid: i.aid, island: i.name, factory: f, n: b.n, productivity: b.productivity, perBuilding: f.tpmin * amount * prod });
                }
            }
            // the main site (most buildings of it) comes first, so production gathers in one place
            where.sort((a, b) => b.n - a.n || b.perBuilding - a.perBuilding);
            r.where = where;
            const tol = Math.max(0.3, 0.05 * Math.max(t.used + t.tobiasOut, t.made + t.tobiasIn));
            if (balance < -tol) {
                r.status = "short";
                const need = -balance;
                if (where.length) {
                    const w = where[0];
                    const n = Math.ceil(need / w.perBuilding);
                    const place = placeFor(model, w.factory, n);
                    r.advice.push({ kind: "add", n, factory: w.factory, island: w.island, aid: w.aid, perBuilding: w.perBuilding, productivity: w.productivity, place,
                                    inputs: (w.factory.inputs || []).filter(x => typeof x.Amount === "number").map(x => ({ good: x.Product, perMin: n * w.factory.tpmin * Math.max(1, w.productivity || 0) * x.Amount })) });
                } else {
                    const options = (makers.get(t.good) || []).filter(f => / /.test(f.name || ""));
                    r.advice.push({ kind: "none", options, places: options.map(f => ({ factory: f, place: placeFor(model, f, Math.max(1, Math.ceil(need / (f.tpmin || 1)))) })) });
                }
            } else if (balance > tol && where.length) {
                r.status = "spare";
                const w = where[0];
                r.advice.push({ kind: "spare", n: Math.floor(balance / w.perBuilding), factory: w.factory, perBuilding: w.perBuilding });
            }
            out.push(r);
        }
        const order = { short: 0, spare: 1, ok: 2 };
        out.sort((a, b) => order[a.status] - order[b.status] || a.balance - b.balance);
        return out;
    }

    // One location per good (Vaidis's goal, 20/12/2026): for each good made on more than one island,
    // the main site is the island with the most of its buildings (then the best productivity). The rest
    // can move there unless they need something the main site lacks: a free mine slot of that deposit,
    // or the fertility. Raw goods tied to slots or fertility may have to stay spread; their next
    // processing step should then sit at one place.
    function sites(model, params) {
        const F = new Map(params.factories.map(f => [f.guid, f]));
        const byGood = new Map();
        for (const i of model.islands) {
            if (!i.owned) continue;
            for (const b of i.buildings || []) {
                const f = F.get(b.guid);
                if (!f || !b.n) continue;
                for (const o of f.outputs || []) {
                    const e = byGood.get(o.Product) || byGood.set(o.Product, []).get(o.Product);
                    e.push({ island: i, factory: f, n: b.n, productivity: b.productivity || 0 });
                }
            }
        }
        const out = [];
        // Old World and Cape Trelawney share building types; New World, Enbesa and Arctic each have their
        // own, so a good gets one main site per region type
        const groups = [];
        for (const [g, list] of byGood) {
            const byType = new Map();
            for (const x of list) { const t = REGION_OF[x.island.sguid] || 0; (byType.get(t) || byType.set(t, []).get(t)).push(x); }
            for (const l of byType.values()) groups.push([g, l]);
        }
        for (const [g, list] of groups) {
            const islands = new Set(list.map(x => x.island.aid));
            if (islands.size < 2) continue;
            const per = new Map();
            for (const x of list) { const e = per.get(x.island.aid) || { island: x.island, n: 0, items: [] }; e.n += x.n; e.items.push(x); per.set(x.island.aid, e); }
            const ranked = [...per.values()].sort((a, b) => b.n - a.n || (b.items[0].productivity - a.items[0].productivity));
            const main = ranked[0];
            const moves = [];
            const freeSlots = {};                      // free deposit slots at the main site, used up as mines move
            for (const o of ranked.slice(1)) for (const x of o.items) {
                const fert = FERTILITY[x.factory.guid], slot = NEEDS_SLOT[x.factory.guid];
                let ok = true, why = "", n = x.n, movable = x.n;
                if (slot) {
                    if (freeSlots[slot] == null) {
                        const total = (main.island.slots && main.island.slots[slot]) || 0;
                        const used = (main.island.buildings || []).filter(b => (SLOT_FOR[slot] || []).includes(b.guid)).reduce((t, b) => t + b.n, 0);
                        freeSlots[slot] = Math.max(0, total - used);
                    }
                    movable = Math.min(n, freeSlots[slot]); freeSlots[slot] -= movable;
                    if (movable < n) { ok = movable > 0 ? "part" : false; why = `${main.island.name} has no more free slots for it`; }
                } else if (fert && !(main.island.fertility || []).includes(fert)) { ok = false; movable = 0; why = `${main.island.name} lacks the fertility`; }
                moves.push({ from: o.island, factory: x.factory, n, movable, ok, why });
            }
            out.push({ good: g, main: main.island, mainN: main.n, places: ranked.length, moves });
        }
        out.sort((a, b) => b.places - a.places);
        return out;
    }

    const api = { check, placeFor, sites, FERTILITY, SLOT_FOR };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoProduction = api;
})(typeof window !== "undefined" ? window : globalThis);
