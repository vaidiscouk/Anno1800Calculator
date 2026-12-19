// Production check (part A): for every good, is enough made across the whole empire, and if not,
// how many more buildings and where.
//
// Uses what the save measured, not recipes, wherever it can:
//   made / used       the game's statistics on every island (they already include electricity,
//                     Trade Union items, tractors, fertiliser, newspaper and any input swaps)
//   Tobias            logged Docklands deliveries and collections
//   per building      a new building is assumed to work like the ones of that type already on the
//                     island: base output per minute (calculator data) × their current productivity
// Recipes (calculator data) are only used to say what a new building will also need as input.
(function (root) {
    "use strict";

    // params: the calculator's params (factories, products); opt.skip: goods to leave out
    function check(model, params, opt = {}) {
        const skip = new Set(opt.skip || [1010017]);                 // coins
        for (const p of params.products) if (/mail/i.test(p.name || "")) skip.add(p.guid);   // mail isn't a production good
        const F = new Map(params.factories.map(f => [f.guid, f]));
        const makers = new Map();                                     // good -> [factory]
        for (const f of params.factories) for (const o of f.outputs || []) (makers.get(o.Product) || makers.set(o.Product, []).get(o.Product)).push(f);

        const tot = new Map();                                        // good -> totals + per island
        const add = (g, k, x) => { const t = tot.get(g) || tot.set(g, { good: g, made: 0, used: 0, tobiasIn: 0, tobiasOut: 0, stock: 0, change: 0, islands: [] }).get(g); t[k] += x; return t; };
        for (const i of model.islands) {
            if (!i.owned) continue;
            for (const c of i.goods) {
                if (skip.has(c.good)) continue;
                add(c.good, "made", c.produced); add(c.good, "used", c.consumed);
                add(c.good, "tobiasIn", c.tobiasIn); add(c.good, "tobiasOut", c.tobiasOut);
                add(c.good, "stock", c.stock);
                const t = add(c.good, "change", c.change);
                if (c.produced > 0.05 || c.consumed > 0.05) t.islands.push({ aid: i.aid, name: i.name, made: c.produced, used: c.consumed });
            }
        }

        const out = [];
        for (const t of tot.values()) {
            const balance = t.made + t.tobiasIn - t.used - t.tobiasOut;
            if (t.made + t.used + t.tobiasIn + t.tobiasOut < 0.1) continue;
            const r = { ...t, balance, advice: [], status: "ok" };
            // where it is made now, with the building type and what one building really does
            const where = [];
            for (const i of model.islands) {
                for (const b of i.buildings || []) {
                    const f = F.get(b.guid);
                    if (!f || !(f.outputs || []).some(o => o.Product === t.good)) continue;
                    const amount = f.outputs.find(o => o.Product === t.good).Amount || 1;
                    // a building held back by missing inputs shows low productivity; a new one is
                    // assumed to run at least at 100 % (boosts above 100 % are kept)
                    const prod = Math.max(1, b.productivity || 0);
                    where.push({ aid: i.aid, island: i.name, factory: f, n: b.n, productivity: b.productivity, perBuilding: f.tpmin * amount * prod });
                }
            }
            where.sort((a, b) => b.perBuilding - a.perBuilding);
            r.where = where;
            const tol = Math.max(0.3, 0.05 * Math.max(t.used + t.tobiasOut, t.made + t.tobiasIn));
            if (balance < -tol) {
                r.status = "short";
                const need = -balance;
                if (where.length) {
                    const w = where[0];
                    const n = Math.ceil(need / w.perBuilding);
                    r.advice.push({ kind: "add", n, factory: w.factory, island: w.island, aid: w.aid, perBuilding: w.perBuilding, productivity: w.productivity,
                                    inputs: (w.factory.inputs || []).filter(x => typeof x.Amount === "number").map(x => ({ good: x.Product, perMin: n * w.factory.tpmin * Math.max(1, w.productivity || 0) * x.Amount })) });
                } else {
                    r.advice.push({ kind: "none", options: (makers.get(t.good) || []).filter(f => / /.test(f.name || "")) });
                }
            } else if (balance > tol && where.length) {
                r.status = "spare";
                const w = where[0];
                r.advice.push({ kind: "spare", n: Math.floor(balance / w.perBuilding), factory: w.factory, perBuilding: w.perBuilding });
            }
            out.push(r);
        }
        const order = { short: 0, spare: 1, ok: 2 };
        out.sort((a, b) => order[a.status] - order[b.status] || a.balance - b.balance);
        return out;
    }

    const api = { check };
    if (typeof module === "object" && module.exports) module.exports = api; else root.AnnoProduction = api;
})(typeof window !== "undefined" ? window : globalThis);
