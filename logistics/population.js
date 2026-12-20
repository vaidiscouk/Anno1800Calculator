// Population planner (roadmap step 4): residents and workforce per tier on each island, against
// what the buildings there need, and "what if" plans for more houses or upgrades.
//
//   available   residents in the island's houses, by tier (save: Residence7/ResidentCount;
//               one resident is one unit of workforce)
//   needed      every staffed building on the island (save) × its workforce (calculator data)
//   pools       islands linked by workforce transfer share their workforce (save:
//               WorkforceTransferManager/linkedAreas), so they are also balanced together
//   what if     new houses or upgrades per tier: residents × each need's t/min per resident
//               (calculator data) gives the goods; short goods get buildings at their main site
(function (root) {
    "use strict";
    // population level -> its workforce good
    const WF_OF = { 15000000: 1010052, 15000001: 1010115, 15000002: 1010116, 15000003: 1010117, 15000004: 1010128,
                    15000005: 1010366, 15000006: 1010367, 112642: 112653, 112643: 112654, 114329: 114340, 114330: 114341,
                    118745: 124478, 5403: 5406 };
    // upgrade paths (tier -> next tier)
    const NEXT = { 15000000: 15000001, 15000001: 15000002, 15000002: 15000003, 15000003: 15000004, 15000005: 15000006,
                   112642: 112643, 114329: 114330 };

    function setup(params) {
        const level = new Map(params.populationLevels.map(p => [p.guid, p]));
        const resTier = new Map(params.residenceBuildings.map(r => [r.guid, r.populationLevel]));
        const wfTier = new Map(Object.entries(WF_OF).map(([t, w]) => [w, +t]));
        const need = new Map();                                       // building guid -> [{tier, n}]
        for (const k of ["factories", "powerPlants", "publicRecipeBuildings", "publicServices"])
            for (const b of params[k] || []) for (const m of b.maintenances || [])
                if (wfTier.has(m.Product) && m.Amount > 0) (need.get(b.guid) || need.set(b.guid, []).get(b.guid)).push({ tier: wfTier.get(m.Product), n: m.Amount });
        const bname = new Map();
        for (const k of ["factories", "powerPlants", "publicRecipeBuildings", "publicServices"]) for (const b of params[k] || []) bname.set(b.guid, (b.locaText && b.locaText.english) || b.name);
        return { level, resTier, need, bname };
    }

    function analyse(model, params) {
        const S = setup(params);
        const islands = [];
        for (const i of model.islands.filter(i => i.owned)) {
            const avail = {}, needed = {}, users = {};
            for (const h of i.houses || []) { const t = S.resTier.get(h.guid); if (t != null && WF_OF[t]) avail[t] = (avail[t] || 0) + h.residents; }
            for (const b of i.staffed || []) for (const x of S.need.get(b.guid) || []) {
                needed[x.tier] = (needed[x.tier] || 0) + x.n * b.n;
                (users[x.tier] || (users[x.tier] = [])).push({ guid: b.guid, name: S.bname.get(b.guid) || "#" + b.guid, n: b.n, each: x.n, total: x.n * b.n });
            }
            if (!Object.keys(avail).length && !Object.keys(needed).length) continue;
            for (const t in users) users[t].sort((a, b) => b.total - a.total);
            const prod = new Map((i.buildings || []).map(b => [b.guid, b.productivity]));
            islands.push({ island: i, aid: i.aid, region: i.region, avail, needed, users, prod, residents: i.residents });
        }
        // workforce-transfer groups: linked islands share workforce
        const pools = [];
        for (const g of model.workforceLinks || []) {
            const members = islands.filter(x => g.areas.includes(x.aid));
            if (members.length < 2) continue;
            const avail = {}, needed = {};
            for (const m of members) { for (const t in m.avail) avail[t] = (avail[t] || 0) + m.avail[t]; for (const t in m.needed) needed[t] = (needed[t] || 0) + m.needed[t]; }
            for (const m of members) m.pool = pools.length;
            pools.push({ members, avail, needed, region: members[0].region });
        }
        // slowed buildings: on an island (or pool) short of a tier, buildings that need it and run below 95 %
        const slowed = [];
        for (const x of islands) {
            const src = x.pool != null ? pools[x.pool] : x;
            for (const t in x.users) {
                if ((src.avail[t] || 0) >= (src.needed[t] || 0)) continue;
                for (const u of x.users[t]) { const p = x.prod.get(u.guid); if (p != null && p < 0.95) slowed.push({ island: x.island, tier: +t, guid: u.guid, name: u.name, n: u.n, productivity: p }); }
            }
        }
        return { islands, pools, slowed, S };
    }

    // goods a change in residents needs: delta = { tier: residents (+/-) }
    function goodsFor(delta, params) {
        const out = new Map();
        for (const [t, n] of Object.entries(delta)) {
            const lv = params.populationLevels.find(p => p.guid === +t); if (!lv || !n) continue;
            for (const nd of lv.needs || []) if (nd.tpmin > 0) out.set(nd.guid, (out.get(nd.guid) || 0) + nd.tpmin * n);
        }
        return out;
    }

    const api = { analyse, goodsFor, WF_OF, NEXT };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoPopulation = api;
})(typeof window !== "undefined" ? window : globalThis);
