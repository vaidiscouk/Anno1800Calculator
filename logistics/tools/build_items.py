"""Build logistics/data/items.json (and item icons) from the community AssetViewer data.

AssetViewer (github.com/anno-mods/AssetViewer; its code is GPL-3.0, the data and icons are the game's own) ships the game's item definitions already
extracted from assets.xml: rarity, where the item goes, its effects and the buildings it affects.
This keeps only what the planner can turn into goods, workers or ship capacity:

  productivity      FactoryUpgrade "Productivity" (+%)
  extra             FactoryUpgrade "Extra Goods": product and 1 per N cycles
  newInput          FactoryUpgrade "New Input" (input swap; details from the calculator's items)
  workforce         BuildingUpgrade "Workforce Needed" (%)
  providedNeeds     ResidenceUpgrade "Provided Needs": goods residents stop using
  speed / loading / cargoSlowdown / upkeep   ship items (VehicleUpgrade / TradeShipUpgrade)
  other             every other effect, as text, so the tab can still list it

Usage: python build_items.py <AssetViewer checkout> <calculator repo>
"""
import os, re, sys, json, html

SRC, REPO = sys.argv[1], sys.argv[2]
ASSETS = os.path.join(SRC, "AssetViewer", "Resources", "Assets")
DATA = os.path.join(SRC, "AssetViewer", "Resources")
FILES = ["GuildhouseItem.xml", "TownhallItem.xml", "HarborOfficeItem.xml", "VehicleItem.xml"]
KEEP_ALLOC = {"GuildHouse": "Trade union", "TownHall": "Town hall", "HarborOffice": "Harbourmaster",
              "Ship": "Ship", "SailShip": "Sail ship", "SteamShip": "Steam ship", "AirShip": "Airship"}

texts = {}
t = open(os.path.join(ASSETS, "Texts_English.xml"), encoding="utf-8-sig").read()
for i, x in re.findall(r'<Text ID="(-?\d+)"[^>]*>([^<]*)', t):
    texts[i] = html.unescape(x)

def pct(v):
    m = re.match(r"([+-]?\d+(?:\.\d+)?)%", v or "")
    return float(m.group(1)) if m else None

items, seen = [], set()
for f in FILES:
    s = open(os.path.join(ASSETS, f), encoding="utf-8-sig").read()
    for a in re.findall(r"<Asset ID=.*?</Asset>", s, re.S):
        head = re.match(r'<Asset ID="(\d+)([^"]*)"([^>]*)>', a)
        guid = int(head.group(1))
        if guid in seen or head.group(2).strip(): continue          # "(Eden_Burning)" etc.: scenario-only items
        alloc = re.search(r'<A ID="([^"]+)"', a)
        if not alloc or alloc.group(1) not in KEEP_ALLOC: continue
        seen.add(guid)
        rar = re.search(r'RT="([^"]+)"', head.group(3))
        name = html.unescape(re.search(r"<N>([^<]*)</N>", a).group(1))
        name = texts.get(str(guid), name) or name
        icon = re.search(r'<T ID="%d" I="([^"]+)"' % guid, a)
        a2 = re.sub(r"<S>.*?</S></S>", "", a, flags=re.S)          # drop the "where to get it" part
        it = {"guid": guid, "name": re.sub(r"-\s*\n", "-", name).replace("\n", " ").strip(), "rarity": rar.group(1) if rar else "Common",
              "alloc": alloc.group(1), "icon": icon.group(1) if icon else None, "other": []}
        gu = re.search(r"<GU>(.*?)</GU>", a2, re.S)
        for u in re.finditer(r'<U V="([^"]*)" C="([^"]*)"><T ID="(-?\d+)"[^>]*?(?:/>|>(.*?)</T>)(.*?)</U>(?=<U V="[^"]*" C=|$)', gu.group(1) if gu else "", re.S):
            v, cat, tid, _, body = u.groups()
            label = texts.get(tid, tid)
            if tid == "118000": it["productivity"] = pct(v)
            elif tid == "20074":
                ao = re.findall(r'<AO V="(\d+) / (\d+)"><T ID="(\d+)"', body)
                it["extra"] = [{"product": int(p), "amount": int(n), "per": int(c)} for n, c, p in ao]
            elif tid == "20081": it["newInput"] = True
            elif tid == "12337": it["workforce"] = pct(v)
            elif tid == "21386":
                it["providedNeeds"] = [int(p) for p in re.findall(r'<U V="[^"]*"><T ID="(\d+)"', body)]
            elif tid == "2339": it["speed"] = pct(v)
            elif tid == "15197": it["loading"] = pct(v)
            elif tid == "15261": it["cargoSlowdown"] = pct(v)
            elif tid == "2320" and cat == "VehicleUpgrade": it["upkeep"] = pct(v)
            else:
                goods = [texts.get(p, "") for p in re.findall(r'<T ID="(\d+)"', body)]
                it["other"].append((label + (" " + v if v else "") + (": " + ", ".join(g for g in goods if g) if any(goods) else "")).strip())
        et = re.search(r"<ET>(.*)</ET>", a2, re.S)
        it["targets"] = sorted(set(int(x) for x in re.findall(r'<T ID="(\d+)"', re.search(r"<B>(.*)</B>", et.group(1), re.S).group(1)))) if et and "<B>" in et.group(1) else []
        if not it["other"]: del it["other"]
        items.append(it)

# icons: 40 px PNGs next to the ship pictures
outimg = os.path.join(REPO, "logistics", "img", "items")
os.makedirs(outimg, exist_ok=True)
try:
    from PIL import Image
    for it in items:
        if not it["icon"]: continue
        p = os.path.join(DATA, it["icon"].replace("/", os.sep))
        if not os.path.exists(p): it["icon"] = None; continue
        name = os.path.basename(p)
        dst = os.path.join(outimg, name)
        if not os.path.exists(dst):
            Image.open(p).convert("RGBA").resize((40, 40), Image.LANCZOS).save(dst)
        it["icon"] = name
except ImportError:
    print("Pillow not installed: no icons")

os.makedirs(os.path.join(REPO, "logistics", "data"), exist_ok=True)
with open(os.path.join(REPO, "logistics", "data", "items.json"), "w", encoding="utf-8") as fh:
    json.dump(items, fh, ensure_ascii=False, separators=(",", ":"))
from collections import Counter
print(len(items), "items", Counter(i["alloc"] for i in items))
