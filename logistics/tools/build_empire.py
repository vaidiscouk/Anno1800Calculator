"""Build empire.json: one file with the whole game for the dashboard (index.html).

Everything is MEASURED from the save, not modelled:
  - actual production per island and good (the game's own statistics, last ~30 min)
  - stock now and its change per minute over the same window
  - trade-route deliveries in and out over the same window (each island's ship visit log)
  - consumption = production + routes in - routes out - stock change
  - residents per tier, production buildings, houses
plus routes, ships (typed from game_defs.json when given) and island positions for the map.

Usage:
  python build_empire.py <save.a7s> <out empire.json> [game_defs.json] [mods folder]
"""
import os, sys, json, zlib, time
from collections import defaultdict
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import save_to_config as sc


def main(save, out, defs=None, mods=None):
    sc.load_defs(defs, mods)
    islands, names, route_defs, ships, maps = sc.read_save(save)
    flows = sc.flows(islands, names)
    # names used across the file ("OW Sostine"), same as the calculator import
    used = set()
    for aid, isl in sorted(islands.items(), key=lambda x: x[1]["name"]):
        n = isl["name"]
        while n in used:
            n += "*"
        used.add(n)
        isl["final_name"] = n
    lg = sc.logistics_data(islands, names, route_defs, ships, flows, maps)

    out_islands = []
    for aid, isl in islands.items():
        st = isl.get("stats")
        if not st and not isl["buildings"]:
            continue
        houses = sum(n for g, n in isl["buildings"].items() if g in sc.RESIDENCES)
        factories = {str(g): n for g, n in isl["buildings"].items() if g in sc.FACTORY_GUIDS}
        rin, rout = defaultdict(float), defaultdict(float)
        if st:
            mins = max((st["t_end"] - st["t_start"]) / 60000, 1)
            for rid, tm, g, amt in isl["visits"]:
                if st["t_start"] < tm <= st["t_end"]:
                    (rin if amt > 0 else rout)[str(g)] += abs(amt) / mins
        if not houses and not factories and not (st and any(v[0] for v in st["stock"].values())):
            continue                                   # owned once, nothing on it now
        out_islands.append({
            "name": isl["final_name"], "area": aid, "region": isl["session"],
            "houses": houses, "factories": factories,
            "residents": st["residents"] if st else {},
            "stock": st["stock"] if st else {},
            "actual": st["actual"] if st else {},
            "routes_in": {g: round(v, 2) for g, v in rin.items()},
            "routes_out": {g: round(v, 2) for g, v in rout.items()},
            "window_min": st["window_min"] if st else None,
        })
    data = {
        "meta": {"save": os.path.basename(save), "built": time.strftime("%d/%m/%Y %H:%M"),
                 "save_modified": time.strftime("%d/%m/%Y %H:%M", time.localtime(os.path.getmtime(save))),
                 "game_defs": bool(sc.GAME_DEFS)},
        "regions": lg["sessions"],
        "islands": out_islands,
        "ships": lg["ships"], "routes": lg["routes"], "maps": lg["maps"],
    }
    json.dump(data, open(out, "w", encoding="utf-8"), separators=(",", ":"))
    return data


if __name__ == "__main__":
    a = sys.argv
    d = main(a[1], a[2], a[3] if len(a) > 3 else None, a[4] if len(a) > 4 else None)
    print(f"{len(d['islands'])} islands, {len(d['routes'])} routes, {len(d['ships'])} ships -> {a[2]} "
          f"({os.path.getsize(a[2]) // 1024} KB)")
