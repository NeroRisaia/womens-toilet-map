"""世田谷区の公式オープンデータ（CC BY 4.0）から、車椅子対応トイレの補完データを作る。

    python -I tools/build_setagaya.py

入力（data/raw に原本をそのまま保存）:
  世田谷区「バリアフリートイレ・ベンチ情報」 https://www.city.setagaya.lg.jp/02092/4424.html
  トイレ2025（令和7年4月時点）テキスト版 toilet2025_1.txt 〜 toilet2025_12.txt
    1〜11: 公共施設（庁舎・まちづくりセンター・区民会館・図書館・児童館など）
    12   : 公衆便所
  ※ 13（駅舎）は駅構内のため使わない。公園の一覧（02075/4871.html）はオープンデータではない（二次利用禁止）ため使わない。

採用の条件: 区の資料で「車椅子対応あり」と書かれているものだけ。
車椅子対応トイレは男女共用の個室として扱う（利用者の判断による扱い。README に明記）。
座標は国土地理院 住所検索API（https://msearch.gsi.go.jp/address-search/AddressSearch）で所在地の住所から求める。
出力: data/raw/setagaya_supplement.json
"""
import glob
import json
import os
import re
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
GSI = "https://msearch.gsi.go.jp/address-search/AddressSearch?q="
UA = "WomensToiletMap/1.0 (personal PWA)"

# 区の資料の住所はひらがな交じり（やさしい表記）のため、検索用に漢字の町名へ読み替える（表示名は原文のまま）
TOWN_KANJI = {
    "うなね": "宇奈根", "かみ用賀": "上用賀", "かみ祖師谷": "上祖師谷", "かみ馬": "上馬",
    "きゅうでん": "給田", "さんげんぢゃや": "三軒茶屋", "しも馬": "下馬", "せいじょう": "成城",
    "たいし堂": "太子堂", "だいざわ": "代沢", "なかまち": "中町", "ふなばし": "船橋",
    "八まん山": "八幡山", "桜新まち": "桜新町", "深さわ": "深沢", "玉づつみ": "玉堤",
    "砧公園": "砧公園",
}
FEATURE_WORDS = ("車椅子対応", "オストメイト", "ベビーチェア", "おむつ交換台", "介助用ベッド", "○")


def geocode(addr):
    url = GSI + urllib.parse.quote("東京都世田谷区" + addr)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as res:
        hits = json.loads(res.read().decode("utf-8"))
    time.sleep(0.3)
    if not hits:
        return None
    lon, lat = hits[0]["geometry"]["coordinates"]
    return {"lat": lat, "lon": lon, "matched": hits[0]["properties"]["title"]}


def parse():
    out = []
    for path in sorted(glob.glob(os.path.join(RAW, "setagaya_toilet2025_*.txt")), key=lambda p: int(re.findall(r"_(\d+)\.txt$", p)[0])):
        num = int(re.findall(r"_(\d+)\.txt$", path)[0])
        if num == 13:
            continue
        kind = "koshu" if num == 12 else "facility"
        category = None
        for line in open(path, "rb").read().decode("cp932").splitlines():
            cols = [c.strip() for c in line.split("\t")]
            if cols and cols[0] and not cols[0].isdigit() and all(not c for c in cols[1:]):
                category = cols[0]
                continue
            if len(cols) < 4 or not cols[0].isdigit():
                continue
            feats = [c for c in cols[3:] if c]
            if not any(c.startswith("車椅子対応あり") for c in feats):
                continue
            # 番地の区切りは原本では「の」。一部の行は半角長音「ｰ」や「?」になっているため「の」にそろえる
            addr = re.sub(r"(?<=\d)[ｰ\-－?？](?=\d)", "の", cols[2])
            m = re.match(r"^(\D+?)(\d+(?:の\d+){0,3})(.*)$", addr)
            town, num_part, rest = m.group(1), m.group(2), m.group(3).strip()
            q = TOWN_KANJI.get(town, town) + num_part.replace("の", "-")
            note = [c for c in feats if not c.startswith(FEATURE_WORDS)]
            changing = next((c for c in feats if c.startswith("おむつ交換台") or c.startswith("○")), None)
            out.append({
                "kind": kind,
                "category": category,
                "no": int(cols[0]),
                "name": cols[1].strip(),
                "address": "世田谷区" + cols[2],
                "where": rest,  # 建物内の場所（例: 北沢タウンホール内）
                "wheelchair": next(c for c in feats if c.startswith("車椅子対応あり")),
                "changing": ("おむつ交換台あり" + changing[1:]) if changing and changing.startswith("○") else changing,
                "note": "／".join(note),
                "_q": q,
            })
    return out


def main():
    items = parse()
    cache, fails = {}, []
    for it in items:
        q = it.pop("_q")
        if q not in cache:
            cache[q] = geocode(q)
        g = cache[q]
        if not g:
            fails.append(it["name"])
            continue
        it.update(lat=round(g["lat"], 6), lon=round(g["lon"], 6), geocoded=g["matched"])
    data = {
        "built": time.strftime("%Y-%m-%d"),
        "source": {
            "name": "世田谷区「バリアフリートイレ一覧（令和7年4月時点）」",
            "url": "https://www.city.setagaya.lg.jp/02092/4424.html",
            "license": "CC BY 4.0",
        },
        "geocoder": "国土地理院 住所検索API",
        "items": [it for it in items if "lat" in it],
        "geocode_failed": fails,
    }
    with open(os.path.join(RAW, "setagaya_supplement.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    coarse = [it["name"] for it in data["items"] if "番" not in it["geocoded"] and "号" not in it["geocoded"]]
    print(f"items={len(data['items'])} koshu={sum(i['kind']=='koshu' for i in data['items'])} failed={len(fails)} coarse={len(coarse)}")
    print("FAILED", fails)
    print("COARSE", coarse)


if __name__ == "__main__":
    main()
