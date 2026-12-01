import json
import os
import re

ICON_COLLECTIBLE_TYPES = {
    7: ("shop", "Item Shop"),
    9: ("bench", "Rest Spot"),
    13: ("shop", "Vending Machine"),
    14: ("shop", "Weapon Shop"),
    15: ("shop", "Materia Shop"),
    23: ("disc", "Jukebox"),
}

_LOC_HINT_RE = re.compile(r"(?:^|_)(SLU[57][ABP]?|MAKO[15]|TOWN[78]|TNNL4|PLAT[47]|UNDG[67]|GRAV7|SBIL0|PSLM7|PSBL0)(?:_|$)", re.I)


def pick_best_layer(wx, wy, wz, area_info, img_cache):
    volumes = area_info.get("volumes", [])
    if volumes:
        contained = None
        smallest_vol = float("inf")
        for v in volumes:
            if (
                v["minX"] <= wx <= v["maxX"]
                and v["minY"] <= wy <= v["maxY"]
                and (v["minZ"] - 15.0) <= wz <= (v["maxZ"] + 15.0)
            ):
                vol = max(1.0, v["maxX"] - v["minX"]) * max(1.0, v["maxY"] - v["minY"]) * max(1.0, v["maxZ"] - v["minZ"])
                if vol < smallest_vol:
                    smallest_vol = vol
                    contained = v["layer"]
        if contained is not None:
            return contained

    layers = area_info.get("layers", [])
    if not layers:
        return 0
    best_layer = layers[0]["layer"]
    best_score = (999, 1e12)

    for lay in layers:
        ppc = lay["pixelPerCm"]
        in_bounds = False
        on_map = False
        for split in lay["splits"]:
            px = (wx - split["originX"]) * ppc
            py = (wy - split["originY"]) * ppc
            w, h = split.get("width", 0), split.get("height", 0)
            if 0 <= px < w and 0 <= py < h:
                in_bounds = True
                im = img_cache(split["tex"])
                if im:
                    ix, iy = int(px), int(py)
                    for dx in (-3, 0, 3):
                        for dy in (-3, 0, 3):
                            cx = min(max(ix + dx, 0), w - 1)
                            cy = min(max(iy + dy, 0), h - 1)
                            r, g, b, a = im.getpixel((cx, cy))
                            if a > 20 and (r + g + b) > 25:
                                on_map = True
                                break
                        if on_map:
                            break
                if on_map:
                    break

        tier = 0 if on_map else (1 if in_bounds else 2)
        dz = abs(wz - lay.get("originZ", wz))
        score = (tier, dz)
        if score < best_score:
            best_score = score
            best_layer = lay["layer"]

    return best_layer


def resolve_reward(reward_id, lookups):
    rw = lookups["rewards"].get(reward_id)
    if not rw:
        return None
    parts = []
    category = "chest"
    ids = rw.get("ItemId_Array", [])
    cnts = rw.get("ItemCount_Array", [])

    for idx, iid in enumerate(ids):
        if not iid or iid == "it_none":
            continue
        count = cnts[idx] if idx < len(cnts) else 1
        if iid in lookups["materia"]:
            name = lookups["materia"][iid]
            category = "materia"
        elif iid in lookups["jukebox"]:
            name = lookups["jukebox"][iid]
            category = "disc"
        elif iid in lookups["equipment"]:
            name, is_weapon = lookups["equipment"][iid]
            if is_weapon and category == "chest":
                category = "weapon"
        else:
            name = lookups["items"].get(iid, iid)
        parts.append(f"{name} x{count}" if count > 1 else name)

    if not parts:
        return None
    return {"label": ", ".join(parts), "category": category}


def build_area_collectibles(area, raw_dir, area_info, lookups, used_flags, img_cache):
    lp_path = os.path.join(raw_dir, "Field", area, "LayoutPositions.json")
    if not os.path.exists(lp_path):
        return []
    pos_raw = json.load(open(lp_path, encoding="utf-8"))
    pos_ci = {k.lower(): v for k, v in pos_raw.items()}

    items = []
    seen_coords = set()

    tr_path = os.path.join(raw_dir, "Field", area, "ObjectTreasure.json")
    if os.path.exists(tr_path):
        for idx, e in enumerate(json.load(open(tr_path, encoding="utf-8")).get("entries", [])):
            pt = e.get("BaseTargetPointName") or ""
            act = e.get("ActorName") or ""
            v = pos_ci.get(pt.lower()) or pos_ci.get(act.lower())
            if not v:
                continue

            rinfo = resolve_reward(e.get("Reward") or "", lookups)
            if not rinfo:
                continue

            sf = e.get("StoryFlag") or ""
            if sf and sf != "None":
                used_flags.add(sf)
            else:
                sf = None

            layer = pick_best_layer(v["x"], v["y"], v["z"], area_info, img_cache)
            tag = e.get("$tag") or f"tr_{area}_{idx}"
            items.append({
                "id": f"{area}:{tag}",
                "kind": rinfo["category"],
                "name": rinfo["label"],
                "detail": "Treasure Chest" if rinfo["category"] != "materia" else "Field Materia",
                "x": round(v["x"], 2),
                "y": round(v["y"], 2),
                "z": round(v["z"], 2),
                "layer": layer,
                "uniqueIndex": e.get("UniqueIndex"),
                "storyFlag": sf,
                "collectible": True,
            })

    mi_path = os.path.join(raw_dir, "Field", area, "MapIconInfo.json")
    if os.path.exists(mi_path):
        for idx, e in enumerate(json.load(open(mi_path, encoding="utf-8")).get("entries", [])):
            itype = e.get("IconType")
            if itype not in ICON_COLLECTIBLE_TYPES:
                continue
            oid = e.get("ObjectID") or ""
            v = pos_ci.get(oid.lower())
            if not v:
                continue

            wx = v["x"] + float(e.get("OffsetX") or 0.0)
            wy = v["y"] + float(e.get("OffsetY") or 0.0)
            wz = v["z"] + float(e.get("OffsetZ") or 0.0)
            kind, fallback_label = ICON_COLLECTIBLE_TYPES[itype]

            coord_key = (kind, round(wx / 50), round(wy / 50), round(wz / 100))
            if coord_key in seen_coords:
                continue
            seen_coords.add(coord_key)

            in_text = e.get("InText") or ""
            label = lookups["text"].get(in_text, fallback_label) if in_text else fallback_label
            if not label or label == "<>":
                label = fallback_label

            vf = e.get("ViewFlagID") or ""
            sf = vf if (vf and vf != "None") else None
            if sf:
                used_flags.add(sf)

            layer = pick_best_layer(wx, wy, wz, area_info, img_cache)
            items.append({
                "id": f"{area}:poi_{idx}_{kind}",
                "kind": kind,
                "name": label,
                "detail": fallback_label,
                "x": round(wx, 2),
                "y": round(wy, 2),
                "z": round(wz, 2),
                "layer": layer,
                "uniqueIndex": None,
                "storyFlag": sf,
                "collectible": kind == "disc",
            })

    return items
