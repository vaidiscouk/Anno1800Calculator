"""Turn an Anno 1800 save (.a7s) into a config file for this calculator (Import config).

What it fills, per island you own:
  - session (region)
  - residence buildings per type and houses per population tier  (<guid>.existingBuildings)
  - production buildings per type                                  (<guid>.existingBuildings)
  - average productivity per building type, as a percentage        (<guid>.percentBoost)
  - trade route flows in t/min, measured from the island visit logs (tradeRoutes)
DLC settings are copied from a config you pass in (your own export), so the calculator
keeps your choices.

Island names are prefixed with the region (OW, NW, CT, AR, EN) because the game allows
the same name in several regions and the calculator needs unique names.

Usage:
  python save_to_config.py <save.a7s> <your_exported_config.json> <out.json>
Then: calculator > Import config > pick out.json.  The import REPLACES the calculator's
current data, so export a backup first.
"""
import sys, os, json, struct, zlib, re
from collections import defaultdict, Counter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from annosave import rda_list, parse_filedb, i32, i64, f32

REPO = os.path.dirname(os.path.dirname(HERE))
_s = open(os.path.join(REPO, "js", "params.js"), encoding="utf-8").read()
PARAMS = json.loads(_s[_s.index("{"):_s.rindex("}") + 1])
FACTORY_GUIDS = {f["guid"] for f in PARAMS["factories"]}
RESIDENCES = {r["guid"]: r for r in PARAMS["residenceBuildings"]}
PRODUCT_FACTORIES = defaultdict(list)               # product -> factories that make it
for f in PARAMS["factories"]:
    for o in f.get("outputs", []):
        PRODUCT_FACTORIES[o["Product"]].append(f)
SESSIONS = {s["guid"]: s for s in PARAMS["sessions"]}
PRODUCTS = {p["guid"]: p["locaText"]["english"] for p in PARAMS["products"]}
PREFIX = {180023: "OW", 180025: "NW", 110934: "CT", 180045: "AR", 112132: "EN"}
ALL_ISLANDS = "All Islands"

def pairs(n):
    return list(zip([c for c in n.children if c.name == "a32768"], [c for c in n.children if c.name == "t1"]))

def u16(v): return struct.unpack("<H", v[:2])[0]

def read_save(src):
    root = parse_filedb(zlib.decompress(dict(rda_list(open(src, "rb").read()))["data.a7s"]))
    mg = root.first("MetaGameManager")
    names, route_defs = {}, {}
    for t in mg.first("SessionTradeRouteManager").first("RouteMap").children:
        if t.name == "t1" and t.first("Owner").first("id").value == b"\0\0":
            rid = i32(t.first("ID").value)
            names[rid] = t.first("Name").value.decode("utf-16-le")
            stops, slots_used = [], 0
            for st in t.first("Stations").children:
                if st.name != "t1":
                    continue
                stops.append(u16(st.first("AreaID").value))
                gi = st.first("GoodInfos")
                slots_used = max(slots_used, sum(1 for g in (gi.children if gi else []) if g.first("IsLoading") is None))
            route_defs[rid] = {"stops": stops, "slots_used": slots_used}
    ships = []

    islands = {}                                   # area id -> dict
    for _, t in pairs(mg.first("GameSessions")):
        sguid = i32(t.first("SessionDesc").first("SessionGUID").value)
        sess = parse_filedb(t.first("SessionData").first("BinaryData").value)
        gsm = sess.first("GameSessionManager")
        for ak, area in pairs(gsm.first("AreaInfo")):
            aid = u16(ak.value)
            weo, own = area.first("WasEverOwned"), area.first("Owner")
            if not (weo is not None and weo.value[:1] == b"\x01" and own is not None and
                    (own.first("id") is None or own.first("id").value == b"\0\0")):
                continue
            cn = area.first("CityName")
            base = cn.value.decode("utf-16-le") if cn else f"island {aid}"
            isl = {"session": sguid, "name": f"{PREFIX.get(sguid, '?')} {base}",
                   "buildings": Counter(), "prod_sum": defaultdict(float), "prod_n": Counter(),
                   "visits": []}
            h = area.first("PassiveTrade") and area.first("PassiveTrade").first("History")
            tre = h and h.first("TradeRouteEntries")
            for rk, lst in (pairs(tre) if tre else []):
                rid = i32(rk.value)
                if rid not in names:
                    continue
                for e in lst.children:
                    if e.name != "t1" or e.first("ExecutionTime") is None:
                        continue
                    tg = e.first("TradedGoods")
                    for g in (tg.children if tg else []):
                        if g.first("GoodGuid") is not None and g.first("GoodAmount") is not None:
                            isl["visits"].append((rid, i64(e.first("ExecutionTime").value),
                                                  i32(g.first("GoodGuid").value), i32(g.first("GoodAmount").value)))
            islands[aid] = isl
        for am in gsm.first("AreaManagers").children:
            m = re.match(r"AreaManager_(\d+)", am.name)
            if m:
                ships.extend(read_ships(am, sguid))
            if not m or int(m.group(1)) not in islands:
                continue
            isl = islands[int(m.group(1))]
            aom = am.first("AreaObjectManager")
            objs = aom and aom.first("GameObject") and aom.first("GameObject").first("objects")
            for o in (objs.children if objs else []):
                if o.name != "t1" or o.first("guid") is None:
                    continue
                g = i32(o.first("guid").value)
                if g in FACTORY_GUIDS or g in RESIDENCES:
                    isl["buildings"][g] += 1
                f7 = o.first("Factory7")
                if g in FACTORY_GUIDS and f7 is not None and f7.first("CurrentProductivity") is not None:
                    isl["prod_sum"][g] += f32(f7.first("CurrentProductivity").value)
                    isl["prod_n"][g] += 1
    return islands, names, route_defs, ships

# Ship types by save GUID. Slot counts come from the save; tonnes per slot follow the
# "[Gameplay] Ship Capacity" mod in your mods folder (vanilla is 50 t per slot).
SHIP_TYPES = {
    100438: ("Schooner", "sail", 50), 100441: ("Clipper", "sail", 75),
    1010062: ("Cargo Ship", "steam", 100), 118718: ("Great Eastern?", "steam", 100),
    132404: ("World-Class Reefer?", "steam", 100), 100853: ("Oil Tanker", "steam", 500),
    100442: ("Warship (3 slots)", "sail", 75), 1060: ("Zephyr?", "air", 100),
    1059: ("Pegasus?", "air", 100), 1654: ("Harpy?", "air", 100), 1655: ("Manticore?", "air", 100),
}

def read_ships(am, sguid):
    out = []
    aom = am.first("AreaObjectManager")
    objs = aom and aom.first("GameObject") and aom.first("GameObject").first("objects")
    for o in (objs.children if objs else []):
        if o.name != "t1" or o.first("guid") is None:
            continue
        if o.first("Walking") is None and o.first("PropertyTradeRouteVehicle") is None:
            continue                                  # not a vehicle
        pid = o.first("ParticipantID")
        if pid is None or (pid.first("id") is not None and pid.first("id").value != b"\0\0"):
            continue
        ic = o.first("ItemContainer")
        sl = ic and ic.first("SlotContainer") and ic.first("SlotContainer").first("SlotList")
        if sl is None:
            continue
        g = i32(o.first("guid").value)
        slots = len([c for c in sl.children if c.name == "t1"])
        typ, prop, per = SHIP_TYPES.get(g, (f"Unknown ({g})", "?", None))
        nm = o.first("Nameable") and o.first("Nameable").first("VehicleName")
        ptv = o.first("PropertyTradeRouteVehicle")
        rid = ptv.first("TradeRouteID") if ptv is not None else None
        out.append({"name": nm.value.decode("utf-16-le") if nm else "", "guid": g, "type": typ,
                    "propulsion": prop, "slots": slots, "t_per_slot": per,
                    "capacity": per * slots if per else None, "session": sguid,
                    "route": i32(rid.value) if rid is not None else None})
    return out

def logistics_data(islands, names, route_defs, ships, flow_list):
    def iname(aid):
        return islands[aid].get("final_name") or islands[aid]["name"] if aid in islands else f"island {aid}"
    # round trip = shortest average gap between visits at any stop of the route
    gaps = defaultdict(list)
    for aid, isl in islands.items():
        times = defaultdict(set)
        for rid, tm, g, amt in isl["visits"]:
            times[rid].add(tm)
        for rid, ts in times.items():
            ts = sorted(ts)
            if len(ts) >= 4:
                gaps[rid].append((ts[-1] - ts[0]) / 60000 / (len(ts) - 1))
    goods = PRODUCTS
    routes = []
    for rid, d in route_defs.items():
        legs = [f for f in flow_list if f["rid"] == rid]
        routes.append({"id": rid, "name": names[rid], "stops": [iname(a) for a in d["stops"]],
                       "slots_used": d["slots_used"],
                       "round_trip_min": round(min(gaps[rid]), 1) if gaps.get(rid) else None,
                       "flows": [{"good": goods.get(f["good"], str(f["good"])), "guid": f["good"],
                                  "from": iname(f["from"]), "to": iname(f["to"]),
                                  "t_per_min": round(f["tpm"], 2)} for f in legs]})
    return {"generated_from": "", "ships": ships, "routes": routes,
            "sessions": {str(k): v["locaText"]["english"] for k, v in SESSIONS.items()}}

def flows(islands, names):
    """Average t/min per (route, good) from unload events; source = where the same route loaded it."""
    loads, unloads = defaultdict(list), defaultdict(list)
    for aid, isl in islands.items():
        for rid, tm, g, amt in isl["visits"]:
            (unloads if amt > 0 else loads)[(rid, g)].append((aid, tm, abs(amt)))
    out = []
    for (rid, g), evs in unloads.items():
        src = Counter(a for a, _, _ in loads.get((rid, g), []))
        if not src:
            continue
        frm = src.most_common(1)[0][0]
        for to in {a for a, _, _ in evs}:
            ev = sorted((tm, amt) for a, tm, amt in evs if a == to)
            if len(ev) < 2:
                continue
            mins = (ev[-1][0] - ev[0][0]) / 60000
            if mins <= 0:
                continue
            tpm = sum(amt for _, amt in ev[1:]) / mins
            if frm != to and tpm > 0.05:
                out.append({"from": frm, "to": to, "good": g, "tpm": tpm, "route": names[rid], "rid": rid})
    return out

def build_config(islands, flow_list, base):
    cfg = {k: v for k, v in base.items() if k.startswith("settings.") or k == "versionCalculator"}
    cfg["versionCalculator"] = base.get("versionCalculator", "v11.1")
    used, island_names = set(), []
    for aid, isl in sorted(islands.items(), key=lambda x: x[1]["name"]):
        if not isl["buildings"]:
            continue
        name = isl["name"]
        while name in used:
            name += "*"
        used.add(name)
        isl["final_name"] = name
        island_names.append(name)
        data = {"session": isl["session"]}   # must be a number: the calculator looks the region up by numeric GUID
        tiers = Counter()
        for g, n in isl["buildings"].items():
            data[f"{g}.existingBuildings"] = str(n)
            if g in RESIDENCES:
                tiers[RESIDENCES[g]["populationLevel"]] += n
            elif isl["prod_n"][g]:
                # The calculator's percentBoost is a BOOST (items, electricity), used to size buildings.
                # Below 100% the game's productivity means missing inputs or workers, not a weaker
                # building, so only carry it over when it is above 100%.
                pct = round(100 * isl["prod_sum"][g] / isl["prod_n"][g])
                if pct > 100:
                    data[f"{g}.percentBoost"] = str(pct)
        for lvl, n in tiers.items():
            data[f"{lvl}.existingBuildings"] = str(n)
        cfg[name] = json.dumps(data, indent=4)
    cfg["islandNames"] = json.dumps(island_names)
    cfg["islandName"] = ALL_ISLANDS
    routes = []
    for f in flow_list:
        a, b = islands[f["from"]], islands[f["to"]]
        if "final_name" not in a or "final_name" not in b:
            continue
        # the calculator ties a route to a factory that makes the good; prefer one the source island has
        cands = PRODUCT_FACTORIES.get(f["good"], [])
        fac = next((c for c in cands if a["buildings"].get(c["guid"])), None) or \
              next((c for c in cands if c.get("region") == SESSIONS.get(a["session"], {}).get("region")), None) or \
              (cands[0] if cands else None)
        if fac:
            routes.append({"from": a["final_name"], "to": b["final_name"], "factory": fac["guid"],
                           "amount": round(f["tpm"], 2)})
    cfg["tradeRoutes"] = json.dumps(routes, indent=4)
    cfg.setdefault("npcTradeRoutes", "[]")
    cfg.setdefault("tradingContracts", "[]")
    return cfg, routes

if __name__ == "__main__":
    save, base_cfg, out = sys.argv[1], sys.argv[2], sys.argv[3]
    base = json.load(open(base_cfg, encoding="utf-8"))
    islands, names, route_defs, ships = read_save(save)
    fl = flows(islands, names)
    cfg, routes = build_config(islands, fl, base)
    lg = logistics_data(islands, names, route_defs, ships, fl)
    lg["generated_from"] = os.path.basename(save)
    cfg["logistics"] = json.dumps(lg)     # read by logistics/logistics.js (Ships tab)
    print(f"{len(ships)} ships, {len(lg['routes'])} routes in the logistics data")
    json.dump(cfg, open(out, "w", encoding="utf-8"), indent=4)
    n = json.loads(cfg["islandNames"])
    print(f"{len(n)} islands, {len(routes)} trade-route flows -> {out}")
    for name in n:
        d = json.loads(cfg[name])
        houses = sum(int(v) for k, v in d.items() if k.endswith(".existingBuildings") and int(k.split(".")[0]) in RESIDENCES)
        bld = sum(int(v) for k, v in d.items() if k.endswith(".existingBuildings") and int(k.split(".")[0]) in FACTORY_GUIDS)
        print(f"  {name:28} houses {houses:5}  production buildings {bld:4}")
