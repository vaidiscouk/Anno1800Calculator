// Load planner: how many tonnes each route should load and unload per visit, so that each island
// gets what it uses (plus a top-up toward a target stock) and a shared source is split fairly,
// instead of ships taking everything up to a full slot.
//
// Works on the network model (model.js). All rates are t/min over the model window.
//   need at a stop   = used − made + Tobias exports − Tobias imports + what the island sends on
//                      by other routes (a hub passes goods on) − what other routes bring
//                      + a top-up: (target stock − stock) spread over REFILL_MIN
//   per visit        = need × minutes between this route's visits to that stop
//   at the source    = the sum of what its destinations need, scaled down evenly when the source
//                      makes less than all routes together ask for; when it makes more, the rest is
//                      sent too (shared by how much each destination uses), so the source never fills up
(function (root) {
    "use strict";
    const DEFAULTS = { bufferMin: 60, minStock: 50, refillMin: 120, round: 5, slotLimit: 100 };

    function plan(model, opt = {}) {
        const o = Object.assign({}, DEFAULTS, opt);
        const isl = new Map(model.islands.map(i => [i.aid, i]));
        const cellOf = (aid, g) => { const i = isl.get(aid); return i && i.goods.find(c => c.good === g); };
        const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
        const gapAt = (rid, aid) => {
            const v = (isl.get(aid) && isl.get(aid).visits[rid]) || [];
            if (v.length < 2) return null;
            return median(v.slice(1).map((t, i) => (t - v[i]) / 60000));
        };
        const up = x => Math.ceil(x / o.round) * o.round;

        // 1. every (route, good): where it is loaded and unloaded
        const legs = [];
        for (const r of model.routes) {
            if (!r.active || !r.stations) continue;
            const limit = Math.max(o.slotLimit, ...r.stations.flatMap(s => s.slots.map(x => x.amount)));
            const goods = new Set(r.stations.flatMap(s => s.slots.map(x => x.good)));
            for (const g of goods) {
                const stops = r.stations.map((s, i) => ({ i, aid: s.aid, slots: s.slots.filter(x => x.good === g) })).filter(s => s.slots.length);
                const from = stops.filter(s => s.slots.some(x => !x.unload)), to = stops.filter(s => s.slots.some(x => x.unload));
                if (from.length && to.length) legs.push({ route: r, good: g, from, to, limit });
            }
        }

        // 2. what each unloading stop needs from this route
        const byDest = new Map();                       // "aid:g" -> legs unloading there
        for (const L of legs) for (const d of L.to) {
            const k = d.aid + ":" + L.good;
            (byDest.get(k) || byDest.set(k, []).get(k)).push(L);
        }
        for (const L of legs) {
            L.dest = L.to.map(d => {
                const c = cellOf(d.aid, L.good) || { stock: 0, produced: 0, consumed: 0, tobiasIn: 0, tobiasOut: 0, traderIn: 0, traderOut: 0, routeIn: 0, routeOut: 0, byRoute: {} };
                const mine = Math.max(0, c.byRoute[L.route.id] || 0);
                const othersIn = Math.max(0, c.routeIn - mine);
                // a hub sends goods on: count its route exports as part of its use
                const passOn = c.routeOut;
                const use = c.consumed + c.tobiasOut + c.traderOut + passOn;
                const own = c.produced + c.tobiasIn + c.traderIn;
                const sharers = byDest.get(d.aid + ":" + L.good).length;
                const base = Math.max(0, use - own - othersIn);
                const target = Math.max(o.minStock, (use - own) * o.bufferMin);
                const topUp = (target - c.stock) / o.refillMin;
                const need = Math.max(0, base + topUp / sharers);
                return { aid: d.aid, stop: d.i, slots: d.slots, stock: c.stock, use, own, othersIn, target, topUp, need, base: base / sharers, gap: gapAt(L.route.id, d.aid) };
            });
            L.need = L.dest.reduce((s, d) => s + d.need, 0);
            L.base = L.dest.reduce((s, d) => s + d.base, 0);
        }

        // 3. fair split at each source: what it can spare, shared in proportion to need
        const bySrc = new Map();
        for (const L of legs) for (const f of L.from) {
            const k = f.aid + ":" + L.good;
            (bySrc.get(k) || bySrc.set(k, []).get(k)).push(L);
        }
        for (const [k, Ls] of bySrc) {
            const [aid, g] = k.split(":").map(Number);
            const c = cellOf(aid, g) || { stock: 0, produced: 0, consumed: 0, tobiasIn: 0, tobiasOut: 0, traderIn: 0, traderOut: 0, routeIn: 0, routeOut: 0 };
            const spare = Math.max(0, c.produced + c.tobiasIn + c.traderIn + c.routeIn - c.consumed - c.tobiasOut - c.traderOut
                                      + Math.max(0, c.stock - o.minStock) / o.refillMin);
            const asked = Ls.reduce((s, L) => s + L.need, 0);
            const f = asked > spare && asked > 0 ? spare / asked : 1;
            // more than everyone asks for: send the rest too (in proportion to use), or the source fills up
            const extra = Math.max(0, spare - asked), baseAll = Ls.reduce((s, L) => s + L.base, 0);
            for (const L of Ls) {
                const w = baseAll > 0 ? L.base / baseAll : 1 / Ls.length;
                L.source = { aid, spare, asked, factor: f, extra, stock: c.stock, sharedWith: Ls.length };
                L.extra = extra * w;
                L.give = L.need * f + L.extra;
            }
        }

        // 4. per-visit amounts and advice
        const out = [];
        for (const L of legs) {
            const slotsAt = s => s.slots.length;
            const rows = [];
            for (const f of L.from) {
                const gap = gapAt(L.route.id, f.aid);
                const per = gap ? up(L.give * gap) : null;
                rows.push({ stop: f.i, aid: f.aid, action: "load", now: f.slots.filter(x => !x.unload).reduce((s, x) => s + x.amount, 0),
                            slots: slotsAt(f), gap, perVisit: per, rate: L.give });
            }
            for (const d of L.dest) {
                const rate = d.need * L.source.factor + (L.base > 0 ? L.extra * d.base / L.base : L.extra / L.dest.length);
                const per = d.gap ? up(rate * d.gap) : null;
                rows.push({ stop: d.stop, aid: d.aid, action: "unload", now: d.slots.filter(x => x.unload).reduce((s, x) => s + x.amount, 0),
                            slots: slotsAt(d), gap: d.gap, perVisit: per, rate, dest: d });
            }
            const notes = [];
            for (const r of rows) {
                if (r.perVisit == null) { notes.push(`too few visits at ${isl.get(r.aid).name} to time it`); continue; }
                const cap = r.slots * L.limit;
                if (r.perVisit > cap) notes.push(`${isl.get(r.aid).name} needs ${r.perVisit} t per visit but ${r.slots} slot(s) hold ${cap} t: add ${Math.ceil(r.perVisit / L.limit) - r.slots} slot(s) or a faster/bigger ship`);
                r.perSlot = splitSlots(Math.min(r.perVisit, cap), r.slots, L.limit);
            }
            if (L.extra > 0.2)
                notes.push(`${isl.get(L.source.aid).name} makes ${L.extra.toFixed(1)} t/min more than the destinations need now; it is sent on so ${isl.get(L.source.aid).name} doesn't fill up, and stock builds up where it goes`);
            if (L.source && L.source.factor < 0.999)
                notes.push(`${isl.get(L.source.aid).name} can spare ${L.source.spare.toFixed(1)} t/min but ${L.source.sharedWith} route(s) ask ${L.source.asked.toFixed(1)}: every route gets ${(L.source.factor * 100).toFixed(0)} %`);
            out.push({ route: L.route, good: L.good, limit: L.limit, rows, need: L.need, give: L.give, source: L.source, notes });
        }
        return out;
    }

    // fill slots in order: full slots first, then the rest, then 0 for slots not needed
    function splitSlots(total, n, limit) {
        const a = [];
        for (let i = 0; i < n; i++) { const x = Math.max(0, Math.min(limit, total)); a.push(x); total -= x; }
        return a;
    }

    const api = { plan, DEFAULTS };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoPlanner = api;
})(typeof window !== "undefined" ? window : globalThis);
