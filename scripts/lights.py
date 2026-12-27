#!/usr/bin/env python3
"""全国の信号・高速道路の出入口・駅などの位置を、アプリが読める小さなファイルにする。

「3つ目の信号を右」の数は、このファイルと道の形を重ねて数える。駅や展望台は、打ちながらの検索に使う。
どれもめったに増えないので、年に1度ほど作り直せばよい。

    python3 -m venv .venv && .venv/bin/pip install pyarrow requests
    .venv/bin/python scripts/lights.py

元のデータ: Overture Maps（OpenStreetMap を毎月まとめ直したもの）。© OpenStreetMap contributors, ODbL 1.0
サービスエリア・道の駅・有名な神社や博物館などは Overture に入っていないので、OpenStreetMap に直接聞く（混んでいると1時間ほどかかる）。
できるもの:
    public/lights/<y>_<x>.bin  0.5度四方ごとの信号。先頭に4種類の個数、続けて位置（いずれも uint16）
    public/lights/ic.json      高速道路の出入口・分岐の名前 [緯度, 経度, 名前]
    public/lights/needs.json   名前がなくても役に立つもの（トイレ・充電） {種類: [緯度, 経度]}
    public/lights/LICENSE.txt  データの使用条件
    .places/spots.json         駅・空港・観光地・山・湖など {種類: [緯度, 経度, 名前, 読み, ほかの国の言葉で名前が載っている数]}。
                               種類は src/lib/osm/kinds.ts のもの。
                               places.mjs が市区町村などを足して、public/lights/spots.json にする
"""

import io
import json
import math
import re
import shutil
import struct
import time
import unicodedata
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from functools import partial
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
import requests

BUCKET = "https://overturemaps-us-west-2.s3.amazonaws.com/"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "lights"
ASKED = ROOT / ".places" / "osm.json"
CELL = 0.5
UNIT = 1e-5
KINDS = pa.array(["traffic_signals", "crossing", "motorway_junction"])
JA = re.compile(r"[\u3041-\u30ff\u3400-\u9fff]")
# 検索の候補にする場所。[Overture の種類, 分類, 有名なもの（Wikidata にもあるもの）だけにするか, アプリの種類]
SPOTS = {
    (theme, name): (famous, kind)
    for theme, famous, kind, names in [
        ("infrastructure", False, "station", "railway_station railway_halt subway_station"),
        ("infrastructure", False, "airport", "airport international_airport"),
        ("infrastructure", False, "port", "ferry_terminal"),
        ("infrastructure", False, "viewpoint", "viewpoint"),
        ("infrastructure", False, "camp", "camp_site"),
        ("infrastructure", False, "toilets", "toilets"),
        ("infrastructure", False, "ev", "charging_station"),
        ("infrastructure", True, "sight", "communication_tower observation bell_tower artwork cable_car gondola"),
        ("infrastructure", True, "dam", "dam"),
        ("land_use", True, "park", "park garden"),
        ("land_use", True, "sight", "religious plaza pedestrian"),
        ("land_use", True, "mall", "retail commercial"),
        ("land_use", True, "sports", "stadium"),
        ("land_use", True, "ski", "winter_sports"),
        ("land_use", False, "amusement", "theme_park water_park"),
        ("land_use", False, "zoo", "zoo aquarium"),
        ("land_use", True, "golf", "golf_course"),
        ("land_use", True, "port", "marina"),
        ("land_use", False, "camp", "camp_site"),
        ("land_use", True, "nature", "national_park nature_reserve species_management_area"),
        ("land", True, "nature", "peak volcano island islet archipelago valley peninsula cliff rock forest wood wetland grassland"),
        ("land", False, "nature", "beach cave_entrance"),
        ("water", False, "nature", "waterfall cape lake lagoon hot_spring geyser"),
        ("water", True, "nature", "reservoir pond bay spring"),
    ]
    for name in names.split()
}  # fmt: skip
NAMELESS = {"toilets", "ev"}
# Overture に入っていないので、OpenStreetMap に直接聞くもの。神社や博物館は、よく知られたもの（Wikidata にもあるもの）だけにする。
QUERIES = {
    "services": 'nwr["highway"="services"];',
    "rest_area": 'nwr["highway"="rest_area"];',
    "landmark": """(
        nwr["amenity"="place_of_worship"]["wikidata"]; nwr["historic"]["wikidata"]["name"]; nwr["tourism"="attraction"]["wikidata"];
        nwr["tourism"="museum"]["wikidata"]; nwr["tourism"="gallery"]["wikidata"]; nwr["tourism"="artwork"]["wikidata"];
        nwr["tourism"="aquarium"]; nwr["tourism"="zoo"]; nwr["tourism"="theme_park"]; nwr["man_made"="lighthouse"]["name"];
    );""",
    "heritage": 'nwr["heritage"="1"]["name"];',  # 世界遺産
}
OVERPASS = "https://overpass.private.coffee/api/interpreter"
REGIONS = [
    (24.0, 122.8, 28.5, 131.5), (28.5, 128.3, 32.0, 132.0), (32.0, 128.3, 34.9, 131.2), (32.0, 131.2, 34.0, 134.0),
    (34.0, 131.2, 36.5, 134.0), (33.0, 134.0, 34.8, 137.0), (34.8, 134.0, 36.0, 137.0), (34.0, 137.0, 35.7, 139.0),
    (35.7, 137.0, 38.8, 138.5), (36.0, 135.5, 38.0, 137.0), (34.5, 139.0, 35.7, 141.0), (35.7, 138.5, 37.0, 141.0),
    (37.0, 138.5, 38.8, 141.8), (38.8, 139.3, 40.2, 142.3), (40.2, 139.3, 41.6, 142.3), (41.6, 139.0, 43.5, 146.0),
    (43.5, 140.5, 45.6, 146.0),
]  # fmt: skip
# 分類よりも名前のほうが確かなもの
NAMED = [
    ("zoo", r"水族館|動物園|動物公園|サファリ"),
    ("temple", r"(?:寺|院|不動尊?|大師|観音)(?:\s|$|内|奥)"),
    ("shrine", r"神社|大社|神宮|天満宮|八幡宮|東照宮"),
    ("museum", r"博物館|美術館|記念館|資料館"),
]
JAPAN = (122.8, 24.0, 146.0, 45.6)
NEAR_M = 30  # 車の信号のすぐそばにある歩行者信号は、同じ交差点なので入れない
LICENSE = """Traffic lights, motorway junctions, stations and other spots in Japan (*.bin, *.json)

Contains information from OpenStreetMap, (c) OpenStreetMap contributors,
https://www.openstreetmap.org/copyright
taken from the Overture Maps Foundation base theme, release {release}, https://overturemaps.org
(service areas, road stations, and well-known shrines, temples, museums and sights: directly from OpenStreetMap, {asked})

spots.json also tells the municipality of each spot (Geolonia, CC BY 4.0,
https://github.com/geolonia/japanese-addresses) and how often its name appears nearby (Overture Maps places theme).

This derived database is made available under the Open Database License (ODbL) 1.0:
https://opendatacommons.org/licenses/odbl/1-0/
"""

http = requests.Session()
http.mount("https://", requests.adapters.HTTPAdapter(pool_maxsize=32, max_retries=4))


def in_japan(x: float, y: float) -> bool:
    """大まかな形。近くの外国が入らないようにする。"""
    if y < 30.6:
        return x < 131.5 or 139 < x < 143
    if y < 34.0:
        return x > 128.3
    if y < 34.8:
        return x > 129.1
    if y < 35.6:
        return x > 131.2
    if y < 41.2:
        return x > 132.5
    return x > 139.2


def listing(**query: str) -> str:
    response = http.get(BUCKET, params={"list-type": "2", **query}, timeout=30)
    response.raise_for_status()
    return response.text


class Remote(io.RawIOBase):
    """必要なところだけを読む、ネット上のファイル。"""

    def __init__(self, key: str, size: int):
        self.key, self.size, self.at = key, size, 0

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.at

    def seek(self, offset: int, whence: int = 0) -> int:
        self.at = offset + (0, self.at, self.size)[whence]
        return self.at

    def read(self, n: int = -1) -> bytes:
        end = self.size if n < 0 else min(self.size, self.at + n)
        if end <= self.at:
            return b""
        response = http.get(BUCKET + self.key, headers={"Range": f"bytes={self.at}-{end - 1}"}, timeout=60)
        response.raise_for_status()
        self.at += len(response.content)
        return response.content

    def readinto(self, buffer) -> int:
        data = self.read(len(buffer))
        buffer[: len(data)] = data
        return len(data)


def groups_in_japan(file: tuple[str, int]) -> list[tuple[tuple[str, int], int]]:
    meta = pq.ParquetFile(Remote(*file)).metadata
    column = {meta.schema.column(i).path: i for i in range(len(meta.schema))}
    west, south, east, north = JAPAN
    found = []
    for k in range(meta.num_row_groups):
        stats = lambda name: meta.row_group(k).column(column[name]).statistics  # noqa: E731
        if (
            stats("bbox.xmin").min < east
            and stats("bbox.xmax").max > west
            and stats("bbox.ymin").min < north
            and stats("bbox.ymax").max > south
        ):
            found.append((file, k))
    return found


def points(job: tuple[tuple[str, int], int]) -> list[tuple[str, float, float, str | None, dict]]:
    file, group = job
    parquet = pq.ParquetFile(Remote(*file))
    kinds = parquet.read_row_group(group, columns=["class"])["class"]
    if not pc.any(pc.is_in(kinds, value_set=KINDS)).as_py():
        return []
    table = parquet.read_row_group(group, columns=["class", "geometry", "names", "source_tags"])
    found = []
    for row in table.filter(pc.is_in(table["class"], value_set=KINDS)).to_pylist():
        wkb = row["geometry"]
        if len(wkb) != 21 or wkb[0] != 1 or wkb[1] != 1:
            continue
        x, y = struct.unpack("<dd", wkb[5:])
        if JAPAN[0] < x < JAPAN[2] and JAPAN[1] < y < JAPAN[3] and in_japan(x, y):
            found.append((row["class"], y, x, (row["names"] or {}).get("primary"), dict(row["source_tags"] or [])))
    return found


ROMAJI = {
    **{c + v: k for c, row in {
        "": "あいうえお", "k": "かきくけこ", "s": "さ_すせそ", "t": "た__てと", "n": "なにぬねの", "h": "はひ_へほ", "m": "まみむめも",
        "y": "や_ゆ_よ", "r": "らりるれろ", "w": "わ____", "g": "がぎぐげご", "z": "ざ_ずぜぞ", "d": "だ__でど", "b": "ばびぶべぼ", "p": "ぱぴぷぺぽ",
    }.items() for v, k in zip("aiueo", row) if k != "_"},
    **{"shi": "し", "chi": "ち", "tsu": "つ", "fu": "ふ", "ji": "じ"},
    **{c + v: k + s for c, k in {
        "ky": "き", "sh": "し", "ch": "ち", "ny": "に", "hy": "ひ", "my": "み", "ry": "り", "gy": "ぎ", "j": "じ", "by": "び", "py": "ぴ",
    }.items() for v, s in zip("auo", "ゃゅょ")},
}  # fmt: skip


def kana(romaji: str) -> str | None:
    """「Shin-Yokohama」→「しんよこはま」。英語が混ざっているものは None。"""
    s = unicodedata.normalize("NFD", romaji.lower())
    s = re.sub(r"[\s'’\-]+", "-", re.sub(r"[\u0300-\u036f]|\b(?:station|sta\.)", "", s)).strip("-")
    out = ""
    while s:
        if s[0] == "-":
            s = s[1:]
        elif s[0] in "nm" and (len(s) == 1 or s[1] not in "aiueoy"):
            out, s = out + "ん", s[1:]
        elif len(s) > 1 and (s[0] == s[1] or s[:2] == "tc") and s[0] not in "aiueon":
            out, s = out + "っ", s[1:]
        else:
            size = next((n for n in (3, 2, 1) if s[:n] in ROMAJI), 0)
            if not size:
                return None
            out, s = out + ROMAJI[s[:size]], s[size:]
    return out or None


def reading(common: dict, kind: str) -> str:
    """打ちながら探すときのための読みがな。わからなければ空。"""
    found = tidy(common.get("ja-Hira") or "")
    if not found and kind == "station":
        found = kana(common.get("ja-Latn") or common.get("en") or "") or ""
    found = re.sub(r"[\s・]", "", found)
    return found if re.fullmatch(r"[ぁ-ゖー]{2,20}", found) else ""


Spot = tuple[str, float, float, str, str, int]
"""[種類, 緯度, 経度, 名前, 読み, ほかの国の言葉で名前が載っている数]"""


def renown(languages) -> int:
    """日本語・英語・中国語・韓国語のほかに、いくつの言葉で名前が載っているか。よく知られた所ほど多い。"""
    return sum(bool(re.fullmatch(r"(?!ja|en|ko|zh)[a-z]{2,3}(?:[-_]\w+)?", language)) for language in languages)


def spots(theme: str, job: tuple[tuple[str, int], int]) -> list[Spot]:
    """駅や観光地など。建物や敷地の形で載っているものは、その真ん中を使う。"""
    file, group = job
    wanted = pa.array([name for kind, name in SPOTS if kind == theme])
    table = pq.ParquetFile(Remote(*file)).read_row_group(group, columns=["class", "bbox", "names", "wikidata"])
    found = []
    for row in table.filter(pc.is_in(table["class"], value_set=wanted)).to_pylist():
        famous, kind = SPOTS[theme, row["class"]]
        names, box = row["names"] or {}, row["bbox"]
        common = dict(names.get("common") or [])
        name = tidy(common.get("ja") or names.get("primary") or "")
        x, y = (box["xmin"] + box["xmax"]) / 2, (box["ymin"] + box["ymax"]) / 2
        if famous and not row["wikidata"] or kind not in NAMELESS and len(name) < 2:
            continue
        if not (JAPAN[0] < x < JAPAN[2] and JAPAN[1] < y < JAPAN[3] and in_japan(x, y)):
            continue
        if kind == "station":
            name = re.sub(r"駅$", "", re.split("[〈<]", name)[0]) + "駅"
        elif kind in ("sight", "mall", "park"):
            kind = named_kind(name, kind)
        found.append((kind, y, x, name, reading(common, kind), renown(common)))
    return found


def named_kind(name: str, kind: str) -> str:
    return next((other for other, pattern in NAMED if re.search(pattern, name)), kind)


def from_openstreetmap() -> dict[str, list[dict]]:
    """[QUERIES の名前]: [{type, lat, lon, tags}]。混み合うので2つずつ聞き、1度聞いたら .places/ に残す。"""
    known = json.loads(ASKED.read_text("utf-8")) if ASKED.exists() else {}

    def ask(job: tuple[tuple, str]) -> None:
        box, kind = job
        name = f"{kind} {box}"
        if name in known:
            return
        query = f'[out:json][timeout:170][bbox:{",".join(map(str, box))}];{QUERIES[kind]}out center tags;'
        for _ in range(120):
            response = requests.post(OVERPASS, data={"data": query}, headers={"User-Agent": "osm-data-script/1.0"}, timeout=180)
            if response.ok and not (answer := response.json()).get("remark"):
                break
            time.sleep(15)  # 混んでいるときは「10秒以上待って」とすぐに断られる
        else:
            raise RuntimeError(f"OpenStreetMap から取れません: {name} {response.status_code} {response.text[-300:]}")
        known[name] = [{"type": e["type"], **e.get("center", {k: e.get(k) for k in ("lat", "lon")}), "tags": e["tags"]} for e in answer["elements"]]
        ASKED.write_text(json.dumps(known, ensure_ascii=False), "utf-8")
        print(name, len(known[name]), flush=True)

    with ThreadPoolExecutor(2) as pool:
        whole = (JAPAN[1], JAPAN[0], JAPAN[3], JAPAN[2])
        list(pool.map(ask, [(box, kind) for kind in QUERIES for box in ([whole] if kind == "heritage" else REGIONS)]))
    return {kind: [e for name, part in known.items() if name.startswith(kind + " ") for e in part] for kind in QUERIES}


REST = re.compile(r"(.+?)\s*(サービスエリア|パーキングエリア|SA|PA)\s*(?:\(?(上り|下り|内回り|外回り|集約)[線側]?\)?)?$")


def rests(place: dict) -> list[Spot]:
    """「富士川サービスエリア（上り線）」→「富士川SA (上り)」、「道の駅「すばしり」」→「道の駅 すばしり」。どちらでもない休憩所は使わない。"""
    names = {k[5:]: v for k, v in place["tags"].items() if k.startswith("name:")}
    found = []
    for whole in filter(None, (names.get("ja"), place["tags"].get("name"))):
        whole = re.sub(r"(?<=道の駅)\s*[;:・]", " ", unicodedata.normalize("NFKC", whole))
        for part in re.split(r";|・(?=道の駅)", whole):
            part = re.sub(r"[\s「」『』“”\"]+", " ", part).strip()
            if match := REST.match(re.sub(r"\((?![上下内外]|集約)[^)]*\)$", "", part)):
                base = re.sub(r"^.*(?:道|道路|線|バイパス)\s|\s?簡易$", "", match[1])
                label = "SA" if match[2] in ("SA", "サービスエリア") else "PA"
                if not re.search(r"臨時|専用", base):
                    found.append(("sapa", base + label + (f" ({match[3]})" if match[3] else "")))
            elif part.endswith("ハイウェイオアシス"):
                found.append(("sapa", part))
            elif base := re.sub(r"^道の駅\s*|\s*道の駅$", "", part):
                if base != part or re.search(r"michi-no-eki|road ?station", names.get("en") or "", re.I):
                    found.append(("roadstop", f"道の駅 {base}"))
        if found:
            break
    sound = reading(names, "") if len(found) == 1 else ""
    return [(kind, place["lat"], place["lon"], name, sound, 0) for kind, name in found]


WORSHIP = {"shinto": "shrine", "buddhist": "temple", "christian": "church"}
OTHER_NAMES = ("alt_name", "alt_name:ja", "short_name", "short_name:ja", "loc_name", "nickname")
TOURISM = {"aquarium": "zoo", "zoo": "zoo", "theme_park": "amusement", "museum": "museum", "gallery": "museum"}


def landmark(place: dict) -> list[Spot]:
    """よく知られた神社・寺・城・博物館・灯台など。読みの後ろに、「端島」の「軍艦島」のような別の名前も付ける。"""
    tags = place["tags"]
    names = {k[5:]: v for k, v in tags.items() if k.startswith("name:")}
    name = tidy(names.get("ja") or tags.get("name") or "")
    holy = tags.get("landuse") == "religious" or tags.get("amenity") == "place_of_worship"
    if len(name) < 2 or not JA.search(name) or not in_japan(place["lon"], place["lat"]):
        return []
    if tags.get("natural", "coastline") != "coastline" or "boundary" in tags and not holy:
        return []  # 山や国立公園は Overture にも入っている
    kind = WORSHIP.get(tags.get("religion", "")) if holy else TOURISM.get(tags.get("tourism", ""))
    others = {re.sub(r"\s+", "", tidy(part)) for key in OTHER_NAMES for part in tags.get(key, "").split(";")} - {"", name}
    called = " ".join(filter(None, [reading(names, ""), *sorted(others)]))
    known = renown(names) + 2 * (tags.get("heritage") == "1")
    return [(kind or named_kind(name, "sight"), place["lat"], place["lon"], name, called, known)]


def merged(rows: list[Spot]) -> dict[str, list]:
    """路線や敷地ごとに載っている同じ場所を、1つにまとめる。"""
    grid = defaultdict(list)
    sounds = {}
    for kind, y, x, name, sound, known in sorted(rows):
        sounds[name] = sounds.get(name) or sound
        size, reach = (0.001, 40) if kind in NAMELESS else (0.02, 1_500)
        cy, cx = int(y / size), int(x / size)
        near = (g for i in (-1, 0, 1) for j in (-1, 0, 1) for g in grid.get((name or kind, cy + i, cx + j), ()))
        group = next((g for g in near if g[0] == kind and meters(g[1][0], (y, x)) < reach), None)
        if group:
            group[1].append((y, x))
            group[3].append(known)
        else:
            grid[name or kind, cy, cx].append((kind, [(y, x)], name, [known]))
    found = defaultdict(list)
    for kind, group, name, known in (g for groups in grid.values() for g in groups):
        y, x = (round(sum(p[i] for p in group) / len(group), 4) for i in (0, 1))
        found[kind].append([y, x] if kind in NAMELESS else [y, x, name, sounds[name], max(known)])
    return {kind: sorted(found[kind]) for kind in sorted(found)}


def kind_of(name: str, tags: dict) -> int | None:
    """0 = 車の信号 / 1, 2 = 片方の向きだけの信号 / 3 = 歩行者用しか載っていない所"""
    if name == "traffic_signals":
        return {"forward": 1, "backward": 2}.get(tags.get("traffic_signals:direction", ""), 0)
    signalled = "traffic_signals" in tags.get("crossing", "") or tags.get("crossing:signals") == "yes"
    return 3 if signalled and tags.get("crossing:signals") != "no" else None


def tidy(name: str) -> str:
    """全角の英数字を半角にそろえ、かっこ書きを落とす（「朝比奈ＩＣ」→「朝比奈IC」）。"""
    return re.sub(r"\([^)]*\)", "", unicodedata.normalize("NFKC", name)).strip()


def meters(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot((a[0] - b[0]) * 111_195, (a[1] - b[1]) * 111_195 * math.cos(math.radians(a[0])))


def main() -> None:
    release = max(re.findall(r"release/([\d.-]+)/", listing(prefix="release/", delimiter="/")))

    def files(theme: str) -> list[tuple[str, int]]:
        keys = listing(prefix=f"release/{release}/theme=base/type={theme}/")
        return [(k, int(s)) for k, s in re.findall(r"<Key>([^<]+\.parquet)</Key>.*?<Size>(\d+)</Size>", keys, re.S)]

    with ThreadPoolExecutor(12) as pool:
        themes = ("infrastructure", "land_use", "land", "water")
        jobs = {theme: [job for found in pool.map(groups_in_japan, files(theme)) for job in found] for theme in themes}
        rows = [row for found in pool.map(points, jobs["infrastructure"]) for row in found]
        found = [row for theme in themes for part in pool.map(partial(spots, theme), jobs[theme]) for row in part]
    asked = from_openstreetmap()
    found += [row for kind in ("services", "rest_area") for place in asked[kind] for row in rests(place)]
    found += [row for kind in ("landmark", "heritage") for place in asked[kind] for row in landmark(place)]
    places = merged(found)

    lights = [(y, x, k) for name, y, x, _, tags in rows if (k := kind_of(name, tags)) is not None]
    grid = defaultdict(list)
    for y, x, k in lights:
        if k < 3:
            grid[int(y * 1000), int(x * 1000)].append((y, x))

    def beside_car_light(y: float, x: float) -> bool:
        cy, cx = int(y * 1000), int(x * 1000)
        around = (p for i in (-1, 0, 1) for j in (-1, 0, 1) for p in grid.get((cy + i, cx + j), ()))
        return any(meters(p, (y, x)) < NEAR_M for p in around)

    cells = defaultdict(lambda: ([], [], [], []))
    for y, x, k in lights:
        if k == 3 and beside_car_light(y, x):
            continue
        cy, cx = math.floor(y / CELL), math.floor(x / CELL)
        cells[cy, cx][k].append((round((y - cy * CELL) / UNIT), round((x - cx * CELL) / UNIT)))

    shutil.rmtree(OUT, ignore_errors=True)
    OUT.mkdir(parents=True)
    for (cy, cx), kinds in cells.items():
        flat = [n for kind in kinds for p in sorted(kind) for n in p]
        (OUT / f"{cy}_{cx}.bin").write_bytes(struct.pack(f"<4H{len(flat)}H", *map(len, kinds), *flat))
    names = sorted(
        (round(y, 4), round(x, 4), tidy(name)) for kind, y, x, name, _ in rows if kind == "motorway_junction" and name
    )
    (OUT / "ic.json").write_text(json.dumps(names, ensure_ascii=False, separators=(",", ":")), "utf-8")

    (ROOT / ".places").mkdir(exist_ok=True)
    for file, nameless in ((ROOT / ".places" / "spots.json", False), (OUT / "needs.json", True)):
        part = {kind: found for kind, found in places.items() if (kind in NAMELESS) == nameless}
        file.write_text(json.dumps(part, ensure_ascii=False, separators=(",", ":")), "utf-8")
    (OUT / "LICENSE.txt").write_text(LICENSE.format(release=release, asked=date.fromtimestamp(ASKED.stat().st_mtime)), "utf-8")

    total = [sum(len(kinds[k]) for kinds in cells.values()) for k in range(4)]
    print(f"{release}: 車の信号 {sum(total[:3])}（向きつき {total[1] + total[2]}） 歩行者用だけ {total[3]} 出入口 {len(names)}")
    print(", ".join(f"{kind} {len(found)}" for kind, found in places.items()))
    size = sum(f.stat().st_size for f in OUT.iterdir())
    print(f"{len(cells)} 区画 {size / 1e6:.2f} MB 最大 {max(f.stat().st_size for f in OUT.glob('*.bin')) / 1000:.0f} KB")


if __name__ == "__main__":
    main()
