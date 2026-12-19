// Hub comparison for one good: who makes it, who uses it (1 h ahead at measured growth), and how it
// could flow: as now, straight from the makers, through one hub, or through one hub per region.
// Each option is scored by
//   routes        how many ship routes it takes (fewer = calmer ports)
//   tonne-min     tonnes × minutes at sea per minute of supply (the ship work the option needs)
//   longest       the longest time from maker to user (how fast a shortage is fixed)
// Travel times: inside a region, straight distance between islands converted with the sea factor
// fitted on your routes for a Clipper-speed ship; between regions, the measured crossing time.
(function (root) {
    "use strict";
    const SC = root.AnnoShipChoice || (typeof require === "function" ? require("./shipchoice.js") : null);
    const SH = (root.AnnoShips || (typeof require === "function" ? require("./ships.js") : null)).SHIPS;

    // one-way sailing minutes between two islands for a Clipper-speed ship
    function timeFn(model, opt = {}) {
        const cSea = opt.cSea || 52, speed = SC.eff(100441) * cSea;      // map units per minute, Clipper
        const cross = new Map();
        for (const t of model.transfers || []) { const k = [t.from, t.to].sort().join(":"); cross.set(k, Math.max(cross.get(k) || 0, t.min)); }
        return (a, b) => {
            if (a.aid === b.aid) return 0;
            if (a.sguid === b.sguid) return Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z) / speed;
            return 2 + (cross.get([a.sguid, b.sguid].sort().join(":")) || 4.5) + 2;   // sail to the edge, cross, sail in
        };
    }

    function compare(model, good, opt = {}) {
        const H = (opt.horizonMin || 60) / 60;
        const time = timeFn(model, opt);
        const isl = model.islands.filter(i => i.owned && i.pos);
        const byId = new Map(isl.map(i => [i.aid, i]));

        const makers = [], users = [];
        for (const i of isl) {
            const c = i.goods.find(x => x.good === good);
            if (!c) continue;
            const use = c.consumed * (1 + (i.growth || model.growth || 0) * H) + c.tobiasOut;
            const make = c.produced + c.tobiasIn;
            if (make - use > 0.3) makers.push({ i, rate: make - use });
            else if (use - make > 0.1) users.push({ i, rate: use - make });
        }
        const total = users.reduce((s, u) => s + u.rate, 0);
        const made = makers.reduce((s, m) => s + m.rate, 0);
        const out = { good, makers, users, total, made, options: [] };
        if (!users.length || !makers.length) return out;

        // makers share the supply in proportion to their surplus
        const share = m => m.rate / made;
        // supply each place from the nearest makers first (greedy transport plan)
        const allocate = (sinks) => {
            const left = new Map(makers.map(m => [m.i.aid, m.rate])), need = new Map(sinks.map(k => [k.i.aid, k.rate]));
            const pairs = [];
            for (const k of sinks) for (const m of makers) pairs.push({ m, k, t: time(m.i, k.i) });
            pairs.sort((a, b) => a.t - b.t);
            const legs = [];
            for (const p of pairs) {
                const x = Math.min(left.get(p.m.i.aid), need.get(p.k.i.aid));
                if (x <= 0.01) continue;
                left.set(p.m.i.aid, left.get(p.m.i.aid) - x); need.set(p.k.i.aid, need.get(p.k.i.aid) - x);
                legs.push({ from: p.m.i, to: p.k.i, flow: x, t: p.t });
            }
            // not enough made: the rest is still owed, shared out in proportion
            for (const k of sinks) { const r = need.get(k.i.aid); if (r > 0.01) for (const m of makers) legs.push({ from: m.i, to: k.i, flow: r * share(m), t: time(m.i, k.i), short: true }); }
            return legs.filter(l => l.from.aid !== l.to.aid);
        };
        const score = (name, legs, paths) => {
            const routes = new Set(legs.map(l => l.from.aid + ">" + l.to.aid)).size;
            const tonmin = legs.reduce((s, l) => s + l.flow * time(l.from, l.to), 0);
            const longest = Math.max(...paths);
            return { name, legs, routes, tonmin, longest };
        };

        // 1. now: the routes that carry this good today
        const nowLegs = [];
        for (const f of model.flows.filter(f => f.good === good)) {
            for (const [a, x] of Object.entries(f.from)) for (const [b, y] of Object.entries(f.to)) {
                const A = byId.get(+a), B = byId.get(+b);
                if (A && B) nowLegs.push({ from: A, to: B, flow: Math.min(x, y), route: f.route });
            }
        }
        if (nowLegs.length) {
            const r = score("As now", nowLegs, nowLegs.map(l => time(l.from, l.to)));
            r.routes = new Set(nowLegs.map(l => l.route)).size;
            out.options.push(r);
        }

        // 2. direct: each user from its nearest makers
        {
            const legs = allocate(users);
            out.options.push(score("Direct from nearest makers", legs, legs.map(l => l.t)));
        }

        // 3. one hub (any island you own that is a maker, a user, or in their regions)
        const regions = new Set([...makers, ...users].map(x => x.i.sguid));
        const cands = isl.filter(i => regions.has(i.sguid));
        const hubOpts = [];
        for (const h of cands) {
            const legs = [], paths = [];
            for (const l of allocate([{ i: h, rate: total }])) legs.push(l);
            for (const u of users) if (u.i.aid !== h.aid) legs.push({ from: h, to: u.i, flow: u.rate });
            for (const u of users) for (const m of makers) paths.push(time(m.i, h) + time(h, u.i));
            const r = score(`One hub: ${h.name}`, legs, paths); r.hubs = [h]; hubOpts.push(r);
        }
        hubOpts.sort((a, b) => a.tonmin - b.tonmin);
        out.options.push(...hubOpts.slice(0, 3));

        // 4. one hub per region: the island in each region that reaches that region's users fastest
        {
            const legs = [], paths = [], hubs = [], hubFeeds = [];
            const byRegion = new Map();
            for (const u of users) (byRegion.get(u.i.sguid) || byRegion.set(u.i.sguid, []).get(u.i.sguid)).push(u);
            for (const [sg, us] of byRegion) {
                const inR = isl.filter(i => i.sguid === sg);
                let best = null, bt = Infinity;
                for (const h of inR) { const t = us.reduce((s, u) => s + u.rate * time(h, u.i), 0) + makers.reduce((s, m) => s + share(m) * time(m.i, h), 0) * us.reduce((s, u) => s + u.rate, 0); if (t < bt) { bt = t; best = h; } }
                hubs.push(best);
                const regionUse = us.reduce((s, u) => s + u.rate, 0);
                hubFeeds.push({ i: best, rate: regionUse });
                for (const u of us) if (u.i.aid !== best.aid) legs.push({ from: best, to: u.i, flow: u.rate });
                for (const u of us) for (const m of makers) paths.push(time(m.i, best) + time(best, u.i));
            }
            legs.push(...allocate(hubFeeds));
            if (hubs.length > 1) { const r = score(`Hub per region: ${hubs.map(h => h.name).join(", ")}`, legs, paths); r.hubs = hubs; out.options.push(r); }
        }
        // best = fewest routes among those within 15 % of the lowest ship work, then least ship work
        const minWork = Math.min(...out.options.filter(o => o.name !== "As now").map(o => o.tonmin));
        out.best = out.options.filter(o => o.name !== "As now" && o.tonmin <= minWork * 1.15).sort((a, b) => a.routes - b.routes || a.tonmin - b.tonmin)[0];
        return out;
    }

    // Whole network: the same goods moved (a) straight from the nearest makers, or (b) through one hub
    // per region. Routes = distinct island-to-island links, because one route carries many goods.
    function network(model, opt = {}) {
        const skip = new Set([1010017, ...(opt.skip || [])]);
        const goods = new Set();
        for (const i of model.islands) if (i.owned) for (const c of i.goods) if (!skip.has(c.good) && (c.consumed > 0.1 || c.produced > 0.1)) goods.add(c.good);
        const per = [...goods].map(g => compare(model, g, opt)).filter(r => r.users.length && r.makers.length);
        const isl = model.islands.filter(i => i.owned && i.pos);
        const time = timeFn(model, opt);
        const byReg = new Map();
        for (const i of isl) (byReg.get(i.sguid) || byReg.set(i.sguid, []).get(i.sguid)).push(i);
        const scen = (name, legsOf) => {
            const links = new Map(); let tonmin = 0;
            for (const r of per) for (const l of legsOf(r)) {
                const k = l.from.aid + ">" + l.to.aid;
                const e = links.get(k) || { from: l.from, to: l.to, flow: 0, goods: new Set(), byGood: new Map() };
                e.flow += l.flow; e.goods.add(r.good); e.byGood.set(r.good, (e.byGood.get(r.good) || 0) + l.flow); links.set(k, e);
                tonmin += l.flow * (l.t != null ? l.t : 0);
            }
            return { name, links: [...links.values()], routes: links.size, tonmin };
        };
        const direct = scen("Direct from nearest makers", r => (r.options.find(o => o.name.startsWith("Direct")) || { legs: [] }).legs);
        const hubs = new Map();                    // region -> hub: your choice, or the island that uses or passes on the most goods
        for (const [sg, list] of byReg) {
            const chosen = opt.hubs && opt.hubs[sg] && list.find(i => i.aid === +opt.hubs[sg]);
            let best = chosen || null, bv = -1;
            if (!best) for (const i of list) { const v = i.goods.reduce((s, c) => s + c.consumed + c.routeIn, 0); if (v > bv) { bv = v; best = i; } }
            hubs.set(sg, best);
        }
        const viaHub = scen("One hub per region", r => {
            const legs = [];
            for (const l of (r.options.find(o => o.name.startsWith("Direct")) || { legs: [] }).legs) {
                const hf = hubs.get(l.from.sguid), ht = hubs.get(l.to.sguid);
                const chain = [l.from, hf, ht, l.to].filter((x, k, a) => x && (k === 0 || x.aid !== a[k - 1].aid));
                for (let k = 0; k + 1 < chain.length; k++) legs.push({ from: chain[k], to: chain[k + 1], flow: l.flow, t: time(chain[k], chain[k + 1]) });
            }
            return legs;
        });
        // ship calls per hour at each hub (a call moves about LOAD t; load and unload counted once each)
        const LOAD = opt.loadPerCall || 300;
        const calls = new Map();
        for (const l of viaHub.links) for (const end of [l.from, l.to]) calls.set(end.aid, (calls.get(end.aid) || 0) + l.flow * 60 / LOAD);
        const hubInfo = [...hubs.values()].map(h => ({ island: h, calls: calls.get(h.aid) || 0, piers: h.piers || 0 }));
        return { goods: per.length, direct, viaHub, hubs: [...hubs.values()], hubInfo, byRegion: byReg };
    }

    // Detailed plan for a hub layout: for every link, the ship type and count, and tonnes per visit
    // for each good, packed into each ship's slots. Uses the same cost rule as the Ships tab:
    // upkeep, plus 750 for every ship beyond the first on a link.
    function plan(model, net, opt = {}) {
        const SH_ = SH, eff = SC.eff, PIER = opt.pierTpm || 400, margin = opt.margin || 1.2, EXTRA = opt.extraShip != null ? opt.extraShip : 750;
        const cSea = opt.cSea || 52, cAir = opt.cAir || 83;
        const cross = new Map();
        for (const t of model.transfers || []) { const k = [t.from, t.to].sort().join(":"); cross.set(k, Math.max(cross.get(k) || 0, t.min)); }
        const OIL = 1010566;
        const oneWay = (a, b, g) => {
            const s = SH_[g];
            if (a.sguid === b.sguid) return Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z) / ((s.air ? cAir : cSea) * eff(g));
            return 4 * eff(100441) / eff(g) + (cross.get([a.sguid, b.sguid].sort().join(":")) || 4.5) / s.openSea;
        };
        const out = [];
        for (const l of net.viaHub.links) {
            const goods = [...l.byGood].filter(([, f]) => f > 0.05);
            if (!goods.length) continue;
            const oilOnly = goods.every(([g]) => g === OIL), hasOil = goods.some(([g]) => g === OIL);
            let best = null;
            for (const g of Object.keys(SH_).map(Number)) {
                const s = SH_[g];
                if (g === 103108 || (s.oilOnly && !oilOnly) || (!s.oilOnly && hasOil && oilOnly)) continue;
                let rt = 2 * oneWay(l.from, l.to, g), slotsNeed = 0, n = 1, loads = [];
                for (let it = 0; it < 4; it++) {
                    loads = goods.map(([gg, f]) => { const t = Math.ceil(f * rt * margin / 5) * 5; return { good: gg, flow: f, perVisit: t, slots: Math.max(1, Math.ceil(t / s.t)) }; });
                    slotsNeed = loads.reduce((x, y) => x + y.slots, 0);
                    n = Math.max(1, Math.ceil(slotsNeed / s.slots));
                    const tonnesPerShip = loads.reduce((x, y) => x + y.perVisit, 0) / n;
                    rt = 2 * oneWay(l.from, l.to, g) + 2 * tonnesPerShip / (PIER * s.loading);
                }
                const score = n * s.upkeep + (n - 1) * EXTRA;
                if (!best || score < best.score) best = { guid: g, name: s.name, n, rt, score, upkeep: n * s.upkeep, loads, slotT: s.t, slotsPerShip: s.slots };
            }
            // pack goods into ships (largest first), splitting a good over ships if it needs more slots than one ship has
            const ships = Array.from({ length: best.n }, () => ({ free: best.slotsPerShip, cargo: [] }));
            for (const ld of best.loads.slice().sort((a, b) => b.slots - a.slots)) {
                let need = ld.slots, tons = ld.perVisit;
                while (need > 0) {
                    const sh = ships.slice().sort((a, b) => b.free - a.free)[0];
                    if (sh.free <= 0) break;
                    const k = Math.min(need, sh.free), t = Math.min(tons, k * best.slotT);
                    sh.cargo.push({ good: ld.good, slots: k, tonnes: t }); sh.free -= k; need -= k; tons -= t;
                }
            }
            out.push({ from: l.from, to: l.to, flow: l.flow, goods: goods.length, ship: best, ships });
        }
        out.sort((a, b) => b.flow - a.flow);
        out.total = { routes: out.reduce((s, x) => s + x.ship.n, 0), upkeep: out.reduce((s, x) => s + x.ship.upkeep, 0) };
        return out;
    }

    const api = { compare, network, plan };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoHub = api;
})(typeof window !== "undefined" ? window : globalThis);
