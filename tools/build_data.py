"""アプリ同梱データ data/toilets-jp.json を作る。

    python -I tools/build_data.py data/raw/osm_toilets_YYYYMMDD.json

入力:
  - OSM 全国 amenity=toilets（tools/fetch_osm.py の出力）
  - 世田谷区の補完データ data/raw/setagaya_supplement.json（tools/build_setagaya.py の出力）

表示する条件（README と同じ）:
  - female=yes            → 女性用あり
  - unisex=yes            → 男女共用
  - どちらのタグも無い     → 男女の別は未確認（灰色のピンで区別して表示。利用者の判断）
  - 除外: female=no で unisex=yes でないもの（男性専用）
  - 除外: access=private / access=no（一般の人が使えない）
世田谷区の補完: 区の資料で「車椅子対応あり」のものを男女共用として追加。
  公衆便所は、50m 以内に OSM のトイレがあれば同じトイレとみなして1件にまとめる（区の情報を上乗せ）。
  公共施設内のトイレは建物の中にあるため、OSM とはまとめず別の地点として追加する。

出力形式（points の各要素）:
  [緯度×1e5, 経度×1e5, 名称, 男女(1=女性用あり,2=男女共用,4=男女未確認 のビット), 設備(1=車椅子,2=おむつ交換台,4=有料),
   営業時間の番号(-1=なし), 出典(1=OSM,2=世田谷区 のビット), 世田谷区の追加情報の番号(-1=なし)]
"""
import json
import math
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MERGE_M = 50

F_FEMALE, F_UNISEX, F_UNKNOWN = 1, 2, 4
A_WHEEL, A_CHANGE, A_FEE = 1, 2, 4
S_OSM, S_SETAGAYA = 1, 2


def dist_m(a, b):
    r = 6371000
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def classify(tags):
    """表示するなら男女ビットを、表示しないなら None を返す。"""
    if tags.get("access") in ("private", "no"):
        return None
    female, unisex, male = tags.get("female"), tags.get("unisex"), tags.get("male")
    g = 0
    if female in ("yes", "only") or unisex == "female":  # female=only・unisex=female も女性用として扱う
        g |= F_FEMALE
    if unisex == "yes":
        g |= F_UNISEX
    if g:
        return g
    if female == "no" or male == "only":
        return None  # 男性専用（female=no で unisex でもない、または male=only）
    return F_UNKNOWN


def main(osm_path):
    osm = json.load(open(osm_path, encoding="utf-8"))
    hours, hours_idx = [], {}
    pts = []
    counts = {"osm_total": 0, "female": 0, "unisex": 0, "unknown": 0, "excluded_male_only": 0, "excluded_access": 0}
    for el in osm["elements"]:
        tags = el.get("tags", {})
        if tags.get("amenity") != "toilets":
            continue
        counts["osm_total"] += 1
        lat = el.get("lat", el.get("center", {}).get("lat"))
        lon = el.get("lon", el.get("center", {}).get("lon"))
        if lat is None:
            continue
        g = classify(tags)
        if g is None:
            if tags.get("access") in ("private", "no"):
                counts["excluded_access"] += 1
            else:
                counts["excluded_male_only"] += 1
            continue
        if g & F_FEMALE:
            counts["female"] += 1
        elif g & F_UNISEX:
            counts["unisex"] += 1
        else:
            counts["unknown"] += 1
        a = 0
        if tags.get("wheelchair") == "yes":
            a |= A_WHEEL
        if tags.get("changing_table") == "yes":
            a |= A_CHANGE
        if tags.get("fee") == "yes":
            a |= A_FEE
        h = -1
        oh = tags.get("opening_hours")
        if oh:
            if oh not in hours_idx:
                hours_idx[oh] = len(hours)
                hours.append(oh)
            h = hours_idx[oh]
        name = tags.get("name") or tags.get("name:ja") or ""
        pts.append([round(lat * 1e5), round(lon * 1e5), name, g, a, h, S_OSM, -1])

    sg = json.load(open(os.path.join(ROOT, "data", "raw", "setagaya_supplement.json"), encoding="utf-8"))
    extras = []
    merged = added = 0
    for it in sg["items"]:
        ex = {"c": it["category"], "k": it["kind"], "w": it["where"], "n": it["note"], "wc": it["wheelchair"], "ch": it["changing"] or "", "nm": it["name"]}
        ei = len(extras)
        extras.append(ex)
        a = A_WHEEL | (A_CHANGE if it["changing"] else 0)
        target = None
        if it["kind"] == "koshu":
            best = None
            for p in pts:
                if p[6] != S_OSM:
                    continue
                d = dist_m((it["lat"], it["lon"]), (p[0] / 1e5, p[1] / 1e5))
                if d <= MERGE_M and (best is None or d < best[0]):
                    best = (d, p)
            target = best[1] if best else None
        if target is not None:
            target[3] = (target[3] & ~F_UNKNOWN) | F_UNISEX
            target[4] |= a
            target[6] |= S_SETAGAYA
            target[7] = ei
            if not target[2]:
                target[2] = it["name"]
            merged += 1
        else:
            pts.append([round(it["lat"] * 1e5), round(it["lon"] * 1e5), it["name"], F_UNISEX, a, -1, S_SETAGAYA, ei])
            added += 1

    data = {
        "built": time.strftime("%Y-%m-%d"),
        "osm_base": osm.get("osm3s", {}).get("timestamp_osm_base"),
        "setagaya": {"source": sg["source"], "geocoder": sg["geocoder"], "built": sg["built"]},
        "points": pts,
        "hours": hours,
        "extras": extras,
    }
    out = os.path.join(ROOT, "data", "toilets-jp.json")
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    counts.update(points=len(pts), setagaya_merged=merged, setagaya_added=added, bytes=os.path.getsize(out))
    print(json.dumps(counts, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1])
