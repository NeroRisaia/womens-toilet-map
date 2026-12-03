"""OSM の日本全国 amenity=toilets を Overpass API で取得し、1つの JSON に保存する。

    python -I tools/fetch_osm.py data/raw/osm_toilets_YYYYMMDD.json

喫煙所マップの fetch_osm.py と同じ方式（Overpass の JSON、out center tags）。
全国を一度に問い合わせると公開サーバーが 504 を返すため、2度四方の区画に分けて順に取得する。
区画ごとの結果は data/raw/tiles/ に保存し、途中で止まっても続きから再開できる。
外国の陸地を含む区画だけ日本の領域（ISO3166-1=JP）で絞る（全区画で絞ると遅すぎるため）。
データは OpenStreetMap contributors（ODbL）。
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request

ENDPOINTS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
USER_AGENT = "WomensToiletMap/1.0 (personal PWA; OSM data consumer)"
STEP = 2
# 日本の陸地を含む 2 度区画（南西端の緯度, 経度）。海だけの区画は問い合わせない。
TILES = [
    (24, 122), (24, 124), (24, 130), (24, 152),
    (26, 126), (26, 128), (26, 140), (26, 142),
    (28, 128), (28, 130),
    (30, 128), (30, 130), (30, 138), (30, 140),
    (32, 128), (32, 130), (32, 132), (32, 134), (32, 136), (32, 138),
    (34, 128), (34, 130), (34, 132), (34, 134), (34, 136), (34, 138), (34, 140),
    (36, 132), (36, 134), (36, 136), (36, 138), (36, 140),
    (38, 138), (38, 140),
    (40, 138), (40, 140),
    (42, 138), (42, 140), (42, 142), (42, 144), (42, 146),
    (44, 140), (44, 142), (44, 144), (44, 146),
]
# 外国の陸地を含む区画（対馬と釜山、宗谷とサハリン、根室と千島）だけ、日本の領域で絞る
BORDER = {(34, 128), (42, 144), (42, 146), (44, 140), (44, 142), (44, 144), (44, 146)}
QUERY_PLAIN = """[out:json][timeout:240];
nwr[amenity=toilets]({s},{w},{n},{e});
out center tags;"""
QUERY_AREA = """[out:json][timeout:240];
area["ISO3166-1"="JP"][admin_level=2]->.jp;
nwr[amenity=toilets]({s},{w},{n},{e})(area.jp);
out center tags;"""


def fetch_tile(s, w):
    q = (QUERY_AREA if (s, w) in BORDER else QUERY_PLAIN).format(s=s, w=w, n=s + STEP, e=w + STEP)
    body = urllib.parse.urlencode({"data": q}).encode()
    last = None
    for round_ in range(3):
        for ep in ENDPOINTS:
            try:
                req = urllib.request.Request(ep, data=body, headers={"User-Agent": USER_AGENT})
                with urllib.request.urlopen(req, timeout=300) as res:
                    data = json.loads(res.read().decode("utf-8"))
                if "elements" in data and not data.get("remark"):
                    return data, ep
                last = f"{ep}: remark={data.get('remark')}"
            except Exception as exc:  # noqa: BLE001
                last = f"{ep}: {exc}"
            print("  retry:", last, flush=True)
            time.sleep(5)
        time.sleep(30)
    raise SystemExit(f"Overpass 取得失敗 tile={s},{w}: {last}")


def main(out):
    tiles_dir = os.path.join(os.path.dirname(out) or ".", "tiles")
    os.makedirs(tiles_dir, exist_ok=True)
    seen, elements, bases = set(), [], []
    for s, w in TILES:
        if True:
            path = os.path.join(tiles_dir, f"t_{s}_{w}.json")
            if not os.path.exists(path):
                data, ep = fetch_tile(s, w)
                with open(path, "w", encoding="utf-8", newline="\n") as f:
                    json.dump(data, f, ensure_ascii=False)
                print(f"tile {s},{w} elements={len(data['elements'])} via {ep}", flush=True)
                time.sleep(2)
            data = json.load(open(path, encoding="utf-8"))
            bases.append(data.get("osm3s", {}).get("timestamp_osm_base"))
            for el in data["elements"]:
                key = (el["type"], el["id"])
                if key in seen:
                    continue
                seen.add(key)
                elements.append(el)
    merged = {"osm3s": {"timestamp_osm_base": min(b for b in bases if b)}, "elements": elements}
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        json.dump(merged, f, ensure_ascii=False)
    print(f"saved {out} elements={len(elements)} bytes={os.path.getsize(out)} osm_base(min)={merged['osm3s']['timestamp_osm_base']}")


if __name__ == "__main__":
    main(sys.argv[1])
