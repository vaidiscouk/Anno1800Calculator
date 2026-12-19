// Load planner: how many tonnes each route should load and unload per visit, so that each island
// gets what it uses (plus a top-up toward a target stock) and a shared source is split fairly,
// instead of ships taking everything up to a full slot.
//
// Works on the network model (model.js). All rates are t/min over the model window.
//   need at a stop   = used − made + Tobias exports − Tobias imports + what the island sends on
//                      by other routes (a hub passes goods on, as planned) + a top-up:
//                      (target stock − stock) spread over REFILL_MIN; when several routes bring the
//                      same good, they share this in proportion to what their sources can spare
//   per visit        = need × minutes between this route's visits to that stop
//   at the source    = the sum of what its destinations need, scaled down evenly when the source
//                      makes less than all routes together ask for; when it makes more, the rest stays
//                      there and is flagged (sending it on would only overfill the destinations)
(function (root) {
    "use strict";
    const DEFAULTS = { horizonMin: 60, bufferMin: 60, minStock: 50, refillMin: 120, round: 5, slotLimit: 100,
                       selfRefillMin: 10, unknownRefillMin: 20, reserveMargin: 1.5 };

    // Tonnes per cargo slot by ship type, with the "[Gameplay] Ship Capacity" mod (vanilla is 50 t).
    // The route's slot setting (e.g. 100) is only an upper limit: a Schooner still holds 50 t per slot.
    const SLOT_T = { 100438: 50, 100441: 75, 103108: 75, 1010062: 100, 118718: 100, 132404: 100, 100853: 500,
                     1059: 100, 1060: 100, 1654: 100, 1655: 100 };
    const SHIP_NAME = { 100438: "Schooner", 100441: "Clipper", 103108: "Clipper", 1010062: "Cargo Ship", 118718: "Great Eastern",
                        132404: "Reefer", 100853: "Oil Tanker", 1059: "airship", 1060: "airship", 1654: "airship", 1655: "airship" };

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
            const set = Math.max(...r.stations.flatMap(s => s.slots.map(x => x.amount)), 0) || o.slotLimit;
            const hold = r.ships.length ? Math.min(...r.ships.map(sh => SLOT_T[sh.guid] || 50)) : o.slotLimit;
            const limit = Math.min(set, hold);           // what one slot really carries
            const goods = new Set(r.stations.flatMap(s => s.slots.map(x => x.good)));
            for (const g of goods) {
                const stops = r.stations.map((s, i) => ({ i, aid: s.aid, slots: s.slots.filter(x => x.good === g) })).filter(s => s.slots.length);
                const from = stops.filter(s => s.slots.some(x => !x.unload)), to = stops.filter(s => s.slots.some(x => x.unload));
                if (from.length && to.length) legs.push({ route: r, good: g, from, to, limit });
            }
        }

        // 2-3 run a few times: a hub's need includes what it sends on, and that is the plan's own
        // output (not what ships shovel today), so recompute until it settles
        let planned = null;
        for (let round = 0; round < 4; round++) {
        // 2. what each unloading stop needs from this route
        const byDest = new Map();                       // "aid:g" -> legs unloading there
        for (const L of legs) for (const d of L.to) {
            const k = d.aid + ":" + L.good;
            (byDest.get(k) || byDest.set(k, []).get(k)).push(L);
        }
        for (const L of legs) {
            L.dest = L.to.map(d => {
                const c = cellOf(d.aid, L.good) || { stock: 0, produced: 0, consumed: 0, tobiasIn: 0, tobiasOut: 0, traderIn: 0, traderOut: 0, routeIn: 0, routeOut: 0, byRoute: {} };
                // several routes bring this good here: they share the need in proportion to what
                // their sources can spare (equal shares until that is known)
                const sharing = byDest.get(d.aid + ":" + L.good);
                const spareOf = X => (X.source ? X.source.spare : 1);
                const sumSpare = sharing.reduce((t, X) => t + spareOf(X), 0);
                const w = sumSpare > 0 ? spareOf(L) / sumSpare : 1 / sharing.length;
                const othersIn = 0;
                // a hub sends goods on: count its route exports as part of its use
                const passOn = planned ? (planned.get(d.aid + ":" + L.good) || 0) : c.routeOut;
                // plan for what the island will use HORIZON minutes from now at its measured growth
                const isl_ = isl.get(d.aid), grow = 1 + (isl_ && isl_.growth ? isl_.growth : (model.growth || 0)) * o.horizonMin / 60;
                const use = c.consumed * grow + c.tobiasOut + c.traderOut + passOn;
                const own = c.produced + c.tobiasIn + c.traderIn;
                const base = Math.max(0, use - own);
                const target = Math.max(o.minStock, (use - own) * o.bufferMin);
                const topUp = (target - c.stock) / o.refillMin;
                const total = Math.max(0, base + topUp);
                const need = total * w;
                return { aid: d.aid, stop: d.i, slots: d.slots, stock: c.stock, use, own, target, topUp, total, share: w,
                         sharedWith: sharing.length, need, gap: gapAt(L.route.id, d.aid) };
            });
            L.need = L.dest.reduce((s, d) => s + d.need, 0);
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
            // more than everyone asks for: it stays at the source (sending it on would only overfill
            // the destinations); flagged so production can be cut or another destination added
            const extra = Math.max(0, spare - asked);
            for (const L of Ls) {
                L.source = { aid, spare, asked, factor: f, extra, stock: c.stock, sharedWith: Ls.length,
                             made: c.produced + c.tobiasIn + c.traderIn, routeIn: c.routeIn, localUse: c.consumed + c.tobiasOut + c.traderOut };
                L.give = L.need * f;
            }
        }
        const next = new Map();
        for (const L of legs) for (const fr of L.from) next.set(fr.aid + ":" + L.good, (next.get(fr.aid + ":" + L.good) || 0) + L.give);
        planned = next;
        }

        // 4b. warehouse reserve (the game's minimum stock): where an island uses a good itself and
        // ships also load it there, keep enough for the island until it is topped up again
        const reserves = [];
        const loadedAt = new Map();                     // "aid:g" -> legs loading there
        for (const L of legs) for (const f of L.from) { const k = f.aid + ":" + L.good; (loadedAt.get(k) || loadedAt.set(k, []).get(k)).push(L); }
        for (const [k, Ls] of loadedAt) {
            const [aid, g] = k.split(":").map(Number);
            const i = isl.get(aid), c = cellOf(aid, g);
            if (!i || !i.owned || !c || c.consumed < 0.1) continue;
            // topped up by its own production (continuous) or by the routes that unload it here
            const inbound = legs.filter(L => L.good === g && L.to.some(d => d.aid === aid));
            const gaps = inbound.map(L => gapAt(L.route.id, aid)).filter(x => x);
            const selfMade = c.produced + c.tobiasIn >= c.consumed * 0.9;
            const refill = selfMade ? o.selfRefillMin : (gaps.length ? Math.max(...gaps) : o.unknownRefillMin);
            const suggest = Math.max(10, Math.ceil(c.consumed * refill * o.reserveMargin / 10) * 10);
            const now = (i.minStock && i.minStock[g]) || 0;
            reserves.push({ aid, island: i.name, good: g, use: c.consumed, made: c.produced, refill, selfMade,
                            now, suggest, stock: c.stock, routes: Ls.map(L => L.route.name) });
        }
        reserves.sort((a, b) => (b.suggest - b.now) - (a.suggest - a.now));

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
                const rate = d.need * (L.source ? L.source.factor : 1);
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
            // Amounts only matter where ships share something: a source that several routes take
            // from, or that is also used on the island itself. A plain supply run (one route takes
            // everything a producer makes) can stay at full slots; there we only check it is enough.
            const S = L.source;
            L.mode = S && (S.sharedWith > 1 || S.localUse > 0.1 || L.from.length > 1) ? "set" : "full";
            const needAll = L.dest.reduce((t, d) => t + Math.max(0, d.use - d.own) * d.share, 0);
            const gapS = rows.find(r => r.action === "load") && rows.find(r => r.action === "load").gap;
            const shipRate = gapS ? rows.find(r => r.action === "load").slots * L.limit / gapS : null;
            // What the ship really moved. If the source warehouse is well stocked but the ship still
            // takes far less than its slots hold, it is limited by time at the pier (loading), not by size.
            const srcCell = S && cellOf(S.aid, L.good);
            const moved = srcCell ? Math.max(0, -(srcCell.byRoute[L.route.id] || 0)) : null;
            const loadRow = rows.find(r => r.action === "load");
            const perVisitMoved = moved != null && gapS ? moved * gapS : null;
            const pierLimited = srcCell && loadRow && perVisitMoved != null && srcCell.stock > 2 * loadRow.slots * L.limit &&
                                perVisitMoved < 0.8 * loadRow.slots * L.limit;
            L.check = { needAll, supply: S ? S.made + S.routeIn - S.localUse : 0, shipRate: pierLimited ? Math.min(moved, shipRate) : shipRate,
                        capacityRate: shipRate, moved, perVisitMoved, pierLimited };
            if (L.mode === "full") {
                notes.length = 0;
                if (S && L.check.supply < needAll * 0.95)
                    notes.push(`not enough: ${isl.get(S.aid).name} makes or receives ${L.check.supply.toFixed(1)} t/min, destinations use ${needAll.toFixed(1)} (short ${(needAll - L.check.supply).toFixed(1)} t/min)`);
                const want = needAll;                       // enough for where it goes is what matters
                const shipType = L.route.ships.length ? SHIP_NAME[L.route.ships[0].guid] || "ship" : "ship";
                const full = perVisitMoved != null && loadRow && perVisitMoved >= 0.8 * loadRow.slots * L.limit;
                if (moved != null && moved < want * 0.95 && srcCell && srcCell.stock > loadRow.slots * L.limit) {
                    if (full) notes.push(`ship is full every trip: the ${shipType} carries ${loadRow.slots} × ${L.limit} t = ${loadRow.slots * L.limit} t per visit every ${gapS.toFixed(1)} min (${moved.toFixed(1)} t/min) while ${Math.round(srcCell.stock)} t wait; ${isl.get(L.dest[0].aid).name} needs ${want.toFixed(1)} t/min: give it another slot, use a ship with bigger slots, or add a second ship`);
                    else notes.push(`ship takes only ~${Math.round(perVisitMoved)} t per visit (${moved.toFixed(1)} t/min) although ${Math.round(srcCell.stock)} t wait and it holds ${loadRow.slots * L.limit} t; ${isl.get(L.dest[0].aid).name} needs ${want.toFixed(1)} t/min: check the route's slot settings`);
                } else if (shipRate != null && shipRate < want * 0.95)
                    notes.push(`ship can't keep up: carries at most ${shipRate.toFixed(1)} t/min (${loadRow.slots} slots × ${L.limit} t every ${gapS.toFixed(1)} min), needed ${want.toFixed(1)}`);
            }
            if (L.mode === "set" && L.source && L.source.extra > 1 && L.source.stock > 200)
                notes.push(`${isl.get(L.source.aid).name} has ${L.source.extra.toFixed(1)} t/min more than all its routes need: its stock will grow (cut production or add a destination)`);
            if (L.mode === "set" && L.source && L.source.factor < 0.999)
                notes.push(`${isl.get(L.source.aid).name} can spare ${L.source.spare.toFixed(1)} t/min but ${L.source.sharedWith} route(s) ask ${L.source.asked.toFixed(1)}: every route gets ${(L.source.factor * 100).toFixed(0)} %`);
            out.push({ route: L.route, good: L.good, limit: L.limit, rows, need: L.need, give: L.give, source: L.source, notes, mode: L.mode, check: L.check });
        }
        out.reserves = reserves;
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
