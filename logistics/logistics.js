/*
 * Logistics add-on for Anno1800Calculator (fork: vaidiscouk/Anno1800Calculator).
 * Loaded after dist/calculator.bundle.js. Reads the calculator's live data (window.view)
 * and the "logistics" entry that tools/save_to_config.py puts in the import file.
 *
 *  - Region totals: production, local demand and balance per good, summed over every
 *    island of a region, plus what trade routes bring in from / send to other regions.
 *  - Ships: every route with its ship(s), capacity, round trip and load per trip, checked
 *    against the destination's balance in the calculator; idle ships per region.
 */
(function () {
    "use strict";

    const u = x => (typeof x === "function" ? x() : x);       // read a knockout observable or a value
    const fmt = (x, d = 1) => (x == null || !isFinite(x) ? "–" : (Math.round(x * 10 ** d) / 10 ** d).toLocaleString("en-GB"));
    const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

    function ready() {
        try {
            const v = window.view;
            return v && v.islands && u(v.islands).length && u(v.islands)[0].factories;
        } catch (e) { return false; }
    }

    function islands() {
        return u(window.view.islands).filter(i => !i.isAllIslands());
    }

    function regionName(island) {
        return island.session ? u(island.session.name) : "No region";
    }

    function productName(f) {
        return f.product ? u(f.product.name) : u(f.name);
    }

    // ---------- per island, per good ----------
    // production = what the existing buildings make (incl. item extra goods)
    // demand     = residents' needs + inputs of the EXISTING factories on the island.
    //              (The calculator's own totals size whole chains to the need; here we want
    //              what the island really consumes with what is built.)
    // routes     = every trade route from the calculator's trade manager, split into
    //              same-region and other-region, attached to the good it carries.
    function routeFlows() {
        const m = new Map();                    // island -> Map(guid -> {inSame,outSame,inOther,outOther})
        const add = (isl, g, key, amt) => {
            if (!m.has(isl)) m.set(isl, new Map());
            const mm = m.get(isl);
            if (!mm.has(g)) mm.set(g, { inSame: 0, outSame: 0, inOther: 0, outOther: 0 });
            mm.get(g)[key] += amt;
        };
        const routes = window.view.tradeManager ? u(window.view.tradeManager.routes) : [];
        for (const r of routes || []) {
            const p = r.fromFactory && r.fromFactory.product;
            if (!p) continue;
            const amt = u(r.amount) || 0;
            const other = r.from.session !== r.to.session;
            add(r.to, p.guid, other ? "inOther" : "inSame", amt);
            add(r.from, p.guid, other ? "outOther" : "outSame", amt);
        }
        return m;
    }

    function goodsOf(island, flows) {
        flows = flows || routeFlows();
        const map = new Map();
        const entry = (p, f) => {
            let e = map.get(p.guid);
            if (!e) {
                e = { guid: p.guid, name: u(p.name), icon: p.icon, production: 0, demand: 0,
                      inSame: 0, outSame: 0, inOther: 0, outOther: 0 };
                map.set(p.guid, e);
            }
            return e;
        };
        for (const f of island.factories || []) {
            if (!f.product) continue;
            const e = entry(f.product);
            e.production += (u(f.inputAmountByExistingBuildings) || 0) + (u(f.extraGoodProductionAmount) || 0);
            for (const d of u(f.demands) || []) {
                if (d.consumer) {               // input of another factory: count what its existing buildings use
                    // optional inputs (e.g. Fertiliser / Fuel when the module or item is off) exist
                    // as demands with amount 0: skip them, as the calculator does
                    if (!((u(d.amount) || 0) > 1e-6)) continue;
                    e.demand += (u(d.consumer.inputAmountByExistingBuildings) || 0) * (d.factor || 1);
                } else {
                    e.demand += u(d.amount) || 0;   // residents, public buildings, other needs
                }
            }
        }
        const fl = flows.get(island);
        if (fl) for (const [g, x] of fl) {
            const e = map.get(g) || (() => {
                const p = (island.assetsMap || window.view.assetsMap).get(g);
                return p ? entry(p) : null;
            })();
            if (!e) continue;
            Object.keys(x).forEach(k => e[k] += x[k]);
        }
        return map;
    }

    // ---------- region totals ----------
    function regionTotals() {
        const regions = new Map();
        const flows = routeFlows();
        for (const isl of islands()) {
            const rn = regionName(isl);
            if (!regions.has(rn)) regions.set(rn, { name: rn, goods: new Map(), islands: [] });
            const R = regions.get(rn);
            R.islands.push(isl);
            for (const [g, e] of goodsOf(isl, flows)) {
                let t = R.goods.get(g);
                if (!t) {
                    t = { guid: g, name: e.name, icon: e.icon, production: 0, demand: 0, inOther: 0, outOther: 0, perIsland: [] };
                    R.goods.set(g, t);
                }
                t.production += e.production;
                t.demand += e.demand;
                t.inOther += e.inOther;
                t.outOther += e.outOther;
                if (e.production > 0.01 || e.demand > 0.01 || e.inSame || e.outSame || e.inOther || e.outOther)
                    t.perIsland.push({ island: u(isl.name), ...e });
            }
        }
        return regions;
    }

    function renderTotals() {
        const regions = regionTotals();
        const sel = $("#logistics-region-select");
        const current = sel.val();
        sel.empty();
        for (const rn of regions.keys()) sel.append(`<option>${esc(rn)}</option>`);
        if (current && regions.has(current)) sel.val(current);
        const R = regions.get(sel.val());
        const body = $("#logistics-totals-body");
        if (!R) { body.html("<p>No islands loaded. Import a config made from your save first.</p>"); return; }
        const showAll = $("#logistics-totals-all").prop("checked");
        const rows = [...R.goods.values()]
            .map(t => ({ ...t, balance: t.production - t.demand, net: t.production - t.demand + t.inOther - t.outOther }))
            .filter(t => showAll || t.demand > 0.01 || t.inOther > 0.01)
            .filter(t => t.production > 0.01 || t.demand > 0.01 || t.inOther > 0.01 || t.outOther > 0.01)
            .sort((a, b) => a.net - b.net);
        let html = `<p class="small text-muted">${R.islands.length} islands. t/min. <b>Balance</b> = production − demand inside the region.
            <b>Net</b> adds what routes bring from other regions and takes off what they send out. Red = the region runs short. Click a row for its islands.</p>
            <table class="table table-sm table-hover"><thead><tr><th>Good</th><th class="text-right">Production</th><th class="text-right">Demand</th>
            <th class="text-right">Balance</th><th class="text-right">From other regions</th><th class="text-right">To other regions</th><th class="text-right">Net</th></tr></thead><tbody>`;
        for (const t of rows) {
            const cls = t.net < -0.05 ? "table-danger" : (t.balance < -0.05 ? "table-warning" : "");
            html += `<tr class="${cls} logistics-good" data-guid="${t.guid}" style="cursor:pointer">
                <td>${t.icon ? `<img src="${esc(t.icon)}" style="height:1.4em"> ` : ""}${esc(t.name)}</td>
                <td class="text-right">${fmt(t.production)}</td><td class="text-right">${fmt(t.demand)}</td>
                <td class="text-right">${fmt(t.balance)}</td><td class="text-right">${fmt(t.inOther)}</td>
                <td class="text-right">${fmt(t.outOther)}</td><td class="text-right"><b>${fmt(t.net)}</b></td></tr>
                <tr class="logistics-detail" data-guid="${t.guid}" style="display:none"><td colspan="7">
                <table class="table table-sm mb-0"><thead><tr><th>Island</th><th class="text-right">Production</th><th class="text-right">Demand</th>
                <th class="text-right">Balance</th><th class="text-right">Routes in</th><th class="text-right">Routes out</th></tr></thead><tbody>
                ${t.perIsland.sort((a, b) => (a.production - a.demand) - (b.production - b.demand)).map(p => `<tr>
                    <td>${esc(p.island)}</td><td class="text-right">${fmt(p.production)}</td><td class="text-right">${fmt(p.demand)}</td>
                    <td class="text-right">${fmt(p.production - p.demand)}</td><td class="text-right">${fmt(p.inSame + p.inOther)}</td>
                    <td class="text-right">${fmt(p.outSame + p.outOther)}</td></tr>`).join("")}
                </tbody></table></td></tr>`;
        }
        html += "</tbody></table>";
        body.html(html);
        body.find(".logistics-good").on("click", function () {
            body.find(`.logistics-detail[data-guid="${$(this).data("guid")}"]`).toggle();
        });
    }

    // ---------- ships ----------
    function logisticsData() {
        try { return JSON.parse(localStorage.getItem("logistics") || "null"); } catch (e) { return null; }
    }

    // island balance for one good, routes included (what the island has left after everything)
    function islandBalance(islandName, guid) {
        const isl = islands().find(i => u(i.name) === islandName);
        if (!isl) return null;
        const e = goodsOf(isl).get(guid);
        if (!e) return null;
        return e.production - e.demand + e.inSame + e.inOther - e.outSame - e.outOther;
    }

    function suggestion(r) {
        if (!r.ships.length) return ["danger", "No ship assigned"];
        if (!r.flows.length) return ["secondary", "No deliveries logged yet"];
        const short = r.flows.filter(f => f.destBalance != null && f.destBalance < -0.05);
        if (r.load != null && r.load >= 0.9 && short.length)
            return ["danger", `Full every trip and ${short.map(f => f.good).join(", ")} short at the destination: bigger ship, or a second one`];
        if (r.load != null && r.load >= 0.9) return ["warning", "Running full: no room to grow"];
        if (short.length)
            return ["info", `${short.map(f => f.good).join(", ")} short at the destination but the ship has room: production at the source is the limit`];
        if (r.load != null && r.load < 0.3 && r.capacity >= 300)
            return ["info", "Under 30% loaded: a smaller ship would do, freeing this one"];
        return ["success", "OK"];
    }

    function renderShips() {
        const L = logisticsData();
        const body = $("#logistics-ships-body");
        if (!L) { body.html("<p>No ship data. Import a config made by save_to_config.py.</p>"); return; }
        const regionOf = g => L.sessions[String(g)] || String(g);
        const regions = [...new Set(L.ships.map(s => regionOf(s.session)))].sort();
        const sel = $("#logistics-ships-region");
        const current = sel.val();
        sel.empty();
        for (const rn of regions) sel.append(`<option>${esc(rn)}</option>`);
        if (current && regions.includes(current)) sel.val(current);
        const region = sel.val();

        const routes = routeRows(L).filter(r => r.region === region || !r.ships.length);


        const order = { danger: 0, warning: 1, info: 2, secondary: 3, success: 4 };
        routes.sort((a, b) => order[a.sugg[0]] - order[b.sugg[0]] || (b.load || 0) - (a.load || 0));

        let html = `<p class="small text-muted">From <b>${esc(L.generated_from)}</b>. <b>Round trip</b> = average minutes between the ship's visits.
            <b>Load per trip</b> = tonnes carried per round trip ÷ ship capacity. <b>Destination</b> uses this calculator's balance, so editing islands updates it.
            Ship types, speeds and cargo per slot come from the game's own data (and your mods) when the import was made with game_defs.json; speed is the game's base value before wind.</p>
            <table class="table table-sm"><thead><tr><th>Route</th><th>Ship</th><th class="text-right">Capacity</th>
            <th class="text-right">Round trip</th><th class="text-right">Carried</th><th class="text-right">Load per trip</th><th>Goods → destination balance</th><th>Suggestion</th></tr></thead><tbody>`;
        for (const r of routes) {
            html += `<tr><td><b>${esc(r.name)}</b><br><span class="small">${r.stops.map(esc).join(" → ")}</span></td>
                <td>${r.ships.map(s => `${esc(s.name)}<br><span class="small text-muted">${esc(s.type)}, ${s.slots} slots${s.speed ? ", speed " + s.speed : ""}</span>`).join("<br>") || "–"}</td>
                <td class="text-right">${r.capacity ? fmt(r.capacity, 0) + " t" : "–"}</td>
                <td class="text-right">${r.round_trip_min != null ? fmt(r.round_trip_min) + " min" : "–"}</td>
                <td class="text-right">${fmt(r.carried)} t/min</td>
                <td class="text-right">${r.load != null ? fmt(100 * r.load, 0) + "%" : "–"}</td>
                <td class="small">${r.flows.map(f => `${esc(f.good)} ${fmt(f.t_per_min)} → ${esc(f.to)}: <span class="${f.destBalance != null && f.destBalance < -0.05 ? "text-danger font-weight-bold" : ""}">${fmt(f.destBalance)}</span>`).join("<br>")}</td>
                <td><span class="badge badge-${r.sugg[0]}" style="white-space:normal;text-align:left">${esc(r.sugg[1])}</span></td></tr>`;
        }
        html += "</tbody></table>";
        const idle = L.ships.filter(s => s.route == null && regionOf(s.session) === region);
        html += `<h6>Idle ships in ${esc(region)} (${idle.length})</h6>` + (idle.length
            ? `<table class="table table-sm"><tbody>${idle.map(s => `<tr><td>${esc(s.name)}</td><td>${esc(s.type)}</td><td>${s.slots} slots</td><td class="text-right">${s.capacity ? fmt(s.capacity, 0) + " t" : "–"}</td></tr>`).join("")}</tbody></table>`
            : "<p class='small'>None.</p>");
        body.html(html);
    }

    function routeRows(L) {
        const regionOf = g => L.sessions[String(g)] || String(g);
        return L.routes.map(r => {
            const ships = L.ships.filter(s => s.route === r.id);
            const capacity = ships.reduce((a, s) => a + (s.capacity || 0), 0);
            const carried = r.flows.reduce((a, f) => a + f.t_per_min, 0);
            const perTrip = r.round_trip_min ? carried * r.round_trip_min : null;
            const flows = r.flows.map(f => ({ ...f, destBalance: islandBalance(f.to, f.guid) }));
            const reg = ships.length ? regionOf(ships[0].session) : (r.stops[0] || "").split(" ")[0];
            const x = { ...r, ships, capacity, carried, perTrip, load: perTrip != null && capacity ? perTrip / capacity : null, flows, region: reg };
            x.sugg = suggestion(x);
            return x;
        });
    }

    // ---------- map ----------
    const COLORS = { danger: "#d9534f", warning: "#f0ad4e", info: "#5bc0de", secondary: "#999", success: "#5cb85c" };

    function renderMap() {
        const L = logisticsData();
        const body = $("#logistics-map-body");
        if (!L || !L.maps) { body.html("<p>No map data. Import a config made by the newest save_to_config.py.</p>"); return; }
        const sel = $("#logistics-map-region");
        const current = sel.val();
        sel.empty();
        const order = Object.keys(L.maps).filter(g => L.maps[g].owned && L.maps[g].owned.length)
            .sort((a, b) => L.maps[b].owned.length - L.maps[a].owned.length);   // biggest region first
        for (const g of order)
            sel.append(`<option value="${g}">${esc(L.sessions[g] || g)}</option>`);
        if (current && L.maps[current]) sel.val(current);
        const g = sel.val();
        const M = L.maps[g];
        if (!M) { body.html("<p>No owned islands in any region.</p>"); return; }
        const flip = $("#logistics-map-flip").prop("checked");
        const W = M.size[0], H = M.size[1];
        const Y = z => flip ? z : H - z;          // north up by default
        const owned = new Map();                  // template index -> island name
        const centre = new Map();                 // island name -> [x, y]
        for (const o of M.owned) {
            const t = o.template != null ? M.islands[o.template] : null;
            const e = o.extent;
            const cx = t ? t.x + t.w / 2 : (e[0] + e[2]) / 2;
            const cz = t ? t.z + t.h / 2 : (e[1] + e[3]) / 2;
            centre.set(o.name, [cx, Y(cz)]);
            if (o.template != null) owned.set(o.template, o.name);
        }
        let svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-height:75vh;background:#1d3b53;border-radius:6px">`;
        if (M.playable) {
            const [x0, z0, x1, z1] = M.playable;
            svg += `<rect x="${x0}" y="${Math.min(Y(z0), Y(z1))}" width="${x1 - x0}" height="${Math.abs(z1 - z0)}" fill="none" stroke="#3d6584" stroke-dasharray="12 8"/>`;
        }
        M.islands.forEach((t, k) => {
            const mine = owned.get(k);
            const fill = mine ? "#c9b27c" : (t.third_party ? "#8a7a9a" : "#5d6b4f");
            svg += `<rect x="${t.x}" y="${Y(t.z + t.h)}" width="${t.w}" height="${t.h}" rx="40" fill="${fill}" opacity="${mine ? 0.95 : 0.55}">
                    <title>${esc(mine || (t.third_party ? "Third party" : "Island (not yours)"))}</title></rect>`;
        });
        // routes
        const rows = routeRows(L).filter(r => r.stops.some(n => centre.has(n)));
        for (const r of rows) {
            const pts = r.stops.filter(n => centre.has(n)).map(n => centre.get(n));
            if (pts.length < 2) continue;
            const col = COLORS[r.sugg[0]] || "#fff";
            const w = Math.max(3, Math.min(18, (r.carried || 0) / 3));
            const d = pts.map((p, i) => (i ? "L" : "M") + p[0] + " " + p[1]).join(" ") + (pts.length > 2 ? " Z" : "");
            const tip = `${r.name}\n${r.ships.map(s => s.name + " (" + s.type + ")").join(", ") || "no ship"}\n` +
                `${fmt(r.carried)} t/min` + (r.load != null ? `, load ${fmt(100 * r.load, 0)}%` : "") + `\n${r.sugg[1]}`;
            svg += `<path d="${d}" fill="none" stroke="${col}" stroke-width="${w}" stroke-opacity="0.8" stroke-linecap="round"><title>${esc(tip)}</title></path>`;
        }
        // cross-region routes: mark the island
        const cross = routeRows(L).filter(r => r.stops.some(n => centre.has(n)) && r.stops.some(n => !centre.has(n)));
        for (const r of cross) {
            const n = r.stops.find(n => centre.has(n));
            const [x, y] = centre.get(n);
            svg += `<circle cx="${x + 70}" cy="${y - 70}" r="18" fill="none" stroke="#fff" stroke-width="5"><title>${esc(r.name + " (to/from another region): " + r.stops.join(" → "))}</title></circle>`;
        }
        // ships
        for (const s of M.ship_positions || []) {
            const sh = L.ships.find(x => x.name === s.name && String(x.session) === String(g));
            const idle = sh && sh.route == null;
            svg += `<circle cx="${s.x}" cy="${Y(s.z)}" r="${idle ? 14 : 10}" fill="${idle ? "#ffeb3b" : "#fff"}" stroke="#000" stroke-width="3">
                    <title>${esc(s.name + (sh ? " (" + sh.type + ")" : "") + (idle ? ": idle" : ""))}</title></circle>`;
        }
        // labels on top
        for (const [n, [x, y]] of centre) {
            svg += `<text x="${x}" y="${y}" text-anchor="middle" font-size="48" font-weight="bold" fill="#111" stroke="#fff" stroke-width="10" paint-order="stroke">${esc(n.replace(/^\w\w /, ""))}</text>`;
        }
        svg += "</svg>";
        body.html(`<p class="small text-muted">Islands at their real map positions (size from the island's size class). Lines are your routes:
            colour = suggestion (red problem, orange running full, blue info, green OK), thickness = tonnes per minute. White ring = a route to another region.
            White dots = ships at the moment of the save, yellow = idle. Hover anything for details. If the map looks mirrored, tick "flip".</p>` + svg);
    }

    // ---------- island statistics ----------
    // each island has its own asset map; the global one only holds a few shared assets
    function asset(guid, isl) {
        const isls = isl ? [isl] : islands();
        for (const i of isls) {
            const a = i.assetsMap && i.assetsMap.get(Number(guid));
            if (a) return a;
        }
        return null;
    }
    function assetName(guid, isl) {
        const a = asset(guid, isl);
        return a ? u(a.name) : "#" + guid;
    }
    function assetIcon(guid, isl) {
        const a = asset(guid, isl);
        return a && a.icon ? `<img src="${esc(a.icon)}" style="height:1.3em"> ` : "";
    }
    const minutesLeft = st => (st && st[1] != null && st[1] < -0.05) ? st[0] / -st[1] : null;
    const fmtMin = m => m == null ? "–" : (m < 1 ? "empty" : (m < 60 ? fmt(m, 0) + " min" : fmt(m / 60, 1) + " h"));

    function islandRows() {
        const L = logisticsData() || {};
        const S = L.island_stats || {};
        const flows = routeFlows();
        const routes = L.routes || [];
        return islands().map(isl => {
            const name = u(isl.name);
            const st = S[name] || null;
            const goods = goodsOf(isl, flows);
            let short = [], surplus = 0, falling = [];
            for (const [g, e] of goods) {
                const net = e.production - e.demand + e.inSame + e.inOther - e.outSame - e.outOther;
                if (e.demand > 0.05 && net < -0.05) short.push([net, e.name]);
                if (net > 0.05) surplus++;
            }
            if (st) for (const [g, v] of Object.entries(st.stock)) {
                const m = minutesLeft(v);
                if (m != null && m < 120) falling.push([m, assetName(g, isl)]);
            }
            short.sort((a, b) => a[0] - b[0]);
            falling.sort((a, b) => a[0] - b[0]);
            const residents = st ? Object.values(st.residents).reduce((a, b) => a + b, 0) : 0;
            const houses = (isl.populationLevels || []).reduce((a, p) => a + (u(p.existingBuildings) || 0), 0);
            const buildings = (isl.factories || []).reduce((a, f) => a + (u(f.existingBuildings) || 0), 0);
            const calling = routes.filter(r => r.stops.includes(name)).length;
            return { isl, name, region: regionName(isl), st, residents, houses, buildings, short, surplus, falling, calling };
        });
    }

    function renderIslands() {
        const body = $("#logistics-islands-body");
        const sel = $("#logistics-islands-region");
        const rows = islandRows();
        const regions = [...new Set(rows.map(r => r.region))];
        const current = sel.val();
        sel.empty().append(`<option value="">All regions</option>`);
        regions.forEach(rn => sel.append(`<option>${esc(rn)}</option>`));
        if (current != null) sel.val(current);
        const rf = sel.val();
        const shown = rows.filter(r => !rf || r.region === rf)
            .sort((a, b) => a.region.localeCompare(b.region) || (b.short.length - a.short.length));
        let html = `<p class="small text-muted"><b>Residents</b> and <b>stock</b> are from the save (last statistics snapshot);
            <b>Running out</b> = goods whose stock falls fast enough to be empty within 2 hours, from the change over the save's last 30 minutes.
            <b>Short</b> = goods this calculator balances below 0 after routes. Click an island for every good.</p>
            <table class="table table-sm table-hover"><thead><tr><th>Region</th><th>Island</th><th class="text-right">Residents</th>
            <th class="text-right">Houses</th><th class="text-right">Production bldgs</th><th>Running out (time left)</th><th>Short (t/min)</th>
            <th class="text-right">Goods in surplus</th><th class="text-right">Routes calling</th></tr></thead><tbody>`;
        for (const r of shown) {
            const cls = r.falling.length ? "table-danger" : (r.short.length ? "table-warning" : "");
            html += `<tr class="${cls} logistics-island" data-name="${esc(r.name)}" style="cursor:pointer">
                <td>${esc(r.region)}</td><td><b>${esc(r.name)}</b></td>
                <td class="text-right">${fmt(r.residents, 0)}</td><td class="text-right">${fmt(r.houses, 0)}</td>
                <td class="text-right">${fmt(r.buildings, 0)}</td>
                <td class="small">${r.falling.slice(0, 4).map(f => `${esc(f[1])} ${fmtMin(f[0])}`).join(", ") || "–"}</td>
                <td class="small">${r.short.slice(0, 4).map(f => `${esc(f[1])} ${fmt(f[0])}`).join(", ") || "–"}${r.short.length > 4 ? ` +${r.short.length - 4}` : ""}</td>
                <td class="text-right">${r.surplus}</td><td class="text-right">${r.calling}</td></tr>`;
        }
        html += "</tbody></table>";
        body.html(html);
        body.find(".logistics-island").on("click", function () { renderIslandDetail($(this).data("name")); });
    }

    function renderIslandDetail(name) {
        const body = $("#logistics-islands-body");
        const r = islandRows().find(x => x.name === name);
        if (!r) return;
        const goods = goodsOf(r.isl);
        const st = r.st || { stock: {}, actual: {}, residents: {} };
        const all = new Set([...goods.keys()].map(String).concat(Object.keys(st.stock), Object.keys(st.actual)));
        const rows = [...all].map(g => {
            const e = goods.get(Number(g)) || { production: 0, demand: 0, inSame: 0, inOther: 0, outSame: 0, outOther: 0 };
            const stock = st.stock[g];
            const routesIn = e.inSame + e.inOther, routesOut = e.outSame + e.outOther;
            return { g, name: e.name || assetName(g, r.isl), stock: stock ? stock[0] : null, change: stock ? stock[1] : null,
                     left: minutesLeft(stock), actual: st.actual[g] || 0, cap: e.production, demand: e.demand,
                     routesIn, routesOut, net: e.production - e.demand + routesIn - routesOut };
        }).filter(x => x.stock || x.actual || x.cap > 0.01 || x.demand > 0.01 || x.routesIn || x.routesOut)
          .sort((a, b) => (a.left == null) - (b.left == null) || (a.left || 0) - (b.left || 0) || a.net - b.net);
        const tiers = Object.entries(st.residents).map(([g, n]) => `${esc(assetName(g, r.isl))} ${fmt(n, 0)}`).join(", ");
        let html = `<p><a href="#" id="logistics-islands-back">&larr; all islands</a></p>
            <h5>${esc(name)} <small class="text-muted">${esc(r.region)}</small></h5>
            <p class="small">Residents: ${tiers || "–"}${st.window_min ? ` · stock change measured over the save's last ${fmt(st.window_min, 0)} min` : ""}</p>
            <p class="small text-muted"><b>Actual</b> = what the island really produced (game statistics, average of the last 30 min).
            <b>Capacity</b> = what its buildings could make. A big gap means missing inputs, workforce or power.</p>
            <table class="table table-sm"><thead><tr><th>Good</th><th class="text-right">Stock</th><th class="text-right">Change /min</th>
            <th class="text-right">Empty in</th><th class="text-right">Actual</th><th class="text-right">Capacity</th><th class="text-right">Demand</th>
            <th class="text-right">Routes in</th><th class="text-right">Routes out</th><th class="text-right">Net</th></tr></thead><tbody>`;
        for (const x of rows) {
            const cls = x.left != null && x.left < 120 ? "table-danger" : (x.net < -0.05 ? "table-warning" : "");
            const gap = x.cap > 0.5 && x.actual < 0.8 * x.cap ? ' class="text-right text-danger font-weight-bold"' : ' class="text-right"';
            html += `<tr class="${cls}"><td>${assetIcon(x.g, r.isl)}${esc(x.name)}</td><td class="text-right">${fmt(x.stock, 0)}</td>
                <td class="text-right">${fmt(x.change)}</td><td class="text-right">${fmtMin(x.left)}</td>
                <td${gap}>${fmt(x.actual)}</td><td class="text-right">${fmt(x.cap)}</td><td class="text-right">${fmt(x.demand)}</td>
                <td class="text-right">${fmt(x.routesIn)}</td><td class="text-right">${fmt(x.routesOut)}</td><td class="text-right"><b>${fmt(x.net)}</b></td></tr>`;
        }
        html += "</tbody></table>";
        body.html(html);
        $("#logistics-islands-back").on("click", e => { e.preventDefault(); renderIslands(); });
    }

    // ---------- UI ----------
    function modal(id, title, controls) {
        return `<div id="${id}" class="modal fade" role="dialog" tabindex="-1" aria-hidden="true">
          <div class="modal-dialog modal-xl" style="max-width:95vw"><div class="modal-content">
            <div class="modal-header"><h4 class="modal-title">${title}</h4>
              <div class="ml-auto mr-3 form-inline">${controls}</div>
              <button type="button" class="close" data-dismiss="modal" aria-hidden="true">&times;</button></div>
            <div class="modal-body" id="${id}-body-wrap"></div></div></div></div>`;
    }

    function install() {
        $("body").append(modal("logistics-totals-dialog", "Region totals",
            `<select id="logistics-region-select" class="custom-select custom-select-sm mr-2"></select>
             <label class="small"><input type="checkbox" id="logistics-totals-all" class="mr-1">show goods with no demand</label>`));
        $("#logistics-totals-dialog-body-wrap").attr("id", "logistics-totals-body");
        $("body").append(modal("logistics-ships-dialog", "Ships and routes",
            `<select id="logistics-ships-region" class="custom-select custom-select-sm"></select>`));
        $("#logistics-ships-dialog-body-wrap").attr("id", "logistics-ships-body");

        $("#logistics-totals-dialog").on("show.bs.modal", renderTotals);
        $("#logistics-region-select, #logistics-totals-all").on("change", renderTotals);
        $("body").append(modal("logistics-map-dialog", "Map",
            `<select id="logistics-map-region" class="custom-select custom-select-sm mr-2"></select>
             <label class="small"><input type="checkbox" id="logistics-map-flip" class="mr-1">flip</label>`));
        $("#logistics-map-dialog-body-wrap").attr("id", "logistics-map-body");
        $("#logistics-map-dialog").on("show.bs.modal", renderMap);
        $("#logistics-map-region, #logistics-map-flip").on("change", renderMap);
        $("body").append(modal("logistics-islands-dialog", "Island statistics",
            `<select id="logistics-islands-region" class="custom-select custom-select-sm"></select>`));
        $("#logistics-islands-dialog-body-wrap").attr("id", "logistics-islands-body");
        $("#logistics-islands-dialog").on("show.bs.modal", renderIslands);
        $("#logistics-islands-region").on("change", renderIslands);
        $("#logistics-ships-dialog").on("show.bs.modal", renderShips);
        $("#logistics-ships-region").on("change", renderShips);
        window.logistics = { regionTotals, renderTotals, renderShips, renderMap, renderIslands, renderIslandDetail, islandRows, routeRows, goodsOf };
        console.log("[logistics] add-on ready");
    }

    // Test hook: ?logistics-import=logistics/test/x.json loads a config from THIS site (relative path only),
    // the same way Import config does, then reloads without the parameter.
    const imp = new URLSearchParams(location.search).get("logistics-import");
    if (imp && /^[\w\-\/]+\.json$/.test(imp) && !imp.includes("..")) {
        fetch(imp).then(r => r.json()).then(cfg => {
            localStorage.clear();
            for (const k in cfg) localStorage.setItem(k, cfg[k]);
            location.replace(location.pathname);
        }).catch(e => console.error("[logistics] test import failed", e));
        return;
    }

    let tries = 0;
    const timer = setInterval(() => {
        if (ready() || ++tries > 600) {
            clearInterval(timer);
            if (ready()) install(); else console.warn("[logistics] calculator not found, add-on not started");
        }
    }, 100);
})();
