import glob
import json
import os
from PIL import Image
from build_collectibles_helper import build_area_collectibles

ROOT = r"D:\Apps\FF7R-LiveMap"
RAW_DIR = os.path.join(ROOT, "extractor", "raw_extract")
MAPS_DIR = os.path.join(ROOT, "public", "maps", "Map")
DATA_DIR = os.path.join(ROOT, "data")
PUBLIC_DATA_DIR = os.path.join(ROOT, "public", "data")

AREA_TITLES = {
    "010-MAKO1": "Ch.1 Sector 1 Mako Reactor",
    "020-TOWN8": "Ch.2 Sector 8 Streets",
    "030-SLUM7": "Ch.3/12 Sector 7 Slums",
    "040-TOWN7": "Ch.4 Sector 7 Plate",
    "050-TNNL4": "Ch.5 Corkscrew Tunnel",
    "060-PLAT4": "Ch.6 Sector 4 Plate",
    "070-MAKO5": "Ch.7 Mako Reactor 5",
    "080-SLU5B": "Ch.8/9/14 Sector 5 & Wall Market",
    "090-UNDG6": "Ch.10 Sewers",
    "100-GRAV7": "Ch.11 Train Graveyard",
    "120-UNDG7": "Ch.13 Underground Test Site",
    "130-PLAT7": "Ch.15 Collapsed Sector 7 Plate",
    "140-SBIL0": "Ch.16/17 Shinra Building",
    "210-PSLM7": "INTERmission: Sector 7 Outskirts",
    "220-PSBL0": "INTERmission: Shinra Building",
}


def load_text_lookup():
    txt = {}
    for p in glob.glob(os.path.join(RAW_DIR, "Text", "*_TxtRes.json")):
        data = json.load(open(p, encoding="utf-8"))
        for block in data:
            for k, v in block.get("Strings", {}).items():
                if isinstance(v, dict) and "Text" in v:
                    t = v["Text"].replace("\r\n", " ").replace("\n", " ").strip()
                    if t and t != "<>":
                        txt[k] = t
    return txt


def load_resident(name):
    return json.load(open(os.path.join(RAW_DIR, "Resident", f"{name}.json"), encoding="utf-8"))["entries"]


def build_lookups(text):
    items = {}
    for e in load_resident("Item"):
        items[e["$tag"]] = text.get(e.get("ItemNameLabel") or "", e["$tag"])

    materia = {}
    for e in load_resident("Materia"):
        materia[e["$tag"]] = text.get(e.get("NameLabel") or "", e["$tag"])

    equipment = {}
    for e in load_resident("Equipment"):
        tag = e["$tag"]
        name = text.get(e.get("NameLabel") or "", tag)
        is_weapon = tag.startswith("W_") or e.get("Category") == 4
        equipment[tag] = (name, is_weapon)

    jukebox = {}
    for e in load_resident("JukeBox"):
        jukebox[e["$tag"]] = text.get(e.get("ItemNameLabel") or "", e["$tag"])

    rewards = {e["$tag"]: e for e in load_resident("Reward")}
    return {
        "text": text,
        "items": items,
        "materia": materia,
        "equipment": equipment,
        "jukebox": jukebox,
        "rewards": rewards,
    }


def make_img_cache():
    cache = {}

    def get(tex_name):
        if tex_name not in cache:
            p = os.path.join(MAPS_DIR, f"{tex_name}.png")
            cache[tex_name] = Image.open(p).convert("RGBA") if os.path.exists(p) else None
        return cache[tex_name]

    return get


def build_areas(tex_sizes):
    navi = load_resident("NaviMapInfo")
    areas = {}

    for e in navi:
        tag = e["$tag"]
        area = tag.split("_")[0]
        if area not in areas:
            areas[area] = {
                "id": area,
                "name": AREA_TITLES.get(area, area),
                "axisConfig": {
                    "swapXY": False,
                    "signX": 1,
                    "signY": 1,
                    "originMode": "topleft",
                },
                "layers": [],
            }

        tex_names = e.get("TextureName_Array", [])
        oxs = e.get("LayerToTexOriginX_Array", [])
        oys = e.get("LayerToTexOriginY_Array", [])
        ozs = e.get("LayerToTexOriginZ_Array", [])

        splits = []
        for i, tn in enumerate(tex_names):
            sz = tex_sizes.get(f"Map/{tn}.png")
            if not sz or i >= len(oxs) or i >= len(oys):
                continue
            splits.append({
                "tex": tn,
                "url": f"/maps/Map/{tn}.png",
                "width": sz["width"],
                "height": sz["height"],
                "originX": round(oxs[i], 3),
                "originY": round(oys[i], 3),
                "originZ": round(ozs[i] if i < len(ozs) else 0.0, 3),
            })

        if not splits:
            continue
        avg_z = sum(s["originZ"] for s in splits) / len(splits)
        areas[area]["layers"].append({
            "layer": e["LayerNumber"],
            "label": f"Floor {e['LayerNumber']}",
            "pixelPerCm": round(e["PixcelPerCm"], 6),
            "originZ": round(avg_z, 2),
            "splits": splits,
        })

    for area, info in areas.items():
        info["layers"].sort(key=lambda l: l["layer"])
        lb_path = os.path.join(RAW_DIR, "Field", area, "layer_bounds.json")
        if os.path.exists(lb_path):
            vols = []
            for v in json.load(open(lb_path, encoding="utf-8")):
                vols.append({
                    "layer": int(v["layer"]),
                    "minX": round(v["minX"], 1),
                    "maxX": round(v["maxX"], 1),
                    "minY": round(v["minY"], 1),
                    "maxY": round(v["maxY"], 1),
                    "minZ": round(v["minZ"], 1),
                    "maxZ": round(v["maxZ"], 1),
                })
            info["volumes"] = vols

    return dict(sorted(areas.items()))


def build_story_flags(used_flags):
    out = {}
    for e in load_resident("StoryFlag"):
        tag = e["$tag"]
        if tag in used_flags:
            idx = e["UniqueIndex"]
            is_local = (e.get("ExtraType03") == 1) or tag.startswith(("stf0", "stf1", "stf2"))
            out[tag] = {"index": idx, "isLocal": bool(is_local)}
    return out


def verify_save_preview(collectibles):
    sav_path = r"C:\Users\will_\OneDrive\Documents\My Games\FINAL FANTASY VII REMAKE\Steam\76561198036591054\ff7remake000.sav"
    if not os.path.exists(sav_path):
        return
    sav = open(sav_path, "rb").read()
    losd = sav.find(b"LOSDLOSD")
    if losd == -1:
        return
    import struct
    tbits = sav[losd + 0xF0 : losd + 0x110]
    opened_uids = set()
    for i in range(256):
        if (tbits[i >> 3] >> (i & 7)) & 1:
            uid = struct.unpack_from("<I", sav, losd + 0x51F0 + i * 4)[0]
            if uid:
                opened_uids.add(uid)
    matched = [
        f"{c['id']} ({c['name']})"
        for c in collectibles.get("010-MAKO1", [])
        if c.get("uniqueIndex") in opened_uids
    ]
    print(f"[SaveCheck ff7remake000.sav] 010-MAKO1 opened chests ({len(matched)}):", matched)


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(PUBLIC_DATA_DIR, exist_ok=True)
    text = load_text_lookup()
    lookups = build_lookups(text)
    tex_sizes = json.load(open(os.path.join(RAW_DIR, "texture_sizes.json"), encoding="utf-8"))
    img_cache = make_img_cache()

    areas = build_areas(tex_sizes)
    used_flags = set()
    collectibles = {}
    counts = {}

    for area, info in areas.items():
        items = build_area_collectibles(area, RAW_DIR, info, lookups, used_flags, img_cache)
        collectibles[area] = items
        for it in items:
            counts[it["kind"]] = counts.get(it["kind"], 0) + 1

    storyflags = build_story_flags(used_flags)

    json.dump(areas, open(os.path.join(DATA_DIR, "areas.json"), "w", encoding="utf-8"), indent=2)
    json.dump(collectibles, open(os.path.join(DATA_DIR, "collectibles.json"), "w", encoding="utf-8"), indent=2)
    json.dump(storyflags, open(os.path.join(DATA_DIR, "storyflags.json"), "w", encoding="utf-8"), indent=2)
    json.dump(areas, open(os.path.join(PUBLIC_DATA_DIR, "areas.json"), "w", encoding="utf-8"))
    json.dump(collectibles, open(os.path.join(PUBLIC_DATA_DIR, "collectibles.json"), "w", encoding="utf-8"))
    json.dump(storyflags, open(os.path.join(PUBLIC_DATA_DIR, "storyflags.json"), "w", encoding="utf-8"))

    print(f"[BuildData] Wrote {len(areas)} areas, {sum(len(v) for v in collectibles.values())} pins: {counts}")
    verify_save_preview(collectibles)


if __name__ == "__main__":
    main()
