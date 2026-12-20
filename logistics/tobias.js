// Tobias: make it or trade for it.
//
// Exchange rate (worked out from your own contracts): tonnes you get per tonne you send =
//   exchangeWeight(sent) / exchangeWeight(got)   (calculator data)
//   × exportFactor(sent) / importFactor(got)
// Export factors (1.0-2.0, the Docklands export bonus) and import factors (1.0-1.6) are solved together
// as the smallest values that fit every existing contract. Quartz Sand on this save has the top export
// factor 2.0. Goods never traded get 1.0 for export and 1.2 for import (an estimate, marked as such).
// Checked in-game 20/12/2026: Pocket Watches -> Iron offered 1 : 29.8, predicted 29.8.
//
// For each short good the page compares
//   build:  buildings for the good and its input chain (recipe, 100 % productivity)
//   trade:  the export good's buildings needed to pay for it, at a Docklands island with spare of it
// and suggests the option with fewer buildings.
(function (root) {
    "use strict";

    function rates(model, params) {
        const EW = new Map(params.products.map(p => [p.guid, p.exchangeWeight]));
        const m = (c) => { const a = EW.get(c.out), b = EW.get(c.get); return a && b ? c.ratio / (a / b) : null; };
        // each contract gives m = exportFactor(sent) / importFactor(got); both factors are at least 1.
        // Solve for the smallest factors that fit every contract (alternate until nothing changes).
        const obs = (model.contracts || []).map(c => ({ c, x: m(c) })).filter(o => o.x);
        const ef = new Map(), impF = new Map();
        for (let it = 0; it < 20; it++) {
            let changed = false;
            for (const { c, x } of obs) {
                const e = Math.max(ef.get(c.out) || 1, x * (impF.get(c.get) || 1));
                if (e > (ef.get(c.out) || 1) + 1e-6) { ef.set(c.out, e); changed = true; } else if (!ef.has(c.out)) ef.set(c.out, e);
                const i = Math.max(impF.get(c.get) || 1, (ef.get(c.out) || 1) / x);
                if (i > (impF.get(c.get) || 1) + 1e-6) { impF.set(c.get, i); changed = true; } else if (!impF.has(c.get)) impF.set(c.get, i);
            }
            if (!changed) break;
        }
        const ratio = (send, get) => {
            const a = EW.get(send), b = EW.get(get);
            if (!a || !b) return null;
            const known = (model.contracts || []).find(c => c.out === send && c.get === get);
            if (known) return { r: known.ratio, estimate: false };
            return { r: a / b * (ef.get(send) || 1) / (impF.get(get) || 1.2), estimate: !ef.has(send) || !impF.has(get) };
        };
        return { ratio, ef, impF };
    }

    // buildings to make `rate` t/min of good g, including its inputs (recipe, 100 %), up to 4 levels deep
    function chain(params, g, rate, depth = 0, seen = new Set()) {
        const f = params.factories.find(x => (x.outputs || []).some(o => o.Product === g) && x.tpmin && /^[A-Z]/.test(x.name || ""));
        if (!f || depth > 4 || seen.has(g)) return { buildings: 0, list: [] };
        seen.add(g);
        const out = f.outputs.find(o => o.Product === g).Amount || 1;
        const n = rate / (f.tpmin * out);
        let buildings = Math.ceil(n), list = [{ factory: f.name, n: Math.ceil(n) }];
        for (const i of f.inputs || []) {
            if (typeof i.Amount !== "number") continue;
            const sub = chain(params, i.Product, n * f.tpmin * i.Amount, depth + 1, seen);
            buildings += sub.buildings; list = list.concat(sub.list);
        }
        return { buildings, list };
    }

    // prod: production check results; model: network model
    function compare(model, params, prod, opt = {}) {
        const R = rates(model, params);
        const docks = new Set((model.contracts || []).map(c => c.aid));
        // what could be sent to Tobias: goods the whole empire has spare of (not ones Tobias brings in),
        // held at a Docklands island; the free part is the smaller of island and empire surplus
        const empireSpare = new Map(prod.filter(x => x.balance > 1 && x.tobiasIn < 0.1).map(x => [x.good, x.balance]));
        const sendable = new Set(opt.sendGoods || [...empireSpare.keys()]);
        const spare = [];
        for (const i of model.islands) {
            if (!docks.has(i.aid)) continue;
            for (const c of i.goods) {
                if (!sendable.has(c.good) || c.tobiasIn > 0.1) continue;
                const s = Math.min(empireSpare.get(c.good) || 0, c.produced + c.routeIn - c.consumed - c.routeOut - c.tobiasOut);
                if (s > 1) spare.push({ island: i, good: c.good, spare: s });
            }
        }
        // raw goods made at a Docklands island (no inputs, e.g. Quartz Sand): cheap to make more of to pay with
        const rawMaker = g => params.factories.find(f => (f.outputs || []).some(o => o.Product === g) && !(f.inputs || []).some(i => typeof i.Amount === "number"));
        for (const i of model.islands) {
            if (!docks.has(i.aid)) continue;
            for (const c of i.goods) if (c.produced > 0.5 && rawMaker(c.good) && !spare.some(s => s.island === i && s.good === c.good))
                spare.push({ island: i, good: c.good, spare: 0, raw: true });
        }
        const left = new Map(spare.map(s => [s.island.aid + ":" + s.good, s.spare]));   // spare is used up as it is offered
        const out = [];
        for (const p of prod.filter(x => x.status === "short").sort((a, b) => a.balance - b.balance)) {
            const need = -p.balance;
            const build = chain(params, p.good, need);
            let best = null;
            for (const s of spare) {
                if (s.good === p.good) continue;
                const rr = R.ratio(s.good, p.good);
                if (!rr || !(rr.r > 0)) continue;
                const send = need / rr.r;                         // t/min to send
                const free = Math.max(0, left.get(s.island.aid + ":" + s.good) || 0);
                const payChain = chain(params, s.good, Math.max(0, send - free));   // extra buildings if spare doesn't cover it
                const opt_ = { send: s.good, from: s.island, sendRate: send, perVisit: send * 20, getPerVisit: need * 20, ratio: rr.r, estimate: rr.estimate,
                               covered: Math.min(1, free / send), buildings: payChain.buildings, list: payChain.list, key: s.island.aid + ":" + s.good };
                if (!best || opt_.buildings < best.buildings || (opt_.buildings === best.buildings && opt_.sendRate < best.sendRate)) best = opt_;
            }
            const suggest = best && best.buildings < build.buildings ? "trade" : "build";
            if (suggest === "trade") left.set(best.key, Math.max(0, (left.get(best.key) || 0) - best.sendRate));
            out.push({ good: p.good, need, build, trade: best, suggest });
        }
        out.sort((a, b) => (b.suggest === "trade") - (a.suggest === "trade") || b.need - a.need);
        out.rates = R;
        return out;
    }

    const api = { compare, rates, chain };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoTobias = api;
})(typeof window !== "undefined" ? window : globalThis);
