"""Pull the game's own definitions (assets.xml) out of your Anno 1800 install.

The game ships its rules (names, ship speeds, cargo slots, production times) in
assets.xml, packed inside maindata/data*.rda. Every update adds a newer full copy in a
later archive, so this script reads only each archive's file list (fast, a few MB),
picks the copy in the highest-numbered archive and extracts it.

It only READS the install folder. Output goes to the folder you give (default:
Documents/Anno1800Logistics):
  assets.xml      the game's full asset list (about 100-300 MB)
  game_defs.json  every ship and airship: GUID, name, type, speed, wind factors, slots

Usage (Python 3, standard library only):
  python extract_game_data.py
  python extract_game_data.py "D:/Games/Anno 1800" "C:/Users/me/Documents/Anno1800Logistics"
"""
import os, re, sys, json, zlib, struct
import xml.etree.ElementTree as ET

DEFAULT_GAME = r"C:\Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games\Anno 1800"
DEFAULT_OUT = os.path.join(os.path.expanduser("~"), "Documents", "Anno1800Logistics")
TARGETS = ("data/config/export/main/asset/assets.xml",
           "data/config/export/main/asset/templates.xml")
MAGIC = b"Resource File V2.2"


def rda_entries(path):
    """Directory of an RDA V2.2 archive, read with seeks only (no full load)."""
    out = []
    with open(path, "rb") as f:
        if f.read(len(MAGIC)) != MAGIC:
            return out
        f.seek(784)
        off = struct.unpack("<Q", f.read(8))[0]
        size = f.seek(0, 2)
        while off and off < size:
            f.seek(off)
            flags, count, comp, uncomp, nxt = struct.unpack("<IIQQQ", f.read(32))
            if count:
                if flags & 4:                    # memory-resident block: skip, configs are not stored this way
                    off = nxt
                    continue
                f.seek(off - comp)
                hdr = f.read(comp)
                if flags & 1:
                    hdr = zlib.decompress(hdr)
                for i in range(count):
                    e = hdr[i * 560:(i + 1) * 560]
                    name = e[:520].decode("utf-16-le").split("\x00")[0]
                    o, c, s, ts, _ = struct.unpack_from("<QQQQQ", e, 520)
                    if not flags & 8:
                        out.append((name, o, c, s, flags))
            off = nxt
    return out


def extract(path, entry):
    name, o, c, s, flags = entry
    with open(path, "rb") as f:
        f.seek(o)
        raw = f.read(c)
    return zlib.decompress(raw) if flags & 1 else raw


def archive_number(fn):
    m = re.match(r"data(\d+)\.rda$", fn)
    return int(m.group(1)) if m else -1


def ships(assets_path):
    """Every unit that moves (ships, airships, warships), with inheritance resolved:
    many variants only name a BaseAssetGUID and change a few values."""
    raw, base_of = {}, {}
    for _, el in ET.iterparse(assets_path, events=("end",)):
        if el.tag != "Asset":
            continue
        v = el.find("Values")
        guid = v.findtext("Standard/GUID") if v is not None else None
        if guid:
            b = el.findtext("BaseAssetGUID")
            w = v.find("Walking")
            ic = v.find("ItemContainer")
            rec = {
                "guid": int(guid),
                "template": el.findtext("Template"),
                "name": v.findtext("Standard/Name"),
                "english": v.findtext("Text/LocaText/English/Text"),
                "forward_speed": w.findtext("ForwardSpeed") if w is not None else None,
                "wind_min_factor": w.findtext("WindMinSlowdownFactor") if w is not None else None,
                "wind_max_factor": w.findtext("WindMaxSpeedupFactor") if w is not None else None,
                "slots": ic.findtext("SlotCount") if ic is not None else None,
                "stack_limit": ic.findtext("StackLimit") if ic is not None else None,
                "item_sockets": ic.findtext("SocketCount") if ic is not None else None,
            }
            if rec["forward_speed"] is not None or b:
                raw[guid] = rec
                if b:
                    base_of[guid] = b
        el.clear()

    def resolve(g, seen=()):
        r = dict(raw[g])
        b = base_of.get(g)
        if b and b in raw and b not in seen:
            parent = resolve(b, seen + (g,))
            for k, val in parent.items():
                if r.get(k) in (None, "") and k != "guid":
                    r[k] = val
        return r

    defs = {}
    for g in raw:
        r = resolve(g)
        if r.get("forward_speed") is None:
            continue
        r["forward_speed"] = float(r["forward_speed"])
        r["base"] = base_of.get(g)
        defs[g] = r
    return defs


def main():
    game = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_GAME
    out = sys.argv[2] if len(sys.argv) > 2 else DEFAULT_OUT
    md = os.path.join(game, "maindata")
    if not os.path.isdir(md):
        sys.exit(f"Not found: {md}\nPass your Anno 1800 folder as the first argument.")
    os.makedirs(out, exist_ok=True)

    found = {t: [] for t in TARGETS}
    for fn in sorted(os.listdir(md), key=archive_number):
        if archive_number(fn) < 0:
            continue
        p = os.path.join(md, fn)
        for e in rda_entries(p):
            if e[0] in found:
                found[e[0]].append((archive_number(fn), p, e))
        print(f"scanned {fn}")

    for t, hits in found.items():
        if not hits:
            print(f"NOT FOUND: {t}")
            continue
        print(f"{t}: in " + ", ".join(f"data{n}" for n, _, _ in hits) + f" -> using data{hits[-1][0]}")
        n, p, e = hits[-1]
        dst = os.path.join(out, os.path.basename(t))
        with open(dst, "wb") as f:
            f.write(extract(p, e))
        print(f"  wrote {dst} ({os.path.getsize(dst) / 1e6:.0f} MB)")

    a = os.path.join(out, "assets.xml")
    if os.path.exists(a):
        d = ships(a)
        with open(os.path.join(out, "game_defs.json"), "w", encoding="utf-8") as f:
            json.dump({"ships": d}, f, indent=1)
        print(f"game_defs.json: {len(d)} moving units (ships, airships, warships)")
    print("Done. Nothing in the game folder was changed.")


if __name__ == "__main__":
    main()
