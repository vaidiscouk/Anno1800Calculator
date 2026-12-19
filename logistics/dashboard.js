/*
 * Anno 1800 empire dashboard: the whole game on one page, from empire.json
 * (made by logistics/tools/build_empire.py from your save). Names and icons come
 * from js/params.js (window.params).
 *
 * All numbers are measured from the save over its last statistics window (~30 min):
 *   production  = the game's own statistic
 *   routes in / out = ship deliveries logged at the island
 *   stock change = change in the island's stock
 *   consumption = production + routes in - routes out - stock change
 */
(function () {
    "use strict";
    const $ = s => document.querySelector(s);
    const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const fmt = (x, d = 1) => (x == null || !isFinite(x) ? "–" : (Math.round(x * 10 ** d) / 10 ** d).toLocaleString("en-GB"));
    const fmtMin = m => m == null ? "–" : (m < 1 ? "empty" : (m < 60 ? fmt(m, 0) + " min" : fmt(m / 60, 1) + " h"));
    const RUN_OUT_MIN = 120;

    // ---------- names and icons from the calculator's data ----------
    const P = window.params || {};
    const PROD = new Map((P.products || []).map(p => [String(p.guid), p]));
    const TIER = new Map((P.populationLevels || []).map(p => [String(p.guid), p]));
    const icon = p => p && p.iconPath && P.icons && P.icons[p.iconPath] ? `<img class="ic" src="${P.icons[p.iconPath]}">` : "";
    const goodName = g => { const p = PROD.get(String(g)); return p ? p.locaText.english : "#" + g; };
    const goodIcon = g => icon(PROD.get(String(g)));
    const tierName = g => { const p = TIER.get(String(g)); return p ? p.locaText.english : "#" + g; };
    const tierIcon = g => icon(TIER.get(String(g)));

    let D = null;              // empire.json
    let view = "overview";

    // ---------- data ----------
    function load() {
        try { D = JSON.parse(localStorage.getItem("empire") || "null"); } catch (e) { D = null; }
        if (D) prepare();
    }

    function prepare() {
        const regionName = g => D.regions[String(g)] || String(g);
        D.byName = new Map();
        D.cells = [];                                    // one per island x good
        for (const isl of D.islands) {
            isl.regionName = regionName(isl.region);
            isl.residentsTotal = Object.values(isl.residents).reduce((a, b) => a + b, 0);
            isl.buildings = Object.values(isl.factories).reduce((a, b) => a + b, 0);
            D.byName.set(isl.name, isl);
            const goods = new Set([...Object.keys(isl.stock), ...Object.keys(isl.actual),
                                   ...Object.keys(isl.routes_in), ...Object.keys(isl.routes_out)]);
            isl.cells = [];
            for (const g of goods) {
                const st = isl.stock[g] || [0, 0];
                const c = {
                    island: isl, g, stock: st[0], change: st[1] || 0,
                    prod: isl.actual[g] || 0, rin: isl.routes_in[g] || 0, rout: isl.routes_out[g] || 0,
                };
                c.cons = Math.max(0, c.prod + c.rin - c.rout - c.change);
                c.relay = c.stock < 1 && c.rin > 0.05 && c.rout > 0.05;      // passes straight through (hub)
                c.left = c.change < -0.05 ? c.stock / -c.change : null;
                // empty = ran down to zero during the window. Stock sitting at 0 with no change means
                // everything made is used as it arrives: tight, but not running out, so no alert.
                c.empty = c.stock < 1 && !c.relay && c.change < -0.05;
                c.atZero = c.stock < 1 && !c.relay && !c.empty && c.cons > 0.05;
                isl.cells.push(c);
                D.cells.push(c);
            }
        }
        // routes and ships
        D.routes.forEach(r => {
            r.ships = D.ships.filter(s => s.route === r.id);
            r.capacity = r.ships.reduce((a, s) => a + (s.capacity || 0), 0);
            r.carried = r.flows.reduce((a, f) => a + f.t_per_min, 0);
            r.load = r.round_trip_min && r.capacity ? r.carried * r.round_trip_min / r.capacity : null;
            const first = D.byName.get(r.stops[0]);
            r.regionName = r.ships.length ? regionName(r.ships[0].session) : (first ? first.regionName : "?");
            r.crossRegion = new Set(r.stops.map(n => D.byName.get(n) && D.byName.get(n).region)).size > 1;
            r.destAlerts = r.flows.map(f => {
                const isl = D.byName.get(f.to);
                const c = isl && isl.cells.find(x => x.g === String(f.guid));
                return c && (c.empty || (c.left != null && c.left < RUN_OUT_MIN)) ? { good: f.good, to: f.to, left: c.left, empty: c.empty } : null;
            }).filter(Boolean);
            r.sugg = suggestion(r);
        });
        D.ships.forEach(s => s.regionName = regionName(s.session));
    }

    function suggestion(r) {
        if (!r.ships.length) return ["bad", "No ship assigned"];
        if (!r.flows.length) return ["muted", "No deliveries logged in the save yet"];
        if (r.load != null && r.load >= 0.9 && r.destAlerts.length)
            return ["bad", `Full every trip and ${r.destAlerts.map(a => a.good).join(", ")} running out at the destination: bigger or extra ship`];
        if (r.load != null && r.load >= 0.9) return ["warn", "Running full: no room to grow"];
        if (r.destAlerts.length)
            return ["info", `${r.destAlerts.map(a => a.good).join(", ")} running out at the destination, ship has room: not enough at the source`];
        if (r.load != null && r.load < 0.3 && r.capacity >= 300) return ["info", "Under 30% loaded: a smaller ship would do"];
        return ["ok", "OK"];
    }

    function alerts() {
        return D.cells.filter(c => c.empty || (c.left != null && c.left < RUN_OUT_MIN))
            .map(c => ({ ...c, sortKey: c.empty ? -1 : c.left }))
            .sort((a, b) => a.sortKey - b.sortKey);
    }

    // ---------- views ----------
    function card(title, value, sub) {
        return `<div class="card"><div class="card-t">${esc(title)}</div><div class="card-v">${value}</div><div class="card-s">${sub || ""}</div></div>`;
    }

    function overview() {
        const tiers = new Map();
        D.islands.forEach(i => Object.entries(i.residents).forEach(([g, n]) => tiers.set(g, (tiers.get(g) || 0) + n)));
        const residents = [...tiers.values()].reduce((a, b) => a + b, 0);
        const lived = D.islands.filter(i => i.residentsTotal > 0).length;
        const busy = D.ships.filter(s => s.route != null).length;
        const regions = [...new Set(D.islands.map(i => i.regionName))];
        const al = alerts();
        let h = `<div class="cards">
            ${card("Residents", fmt(residents, 0), `${lived} populated islands`)}
            ${card("Islands", D.islands.length, regions.length + " regions")}
            ${card("Production buildings", fmt(D.islands.reduce((a, i) => a + i.buildings, 0), 0), fmt(D.islands.reduce((a, i) => a + i.houses, 0), 0) + " houses")}
            ${card("Ships", D.ships.length, `${busy} on routes · <b>${D.ships.length - busy} idle</b>`)}
            ${card("Trade routes", D.routes.length, `${D.routes.filter(r => r.crossRegion).length} between regions`)}
            ${card("Alerts", al.length, `${al.filter(a => a.empty).length} empty · ${al.filter(a => !a.empty).length} running out`)}
        </div>
        <h3>Residents by tier</h3><div class="tiers">${[...tiers.entries()].sort((a, b) => b[1] - a[1])
            .map(([g, n]) => `<span class="tier">${tierIcon(g)}${esc(tierName(g))} <b>${fmt(n, 0)}</b></span>`).join("")}</div>
        <h3>Regions</h3><table><thead><tr><th>Region</th><th class="r">Islands</th><th class="r">Residents</th><th class="r">Production bldgs</th>
            <th class="r">Ships (idle)</th><th class="r">Routes</th><th class="r">Alerts</th></tr></thead><tbody>
            ${regions.map(rn => {
                const is = D.islands.filter(i => i.regionName === rn);
                const sh = D.ships.filter(s => s.regionName === rn);
                return `<tr><td>${esc(rn)}</td><td class="r">${is.length}</td><td class="r">${fmt(is.reduce((a, i) => a + i.residentsTotal, 0), 0)}</td>
                    <td class="r">${fmt(is.reduce((a, i) => a + i.buildings, 0), 0)}</td>
                    <td class="r">${sh.length} (${sh.filter(s => s.route == null).length})</td>
                    <td class="r">${D.routes.filter(r => r.regionName === rn).length}</td>
                    <td class="r">${al.filter(a => a.island.regionName === rn).length}</td></tr>`;
            }).join("")}</tbody></table>
        <h3>Alerts <small>${al.length}: goods empty, or running out within ${RUN_OUT_MIN / 60} h at the current rate</small></h3>
        ${alertTable(al)}`;
        return h;
    }

    function alertTable(al) {
        if (!al.length) return "<p>None.</p>";
        return `<table><thead><tr><th>Good</th><th>Island</th><th>Region</th><th class="r">Stock</th><th class="r">Change /min</th>
            <th class="r">Empty in</th><th class="r">Produced</th><th class="r">Routes in</th><th class="r">Used</th><th>Routes bringing it</th></tr></thead><tbody>
            ${al.map(a => {
                const bringing = D.routes.filter(r => r.flows.some(f => String(f.guid) === a.g && f.to === a.island.name));
                return `<tr class="${a.empty || a.left < 30 ? "bad" : "warn"}"><td>${goodIcon(a.g)}${esc(goodName(a.g))}</td>
                    <td><a href="#" data-island="${esc(a.island.name)}">${esc(a.island.name)}</a></td><td>${esc(a.island.regionName)}</td>
                    <td class="r">${fmt(a.stock, 0)}</td><td class="r">${fmt(a.change)}</td><td class="r"><b>${fmtMin(a.empty ? 0 : a.left)}</b></td>
                    <td class="r">${fmt(a.prod)}</td><td class="r">${fmt(a.rin)}</td><td class="r">${fmt(a.cons)}</td>
                    <td class="small">${bringing.map(r => esc(r.name)).join(", ") || "<i>none</i>"}</td></tr>`;
            }).join("")}</tbody></table>`;
    }

    function goods() {
        const regions = [...new Set(D.islands.map(i => i.regionName))];
        const by = new Map();
        for (const c of D.cells) {
            let t = by.get(c.g);
            if (!t) { t = { g: c.g, prod: 0, cons: 0, stock: 0, change: 0, alerts: 0, reg: {} }; by.set(c.g, t); }
            t.prod += c.prod; t.cons += c.cons; t.stock += c.stock; t.change += c.change;
            if (c.empty || (c.left != null && c.left < RUN_OUT_MIN)) t.alerts++;
            const r = t.reg[c.island.regionName] || (t.reg[c.island.regionName] = { prod: 0, cons: 0 });
            r.prod += c.prod; r.cons += c.cons;
        }
        const q = ($("#goods-filter") && $("#goods-filter").value || "").toLowerCase();
        const rows = [...by.values()].filter(t => t.prod > 0.05 || t.cons > 0.05 || t.stock > 0)
            .filter(t => !q || goodName(t.g).toLowerCase().includes(q))
            .sort((a, b) => b.alerts - a.alerts || a.change - b.change);
        return `<p class="muted">Every good across the whole game. <b>Produced</b> and <b>used</b> in t/min, measured over the save's last 30 minutes.
            Per region: produced − used (negative = the region relies on imports or is running down). Sorted by alerts, then by stock falling fastest.</p>
            <input id="goods-filter" placeholder="Filter goods…" value="${esc(q)}">
            <table><thead><tr><th>Good</th><th class="r">Produced</th><th class="r">Used</th><th class="r">Stock</th><th class="r">Stock change /min</th>
            <th class="r">Alerts</th>${regions.map(r => `<th class="r">${esc(r)}</th>`).join("")}</tr></thead><tbody>
            ${rows.map(t => `<tr class="${t.alerts ? "warn" : ""}"><td>${goodIcon(t.g)}${esc(goodName(t.g))}</td>
                <td class="r">${fmt(t.prod)}</td><td class="r">${fmt(t.cons)}</td><td class="r">${fmt(t.stock, 0)}</td>
                <td class="r ${t.change < -0.5 ? "neg" : ""}">${fmt(t.change)}</td><td class="r">${t.alerts || ""}</td>
                ${regions.map(r => { const x = t.reg[r]; if (!x) return `<td class="r muted">–</td>`; const n = x.prod - x.cons;
                    return `<td class="r ${n < -0.5 ? "neg" : (n > 0.5 ? "pos" : "")}">${fmt(n)}</td>`; }).join("")}</tr>`).join("")}
            </tbody></table>`;
    }

    function fleet() {
        const order = { bad: 0, warn: 1, info: 2, muted: 3, ok: 4 };
        const rows = [...D.routes].sort((a, b) => order[a.sugg[0]] - order[b.sugg[0]] || (b.load || 0) - (a.load || 0));
        const idle = D.ships.filter(s => s.route == null);
        return `<p class="muted"><b>Round trip</b> = average minutes between the ship's visits. <b>Load per trip</b> = tonnes carried per round trip ÷ capacity.
            Ship types, speed (game base value, before wind) and cargo per slot come from the game's own data and your mods.</p>
            <table><thead><tr><th>Route</th><th>Region</th><th>Ships</th><th class="r">Capacity</th><th class="r">Round trip</th>
            <th class="r">Carried</th><th class="r">Load</th><th>Goods</th><th>Suggestion</th></tr></thead><tbody>
            ${rows.map(r => `<tr><td><b>${esc(r.name)}</b><div class="small">${r.stops.map(esc).join(" → ")}</div></td>
                <td>${esc(r.crossRegion ? "between regions" : r.regionName)}</td>
                <td>${r.ships.map(s => `${esc(s.name)}<div class="small muted">${esc(s.type)}, ${s.slots} slots${s.speed ? ", speed " + s.speed : ""}</div>`).join("") || "–"}</td>
                <td class="r">${r.capacity ? fmt(r.capacity, 0) + " t" : "–"}</td><td class="r">${r.round_trip_min != null ? fmt(r.round_trip_min) + " min" : "–"}</td>
                <td class="r">${fmt(r.carried)} t/min</td><td class="r">${r.load != null ? fmt(100 * r.load, 0) + "%" : "–"}</td>
                <td class="small">${r.flows.map(f => `${esc(f.good)} ${fmt(f.t_per_min)} → ${esc(f.to)}`).join("<br>")}</td>
                <td><span class="tag ${r.sugg[0]}">${esc(r.sugg[1])}</span></td></tr>`).join("")}</tbody></table>
            <h3>Idle ships (${idle.length})</h3>
            <table><thead><tr><th>Ship</th><th>Region</th><th>Type</th><th class="r">Slots</th><th class="r">Capacity</th><th class="r">Speed</th></tr></thead><tbody>
            ${idle.sort((a, b) => (b.capacity || 0) - (a.capacity || 0)).map(s => `<tr><td>${esc(s.name)}</td><td>${esc(s.regionName)}</td><td>${esc(s.type)}</td>
                <td class="r">${s.slots}</td><td class="r">${s.capacity ? fmt(s.capacity, 0) + " t" : "–"}</td><td class="r">${s.speed || "–"}</td></tr>`).join("")}</tbody></table>`;
    }

    function islandsView() {
        const al = alerts();
        const rows = [...D.islands].sort((a, b) => a.regionName.localeCompare(b.regionName) || b.residentsTotal - a.residentsTotal || b.buildings - a.buildings);
        return `<table><thead><tr><th>Island</th><th>Region</th><th class="r">Residents</th><th class="r">Houses</th><th class="r">Production bldgs</th>
            <th>Alerts</th><th class="r">Routes calling</th></tr></thead><tbody>
            ${rows.map(i => { const a = al.filter(x => x.island === i);
                return `<tr class="${a.some(x => x.empty || x.left < 30) ? "bad" : (a.length ? "warn" : "")}">
                <td><a href="#" data-island="${esc(i.name)}"><b>${esc(i.name)}</b></a></td><td>${esc(i.regionName)}</td>
                <td class="r">${fmt(i.residentsTotal, 0)}</td><td class="r">${fmt(i.houses, 0)}</td><td class="r">${fmt(i.buildings, 0)}</td>
                <td class="small">${a.slice(0, 5).map(x => `${esc(goodName(x.g))} ${fmtMin(x.empty ? 0 : x.left)}`).join(", ") || "–"}${a.length > 5 ? ` +${a.length - 5}` : ""}</td>
                <td class="r">${D.routes.filter(r => r.stops.includes(i.name)).length}</td></tr>`; }).join("")}</tbody></table>`;
    }

    function islandDetail(name) {
        const i = D.byName.get(name);
        if (!i) return "<p>Not found.</p>";
        const cells = [...i.cells].filter(c => c.stock || c.prod || c.rin || c.rout)
            .sort((a, b) => (b.empty - a.empty) || ((a.left == null) - (b.left == null)) || (a.left || 0) - (b.left || 0) || a.change - b.change);
        const routes = D.routes.filter(r => r.stops.includes(name));
        return `<p><a href="#" data-view="islands">← all islands</a></p><h2>${esc(name)} <small>${esc(i.regionName)}</small></h2>
            <div class="tiers">${Object.entries(i.residents).map(([g, n]) => `<span class="tier">${tierIcon(g)}${esc(tierName(g))} <b>${fmt(n, 0)}</b></span>`).join("") || "No residents"}
            · ${fmt(i.houses, 0)} houses · ${fmt(i.buildings, 0)} production buildings</div>
            <table><thead><tr><th>Good</th><th class="r">Stock</th><th class="r">Change /min</th><th class="r">Empty in</th><th class="r">Produced</th>
            <th class="r">Routes in</th><th class="r">Routes out</th><th class="r">Used</th></tr></thead><tbody>
            ${cells.map(c => `<tr class="${c.empty || (c.left != null && c.left < 30) ? "bad" : (c.left != null && c.left < RUN_OUT_MIN ? "warn" : "")}">
                <td>${goodIcon(c.g)}${esc(goodName(c.g))}${c.relay ? ' <span class="small muted">(passes through)</span>' : ""}${c.atZero ? ' <span class="small muted">(at 0: used as fast as it comes)</span>' : ""}</td>
                <td class="r">${fmt(c.stock, 0)}</td><td class="r">${fmt(c.change)}</td><td class="r">${fmtMin(c.empty ? 0 : c.left)}</td>
                <td class="r">${fmt(c.prod)}</td><td class="r">${fmt(c.rin)}</td><td class="r">${fmt(c.rout)}</td><td class="r">${fmt(c.cons)}</td></tr>`).join("")}
            </tbody></table>
            <h3>Routes calling here (${routes.length})</h3>
            <ul>${routes.map(r => `<li><b>${esc(r.name)}</b>: ${r.stops.map(esc).join(" → ")} <span class="tag ${r.sugg[0]}">${esc(r.sugg[1])}</span></li>`).join("")}</ul>`;
    }

    function maps() {
        const COL = { bad: "#d9534f", warn: "#f0ad4e", info: "#5bc0de", muted: "#999", ok: "#5cb85c" };
        const regs = Object.keys(D.maps).filter(g => (D.maps[g].owned || []).length)
            .sort((a, b) => D.maps[b].owned.length - D.maps[a].owned.length);
        const flip = $("#map-flip") && $("#map-flip").checked;
        let h = `<p class="muted">Every region at once. Islands at their real positions (size from the island's size class); lines are routes coloured by suggestion,
            thickness = t/min; white dots = ships, yellow = idle; red outline = island with alerts. Hover for details.
            <label><input type="checkbox" id="map-flip" ${flip ? "checked" : ""}> flip north/south</label></p><div class="maps">`;
        const al = alerts();
        for (const g of regs) {
            const M = D.maps[g], W = M.size[0], H = M.size[1];
            const Y = z => flip ? z : H - z;
            const centre = new Map(), owned = new Map();
            for (const o of M.owned) {
                const t = o.template != null ? M.islands[o.template] : null, e = o.extent;
                centre.set(o.name, [t ? t.x + t.w / 2 : (e[0] + e[2]) / 2, Y(t ? t.z + t.h / 2 : (e[1] + e[3]) / 2)]);
                if (o.template != null) owned.set(o.template, o.name);
            }
            let s = `<svg viewBox="0 0 ${W} ${H}">`;
            M.islands.forEach((t, k) => {
                const n = owned.get(k);
                const bad = n && al.some(a => a.island.name === n);
                s += `<rect x="${t.x}" y="${Y(t.z + t.h)}" width="${t.w}" height="${t.h}" rx="40" fill="${n ? "#c9b27c" : (t.third_party ? "#8a7a9a" : "#5d6b4f")}"
                    opacity="${n ? 0.95 : 0.5}" ${bad ? 'stroke="#d9534f" stroke-width="16"' : ""}><title>${esc(n || (t.third_party ? "Third party" : "Not yours"))}</title></rect>`;
            });
            for (const r of D.routes) {
                const pts = r.stops.filter(n => centre.has(n)).map(n => centre.get(n));
                if (pts.length < 2) continue;
                const d = pts.map((p, i) => (i ? "L" : "M") + p[0] + " " + p[1]).join(" ") + (pts.length > 2 ? " Z" : "");
                s += `<path d="${d}" fill="none" stroke="${COL[r.sugg[0]]}" stroke-width="${Math.max(3, Math.min(18, r.carried / 3))}" stroke-opacity=".8" stroke-linecap="round">
                    <title>${esc(r.name + "\n" + (r.ships.map(x => x.name).join(", ") || "no ship") + "\n" + fmt(r.carried) + " t/min" + (r.load != null ? ", load " + fmt(100 * r.load, 0) + "%" : "") + "\n" + r.sugg[1])}</title></path>`;
            }
            for (const p of M.ship_positions || []) {
                const sh = D.ships.find(x => x.name === p.name && String(x.session) === g);
                const idle = sh && sh.route == null;
                s += `<circle cx="${p.x}" cy="${Y(p.z)}" r="${idle ? 16 : 11}" fill="${idle ? "#ffeb3b" : "#fff"}" stroke="#000" stroke-width="3"><title>${esc(p.name + (sh ? " (" + sh.type + ")" : "") + (idle ? ": idle" : ""))}</title></circle>`;
            }
            for (const [n, [x, y]] of centre)
                s += `<text x="${x}" y="${y}" text-anchor="middle" font-size="52" font-weight="bold" fill="#111" stroke="#fff" stroke-width="10" paint-order="stroke">${esc(n.replace(/^\w\w /, ""))}</text>`;
            s += "</svg>";
            h += `<div class="map"><h3>${esc(D.regions[g] || g)}</h3>${s}</div>`;
        }
        return h + "</div>";
    }

    // ---------- shell ----------
    const VIEWS = { overview: ["Overview", overview], goods: ["Goods", goods], fleet: ["Fleet & routes", fleet],
                    islands: ["Islands", islandsView], maps: ["Maps", maps] };

    function render(arg) {
        const main = $("#main");
        $("#tabs").innerHTML = Object.entries(VIEWS).map(([k, v]) => `<a href="#" data-view="${k}" class="${k === view ? "on" : ""}">${v[0]}</a>`).join("");
        if (!D) {
            main.innerHTML = `<div class="empty"><h2>No data loaded</h2><p>Make <code>empire.json</code> from your save with
                <code>logistics/tools/build_empire.py</code>, then click <b>Load empire.json</b> above.</p></div>`;
            $("#meta").textContent = "";
            return;
        }
        $("#meta").textContent = `${D.meta.save} · saved ${D.meta.save_modified} · built ${D.meta.built}`;
        main.innerHTML = view === "island" ? islandDetail(arg) : VIEWS[view][1]();
        const gf = $("#goods-filter");
        if (gf) { gf.addEventListener("input", () => { const pos = gf.selectionStart; render(); const n = $("#goods-filter"); n.focus(); n.setSelectionRange(pos, pos); }); }
        const mf = $("#map-flip");
        if (mf) mf.addEventListener("change", () => render());
    }

    document.addEventListener("click", e => {
        const a = e.target.closest("a[data-view], a[data-island]");
        if (!a) return;
        e.preventDefault();
        if (a.dataset.island) { view = "island"; render(a.dataset.island); }
        else { view = a.dataset.view; render(); }
        window.scrollTo(0, 0);
    });

    $("#file").addEventListener("change", async ev => {
        const f = ev.target.files[0];
        if (!f) return;
        try {
            const txt = await f.text();
            JSON.parse(txt);
            localStorage.setItem("empire", txt);
            load(); view = "overview"; render();
        } catch (e) { $("#main").innerHTML = `<div class="empty"><h2>Couldn't read that file</h2><p>${esc(e.message)}</p></div>`; }
        ev.target.value = "";
    });

    load();
    render();
    window.dashboard = { get data() { return D; }, alerts, render };
})();
