#!/usr/bin/env python3
"""全国の信号と高速道路の出入口の位置を、アプリが読める小さなファイルにする。

「3つ目の信号を右」の数は、このファイルと道の形を重ねて数える。信号はめったに増えないので、年に1度ほど作り直せばよい。

    python3 -m venv .venv && .venv/bin/pip install pyarrow requests
    .venv/bin/python scripts/lights.py

元のデータ: Overture Maps（OpenStreetMap を毎月まとめ直したもの）。© OpenStreetMap contributors, ODbL 1.0
できるもの:
    public/lights/<y>_<x>.bin  0.5度四方ごとの信号。先頭に4種類の個数、続けて位置（いずれも uint16）
    public/lights/ic.json      高速道路の出入口・分岐の名前 [緯度, 経度, 名前]
    public/lights/LICENSE.txt  データの使用条件
"""

import io
import json
import math
import re
import shutil
import struct
import unicodedata
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
import requests

BUCKET = "https://overturemaps-us-west-2.s3.amazonaws.com/"
OUT = Path(__file__).resolve().parent.parent / "public" / "lights"
CELL = 0.5
UNIT = 1e-5
KINDS = pa.array(["traffic_signals", "crossing", "motorway_junction"])
JAPAN = (122.8, 24.0, 146.0, 45.6)
NEAR_M = 30  # 車の信号のすぐそばにある歩行者信号は、同じ交差点なので入れない
LICENSE = """Traffic lights and motorway junctions in Japan (*.bin, ic.json)

Contains information from OpenStreetMap, (c) OpenStreetMap contributors,
https://www.openstreetmap.org/copyright
taken from the Overture Maps Foundation base theme, release {release}, https://overturemaps.org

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
    keys = listing(prefix=f"release/{release}/theme=base/type=infrastructure/")
    files = [(k, int(s)) for k, s in re.findall(r"<Key>([^<]+\.parquet)</Key>.*?<Size>(\d+)</Size>", keys, re.S)]
    with ThreadPoolExecutor(12) as pool:
        jobs = [job for found in pool.map(groups_in_japan, files) for job in found]
        rows = [row for found in pool.map(points, jobs) for row in found]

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

    (OUT / "LICENSE.txt").write_text(LICENSE.format(release=release), "utf-8")

    total = [sum(len(kinds[k]) for kinds in cells.values()) for k in range(4)]
    print(f"{release}: 車の信号 {sum(total[:3])}（向きつき {total[1] + total[2]}） 歩行者用だけ {total[3]} 出入口 {len(names)}")
    size = sum(f.stat().st_size for f in OUT.iterdir())
    print(f"{len(cells)} 区画 {size / 1e6:.2f} MB 最大 {max(f.stat().st_size for f in OUT.glob('*.bin')) / 1000:.0f} KB")


if __name__ == "__main__":
    main()
