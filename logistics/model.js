// Network model (roadmap step 2): for every island and good, where it comes from and where it goes,
// measured from one save over the same window as the game's own statistics (~110 min).
//
//   change in stock = produced + route in − route out + trader in − trader out − used here
//
// Everything on the right except "used here" is measured from the save:
//   produced           EconomyStatisticManager snapshots, GenerationPerProduct (t/min)
//   stock              snapshots, AmountPerProduct (first and last snapshot in the window)
//   route in/out       AreaInfo/PassiveTrade/History/TradeRouteEntries (every ship visit, timed)
//   trader in/out      AreaInfo/PassiveTrade/History/PassiveTradeEntries (Captain Tobias at the
//                      Docklands, other traders), timed
// "used here" is the balance; the game also records consumption itself (ConsumptionPerProduct), so the
// difference between the two ("gap") checks the model. A clear gap is flagged.
(function (root) {
    "use strict";
    const A = root.AnnoSave || (typeof require === "function" ? require("./annosave.js") : null);
    const { first, all, pairs, i32, u16, i64, f32, utf16 } = A;

    const REGION = { 180023: "OW", 180025: "NW", 110934: "CT", 180045: "AR", 112132: "EN" };
    const TOBIAS_SHIP = 132706;
    // loading piers (assets.xml HarborLandingStage7): Old World, New World, Arctic, Enbesa, and the high-tech piers
    const PIERS = new Set([100519, 101344, 116030, 117871, 125028, 125191, 125192, 125193]);                         // Captain Tobias' ship, seen only at Docklands

    const flatMap = (n, float) => {                     // alternating key/value attributes
        const out = new Map(), c = n && n.c ? n.c : [];
        for (let i = 0; i + 1 < c.length; i += 2) out.set(i32(c[i].v), float ? f32(c[i + 1].v) : i32(c[i + 1].v));
        return out;
    };

    const avgOf = (snaps, tag) => {
        const m = new Map();
        for (const { s } of snaps) for (const [g, x] of flatMap(first(s, tag), true)) m.set(g, (m.get(g) || 0) + x / snaps.length);
        return m;
    };

    function statsOf(main) {
        const ah = first(main, "MetaGameManager", "EconomyStatisticManager", "History", "areaHistory");
        const out = new Map();
        for (const [k, v] of pairs(ah)) {
            const snaps = all(first(v, "Snapshots"), "t1")
                .map(s => ({ t: i64(first(s, "CreationTime") && first(s, "CreationTime").v), s }))
                .sort((a, b) => a.t - b.t);
            if (snaps.length < 2) continue;
            const a = snaps[0], z = snaps[snaps.length - 1];
            const gen = new Map(), con = new Map();
            const inside = snaps.slice(1);              // each snapshot covers the 10 min before it
            for (const { s } of inside) {
                for (const [g, x] of flatMap(first(s, "GenerationPerProduct"), true)) gen.set(g, (gen.get(g) || 0) + x / inside.length);
                for (const [g, x] of flatMap(first(s, "ConsumptionPerProduct"), true)) con.set(g, (con.get(g) || 0) + x / inside.length);
            }
            out.set(u16(k.v), {
                t0: a.t, t1: z.t,
                stock0: flatMap(first(a.s, "AmountPerProduct")), stock1: flatMap(first(z.s, "AmountPerProduct")),
                produced: gen, consumed: con, residents: flatMap(first(z.s, "AmountPerPopulation")),
                residents0: flatMap(first(a.s, "AmountPerPopulation")),
                // first and last 30 min of the window: how fast use is changing
                usedEarly: avgOf(snaps.slice(1, 4), "ConsumptionPerProduct"), usedLate: avgOf(snaps.slice(-3), "ConsumptionPerProduct"),
            });
        }
        return out;
    }

    // events: { kind: "route"|"trader", key, label, good, amount (+ arrived, − left), t }
    function historyOf(area) {
        const h = first(area, "PassiveTrade", "History");
        const ev = []; ev.visits = [];
        const read = (e, kind, key) => {
            const t = i64(first(e, "ExecutionTime") && first(e, "ExecutionTime").v);
            if (!t) return;
            ev.visits.push({ kind, key: kind === "route" ? key : null, t });
            const ship = i32(first(e, "TraderShip") && first(e, "TraderShip").v);
            const trader = u16(first(e, "Trader", "id") && first(e, "Trader", "id").v);
            const rname = utf16(first(e, "RouteName") && first(e, "RouteName").v);
            for (const g of all(first(e, "TradedGoods"), "t1")) {
                const gg = first(g, "GoodGuid"), ga = first(g, "GoodAmount");
                if (!gg || !ga) continue;
                const k = kind === "route" ? key : (ship === TOBIAS_SHIP ? "tobias" : "trader " + trader);
                ev.push({ kind, key: k, label: rname, ship, good: i32(gg.v), amount: i32(ga.v), t });
            }
        };
        for (const [rk, lst] of pairs(first(h, "TradeRouteEntries")))
            for (const e of all(lst, "t1")) read(e, "route", i32(rk.v));
        const pe = first(h, "PassiveTradeEntries");
        for (const lst of all(pe, "t1"))
            for (const e of all(lst, "t1")) read(e, "trader");
        return ev;
    }

    function routesOf(main) {
        const rm = first(main, "MetaGameManager", "SessionTradeRouteManager", "RouteMap");
        const out = new Map();
        for (const t of all(rm, "t1")) {
            const own = first(t, "Owner", "id");
            if (own && u16(own.v) !== 0) continue;       // AI routes
            const id = i32(first(t, "ID") && first(t, "ID").v);
            out.set(id, {
                id, name: utf16(first(t, "Name") && first(t, "Name").v) || "route " + id, active: true,
                stops: all(first(t, "Stations"), "t1").map(s => u16(first(s, "AreaID") && first(s, "AreaID").v)),
                // each GoodInfo is one cargo slot: no IsLoading = load here, IsLoading present = unload here
                stations: all(first(t, "Stations"), "t1").map(s => ({
                    aid: u16(first(s, "AreaID") && first(s, "AreaID").v),
                    slots: all(first(s, "GoodInfos"), "t1").map(g => ({
                        good: i32(first(g, "ProductGUID") && first(g, "ProductGUID").v),
                        amount: i32(first(g, "Amount") && first(g, "Amount").v),
                        unload: !!first(g, "IsLoading"),
                        slot: i32(first(g, "Index") && first(g, "Index").v),
                    })),
                })),
                ships: [],
            });
        }
        return out;
    }

    // Build the model from a save File/Blob. Holds one region's tree at a time.
    // opt.factories: Set of production-building GUIDs (from the calculator's params) to count per island
    async function build(file, opt = {}) {
        const areas = [];
        const ships = [];
        const maps = new Map();                         // sguid -> { islands (templates), centres (area id -> x,z) }
        const buildings = new Map();                    // aid -> Map(guid -> { n, prodSum, prodN })
        const piers = new Map();                        // aid -> number of loading piers
        const sockets = [], stored = [];
        const houses = new Map(), staffed = new Map();
        const wfLinks = [];                             // islands linked by workforce transfer, per region  // aid -> Map(residence guid -> {houses, residents}); aid -> Map(building guid -> n) for every building with upkeep                // items socketed in buildings, items kept in island storage
        const r = await A.readSave(file, (sguid, sroot) => {
            // island templates on this region's map (every island, owned or not): corner position + size class
            const mt = first(sroot, "GameSessionManager", "MapTemplate");
            const SIZE = { l: 320, m: 256, s: 128, "3rdparty": 176 };
            const tmpl = [];
            for (const te of all(mt, "TemplateElement")) {
                const el = first(te, "Element"), fp = first(el, "MapFilePath"), pos = first(el, "Position");
                if (!fp || !pos || pos.v.byteLength < 8) continue;
                const path = utf16(fp.v), fname = path.split("/").pop();
                const m = /_(l|m|s|d|3rdparty)\d*_/.exec(fname + "_") || /_(l|m|s|d|3rdparty)/.exec(fname);
                const cls = m ? m[1] : "m";
                if (cls === "d") continue;                       // decoration rocks
                const d = new DataView(pos.v.buffer, pos.v.byteOffset, 8), w = SIZE[cls] || 224;
                // what the island offers: fertilities (crops, animals) and mine slots by deposit type
                const fert = [], slots = {};
                const fg = first(el, "FertilityGuids");
                if (fg && fg.v) for (let k = 0; k + 4 <= fg.v.byteLength; k += 4) fert.push(new DataView(fg.v.buffer, fg.v.byteOffset + k, 4).getInt32(0, true));
                const ms = first(el, "MineSlotMapping");
                for (let k = 1; ms && ms.c && k < ms.c.length; k += 2) { const g = i32(ms.c[k].v); if (g) slots[g] = (slots[g] || 0) + 1; }
                tmpl.push({ x: d.getInt32(0, true) + w / 2, z: d.getInt32(4, true) + w / 2, size: w, cls, fert, slots,
                            thirdParty: cls === "3rdparty" || /3rdparty/.test(fname) });
            }
            maps.set(sguid, { islands: tmpl, centres: new Map() });
            for (const pd of all(first(sroot, "GameSessionManager", "WorkforceTransferManager", "ParticipantData"), "t1")) {
                const own = first(pd, "owner", "value", "id"), la = first(pd, "linkedAreas");
                if (!la || !own || u16(own.v) !== 0) continue;
                const areas = all(la, "a32768").map(x => u16(x.v));
                if (areas.length > 1) wfLinks.push({ sguid, areas });
            }
            for (const am of (first(sroot, "GameSessionManager", "AreaManagers") || { c: [] }).c) {
                const am_id = +(/AreaManager_(\d+)/.exec(am.n) || [])[1];
                let sx = 0, sz = 0, sn = 0;
                for (const o of all(first(am, "AreaObjectManager", "GameObject", "objects"), "t1")) {
                    const p = first(o, "Position");
                    if (am_id && p && p.v && p.v.byteLength >= 12 && !first(o, "Walking")) {
                        const d = new DataView(p.v.buffer, p.v.byteOffset, 12);
                        sx += d.getFloat32(0, true); sz += d.getFloat32(8, true); sn++;
                    }
                    if (am_id) {                                    // loading piers (game data: harbour pier buildings)
                        const g0 = i32(first(o, "guid") && first(o, "guid").v);
                        if (PIERS.has(g0)) piers.set(am_id, (piers.get(am_id) || 0) + 1);
                    }
                    if (opt.factories && am_id) {
                        const g = i32(first(o, "guid") && first(o, "guid").v);
                        if (opt.factories.has(g)) {
                            if (!buildings.has(am_id)) buildings.set(am_id, new Map());
                            const m = buildings.get(am_id), b = m.get(g) || { n: 0, prodSum: 0, prodN: 0 };
                            b.n++;
                            const cp = first(o, "Factory7", "CurrentProductivity");
                            if (cp) { b.prodSum += f32(cp.v); b.prodN++; }
                            m.set(g, b);
                        }
                    }
                    if (am_id && !first(o, "Walking")) {
                        const rs = first(o, "Residence7");
                        if (rs || first(o, "Maintenance")) {
                            const g = i32(first(o, "guid") && first(o, "guid").v);
                            if (rs) {
                                const m = houses.get(am_id) || houses.set(am_id, new Map()).get(am_id), h = m.get(g) || { houses: 0, residents: 0 };
                                h.houses++; h.residents += i32(first(rs, "ResidentCount") && first(rs, "ResidentCount").v); m.set(g, h);
                            } else { const m = staffed.get(am_id) || staffed.set(am_id, new Map()).get(am_id); m.set(g, (m.get(g) || 0) + 1); }
                        }
                    }
                    const ptv = first(o, "PropertyTradeRouteVehicle");
                    // items socketed in this object (trade union, town hall, harbourmaster, ship)
                    const sk = first(o, "ItemContainer", "SocketContainer", "SocketItems");
                    const sitems = sk ? all(sk, "t1").map(t => i32(first(t, "GUID") && first(t, "GUID").v)).filter(Boolean) : [];
                    if (am_id && sitems.length && !first(o, "Walking"))
                        sockets.push({ aid: am_id, building: i32(first(o, "guid") && first(o, "guid").v), items: sitems });
                    if (!ptv || !first(o, "Walking")) continue;
                    const pid = first(o, "ParticipantID", "id");
                    if (pid && u16(pid.v) !== 0) continue;
                    const sl = first(o, "ItemContainer", "SlotContainer", "SlotList");
                    ships.push({ guid: i32(first(o, "guid") && first(o, "guid").v), sguid,
                                 name: utf16(first(o, "Nameable", "VehicleName") && first(o, "Nameable", "VehicleName").v),
                                 route: i32(first(ptv, "TradeRouteID") && first(ptv, "TradeRouteID").v),
                                 slots: all(sl, "t1").length, items: sitems });
                }
                if (am_id && sn > 20) maps.get(sguid).centres.set(am_id, { x: sx / sn, z: sz / sn });
                if (am_id) for (const sl of all(first(am, "AreaItemManager", "AreaSlotContainer", "SlotList"), "t1"))
                    for (const st of all(first(sl, "Stack"), "t1")) { const g = i32(first(st, "GUID") && first(st, "GUID").v); if (g) stored.push({ aid: am_id, guid: g }); }
            }
            for (const [ak, area] of pairs(first(sroot, "GameSessionManager", "AreaInfo"))) {
                const aid = u16(ak.v);
                const weo = first(area, "WasEverOwned"), own = first(area, "Owner");
                const owned = !!(weo && weo.v[0] === 1 && own && (!first(own, "id") || u16(first(own, "id").v) === 0));
                const events = historyOf(area);
                if (!owned && !events.length) continue;
                const fertility = all(first(area, "Fertility"), "a32768").map(x => i32(x.v));
                const minStock = {};                    // warehouse reserve that ships may not take
                const ms = first(area, "PassiveTrade", "MinimumStock");
                for (let k = 0; ms && ms.c && k + 1 < ms.c.length; k += 2) minStock[i32(ms.c[k].v)] = i32(ms.c[k + 1].v);
                areas.push({ aid, sguid, region: REGION[sguid] || "?", owned, minStock, fertility,
                             city: utf16(first(area, "CityName") && first(area, "CityName").v), events });
            }
        });
        const stats = statsOf(r.main), routes = routesOf(r.main);
        // Docklands contracts per island: export (In) for import (Out), amounts per 20-minute visit
        const contracts = [];
        for (const pd of all(first(r.main, "MetaGameManager", "TradeContractManager", "ParticipantData"), "t1"))
            for (const [k, c] of pairs(first(pd, "Controllers")))
                for (const m of all(first(c, "Modules"), "t1")) {
                    const g = n => first(m, n) ? i32(first(m, n).v) : 0;
                    const er = first(m, "ExchangeRatio"), act = first(m, "Active");
                    if (!g("InputGUID") || !g("OutputGUID")) continue;
                    contracts.push({ aid: u16(k.v), out: g("InputGUID"), outAmount: g("InputAmount"), get: g("OutputGUID"), getAmount: g("OutputAmount"),
                                     ratio: er ? f32(er.v) : g("OutputAmount") / Math.max(1, g("InputAmount")), trader: g("TraderGUID"), active: !act || act.v[0] !== 0 });
                }
        // ships sailing between regions right now: how long each crossing takes (minutes)
        const transfers = all(first(r.main, "MetaGameManager", "SessionTransferManager", "QueuedTransfers"), "t1").map(x => ({
            from: i32(first(x, "SourceSessionGUID") && first(x, "SourceSessionGUID").v),
            to: i32(first(x, "TargetSessionGUID") && first(x, "TargetSessionGUID").v),
            min: i64(first(x, "TotalTravelTime") && first(x, "TotalTravelTime").v) / 60000 }));
        for (const sh of ships) if (routes.has(sh.route)) routes.get(sh.route).ships.push(sh);
        const model = finish(areas, stats, routes);
        model.ships = ships;
        model.transfers = transfers;
        model.contracts = contracts;
        model.maps = [...maps].map(([sguid, m]) => ({ sguid, region: REGION[sguid] || "?", islands: m.islands }));
        // growth: residents per hour over the window (each island and the whole empire); never planned below 0
        let r0 = 0, r1 = 0;
        for (const i of model.islands) {
            const h = i.window.mins / 60;
            i.growth = i.residents0 > 50 && h > 0 ? Math.min(0.25, Math.max(0, (i.residents / i.residents0 - 1) / h)) : 0;
            if (i.owned) { r0 += i.residents0; r1 += i.residents; }
        }
        model.growth = r0 > 0 ? Math.max(0, (r1 / r0 - 1) / (model.window.mins / 60)) : 0;
        model.residents = r1;
        for (const i of model.islands) {
            const c = maps.get(i.sguid) && maps.get(i.sguid).centres.get(i.aid);
            i.pos = c ? { x: Math.round(c.x), z: Math.round(c.z) } : null;
            const mp = maps.get(i.sguid);
            if (i.pos && mp) {
                let best = null, bd = Infinity;
                mp.islands.forEach((t, k) => { const dd = Math.hypot(t.x - i.pos.x, t.z - i.pos.z); if (dd < bd) { bd = dd; best = k; } });
                if (best != null && bd < mp.islands[best].size) {
                    const t = mp.islands[best]; t.aid = i.aid; t.name = i.name; t.owned = i.owned;
                    i.template = best; i.slots = t.slots;
                    if (!i.fertility || !i.fertility.length) i.fertility = t.fert;
                }
            }
        }
        for (const i of model.islands) i.piers = piers.get(i.aid) || 0;
        const mine = new Set(model.islands.filter(i => i.owned).map(i => i.aid));
        for (const i of model.islands) {
            i.houses = [...(houses.get(i.aid) || [])].map(([guid, h]) => ({ guid, n: h.houses, residents: h.residents }));
            i.staffed = [...(staffed.get(i.aid) || [])].map(([guid, n]) => ({ guid, n }));
        }
        model.workforceLinks = wfLinks;
        model.items = { sockets: sockets.filter(x => mine.has(x.aid)), stored: stored.filter(x => mine.has(x.aid)) };
        for (const i of model.islands) {
            const m = buildings.get(i.aid);
            i.buildings = m ? [...m].map(([guid, b]) => ({ guid, n: b.n, productivity: b.prodN ? b.prodSum / b.prodN : null })) : [];
        }
        { const gt = first(r.main, "MetaGameManager", "GameTotal"); model.gameTime = gt ? i64(gt.v) : null; }    // play time in ms when saved
        model.read = { ms: r.ms, nodes: r.nodes, regions: r.regions, rawMB: r.rawMB };
        return model;
    }

    function finish(areas, stats, routes) {
        // one common window: the statistics window of the islands (they share the same clock)
        // (islands whose statistics stopped long ago, e.g. abandoned ones, are left out of it)
        let t0 = Infinity, t1 = 0;
        for (const s of stats.values()) t1 = Math.max(t1, s.t1);
        for (const [k, s] of stats) { if (s.t1 < t1 - 15 * 60000) stats.delete(k); else t0 = Math.min(t0, s.t0); }
        const islands = [];
        for (const a of areas) {
            const st = stats.get(a.aid);
            const w0 = st ? st.t0 : t0, w1 = st ? st.t1 : t1, mins = (w1 - w0) / 60000;
            if (!(mins > 0)) continue;
            const goods = new Map();
            const cell = g => {
                if (!goods.has(g)) goods.set(g, { good: g, stock: 0, change: 0, produced: 0, routeIn: 0, routeOut: 0,
                                                 tobiasIn: 0, tobiasOut: 0, traderIn: 0, traderOut: 0, consumed: 0, byRoute: {}, used: 0, gap: 0 });
                return goods.get(g);
            };
            if (st) {
                for (const [g, n] of st.stock1) cell(g).stock = n;
                for (const g of new Set([...st.stock0.keys(), ...st.stock1.keys()]))
                    cell(g).change = ((st.stock1.get(g) || 0) - (st.stock0.get(g) || 0)) / mins;
                for (const [g, x] of st.produced) cell(g).produced = x;
                for (const [g, x] of st.consumed) cell(g).consumed = x;
            }
            for (const e of a.events) {
                if (e.t <= w0 || e.t > w1) continue;
                const c = cell(e.good), x = Math.abs(e.amount) / mins, inn = e.amount > 0;
                if (e.kind === "route") {
                    c[inn ? "routeIn" : "routeOut"] += x;
                    const k = e.key;
                    c.byRoute[k] = (c.byRoute[k] || 0) + (inn ? x : -x);
                    if (!routes.has(k)) routes.set(k, { id: k, name: e.label || "route " + k, active: false, stops: [] });
                } else if (e.key === "tobias") c[inn ? "tobiasIn" : "tobiasOut"] += x;
                else c[inn ? "traderIn" : "traderOut"] += x;
            }
            for (const c of goods.values()) {
                // used here, worked out from the flows; compare with the game's own consumption figure
                c.used = c.produced + c.routeIn - c.routeOut + c.tobiasIn - c.tobiasOut + c.traderIn - c.traderOut - c.change;
                c.gap = st ? c.used - c.consumed : 0;      // no statistics (not your island): nothing to check against                // + : goods left that nothing shows; − : goods arrived that nothing shows
                const moved = c.produced + c.consumed + c.routeIn + c.routeOut + c.tobiasIn + c.tobiasOut + c.traderIn + c.traderOut;
                c.check = Math.abs(c.gap) > Math.max(0.5, 0.1 * moved) ? (c.gap > 0 ? "unexplained outflow" : "unexplained inflow") : "";
            }
            const visits = {};                         // route id -> visit times in the window
            for (const v of a.events.visits) if (v.kind === "route" && v.t > w0 && v.t <= w1) (visits[v.key] = visits[v.key] || []).push(v.t);
            for (const k in visits) visits[k] = [...new Set(visits[k])].sort((x, y) => x - y);
            const name = a.city || "island " + a.aid;
            islands.push({ aid: a.aid, sguid: a.sguid, region: a.region, owned: a.owned, name: `${a.region} ${name}`,
                           window: { t0: w0, t1: w1, mins }, visits, minStock: a.minStock, fertility: a.fertility, residents: st ? [...st.residents.values()].reduce((s, x) => s + x, 0) : 0,
                           residents0: st ? [...st.residents0.values()].reduce((s, x) => s + x, 0) : 0,
                           usedEarly: st ? Object.fromEntries(st.usedEarly) : {}, usedLate: st ? Object.fromEntries(st.usedLate) : {},
                           goods: [...goods.values()].filter(c => c.stock || c.change || c.produced || c.routeIn || c.routeOut ||
                                                                  c.tobiasIn || c.tobiasOut || c.traderIn || c.traderOut) });
        }
        // route flows: who loads and who unloads each good on each route (t/min)
        const flows = new Map();
        for (const isl of islands) for (const c of isl.goods) for (const [rid, x] of Object.entries(c.byRoute)) {
            const key = rid + ":" + c.good;
            if (!flows.has(key)) flows.set(key, { route: +rid, good: c.good, from: {}, to: {} });
            const f = flows.get(key);
            if (x < 0) f.from[isl.aid] = -x; else f.to[isl.aid] = x;
        }
        return { window: { t0, t1, mins: (t1 - t0) / 60000 }, islands, routes: [...routes.values()], flows: [...flows.values()] };
    }

    const api = { build, REGION, TOBIAS_SHIP };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoModel = api;
})(typeof window !== "undefined" ? window : globalThis);
