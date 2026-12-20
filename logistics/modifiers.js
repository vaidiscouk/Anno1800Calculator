// Modifiers (roadmap step 3): what each item would do for this empire.
//
// Item definitions come from logistics/data/items.json (built by tools/build_items.py from the
// community AssetViewer data: rarity, socket, effects, affected buildings). The gains use the save:
//   productivity +p %   n buildings × base output (calculator data) × p, only where they are working
//   extra goods         cycles the buildings run now (n × base × their measured productivity) ÷ N
//   workforce −x %      workers the buildings need (calculator data) × x
//   provided needs      what the island's residents use of that good now (they stop using it)
//   ship items          each route's measured capacity, scaled by speed, cargo slowdown and loading
// A trade union or town hall only reaches buildings in its range, so island figures are "up to".
(function (root) {
    "use strict";
    const SAIL = new Set(["Schooner", "Clipper"]), STEAM = new Set(["Cargo Ship", "Great Eastern", "Great White", "Oil Tanker"]);
    const fits = (alloc, s) => alloc === "Ship" ? !s.air : alloc === "SailShip" ? SAIL.has(s.name) : alloc === "SteamShip" ? STEAM.has(s.name) : alloc === "AirShip" ? s.air : false;
    const PIER_SHARE = 0.15;                     // share of a round trip spent at piers, until timed in-game

    function evaluate(model, ctx) {
        const { params, prod, shipPlan, items, ships } = ctx;
        const F = new Map(params.factories.map(f => [f.guid, f]));
        const P = new Map(prod.map(p => [p.good, p]));
        const WF = new Set((params.workforce || []).map(w => w.guid));
        const owned = model.islands.filter(i => i.owned);
        const makersOn = (i, g) => (i.buildings || []).filter(b => { const f = F.get(b.guid); return f && (f.outputs || []).some(o => o.Product === g); });
        const CI = new Map((params.items || []).map(x => [x.guid, x]));          // calculator items: exact extra goods and input swaps
        const known = new Set(params.products.map(p => p.guid)); known.delete(1591);            // 1591: the "mineral resource" placeholder mines list as input
        const out = [];
        for (const it of items) {
            const ci = CI.get(it.guid);
            const r = { item: it, kind: "", places: [], best: null, score: 0, tags: [] };
            const isShip = ["Ship", "SailShip", "SteamShip", "AirShip"].includes(it.alloc);
            if (!isShip) {
                const T = new Set(it.targets || []);
                r.kind = "production";
                for (const i of owned) {
                    const goods = new Map();                             // good -> t/min gained
                    const add = (g, x) => goods.set(g, (goods.get(g) || 0) + x);
                    let n = 0, workers = 0;
                    const hit = (i.buildings || []).filter(b => T.has(b.guid));
                    for (const b of hit) {
                        const f = F.get(b.guid); if (!f) continue;
                        n += b.n;
                        const prodNow = b.productivity == null ? 1 : b.productivity;
                        const base = f.tpmin || 0;
                        const cycles = b.n * base * prodNow;                   // production cycles per minute now
                        if (it.productivity && prodNow > 0.05) {
                            const k = Math.max(-prodNow, it.productivity / 100);
                            for (const o of f.outputs || []) add(o.Product, b.n * base * (o.Amount || 1) * k);
                            for (const x of f.inputs || []) if (x.Amount) add(x.Product, -b.n * base * x.Amount * k);     // more output uses more input
                        }
                        const extra = ci && ci.additionalOutputs ? ci.additionalOutputs.map(e => ({ product: e.ForceProductSameAsFactoryOutput ? (f.outputs[0] || {}).Product : e.Product, amount: e.Amount || 1, per: e.AdditionalOutputCycle || 1 }))
                                                                 : (it.extra || []);
                        const cyclesAfter = b.n * base * Math.max(0, prodNow + (it.productivity || 0) / 100);
                        for (const e of extra) if (e.product) add(e.product, cyclesAfter * e.amount / e.per);
                        for (const sw of (ci && ci.replaceInputs) || []) {
                            const inp = (f.inputs || []).find(x => x.Product === sw.OldInput);
                            if (inp) { add(sw.OldInput, cyclesAfter * (inp.Amount || 1)); add(sw.NewInput, -cyclesAfter * (inp.Amount || 1)); }
                        }
                        if (it.workforce) for (const m of f.maintenances || []) if (WF.has(m.Product)) workers += b.n * m.Amount * -it.workforce / 100;
                    }
                    for (const g of it.providedNeeds || []) {
                        const c = i.goods.find(x => x.good === g);
                        if (c && c.consumed > 0.05 && i.residents > 0) add(g, c.consumed);       // used less = a gain for the balance
                    }
                    if (!goods.size && !workers) continue;
                    const gl = [...goods].filter(([g, x]) => known.has(g) && g !== 1010017 && Math.abs(x) > 0.05).map(([g, x]) => {
                        const p = P.get(g), short = p && p.status === "short" ? -p.balance : 0;
                        const mk = makersOn(i, g)[0] || owned.flatMap(j => makersOn(j, g))[0];
                        const f = mk && F.get(mk.guid), per = f ? (f.tpmin || 0) * (mk.productivity || 1) : 0;
                        return { good: g, gain: x, short, balance: p ? p.balance : 0, used: (it.providedNeeds || []).includes(g),
                                 saves: per > 0 && x > 0 ? { n: Math.floor(x / per), factory: f } : null };
                    }).sort((a, b) => b.gain - a.gain);
                    // a gain counts most for a short good; a loss counts most where the good is short or would become short
                    const score = gl.reduce((s, x) => s + (x.gain > 0 ? x.gain * (x.short > 0 ? 3 : x.balance > x.gain ? 0.3 : 1)
                                                                      : x.gain * (x.short > 0 || x.balance + x.gain < 0 ? 3 : 0.3)), 0) + workers / 100;
                    r.places.push({ island: i, n, goods: gl, workers: Math.round(workers), score });
                }
                r.places.sort((a, b) => b.score - a.score);
                r.best = r.places[0] || null;
                r.score = r.best ? r.best.score : 0;
                if (r.best) for (const x of r.best.goods) if (x.short > 0) { r.tags.push(x.gain >= x.short ? "Fixes a shortage" : "Helps a shortage"); break; }
                if (r.best && r.best.goods.some(x => x.saves && x.saves.n > 0)) r.tags.push("Saves buildings");
            } else {
                r.kind = "ship";
                const SH = ships;
                for (const sp of shipPlan) {
                    const types = sp.current.ships.map(s => SH[s.guid]).filter(Boolean);
                    if (!types.length || !types.every(t => fits(it.alloc, t))) continue;
                    let f = 1;
                    const sea = 1 - PIER_SHARE;
                    if (it.speed) f = 1 / (sea / (1 + it.speed / 100) + PIER_SHARE);
                    if (it.cargoSlowdown && types[0].fullFactor < 1) {         // slower when loaded, about half the trip
                        const slow = 1 - types[0].fullFactor, now = 0.5 + 0.5 / (1 - slow), after = 0.5 + 0.5 / (1 - slow * (1 + it.cargoSlowdown / 100));
                        f *= now / after;
                    }
                    if (it.loading) f *= 1 / (sea + PIER_SHARE / (1 + it.loading / 100));
                    if (f <= 1.001 && !it.upkeep) continue;
                    const cap = sp.current.capacity, after = cap * f;
                    const fixes = sp.short && after >= sp.needT * 0.95;
                    r.places.push({ route: sp.route, ships: types.map(t => t.name), n: types.length, need: sp.needT, cap, after, short: sp.short, fixes,
                                    rt: sp.current.roundTrip, rtAfter: sp.current.roundTrip / f,
                                    score: (fixes ? 100 : 0) + (sp.short ? Math.min(after, sp.needT) - cap : 0.01 * Math.min(after - cap, sp.needT)) });
                }
                r.places.sort((a, b) => b.score - a.score);
                r.best = r.places[0] || null;
                r.score = r.best ? r.best.score : 0;
                if (r.places.some(p => p.fixes)) r.tags.push("Route can keep up");
                else if (r.places.some(p => p.short)) r.tags.push("Helps a full route");
            }
            out.push(r);
        }
        out.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
        return out;
    }

    const api = { evaluate, fits };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoModifiers = api;
})(typeof window !== "undefined" ? window : globalThis);
