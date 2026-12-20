// Save comparison (roadmap step 2): a small summary of every autosave the planner reads, and what
// changed between two of them.
//
//   snapshot()  one save in a few KB: residents, goods short, routes that can't keep up, ship upkeep,
//               every good's empire balance, and per island its residents, buildings and made/used
//               per good; plus the routes, ships per route and active Tobias contracts
//   diff()      two snapshots: the headline figures before and after, goods that got better or
//               worse with the likeliest reason for each (read from the two saves, not guessed),
//               what the player changed (buildings, routes, ships, contracts), and one thing worth
//               doing next
//
// Balances are the Production tab's: made minus used 1 h ahead, Tobias included, so "goods short"
// here is the same count as on the Overview.
(function (root) {
    "use strict";
    const VERSION = 1;
    const r1 = x => Math.round(x * 10) / 10;

    function snapshot(model, ctx, meta = {}) {
        const { params, prod, shipPlan, ships } = ctx;
        const SH = ships || {};
        const goods = {};
        for (const p of prod) if (p.made + p.used > 0.05 || Math.abs(p.balance) > 0.05)
            goods[p.good] = [r1(p.made), r1(p.used), r1(p.balance), r1(p.change), Math.round(p.stock || 0), p.status === "short" ? 1 : 0];
        const isl = {};
        for (const i of model.islands) {
            if (!i.owned || !(i.residents > 0 || (i.buildings || []).length || i.goods.some(c => c.produced + c.consumed > 0.05))) continue;
            const b = {}; for (const x of i.buildings || []) b[x.guid] = [x.n, x.productivity == null ? null : Math.round(x.productivity * 100)];
            const g = {};
            for (const c of i.goods) if (c.produced + c.consumed > 0.05 || Math.abs(c.change) > 0.05)
                g[c.good] = [r1(c.produced), r1(c.consumed), r1(c.change), Math.round(c.stock), r1(c.routeIn - c.routeOut), r1(c.tobiasIn - c.tobiasOut)];
            isl[i.aid] = { n: i.name, r: Math.round(i.residents), b, g };
        }
        const routes = {};
        for (const r of model.routes.filter(r => r.active)) {
            const carried = [...new Set(model.flows.filter(f => f.route === r.id).map(f => f.good))];
            routes[r.id] = { n: r.name, s: (model.ships || []).filter(s => s.route === r.id).map(s => s.guid), g: carried };
        }
        const fleet = {};
        for (const s of model.ships || []) { const t = SH[s.guid]; const k = t ? t.name : "#" + s.guid; fleet[k] = (fleet[k] || 0) + 1; }
        const upkeep = (model.ships || []).filter(s => s.route).reduce((t, s) => t + (SH[s.guid] ? SH[s.guid].upkeep : 0), 0);
        return {
            v: VERSION, t: model.gameTime || model.window.t1, w: model.window.t1, at: meta.at || Date.now(), name: meta.name || "", example: !!meta.example,
            residents: Math.round(model.residents), short: prod.filter(p => p.status === "short").length,
            routesShort: shipPlan.filter(r => r.short).map(r => ({ id: r.route.id, n: r.route.name, need: r1(r.needT), cap: r1(r.current.capacity),
                best: r.best ? `${r.best.n > 1 ? r.best.n + "× " : ""}${r.best.name}` : null })),
            upkeep, fleet, goods, isl, routes,
            contracts: (model.contracts || []).filter(c => c.active).map(c => ({ aid: c.aid, out: c.out, get: c.get, o: c.outAmount, g: c.getAmount })),
        };
    }

    // ---------- comparing two snapshots (a = before, b = after) ----------
    function diff(a, b, params) {
        const F = new Map((params.factories || []).map(f => [f.guid, f]));
        const fname = g => { const f = F.get(+g); return f ? ((f.locaText && f.locaText.english) || f.name) : "building #" + g; };
        const PN = new Map((params.products || []).map(p => [p.guid, (p.locaText && p.locaText.english) || p.name]));
        const pname = g => PN.get(+g) || "#" + g;
        const makers = new Map();                                    // good -> factory guids
        for (const f of params.factories || []) for (const o of f.outputs || []) (makers.get(o.Product) || makers.set(o.Product, []).get(o.Product)).push(f);
        const iname = aid => (b.isl[aid] || a.isl[aid] || { n: "island " + aid }).n;
        const plural = s => /y$/.test(s) ? s.slice(0, -1) + "ies" : /s$/.test(s) ? s : s + "s";
        const nOf = (n, s) => `${n} ${n === 1 ? s : plural(s)}`;
        const mins = (b.t - a.t) / 60000;

        // ---- what the player changed ----
        const changes = [];
        // buildings: per type, the islands that gained or lost some
        const types = new Set();
        for (const s of [a, b]) for (const i of Object.values(s.isl)) for (const g of Object.keys(i.b)) types.add(+g);
        const buildDelta = new Map();                                // factory -> [{aid, from, to}]
        for (const g of types) {
            const per = [];
            for (const aid of new Set([...Object.keys(a.isl), ...Object.keys(b.isl)])) {
                const x = ((a.isl[aid] || {}).b || {})[g], y = ((b.isl[aid] || {}).b || {})[g];
                const n0 = x ? x[0] : 0, n1 = y ? y[0] : 0;
                if (n0 !== n1) per.push({ aid: +aid, from: n0, to: n1 });
            }
            if (!per.length) continue;
            buildDelta.set(g, per);
            const tot0 = Object.values(a.isl).reduce((t, i) => t + ((i.b[g] || [0])[0]), 0), tot1 = Object.values(b.isl).reduce((t, i) => t + ((i.b[g] || [0])[0]), 0);
            const up = per.filter(p => p.to > p.from), down = per.filter(p => p.to < p.from);
            const nm = fname(g), f = F.get(g), icon = f && f.iconPath;
            if (up.length && down.length) changes.push({ kind: "build", factory: g, icon, score: 50 + Math.abs(tot1 - tot0),
                title: `${plural(nm)} moved`, sub: per.map(p => `${iname(p.aid)} ${p.from} → ${p.to}`).join(", ") });
            else for (const p of per) {
                const d = p.to - p.from;
                changes.push({ kind: "build", factory: g, icon, score: 40 + Math.abs(d), aid: p.aid,
                    title: `${d > 0 ? "+" : "−"}${nOf(Math.abs(d), nm)} on ${iname(p.aid)}`, sub: `${tot0} → ${tot1} in the empire` });
            }
        }
        // routes
        for (const [id, r] of Object.entries(b.routes)) if (!a.routes[id])
            changes.push({ kind: "route", route: +id, score: 60, title: `New route: ${r.n}`, sub: `${r.s.length} ship${r.s.length === 1 ? "" : "s"}` + (r.g.length ? ` · ${r.g.slice(0, 4).map(pname).join(", ")}` : " · nothing carried yet") });
        for (const [id, r] of Object.entries(a.routes)) if (!b.routes[id])
            changes.push({ kind: "route", route: +id, score: 55, title: `Route ended: ${r.n}`, sub: r.g.length ? `carried ${r.g.slice(0, 4).map(pname).join(", ")}` : "" });
        for (const [id, r] of Object.entries(b.routes)) {
            const o = a.routes[id]; if (!o || o.s.length === r.s.length) continue;
            const d = r.s.length - o.s.length;
            changes.push({ kind: "ship", route: +id, score: 45, title: `${d > 0 ? "+" : "−"}${Math.abs(d)} ship${Math.abs(d) === 1 ? "" : "s"} on ${r.n}`, sub: `${o.s.length} → ${r.s.length}` });
        }
        // fleet types
        for (const k of new Set([...Object.keys(a.fleet), ...Object.keys(b.fleet)])) {
            const n0 = a.fleet[k] || 0, n1 = b.fleet[k] || 0;
            if (n0 !== n1) changes.push({ kind: "fleet", score: 30, ship: k, title: `${n1 > n0 ? "+" : "−"}${nOf(Math.abs(n1 - n0), k)} in the fleet`, sub: `${n0} → ${n1}` });
        }
        // Tobias contracts
        const ck = c => `${c.aid}:${c.out}:${c.get}`;
        const ca = new Map(a.contracts.map(c => [ck(c), c])), cb = new Map(b.contracts.map(c => [ck(c), c]));
        const deal = c => `${c.o.toLocaleString("en-GB")} ${pname(c.out)} → ${c.g.toLocaleString("en-GB")} ${pname(c.get)}`;
        const ended = [...ca].filter(([k]) => !cb.has(k)).map(([, c]) => c);
        for (const [k, c] of cb) if (!ca.has(k)) {
            const was = ended.findIndex(x => x.aid === c.aid && x.get === c.get);      // same island and good: the contract was changed
            if (was >= 0) { const w = ended.splice(was, 1)[0]; changes.push({ kind: "tobias", good: c.get, score: 50, title: `Tobias: ${pname(c.get)} contract changed`, sub: `${deal(w)} → now ${deal(c)} per visit, ${iname(c.aid)}` }); }
            else changes.push({ kind: "tobias", good: c.get, score: 50, title: `Tobias: new ${pname(c.get)} contract`, sub: `${deal(c)} per visit, ${iname(c.aid)}` });
        }
        for (const c of ended) changes.push({ kind: "tobias", good: c.get, score: 50, title: `Tobias: ${pname(c.get)} contract ended`, sub: `was ${deal(c)} per visit, ${iname(c.aid)}` });
        changes.sort((x, y) => y.score - x.score);

        // ---- goods that got better or worse, with a reason ----
        const reasonFor = (g, better) => {
            g = +g;
            const why = [], builtOn = new Set();
            // 1. buildings that make it
            for (const f of makers.get(g) || []) for (const p of buildDelta.get(f.guid) || []) {
                const d = p.to - p.from;
                if ((d > 0) === better) builtOn.add(p.aid);
                if ((d > 0) === better) why.push({ s: 9, t: `${nOf(Math.abs(d), fname(f.guid))} ${d > 0 ? "added" : "removed"} on ${iname(p.aid)}` });
            }
            // 2. Tobias
            for (const c of b.contracts) if (c.get === g && !a.contracts.some(x => ck(x) === ck(c)) && better) why.push({ s: 8, t: "new Tobias contract" });
            for (const c of a.contracts) if (c.get === g && !b.contracts.some(x => ck(x) === ck(c)) && !better) why.push({ s: 8, t: "Tobias contract ended" });
            // 3. the island where made or used moved most
            let best = null;
            for (const aid of new Set([...Object.keys(a.isl), ...Object.keys(b.isl)])) {
                const x = ((a.isl[aid] || {}).g || {})[g] || [0, 0], y = ((b.isl[aid] || {}).g || {})[g] || [0, 0];
                const dm = y[0] - x[0], du = y[1] - x[1];
                for (const [d, k] of [[dm, "made"], [-du, "used"]]) if ((d > 0) === better && (!best || Math.abs(d) > Math.abs(best.d))) best = { aid, d, k, x, y };
            }
            if (best && Math.abs(best.d) >= 0.3 && !(best.k === "made" && builtOn.has(+best.aid))) {
                const ia = a.isl[best.aid] || { r: 0 }, ib = b.isl[best.aid] || { r: 0 }, dr = ib.r - ia.r;
                if (best.k === "used") {
                    const pop = dr !== 0 && Math.abs(dr) >= 20 && (dr > 0) !== better ? `${dr > 0 ? "more" : "fewer"} residents on ${iname(best.aid)} (${dr > 0 ? "+" : "−"}${Math.abs(dr).toLocaleString("en-GB")})` : `${better ? "less" : "more"} used on ${iname(best.aid)}`;
                    why.push({ s: 6, t: `${pop}: ${best.x[1].toFixed(1)} → ${best.y[1].toFixed(1)} t/min` });
                } else {
                    // made changed without a building change: inputs or productivity
                    const fs = (makers.get(g) || []).filter(f => (ib.b || {})[f.guid] || (ia.b || {})[f.guid]);
                    let t = `${better ? "more" : "less"} made on ${iname(best.aid)}: ${best.x[0].toFixed(1)} → ${best.y[0].toFixed(1)} t/min`;
                    if (!better) for (const f of fs) for (const inp of f.inputs || []) {
                        const gi = b.goods[inp.Product];
                        if (gi && gi[5]) { t = `${pname(inp.Product)} short, so the ${fname(f.guid)} slowed (${iname(best.aid)})`; break; }
                    }
                    const pa = fs.map(f => ((ia.b || {})[f.guid] || [])[1]).find(x => x != null), pb = fs.map(f => ((ib.b || {})[f.guid] || [])[1]).find(x => x != null);
                    if (pa != null && pb != null && pa !== pb && !/short/.test(t)) t += ` (productivity ${pa} % → ${pb} %)`;
                    why.push({ s: 5, t });
                }
            }
            // 4. a route that carries it and can't keep up now
            if (!better) for (const r of b.routesShort) if ((b.routes[r.id] || { g: [] }).g.includes(g) && !a.routesShort.some(x => x.id === r.id))
                why.push({ s: 4, t: `route ${r.n} can't keep up` });
            if (better) for (const r of a.routesShort) if ((a.routes[r.id] || { g: [] }).g.includes(g) && !b.routesShort.some(x => x.id === r.id))
                why.push({ s: 4, t: `route ${r.n} keeps up now` });
            for (const [id, r] of Object.entries(b.routes)) if (!a.routes[id] && r.g.includes(g)) why.push({ s: 7, t: `new route ${r.n}` });
            why.sort((x, y) => y.s - x.s);
            if (!why.length) {                                       // spread thinly: say which side moved, empire-wide
                const x = a.goods[g] || [0, 0], y = b.goods[g] || [0, 0], dm = y[0] - x[0], du = y[1] - x[1];
                why.push({ s: 1, t: Math.abs(du) >= Math.abs(dm) ? `used across the empire ${x[1].toFixed(1)} → ${y[1].toFixed(1)} t/min` : `made across the empire ${x[0].toFixed(1)} → ${y[0].toFixed(1)} t/min` });
            }
            return why.slice(0, 2).map(w => w.t).join("; ");
        };
        const moved = [];
        for (const g of new Set([...Object.keys(a.goods), ...Object.keys(b.goods)])) {
            const x = a.goods[g] || [0, 0, 0, 0, 0, 0], y = b.goods[g] || [0, 0, 0, 0, 0, 0];
            const d = y[2] - x[2];
            // what matters: a short good getting shorter or recovering; small swings of goods in surplus are noise
            const thresh = Math.max(0.5, 0.08 * Math.max(x[0], y[0], x[1], y[1]));
            if (Math.abs(d) < thresh && !(x[5] !== y[5] && Math.abs(d) >= 0.05)) continue;
            const weight = Math.abs(d) * ((x[5] || y[5]) ? 2 : 1) + (x[5] !== y[5] ? 10 : 0);
            moved.push({ good: +g, from: x[2], to: y[2], d, weight, wasShort: !!x[5], isShort: !!y[5] });
        }
        moved.sort((p, q) => q.weight - p.weight);
        const better = moved.filter(m => m.d > 0).slice(0, 8).map(m => ({ ...m, why: reasonFor(m.good, true) }));
        const worse = moved.filter(m => m.d < 0).slice(0, 8).map(m => ({ ...m, why: reasonFor(m.good, false) }));

        // ---- headline cards ----
        const newShort = b.routesShort.filter(r => !a.routesShort.some(x => x.id === r.id));
        const fixedShort = a.routesShort.filter(r => !b.routesShort.some(x => x.id === r.id));
        const fleetDiff = Object.keys({ ...a.fleet, ...b.fleet }).map(k => [k, (b.fleet[k] || 0) - (a.fleet[k] || 0)]).filter(([, d]) => d);
        const cards = {
            residents: { from: a.residents, to: b.residents },
            short: { from: a.short, to: b.short },
            routes: { from: a.routesShort.length, to: b.routesShort.length, added: newShort.map(r => r.n), fixed: fixedShort.map(r => r.n) },
            upkeep: { from: a.upkeep, to: b.upkeep, ships: fleetDiff.map(([k, d]) => `${nOf(Math.abs(d), k)} ${d > 0 ? "added" : "gone"}`) },
        };

        // ---- worth doing next ----
        let next = null;
        if (newShort.length) {
            const r = newShort[0];
            next = { kind: "ship", route: r.id, title: `${r.n} can't keep up`, sub: `Needs ${r.need.toFixed(1)} t/min, carries ${r.cap.toFixed(1)}.` + (r.best ? ` The Ships tab suggests ${r.best}.` : "") };
        } else if (worse.find(w => w.isShort)) {
            const w = worse.find(w => w.isShort);
            next = { kind: "good", good: w.good, title: `${pname(w.good)} is short and getting shorter`, sub: `${w.from.toFixed(1)} → ${w.to.toFixed(1)} t/min (${w.why}). Production and By good show where to add buildings.` };
        } else if (b.routesShort.length) {
            const r = b.routesShort[0];
            next = { kind: "ship", route: r.id, title: `${r.n} still can't keep up`, sub: `Needs ${r.need.toFixed(1)} t/min, carries ${r.cap.toFixed(1)}.` + (r.best ? ` The Ships tab suggests ${r.best}.` : "") };
        }
        return { mins, cards, better, worse, changes, next };
    }

    const api = { snapshot, diff, VERSION };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoCompare = api;
})(typeof window !== "undefined" ? window : globalThis);
