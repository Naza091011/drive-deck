#!/usr/bin/env python3
"""全国の店と施設を集めて、名前・種類・場所を整える。続きは places.mjs が、アプリの読める形に詰める。

店は入れ替わるので、年に1〜2度作り直すとよい。全部で15分ほどかかる。

    python3 -m venv .venv && .venv/bin/pip install pyarrow requests numpy scipy
    .venv/bin/python scripts/places.py
    node scripts/places.mjs

元のデータ（どちらも、出典を書けば無料で使える）:
    Overture Maps の places … Meta・Microsoft・Foursquare・AllThePlaces（各社の店舗一覧）など。OpenStreetMap は含まない
    Geolonia 住所データ … 町名と位置。CC BY 4.0
できるもの: .places/places.tsv, .places/meta.json （リポジトリには入れない）
"""

import csv
import json
import math
import re
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from multiprocessing import get_context
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
from lights import JAPAN, Remote, groups_in_japan, http, in_japan, listing  # noqa: E402

HERE = Path(__file__).resolve().parent
WORK = HERE.parent / ".places"
TOWNS_URL = "https://raw.githubusercontent.com/geolonia/japanese-addresses/master/data/latest.csv"

# ---------------------------------------------------------------- 集める


def rows_of(job: tuple[tuple[str, int], int]) -> list[tuple]:
    file, group = job
    columns = ["names", "confidence", "bbox", "taxonomy", "brand", "sources", "addresses", "operating_status"]
    found = []
    for row in pq.ParquetFile(Remote(*file)).read_row_group(group, columns=columns).to_pylist():
        x, y = row["bbox"]["xmin"], row["bbox"]["ymin"]
        if not (JAPAN[0] < x < JAPAN[2] and JAPAN[1] < y < JAPAN[3] and in_japan(x, y)):
            continue
        if row["operating_status"] == "permanently_closed":
            continue
        names, address = row["names"] or {}, (row["addresses"] or [{}])[0] or {}
        sources = row["sources"] or [{}]
        found.append(
            (
                dict(names.get("common") or []).get("ja") or names.get("primary") or "",
                y,
                x,
                row["confidence"] or 0,
                "/".join((row["taxonomy"] or {}).get("hierarchy") or []),
                (((row["brand"] or {}).get("names") or {}).get("primary")) or "",
                "|".join(sorted({s.get("dataset") or "" for s in sources} - {"Overture"})),
                (sources[0].get("update_time") or "")[:10],
                f"{address.get('locality') or ''} {address.get('freeform') or ''}",
            )
        )
    return found


COLUMNS = ["name", "lat", "lng", "confidence", "path", "brand", "source", "updated", "address"]


def collect() -> tuple[dict, str]:
    """日本の分だけを取り出す。1度取ったら、.places/ に残しておく。"""
    release = max(re.findall(r"release/([\d.-]+)/", listing(prefix="release/", delimiter="/")))
    saved = WORK / f"overture-{release}.parquet"
    if not saved.exists():
        keys = listing(prefix=f"release/{release}/theme=places/type=place/")
        files = [(k, int(s)) for k, s in re.findall(r"<Key>([^<]+\.parquet)</Key>.*?<Size>(\d+)</Size>", keys, re.S)]
        with ThreadPoolExecutor(8) as pool:
            jobs = [job for found in pool.map(groups_in_japan, files) for job in found]
            rows = [row for found in pool.map(rows_of, jobs) for row in found]
        table = {name: pa.array([row[i] for row in rows]) for i, name in enumerate(COLUMNS)}
        pq.write_table(pa.table(table), saved, compression="zstd")
    table = pq.read_table(saved)
    return {name: table[name].to_pylist() for name in COLUMNS}, release


def towns() -> list[tuple[str, str, str, str, float, float]]:
    """[都道府県, 市区町村, 市区町村の読み, 町名（丁目は除く）, 緯度, 経度]"""
    saved = WORK / "towns.csv"
    if not saved.exists():
        response = http.get(TOWNS_URL, timeout=120)
        response.raise_for_status()
        saved.write_bytes(response.content)
    found = []
    with saved.open(encoding="utf-8", newline="") as file:
        for row in csv.DictReader(file):
            if row["緯度"] and row["経度"]:
                town = re.sub(r"[一二三四五六七八九十]+丁目$", "", row["大字町丁目名"])
                found.append((row["都道府県名"], row["市区町村名"], row["市区町村名カナ"], town, float(row["緯度"]), float(row["経度"])))
    return found


# ---------------------------------------------------------------- 住所と位置の食い違い

NUMBERED = re.compile(r"(?:大?字|[0-9]|[一二三四五六七八九十]+(?:丁目|番))")
PREFECTURE = re.compile(r"(?:北海道|東京都|京都府|大阪府|.{2,3}?県)")
PRE_TOWN = str.maketrans("ケヵがガの之ノ條", "ヶヶヶヶののの条")


def plain_town(text: str) -> str:
    return re.sub(r"^大?字", "", unicodedata.normalize("NFKC", text)).translate(PRE_TOWN)


class Gazetteer:
    """町と市区町村の名前と位置。住所に書かれた町が、位置の近くに1つもない書き込み（位置の間違い）を見つける。"""

    def __init__(self) -> None:
        rows = towns()
        self.points = unit(np.array([r[4] for r in rows]), np.array([r[5] for r in rows]))
        self.tree = cKDTree(self.points)
        self.prefs = [r[0] for r in rows]
        self.names = [(plain_town(town), plain_town(city), plain_town(re.split(r"(?<=[市郡])", city)[-1])) for _, city, _, town, _, _ in rows]
        self.cities = {name for names in self.names for name in names[1:]}
        at = defaultdict(list)
        for i, names in enumerate(self.names):
            for name in {n for n in names if len(n) > 1 and not n.endswith("区")}:
                at[name].append(i)
        self.at = {name: self.points[found] for name, found in at.items()}
        self.longest = max(map(len, self.at))

    def astray(self, address: str, point: np.ndarray) -> bool:
        parts = unicodedata.normalize("NFKC", address).split(" ", 1)  # 先頭は、位置から付けた市区町村
        text = parts[-1].strip()
        if len(text) < 2:
            return False
        pref = PREFECTURE.match(text)
        text = plain_town(text[pref.end() :] if pref else text)
        word = next((text[:n] for n in range(min(self.longest, len(text)), 1, -1) if text[:n] in self.at and (text[:n] in self.cities or NUMBERED.match(text[n:]))), None)
        if not word and not pref:
            return False
        nearest = self.tree.query(point)[0]
        reach = 10_000 + 2 * nearest
        if word and np.linalg.norm(self.at[word] - point, axis=1).min() < reach:
            return False
        around = self.tree.query_ball_point(point, reach)
        if pref and all(self.prefs[i] != pref[0] for i in around):
            return True
        stem = word and (re.sub(r"[町村]$", "", word) or word)  # 「三崎町」が「神田三崎町」、「桜町」が「桜」のように載っていることがある
        return bool(word) and not any(stem in name or name[:2] == word[:2] for i in around for name in self.names[i])


GAZETTEER: list[Gazetteer] = []


def misplaced(job: tuple[list[str], np.ndarray]) -> list[bool]:
    return [GAZETTEER[0].astray(address, point) for address, point in zip(*job)]


# ---------------------------------------------------------------- 名前を整える

JA = re.compile(r"[\u3041-\u30ff\u3400-\u9fff々〆]")
LATIN_ONLY = re.compile(r"^[\x20-\x7e\u00c0-\u024f’‘–—•®™]+$")
ORNAMENTS = re.compile(r"[\u2190-\u21ff\u2300-\u27bf\u2b00-\u2bff\ufe00-\ufe0f\u200b-\u200f\u2028-\u202e\ufeff\U0001f000-\U0001faff♪♡♥※]+")
NOTES = re.compile(r"【[^】]*(?:公式|予約|専用|移転|貸切|閉店|閉業|休業|募集|様|当日|営業|ネット)[^】]*】|\((?:公式|閉店|閉業|移転)[^)]*\)|\[公式\]")
COMPANY = r"(?:株式会社|有限会社|合同会社|合資会社|\((?:株|有|同|資|社|財|一社|公社|医)\)|(?:一般|公益)?(?:社団|財団)法人|(?:特定非営利活動|NPO|社会福祉|学校|宗教|医療)法人(?:社団|財団)?)"
UPPER = {
    w.lower(): w
    for w in "JR EV JTB ANA JAL ABC NHK NTT NPO BBQ USJ DCM JA JAF KFC DVD CD PC TV SS SA PA IC JCT AED GS HIS TOHO TSUTAYA BOOKOFF ENEOS KDDI NEC LPG VIP DIY ATM MEGA OK AOKI GU".split()
}
WRONG_CASE = re.compile(r"(?<![A-Za-z])(" + "|".join(w.capitalize() for w in UPPER) + r")(?=[^A-Za-z'’.]|$)")


def tidy(raw: str) -> str:
    """全角と半角をそろえ、宣伝・飾り・外国語の言い換えを落とす。"""
    s = unicodedata.normalize("NFKC", raw.replace("゛", "\u3099").replace("゜", "\u309a"))
    s = NOTES.sub(" ", s)
    s = ORNAMENTS.sub(" ", s)
    s = re.sub(r"[【\[]([^】\]]*)[】\]]", r" \1 ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if JA.search(s):
        s = re.sub(r"\(([^)]*)\)", lambda m: m[0] if JA.search(m[1]) or len(m[1]) < 4 else " ", s)
        s = re.sub(r"\((?:[ぁ-ゖー\s・]+|[ァ-ヺー\s・]+)\)", " ", s)  # ふりがな
        for mark in (" | ", "|", " / ", "/", " - ", " – "):
            parts = [p.strip() for p in s.split(mark)]
            if len(parts) > 1:
                native = [p for p in parts if JA.search(p) and len(p) > 1]
                foreign = [p for p in parts if not JA.search(p) and len(p) >= 6]
                if len(native) == 1 and foreign:
                    s = native[0]
                elif native and len(s) > 24 and len(native[0]) >= 4:
                    s = native[0]
        head = re.match(r"^(.*[\u3041-\u30ff\u3400-\u9fff々][^\sA-Za-z]*)\s+([A-Za-z][A-Za-z0-9 .,'&\-]{9,})$", s)
        if head and " " in head[2] and len(head[1]) >= 4:
            s = head[1]
        title = re.match(r"^([^:]{4,20}):\s*\S{8,}$", s)
        if title and JA.search(title[1]):
            s = title[1]
        s = WRONG_CASE.sub(lambda m: UPPER[m[1].lower()], s)
    bare = re.sub(rf"^{COMPANY}\s*|\s*{COMPANY}$", "", s).strip()
    if len(bare) >= 2:
        s = bare
    s = re.sub(r"^医療法人\S{1,12}会\s+(?=\S{3})", "", s)
    s = re.sub(r"\s+", " ", s).strip(" -–—|/・,、。:;~〜*'\"“”")
    if len(s) > 32:  # 宣伝文がつながっている名前は、頭のほうだけを使う
        words, s = re.split(r"(?<=[\s~〜|:：!！。])", s), ""
        for word in words:
            if s and len(s) + len(word) > 32:
                break
            s += word
        s = s.strip(" -–—|/・,、。:;~〜*'\"“”")[:40]
    return s


def fold(text: str) -> str:
    """チェーン店の名前を見分けるための形。長音とカタカナは残す。"""
    return re.sub(r"[\s・･\-‐‑–—'’‘.,&!?×*\"“”®™()]", "", unicodedata.normalize("NFKC", text)).lower()


KANJI = str.maketrans("嚴峯瀧條眞繩嶽澤濱濵﨑埼邊邉國圓龍藏壽寶廣嶋", "厳峰滝条真縄岳沢浜浜崎崎辺辺国円竜蔵寿宝広島")


def compare_key(text: str) -> str:
    """表記の揺れをならした名前（places.mjs の key と同じ考え方の、簡単なもの）"""
    text = unicodedata.normalize("NFKC", text).lower().translate(KANJI)
    text = re.sub(r"[ァ-ヶ]", lambda m: chr(ord(m[0]) - 0x60), text)
    return re.sub(r"[^0-9a-z\u3041-\u3096\u3400-\u9fff々]", "", text)


# ---------------------------------------------------------------- 種類

GROUPS = {
    "food": "fastfood familyres ramen sushi yakiniku soba washoku chinese italian curry restaurant cafe bakery sweets izakaya deli",
    "shop": "convenience supermarket mall drugstore pharmacy homecenter electronics furniture clothes glasses hundred discount used books sportshop bicycle liquor farm florist mobile pet shop",
    "car": "fuel ev car carshop rentacar parking",
    "care": "hospital clinic dentist vet pharmacy massage care",
    "fun": "pachinko karaoke netcafe game cinema gym golf sports onsen",
    "stay": "hotel camp onsen",
}
GROUP = {kind: group for group, kinds in GROUPS.items() for kind in kinds.split()}

# Overture の分類 → アプリの種類
KINDS = {
    kind: name
    for name, kinds in {
        "convenience": "convenience_store",
        "fuel": "gas_station fueling_station",
        "supermarket": "grocery_store superstore organic_grocery_store",
        "mall": "shopping_mall department_store",
        "drugstore": "drugstore",
        "pharmacy": "pharmacy",
        "homecenter": "home_improvement_store hardware_home_and_garden_store",
        "electronics": "electronics_store appliance_store computer_store camera_and_photography_store",
        "mobile": "mobile_phone_store",
        "furniture": "furniture_store home_goods_store mattress_store kitchen_supply_store",
        "clothes": "clothing_store fashion_and_apparel_store fashion_boutique fashion_accessories_store shoe_store luggage_store bridal_shop childrens_clothing_store lingerie_store mens_clothing_store womens_clothing_store",
        "glasses": "eyewear_store optometry",
        "discount": "discount_store",
        "used": "second_hand_store second_hand_clothing_store antique_store pawn_shop",
        "books": "bookstore used_bookstore music_and_dvd_store video_game_store office_supply_store",
        "sportshop": "sporting_goods_store golf_equipment_store hunting_and_fishing_store outdoor_store surf_store",
        "bicycle": "bike_store",
        "liquor": "liquor_store",
        "farm": "farmers_market produce_store farm",
        "florist": "florist flowers_and_gifts_store nursery_and_gardening_store",
        "pet": "pet_store animal_or_pet_service pet_groomer pet_boarding pet_sitting",
        "shop": "shopping food_and_beverage_store butcher_shop fishmonger health_food_store imported_food_store seafood_market specialty_foods_store tobacco_shop jewelry_store watch_store souvenir_store gift_shop smoke_and_vape_store hardware_store arts_crafts_and_hobby_store costume_store fabric_store framing_store hobby_shop musical_instrument_store beauty_supply_store cosmetics_and_fragrance_store hair_supply_store toy_store warehouse_club_store building_supply_store key_and_locksmith shoe_repair sewing_and_alterations",
        "car": "auto_dealer used_auto_dealer motorcycle_dealer automotive_service automotive_repair auto_body_shop auto_customization auto_detailing motorcycle_repair",
        "carshop": "auto_parts_store tire_shop tire_dealer_and_repair car_wash",
        "rentacar": "car_rental_service",
        "parking": "parking",
        "fastfood": "fast_food_restaurant burger_restaurant donut_shop sandwich_shop chicken_wings_restaurant",
        "ramen": "ramen_restaurant",
        "sushi": "sushi_restaurant",
        "yakiniku": "barbecue_restaurant steakhouse korean_restaurant",
        "washoku": "japanese_restaurant seafood_restaurant",
        "chinese": "chinese_restaurant taiwanese_restaurant dumpling_restaurant dim_sum_restaurant",
        "italian": "italian_restaurant french_restaurant pizza_restaurant spanish_restaurant european_restaurant american_restaurant hawaiian_restaurant mexican_restaurant bistro",
        "curry": "indian_restaurant thai_restaurant vietnamese_restaurant nepalese_restaurant asian_restaurant",
        "restaurant": "restaurant food_and_drink buffet_restaurant cafeteria comfort_food_restaurant soup_restaurant theme_restaurant breakfast_and_brunch_restaurant diner food_court food_truck_stand vegetarian_restaurant chicken_restaurant bar_and_grill_restaurant",
        "cafe": "cafe coffee_shop tea_room bubble_tea_shop smoothie_juice_bar pancake_house",
        "bakery": "bakery bagel_shop",
        "sweets": "dessert_shop candy_store chocolatier ice_cream_shop gelato_shop cupcake_shop",
        "izakaya": "bar sake_bar pub beer_bar cocktail_bar gastropub tapas_bar wine_bar whiskey_bar sports_bar beer_garden lounge jazz_and_blues_venue",
        "deli": "delicatessen caterer food_delivery_service food_service",
        "hotel": "lodging hotel motel inn lodge bed_and_breakfast hostel resort cottage cabin holiday_rental_home",
        "camp": "campground",
        "bank": "bank credit_union bank_or_credit_union",
        "post": "post_office",
        "delivery": "shipping_center",
        "hospital": "hospital",
        "clinic": "health_care outpatient_care_facility childrens_hospital medical_service_organization pediatric_clinic primary_care_or_general_clinic reproductive_perinatal_and_womens_care vision_or_eye_care_clinic counseling behavioral_or_mental_health_clinic doctors_office public_health_clinic maternity_center obstetrics_and_gynecology ear_nose_and_throat gastroenterology internal_medicine osteopathic_medicine urology dermatology orthopedics ophthalmology orthopedic_surgery plastic_and_reconstructive_surgery",
        "dentist": "dental_clinic general_dentistry orthodontics",
        "vet": "veterinarian",
        "massage": "massage_therapy chiropractic acupuncture naturopathic_medicine physical_therapy complementary_and_alternative_medicine aromatherapy",
        "care": "assisted_living_facility retirement_home home_health_care nursing senior_citizen_service disability_services_and_support_organization social_and_human_service",
        "school": "school elementary_school middle_school high_school private_school",
        "university": "college_university campus_building",
        "nursery": "preschool day_care_preschool child_care_and_day_care",
        "cram": "education tutoring_service test_preparation specialty_school art_school computer_coaching cooking_school language_school music_school vocational_and_technical_school dance_studio swimming_instructor",
        "driving": "driving_school",
        "library": "library",
        "townhall": "town_hall government_office government_department courthouse embassy",
        "police": "police_station",
        "fire": "fire_station",
        "hall": "community_center cultural_center auditorium event_venue exhibition_and_trade_fair_venue theatre_venue music_venue civic_organization social_or_community_service community_and_government",
        "park": "park playground dog_park botanical_garden",
        "sight": "historic_site castle memorial_site monument sculpture_statue street_art visitor_center public_plaza observatory national_park nature_reserve arts_and_entertainment geographic_entities",
        "museum": "museum art_museum history_museum science_museum art_gallery",
        "zoo": "zoo aquarium",
        "amusement": "amusement_park",
        "cinema": "movie_theater",
        "karaoke": "karaoke_venue",
        "game": "arcade betting_center race_track bowling_alley batting_cage pool_billiards",
        "pachinko": "casino",
        "netcafe": "internet_cafe",
        "gym": "gym sport_or_fitness_facility fitness_trainer pilates_studio yoga_studio boxing_class martial_arts_club",
        "sports": "sports_and_recreation stadium_arena baseball_stadium track_stadium swimming_pool tennis_court baseball_field soccer_field rock_climbing_spot scuba_diving_center ski_resort fishing_charter fishing_club",
        "golf": "golf_course driving_range",
        "onsen": "onsen public_bath_house hot_springs",
        "beauty": "hair_salon barber beauty_salon nail_salon personal_or_beauty_service hair_removal skin_care_and_makeup spa tattoo_and_piercing",
        "laundry": "laundry_service dry_cleaning laundromat",
        "shrine": "shrine",
        "temple": "buddhist_place_of_worship",
        "church": "christian_place_of_worship roman_catholic_place_of_worship place_of_worship religious_organization",
        "cemetery": "cemetery",
        "funeral": "funeral_service",
        "station": "train_station metro_station",
        "airport": "airport airport_terminal",
        "port": "ferry_boat_company marina",
        "bus": "bus_station",
        "nature": "beach mountain lake river waterfall hiking_trail",
        "travel": "travel_service travel_agent tour_operator travel_and_transportation taxi_service",
        "realestate": "real_estate_service real_estate_agent property_management",
        "apartment": "condominium",
        "factory": "manufacturer industrial_equipment_manufacturer metal_fabricator chemical_plant textile_manufacturer rubber_and_plastics_manufacturer auto_manufacturer metal_supplier warehouse freight_and_cargo_service",
    }.items()
    for kind in kinds.split()
}
# 目的地にも目印にもならないもの
SKIP = set(
    "rental_kiosk atm package_locker photo_booth_rental lottery_vendor bike_parking bike_rental sport_league amateur_sport_team labor_union political_organization railroad_freight music_production".split()
)

FOOD_NAMES = [
    ("ramen", r"ラーメン|らーめん|らぁめん|らぁ麺|ラー麺|中華そば|つけ麺|担々麺|担担麺|支那そば|油そば|麺屋|麺処"),
    ("soba", r"そば(?!かす)|蕎麦|うどん|ウドン"),
    ("sushi", r"寿司|鮨|(?<![ぁ-ん])すし|寿し"),
    ("yakiniku", r"焼肉|焼き肉|ホルモン|ステーキ|ジンギスカン|カルビ|韓国料理"),
    ("curry", r"カレー|curry"),
    ("izakaya", r"居酒屋|酒場|焼鳥|焼き鳥|やきとり|ヤキトリ|焼とん|やきとん|立ち?飲み|立呑|スナック|ダイニングバー|(?:^|\s)bar(?:\s|$)|炉端|串揚げ|串カツ|串かつ"),
    ("bakery", r"パン屋|パン工房|ベーカリー|ブーランジェ|bakery|boulangerie"),
    ("sweets", r"ケーキ|洋菓子|和菓子|菓子|パティスリー|patisserie|スイーツ|アイスクリーム|ジェラート|クレープ|かき氷|たい焼き|団子|大福"),
    ("cafe", r"カフェ|cafe|café|coffee|コーヒー|珈琲|喫茶|茶房|茶寮"),
    ("chinese", r"中華|中国料理|餃子|台湾料理|四川|飯店"),
    ("italian", r"イタリア|パスタ|ピザ|ピッツ|トラットリア|リストランテ|オステリア|フレンチ|ビストロ|スパゲ|洋食"),
    ("deli", r"弁当|惣菜|仕出し|から揚げ専門|唐揚げ専門"),
    ("washoku", r"食堂|めし処|定食|とんかつ|天ぷら|天麩羅|うなぎ|鰻|割烹|料亭|お好み焼|もんじゃ|しゃぶしゃぶ|海鮮|和食"),
]
FOOD_NAMES = [(kind, re.compile(pattern, re.I)) for kind, pattern in FOOD_NAMES]

# 分類が間違っていることがあるので、名前ではっきりわかるものは名前で決める
NAMES = [
    ("roadstop", r"^道の駅"),
    ("sapa", r"(?:サービスエリア|パーキングエリア|(?<![A-Za-z])[SP]A)(?:\s*\(?(?:上り|下り|上下|内回り|外回り|集約)[線側]?\)?)?$"),
    ("ev", r"EV\s*(?:用)?(?:急速|普通)?\s*充電|充電スタンド|充電スポット|急速充電|supercharger|charging (?:station|spot)"),
    ("post", r"郵便局$"),
    ("police", r"交番$|駐在所$|警察署$|警部交番$"),
    ("fire", r"消防署|消防局|消防本部|(?:分署|消防出張所)$"),
    ("vet", r"動物病院|どうぶつ病院|ペットクリニック|獣医"),
    ("dentist", r"歯科|デンタル(?:クリニック|オフィス)|歯医者"),
    ("nursery", r"保育園|保育所|幼稚園|こども園|託児"),
    ("driving", r"自動車(?:学校|教習所)|ドライビングスクール|モータースクール"),
    ("school", r"(?:小学校|中学校|高等学校|高校|義務教育学校|支援学校|養護学校)$"),
    ("university", r"(?:大学|短期大学|大学院)$"),
    ("library", r"図書館$"),
    ("townhall", r"(?:市役所|区役所|町役場|村役場|県庁|都庁|府庁|道庁|税務署|法務局|裁判所|ハローワーク|公共職業安定所|免許センター|運転免許試験場)$"),
    ("hall", r"(?:公民館|市民センター|コミュニティセンター|コミュニティーセンター|自治会館|集会所|市民会館|文化会館|町民センター|区民センター)$"),
    ("funeral", r"葬祭|葬儀|斎場|セレモニー|メモリアルホール|家族葬"),
    ("laundry", r"コインランドリー|クリーニング"),
    ("karaoke", r"カラオケ"),
    ("camp", r"キャンプ場"),
    ("massage", r"整骨院|接骨院|整体|鍼灸|カイロプラ|マッサージ|ほぐし|もみほぐし|骨盤"),
    ("clinic", r"クリニック|医院|内科|外科|眼科|皮膚科|耳鼻咽喉科|小児科|整形外科|産婦人科|診療所"),
    ("beauty", r"美容室|美容院|理容|理髪|ヘアーサロン|ヘアサロン|ヘアメイク|床屋|hair salon|ネイルサロン|まつげ|まつ毛|脱毛"),
]
NAMES = [(kind, re.compile(pattern, re.I)) for kind, pattern in NAMES]
TRUST_KIND = {"convenience", "fuel", "hotel", "parking"}  # 名前より分類のほうが確かなもの

USELESS = re.compile(
    r"^(?:.*番線.*|.*(?:改札口?|改札内|改札外|出入口|待合室|切符売り?場|定期券う?り?場?|案内所|お忘れ物.*|みどりの窓口|ホーム|停留所|バス停)|[東西南北中]+口|駐車場|駐輪場|事務所|本社|倉庫|自宅|会社|仕事場|職場|寮|家|我が家|トイレ|喫煙所|フードコート|受付|feed|home|office|japan|日本|test|unknown|なし|不明|道の駅|サービスエリア|パーキングエリア|[\d\s\-.]+|.{2,18}[市区町村郡].{0,14}(?:\d|[\d一二三四五六七八九十]+(?:丁目|番地?|号|条)))$",
    re.I,
)
CLOSED = re.compile(r"^(?:サークルK|サークルケイ|circle ?k|ココストア|セーブオン|am/?pm|昭和シェル|シェル石油|エッソ|esso|モービル|mobil|ゼネラル石油)", re.I)
FOREIGN = re.compile(r"[\uac00-\ud7af\u0400-\u04ff\u0e00-\u0e7f\u0600-\u06ff]")


GROCER = re.compile(r"商店$|米店|酒店|精肉|青果|鮮魚|豆腐|八百屋|茶舗|製茶|菓子")
SUPERMARKET = re.compile(r"スーパー|マート|ストア|フーズ|フード|マーケット|ショッピング|食品館|生鮮|市場|マルシェ|センター|バリュー?|店$|super|mart|store|market|foods?", re.I)
ROAD = re.compile(r"(?:高速|道路|道|線|バイパス|有料|IC|JCT)$")


def kind_of(name: str, path: str) -> str | None:
    parts = path.split("/")
    leaf, top = parts[-1], parts[0]
    if leaf in SKIP:
        return None
    kind = KINDS.get(leaf) or next((KINDS[p] for p in reversed(parts) if p in KINDS), None)
    if kind is None:
        kind = "office" if top == "services_and_business" else "other"
    if kind in TRUST_KIND and not re.search(r"^道の駅|(?:サービスエリア|パーキングエリア)$", name):
        return kind
    if kind in ("beauty", "hotel") and re.search(r"SPA$", name):
        return kind
    for named, pattern in NAMES:
        if pattern.search(name):
            if named == "clinic" and re.search(r"病院|医療センター", name):
                return "hospital"
            if named == "sapa" and (kind in ("beauty", "gym", "onsen", "hotel", "massage", "izakaya", "clothes") or " " in name.split("(")[0].strip() and not ROAD.search(name.split(" ")[0])):
                continue
            if named in ("massage", "beauty", "clinic") and GROUP.get(kind) in ("food", "stay"):
                continue
            return named
    if kind == "hospital":
        return "hospital" if re.search(r"病院|医療センター|療養所|メディカルセンター|hospital", name, re.I) else "clinic"
    if GROUP.get(kind) == "food" and kind not in ("fastfood",):
        for named, pattern in FOOD_NAMES:
            if pattern.search(name) and not (named == "cafe" and kind in ("bakery", "sweets")):
                return named
        return kind
    if kind in ("beauty", "onsen", "hotel") and leaf in ("spa", "onsen", "public_bath_house", "hot_springs", "lodging", "hotel", "inn"):
        if leaf in ("spa", "public_bath_house", "onsen", "hot_springs"):
            return "onsen" if re.search(r"温泉|の湯|湯$|湯 |浴場|銭湯|サウナ|健康ランド|スーパー銭湯|onsen", name, re.I) or leaf != "spa" else "beauty"
        return kind
    if kind in ("church", "sight", "temple", "shrine", "nature", "hall", "travel", "park"):
        if re.search(r"神社|大社|天満宮|八幡宮|神宮$|稲荷$|権現$", name):
            return "shrine"
        if re.search(r"[^\s]寺$|[^\s]院$|不動尊$|大師$|観音$", name) and kind in ("church", "temple", "sight"):
            return "temple"
        if re.search(r"公園$|緑地$|庭園$", name):
            return "park"
        if re.search(r"城$|城跡$|城址$", name):
            return "sight"
        if re.search(r"温泉$", name):
            return "onsen"
    if kind == "game" and leaf == "betting_center":
        return "game" if re.search(r"競馬|競輪|競艇|ボート|オートレース|ウインズ|WINS|雀荘|麻雀", name, re.I) else "pachinko"
    if kind == "airport" and not re.search(r"(?:空港|飛行場|エアポート|ヘリポート|airport)(?:ターミナル|旅客ターミナル(?:ビル)?)?$", name, re.I):
        return "travel"
    if kind == "homecenter" and not re.search(r"ホームセンター|ホームプラザ", name):
        return "office" if re.search(r"工務店|建設|工業|技建|建具|製材|リフォーム|塗装|工房|設備|住建|建築|ハウス|産業|畳|サッシ|硝子|ガラス", name) else "shop"
    if kind == "supermarket" and (GROCER.search(name) or not SUPERMARKET.search(name)):
        return "shop"
    return kind


# ---------------------------------------------------------------- チェーン店


class Chain:
    def __init__(self, line: str):
        name, kind, level, written, called = (part.strip() for part in line.split("|"))
        self.name, self.kind, self.level = name, kind, int(level)
        self.written = [(fold(w), w.strip().startswith("!")) for w in written.split(",") if w.strip()]
        self.written = [(w.lstrip("!"), careful) for w, careful in self.written]
        words = [w.strip().lstrip("!") for w in f"{called},{written}".split(",")]
        self.called = [w for w in dict.fromkeys(words) if w and compare_key(w) != compare_key(name)]


CHAINS = [Chain(line) for line in (HERE / "chains.txt").read_text("utf-8").splitlines() if line and not line.startswith("#")]
STARTS: dict[str, list[tuple[str, bool, int]]] = defaultdict(list)
for number, one in enumerate(CHAINS):
    for text, careful in one.written:
        STARTS[text[:2]].append((text, careful, number))
NOT_STORE = re.compile(r"本社|事務所|物流|配送|駐車場|駐輪場|ATM|跡地|予定地|倉庫|研修|開発|ジャパン\s|銀行|生命保険|保険代理|不動産|リフォーム|支社|営業部|組合|労組|工場|製造|センター$")


def same_script(a: str, b: str) -> bool:
    """2つの文字が、どちらもカタカナか、どちらも英数字か"""
    kata = lambda c: "ァ" <= c <= "ヺ" or c == "ー"  # noqa: E731
    return (kata(a) and kata(b)) or (a.isascii() and b.isascii() and a.isalnum() and b.isalnum()) or (a.isdigit() and b.isdigit())


def fits(chain: Chain, kind: str) -> bool:
    """ありふれた名前の店は、種類が近いときだけ同じ店とみなす。"""
    if chain.kind in ("supermarket", "mall"):
        return kind in ("supermarket", "mall", "discount", "convenience", "shop")
    if chain.kind in ("clothes", "electronics", "homecenter", "sportshop", "used", "furniture"):
        return kind in (chain.kind, "shop", "homecenter", "discount")
    if chain.kind in ("drugstore",):
        return kind in ("drugstore", "pharmacy", "supermarket", "shop", "discount")
    if chain.kind in ("fuel", "convenience", "parking"):
        return kind == chain.kind
    return GROUP.get(kind) == GROUP.get(chain.kind)


def chain_of(name: str, brand: str, kind: str) -> tuple[int, str]:
    """[チェーンの番号, 店舗名]。チェーン店でなければ [-1, 名前]。"""
    if kind == "parking" and not brand and not re.match(r"三井の|リパーク|ナビパーク|Navi|NTT|タイムズ|Times", name):
        return -1, name
    if atm := re.match(r"(?:セブン銀行|ローソン銀行)\s*ATM\s+(\S+ \S+店)", name):
        name = atm[1]  # 「セブン銀行ATM セブン-イレブン 〇〇店 共同出張所」
    folded = fold(name)
    for text, careful, number in STARTS.get(folded[:2], ()):
        if not folded.startswith(text):
            continue
        end = next(i for i in range(1, len(name) + 1) if fold(name[:i]) == text)
        if len(text) < 6 and len(folded) > len(text) and fold(name[end]) and same_script(text[-1], folded[len(text)]):
            continue  # 「ガスト」と「ガストロパブ」のように、別の言葉が続いている
        chain = CHAINS[number]
        if careful and not fits(chain, kind) or NOT_STORE.search(name):
            continue
        return number, branch_of(name[end:])
    if brand:
        folded = fold(brand)
        for text, careful, number in STARTS.get(folded[:2], ()):
            if folded == text and (not careful or fits(CHAINS[number], kind)):
                return number, branch_of(name)
    return -1, name


def branch_of(rest: str) -> str:
    rest = re.sub(r"^[\s・･\-‐–—()|/]+|[\s・･\-‐–—(|/]+$", "", rest)
    rest = re.sub(r"\(.*$", "", rest).strip()
    if not JA.search(rest) or len(rest) > 16:
        return ""
    return rest if rest.endswith(("店", "SS", "給油所", "前", "口", "館", "モール", "内")) else ""


# ---------------------------------------------------------------- 確かさ


def trust(source: str, confidence: float, updated: str) -> int:
    """5 = 各社の店舗一覧 … 0 = 使わない。

    同じ店が OpenStreetMap にもある割合を4地域で比べて決めた線（店舗一覧の店が 57% のとき、3 は 50〜75%、
    2 は 30〜45%、1 は 10〜20%、それより下はほぼ 0% だった。つまり、下へ行くほど閉店した店が多い）。
    """
    if "AllThePlaces" in source:
        return 5
    if "Foursquare" in source:
        return next((3 - i for i, since in enumerate(FRESH) if updated >= since), 0)
    if source == "meta":
        return 3 if confidence >= 0.965 else 2 if confidence >= 0.9 else 1 if confidence >= 0.75 else 0
    return 4


FRESH = ["", "", ""]
"""Foursquare の書き込みが、データの日付の3か月・12か月・18か月前より新しければ、3・2・1"""
BEST_PLACE = {"AllThePlaces": 0, "Microsoft": 1, "Uberall": 1, "PinMeTo": 1, "Foursquare": 2, "meta": 3}  # 位置が正確な順

GONE = {None, "station", "bus", "apartment"}
"""使わない種類。駅は、OpenStreetMap のほうが正確なので lights.py で作る。"""

DURABLE = set(
    "school university nursery library townhall police fire post hospital hall park sight museum zoo amusement mall onsen shrine temple church cemetery "
    "airport port roadstop sapa nature golf sports camp driving".split()
)
"""めったに入れ替わらないので、古い書き込みも検索に使う種類"""
FADING = set("office other realestate factory beauty massage cram travel".split())
"""数が多く、入れ替わりも多いので、確かなものだけを使う種類"""

OSM_KINDS = set("park shrine temple school university police fire hospital library townhall post museum sight zoo amusement parking sapa port airport nature".split())
"""地図のタイル（OpenStreetMap）にも載っていて、そちらのほうが位置の正しい種類。地図には出さず、検索だけに使う。"""

RANK = {
    1: "convenience fuel mall roadstop pachinko cinema",
    2: "supermarket homecenter drugstore electronics discount familyres sportshop karaoke netcafe game onsen bank funeral driving sushi",
    3: "furniture hundred used books car carshop rentacar ev fastfood ramen yakiniku soba washoku chinese hotel nursery hall golf farm liquor restaurant sports camp",
    4: "clothes italian curry cafe bakery sweets deli clinic dentist vet pharmacy gym laundry pet shop bicycle florist mobile glasses delivery church",
    5: "izakaya beauty cram care factory",
    6: "massage realestate travel cemetery",
    7: "office apartment other bus",
}
RANK = {kind: rank for rank, kinds in RANK.items() for kind in kinds.split()}


HIGHWAY = re.compile(
    r"[^\s・]*?(?:自動車道|高速道路|高速道|高速|有料道路|バイパス)[\s・]*"
    r"|^(?:新?東名阪?|新?名神|西名阪|(?:北陸|東北|常磐|関越|上信越|中央|山陽|中国|九州|長野|磐越|東関|圏央|道央|道東|秋田|山形|高知|松山|徳島|高松|伊勢湾岸|東海北陸|大分|長崎|宮崎|沖縄)道)[\s・]*(?=[^\sSPsp]{2})"
)
SIDE = re.compile(r"\s*\(?(上り|下り|内回り|外回り|集約)[線側]?\)?\s*")
ANNEX = re.compile(
    r"[\s・「」(（-]*(?:レストラン|売店|トイレ|駐車場|駐輪場|喫煙所|物産|特産|農産|農家の店|土産|直売|産直|コーナー|カウンター|フードコート|ドッグラン|バイク|自動二輪|"
    r"インフォメーション|情報館|案内|観光協会|歩道橋|食堂|ケータリング|足湯|展望塔|臨時|出張所|加工).*$"
)


def service_area(name: str) -> str | None:
    """「東名高速道路 海老名サービスエリア上り線」→「海老名SA (上り)」"""
    side = SIDE.search(name)
    match = re.match(r"(.*?)(サービスエリア|パーキングエリア|SA|PA)$", SIDE.sub(" ", name).strip(), re.I)
    base = re.sub(r"^\S*[|/]", "", HIGHWAY.sub("", match[1]).strip(" ・")) if match else ""
    if not 1 <= len(base) <= 9 or " " in base or not JA.search(base):
        return None
    return base + ("SA" if match[2].upper() in ("SA", "サービスエリア") else "PA") + (f" ({side[1]})" if side else "")


def road_station(name: str) -> str | None:
    """「道の駅「〇〇」レストラン」→「道の駅 〇〇」"""
    base = re.sub(r"[「」『』“”\"]+", " ", re.sub(r"^道の駅[\s・]*", "", name)).strip()
    base = re.sub(r"\s+", " ", ANNEX.sub("", base)).strip(" -・")
    return f"道の駅 {base}" if base else None


def prepare(job: tuple[list, list, list, list, list, list]) -> list[tuple[str, tuple | None]]:
    """1行ずつの下ごしらえ。[比べるための名前, 使うなら (名前, 種類, チェーン, 店舗名, 確かさ)]"""
    found = []
    for raw, path, brand, source, confidence, updated in zip(*job):
        name = tidy(raw)
        key = compare_key(name)
        sure = trust(source, confidence, updated)
        if sure == 0 or len(name) < 2 or USELESS.match(name) or CLOSED.match(name) or FOREIGN.search(name) or name.startswith("特P"):
            found.append((key, None))
            continue
        kind = kind_of(name, path)
        if kind in GONE or (kind == "convenience" and re.match(r"サンクス", name)):
            found.append((key, None))
            continue
        number, branch = chain_of(name, tidy(brand) if brand else "", kind)
        if number >= 0:
            kind = CHAINS[number].kind
        elif kind == "school":
            name = re.sub(r"^\S*?[都道府県市区町村]立\s*(?=\S{4})", "", name)
        elif kind in ("roadstop", "sapa"):
            name = (road_station if kind == "roadstop" else service_area)(name)
            if not name:
                found.append((key, None))
                continue
            key = compare_key(name)
        found.append((key, (name, kind, number, branch, sure)))
    return found


# ---------------------------------------------------------------- 重なりを除く


def unit(lat: np.ndarray, lng: np.ndarray) -> np.ndarray:
    """球の上の点（m）。どの緯度でも、近くの点どうしの距離がそのまま出る。"""
    a, b = np.radians(lat), np.radians(lng)
    return np.column_stack([np.cos(a) * np.cos(b), np.cos(a) * np.sin(b), np.sin(a)]) * 6_371_000


def main() -> None:
    begun = time.time()
    step = lambda text: print(f"{time.time() - begun:5.0f}秒 {text}", flush=True)  # noqa: E731
    WORK.mkdir(exist_ok=True)
    table, release = collect()
    year, month = int(release[:4]), int(release[5:7])
    for i, back in enumerate((3, 12, 18)):
        total = year * 12 + month - 1 - back
        FRESH[i] = f"{total // 12}-{total % 12 + 1:02d}"
    count = len(table["name"])
    step(f"{release}: {count:,} 件")

    # 1. 名前・種類・チェーン・確かさ
    keys = ["name", "path", "brand", "source", "confidence", "updated"]
    size = 60_000
    jobs = [[table[k][i : i + size] for k in keys] for i in range(0, count, size)]
    with ProcessPoolExecutor(mp_context=get_context("fork")) as pool:
        everything = [row for part in pool.map(prepare, jobs) for row in part]
    keep = [i for i, (_, row) in enumerate(everything) if row]
    GAZETTEER.append(Gazetteer())
    where = unit(np.array([table["lat"][i] for i in keep]), np.array([table["lng"][i] for i in keep]))
    said = [table["address"][i] for i in keep]
    jobs = [(said[i : i + size], where[i : i + size]) for i in range(0, len(keep), size)]
    with ProcessPoolExecutor(mp_context=get_context("fork")) as pool:
        wrong = {keep[n] for n, bad in enumerate(bad for part in pool.map(misplaced, jobs) for bad in part) if bad}
    keep = [i for i in keep if i not in wrong]
    step(f"住所と位置が食い違うもの {len(wrong):,} 件")
    ready = [everything[i][1] for i in keep]
    everyone = [key for key, _ in everything]
    lat = np.array([table["lat"][i] for i in keep])
    lng = np.array([table["lng"][i] for i in keep])
    spot = np.array([min(BEST_PLACE.get(s, 3) for s in table["source"][i].split("|")) for i in keep])
    address = [unicodedata.normalize("NFKC", table["address"][i]) for i in keep]
    source = [table["source"][i] for i in keep]
    raw_keys = [everyone[i] for i in keep]
    points = unit(lat, lng)
    step(f"使えるもの {len(ready):,} 件")

    # 2. 有名さ: 近くの別の書き込みに、その名前が何度も出てくるか
    places = unit(np.array(table["lat"]), np.array(table["lng"]))
    by_name = defaultdict(list)
    for i, key in enumerate(raw_keys):
        by_name[key].append(i)
    eatery = bytes(bool(row and (row[2] >= 0 or GROUP.get(row[1]) == "food")) for _, row in everything)
    fame, mentions = famous(ready, raw_keys, points, keep, everyone, eatery, places)
    step("有名さ")
    town_at = defaultdict(list)
    for *_, town, y, x in towns():
        town_at[compare_key(town)].append((y, x))
    astray = set()  # 位置を間違えている書き込み
    named = set()  # 地名そのものの書き込み。そばの店とはまとめない
    for key, middle, votes in homes(mentions, places):
        name, kind = mentions[key][0]
        if kind in ("sight", "nature"):
            if not SCENIC.search(name):
                continue
            if key in town_at and not NATURAL.search(name) and np.linalg.norm(unit(*np.array(town_at[key]).T) - places[middle], axis=1).min() < 5_000:
                continue  # 「白山浦」のような、ただの町名
        same = [i for i in by_name.get(key, ()) if ready[i][1] in PLACE]
        here = [i for i in same if np.linalg.norm(points[i] - places[middle]) < 5_000]
        if kind not in COMMON:
            astray.update(i for i in same if i not in here and ready[i][4] <= 2 and np.linalg.norm(points[i] - places[middle]) > 8_000)
        if not here:  # 名前そのものの書き込みが別の所にしかなければ、真ん中に足す
            here = [len(ready)]
            ready.append((name, kind, -1, "", 3))
            raw_keys.append(key)
            source.append("")
            address.append(unicodedata.normalize("NFKC", table["address"][middle]))
            points, spot, fame = np.vstack([points, places[middle]]), np.append(spot, 3), np.append(fame, 0)
            lat, lng = np.append(lat, table["lat"][middle]), np.append(lng, table["lng"][middle])
        best = min(here, key=lambda i: np.linalg.norm(points[i] - places[middle]))
        named.add(best)
        ready[best] = (*ready[best][:4], max(3, ready[best][4]))
        fame[best] = max(fame[best], np.digitize(votes, FAME))
    step(f"名前の集まる所に合わせて、足したもの {len(ready) - len(keep)} 件、外したもの {len(astray)} 件")

    # 3. 重なりを1つにする。確かなものを残し、位置は正確な方を使う
    alive = np.ones(len(ready), bool)
    alive[list(astray)] = False
    order = sorted(np.flatnonzero(alive).tolist(), key=lambda i: (-ready[i][4], spot[i], -len(ready[i][3])))
    branch = [row[3] if row[2] >= 0 else "" for row in ready]
    merged = Counter()
    seconded = set()  # 別の会社のデータにも同じ店があったもの

    def absorb(i: int, j: int) -> None:
        """j を i にまとめる。"""
        alive[j] = False
        merged[i] += 1 + merged[j]
        if source[i] != source[j] or j in seconded:
            seconded.add(i)
        if raw_keys[i] == raw_keys[j]:
            fame[i] = max(fame[i], fame[j])
        if not branch[i] and branch[j]:
            branch[i] = branch[j]
        if spot[j] < spot[i]:
            points[i], lat[i], lng[i], spot[i] = points[j], lat[j], lng[j], spot[j]

    groups: dict = defaultdict(list)
    for i in order:
        name, kind, chain, _, sure = ready[i]
        groups[("chain", chain) if chain >= 0 else ("name", raw_keys[i])].append(i)
    for (what, chain), members in groups.items():
        if len(members) < 2:
            continue
        reach = 110 if what == "chain" else 1_200 if ready[members[0]][1] == "station" else 700 if ready[members[0]][1] in ("roadstop", "sapa", "park", "sight", "nature", "airport", "university", "mall") else 220
        tree = cKDTree(points[members])
        near = tree.query_ball_point(points[members], reach)
        for a, others in enumerate(near):
            i = members[a]
            if not alive[i]:
                continue
            for b in sorted(others):
                j = members[b]
                if b <= a or not alive[j]:
                    continue
                if what == "chain" and ready[i][4] == ready[j][4] == 5 and np.linalg.norm(points[i] - points[j]) > 30:
                    continue  # 店舗一覧に別々に載っているなら、近くても別の店
                absorb(i, j)

    # 「金沢シーサイド店」のような店舗名は、同じチェーンの近くの店には付かない。確かな方だけにする
    groups = defaultdict(list)
    for i in order:
        if alive[i] and ready[i][2] >= 0 and len(compare_key(branch[i])) >= 5:
            groups[ready[i][2], compare_key(branch[i])].append(i)
    for members in groups.values():
        for a, b in sorted(cKDTree(points[members]).query_pairs(15_000)):
            i, j = members[a], members[b]
            if alive[i] and alive[j] and ready[j][4] < 5:
                absorb(i, j)

    step(f"同じ名前をまとめて {alive.sum():,} 件")

    # 4. 同じ場所の、書き方が少し違う名前
    similar(raw_keys, ready, points, alive, named, absorb)

    step(f"似た名前をまとめて {alive.sum():,} 件")

    # 5. 1つの建物にいくつも店があるか
    left = np.flatnonzero(alive)
    tree = cKDTree(points[left])
    crowd = np.zeros(len(ready), int)
    crowd[left] = tree.query_ball_point(points[left], 14, return_length=True)

    # 6. 看板の変わった店: コンビニやスタンドが同じ場所に2つあれば、確かな方だけにする
    for kind in ("convenience", "fuel"):
        members = [i for i in left if ready[i][1] == kind]
        pairs = cKDTree(points[members]).query_pairs(22)
        for a, b in pairs:
            i, j = members[a], members[b]
            if alive[i] and alive[j] and ready[i][2] != ready[j][2]:
                loser = min((i, j), key=lambda n: (ready[n][2] >= 0, ready[n][4], merged[n]))
                alive[loser] = False

    step("混み具合と、看板の変わった店")

    # 7. 住所
    place_towns, cities = addresses(points, address, alive)

    step("住所")

    # 8. 書き出す
    machines = near_machine(table, points)
    several = branches(ready, raw_keys, np.flatnonzero(alive))
    lines = []
    tally = Counter()
    for i in np.flatnonzero(alive):
        name, kind, chain, _, sure = ready[i]
        sure = min(5, sure + (i in seconded))
        if chain >= 0:
            if sure < 4 and CHAINS[chain].name in machines:  # この2社は、本物の店ならたいてい自社の ATM がある
                sure = 4 if i in machines[CHAINS[chain].name] else min(2, sure)
            elif sure == 3 and kind == "convenience" and "Foursquare" in source[i]:
                sure = 2
            if sure < 2:
                continue
            rank = CHAINS[chain].level + (1 if CHAINS[chain].level > 1 and crowd[i] > 8 else 0)
            name = branch[i]
        else:
            town, city = place_towns[i]
            areas = area_keys(cities[city], town)
            if raw_keys[i] in areas[0] or (raw_keys[i] in areas[1] and fame[i] < (1 if NATURAL.search(name) else 2)):
                continue  # 地名だけの書き込み
            if (sure == 1 and kind not in DURABLE) or (sure == 2 and kind in FADING):
                continue
            rank = RANK.get(kind, 4) + (2 if crowd[i] > 6 else 1 if crowd[i] > 3 else 0) - (1 if i in several else 0)
            rank += (1 if LATIN_ONLY.match(name) else 0) + (3 if kind == "convenience" else 0)
            rank -= 1 if fame[i] >= 2 and rank < 6 else 0
            rank = max(1, min(6, rank))
        shown = sure >= 3 and RANK.get(kind) != 7 and kind not in OSM_KINDS
        tally[kind, shown] += 1
        town, city = place_towns[i]
        lines.append(f"{lat[i]:.6f}\t{lng[i]:.6f}\t{kind}\t{chain}\t{rank if shown else 7}\t{fame[i]}\t{max(0, 3 - sure)}\t{city}\t{town}\t{name}")
    (WORK / "places.tsv").write_text("\n".join(lines), "utf-8")
    chains = [{"name": c.name, "kind": c.kind, "called": c.called} for c in CHAINS]
    meta = {"release": release, "chains": chains, "cities": cities}
    (WORK / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), "utf-8")
    kinds = Counter()
    for (kind, shown), n in tally.items():
        kinds[kind] += n
    print(f"書き出し {len(lines):,} 件（地図に出すもの {sum(n for (_, s), n in tally.items() if s):,} 件）")
    print(", ".join(f"{k} {n:,}" for k, n in kinds.most_common()))


def near_machine(table: dict, points: np.ndarray) -> dict[str, set[int]]:
    """自社の ATM（銀行の一覧に載っている位置）が 60m 以内にある店の番号"""
    found = {}
    for bank, store in (("セブン銀行", "セブン-イレブン"), ("ローソン銀行", "ローソン")):
        spots = [i for i, name in enumerate(table["name"]) if name.startswith(bank) and "AllThePlaces" in table["source"][i]]
        tree = cKDTree(unit(np.array([table["lat"][i] for i in spots]), np.array([table["lng"][i] for i in spots])))
        away, _ = tree.query(points, distance_upper_bound=60)
        found[store] = set(np.flatnonzero(np.isfinite(away)).tolist())
    return found


PLACE = set("onsen nature sight port camp zoo amusement museum shrine temple".split())
COMMON = set("shrine temple".split())
"""同じ名前のものが各地に本当にある種類"""
SPA = re.compile(r"(?:^|(?<=\s))[\u3041-\u3096\u30a1-\u30f6\u3400-\u9fff々ヶ]{1,6}(?:温泉|(?<!空)港)(?=\s|$)")
SCENIC = re.compile(r"(?:[山岳峰嶺岡丘峠坂湖沼池海浜岸灘湾港岬崎鼻島滝沢谷峡川原森林園城址跡塔門橋寺社宮堂館郷郭街坊宿洞窟岩瀬浦]|高地|合目|運河|棚田|渓流|流れ|広場|ビーチ|タワー|ダム|大仏|市場)$")
NATURAL = re.compile(r"(?:岳|湖|岬|滝|渓谷|高原|海岸|海水浴場|城跡|砂丘|ダム)$")  # 町の名前にもなっているが、まずは景色のほう
FAMED = set("sight shrine temple park museum zoo amusement mall onsen airport port nature roadstop sapa hall university sports golf camp cinema hospital".split())
SHARED: dict = {}


def famous(ready: list, keys: list[str], points: np.ndarray, rows: list[int], everyone: list[str], eatery: bytes, places: np.ndarray) -> tuple[np.ndarray, dict[str, list]]:
    """
    [有名さ 0〜3, 地名ごとの、(名前, 種類) とその名前の出てくる行]。料理店は地名を店の名前に使うので、行には入れない。
    「清水寺 本堂」「京都 清水寺前」のように、1km 以内に名前を含む書き込みが多いほど有名とみなす。
    """
    wanted: dict[str, tuple[str, str]] = {}
    for (name, kind, *_), key in zip(ready, keys):
        if kind in PLACE and 3 <= len(key) <= 12:
            wanted[key] = name, kind
        for word in SPA.findall(name) if "温泉" in name or "港" in name else ():
            wanted.setdefault(compare_key(word), (word, "onsen" if word.endswith("温泉") else "port"))
    by_key: dict[str, list[int]] = defaultdict(list)
    for i, key in enumerate(keys):
        if ready[i][1] in FAMED and len(key) >= 3:
            by_key[key].append(i)
    SHARED.update(
        by_key={key: members for key, members in by_key.items() if len(members) <= 60},  # 「八幡神社」のような名前では決められない
        points=points.tolist(), rows=rows, everyone=everyone, eatery=eatery, places=places.tolist(), wanted=wanted,
    )
    size = 100_000
    votes = np.zeros(len(keys), int)
    mentions = {key: [named] for key, named in wanted.items() if len(key) >= 3}
    with ProcessPoolExecutor(mp_context=get_context("fork")) as pool:
        for counted, seen in pool.map(votes_of, range(0, len(everyone), size), [size] * (len(everyone) // size + 1)):
            for i, n in counted.items():
                votes[i] += n
            for key, found in seen.items():
                mentions[key] += found
    SHARED.clear()
    return np.digitize(votes, FAME), mentions


def homes(mentions: dict[str, list], places: np.ndarray):
    """名前の出てくる所が、ほとんど1か所に集まっている地名の (名前, 真ん中の行, 集まっている数)。「中央公園」のように各地にあるものは除く。"""
    for key, ((_, kind), *found) in mentions.items():
        if len(found) < 6:
            continue
        here = places[found]
        around = cKDTree(here).query_ball_point(here, 3_000)
        most = max(around, key=len)
        middle = here[most].mean(axis=0)
        away = np.linalg.norm(here - middle, axis=1)
        second = max((len(a) for a, far in zip(around, away) if far > 10_000), default=0)
        if len(most) >= max(6, 3 * second, 0 if kind in COMMON else 0.3 * len(found)):
            yield key, found[min(most, key=lambda i: away[i])], len(most)


FAME = [6, 18, 50]


def votes_of(start: int, size: int) -> tuple[Counter, dict[str, list[int]]]:
    by_key, points, rows, everyone, eatery, places, wanted = (SHARED[k] for k in ("by_key", "points", "rows", "everyone", "eatery", "places", "wanted"))
    votes: Counter = Counter()
    mentions = defaultdict(list)
    for j in range(start, min(len(everyone), start + size)):
        key = everyone[j][:30]
        seen = set()
        for a in range(len(key) - 2):
            for b in range(a + 3, min(len(key), a + 12) + 1):
                part = key[a:b]
                if part in seen:
                    continue
                if part in wanted:
                    if not eatery[j]:
                        mentions[part].append(j)
                    seen.add(part)
                if part in by_key:
                    seen.add(part)
                    x, y, z = places[j]
                    for i in by_key[part]:
                        u, v, w = points[i]
                        if abs(x - u) + abs(y - v) + abs(z - w) < 1_300 and rows[i] != j:
                            votes[i] += 1
    return votes, mentions


def branches(ready: list, keys: list[str], left: np.ndarray) -> set[int]:
    """「ヤマナカ 滝ノ水店」のように、表にはないが何店もある店の番号"""
    count: Counter = Counter()
    stores = [i for i in left if ready[i][2] < 0 and re.search(r"(?:店|SS|給油所|支店|営業所)$", ready[i][0])]
    for i in stores:
        for end in range(2, min(len(keys[i]), 12)):
            count[ready[i][1], keys[i][:end]] += 1
    found = set()
    for i in stores:
        if any(count[ready[i][1], keys[i][:end]] >= 8 for end in range(3 if keys[i][0] <= "ゖ" else 2, min(len(keys[i]), 12))):
            found.add(i)
    return found


def similar(keys: list[str], ready: list, points: np.ndarray, alive: np.ndarray, named: set[int], absorb) -> None:
    """45m 以内で、一方の名前がもう一方に含まれるもの（「牛繁」と「牛繁 鎌倉店」）をまとめる。"""
    parts: dict[str, list[int]] = defaultdict(list)
    for i in np.flatnonzero(alive).tolist():
        if ready[i][2] < 0 and len(keys[i]) >= 2 and i not in named:
            for part in {keys[i][:2], keys[i][-3:-1]}:
                parts[part].append(i)
    for members in parts.values():
        if len(members) < 2:
            continue
        for a, b in sorted(cKDTree(points[members]).query_pairs(45)):
            i, j = members[a], members[b]
            if not alive[i] or not alive[j]:
                continue
            short, long = sorted((keys[i], keys[j]), key=len)
            if len(short) >= 3 and short in long or grams(short, long) >= 0.75:
                absorb(*sorted((i, j), key=lambda n: (-ready[n][4], -len(keys[n]))))


def area_keys(city: list, town: str) -> tuple[set[str], set[str]]:
    """[市区町村の書き方, 町の書き方]"""
    pref, name = city[0], city[1]
    last = re.split(r"(?<=[市郡])", name)[-1] or name
    ways = [name, last, last[:-1], pref + name, name.split("市")[0]]
    return {compare_key(w) for w in ways if len(w) > 1}, {compare_key(w) for w in (town, name + town, pref + name + town, last + town) if town}


def grams(a: str, b: str) -> float:
    x, y = {a[i : i + 2] for i in range(len(a) - 1)}, {b[i : i + 2] for i in range(len(b) - 1)}
    return 2 * len(x & y) / (len(x) + len(y)) if x and y else 0


def addresses(points: np.ndarray, address: list[str], alive: np.ndarray) -> tuple[dict, list]:
    """いちばん近い町名を付ける。元の住所に近くの町名が書かれていれば、そちらを使う。"""
    table = towns()
    tree = cKDTree(unit(np.array([t[4] for t in table]), np.array([t[5] for t in table])))
    cities: dict[tuple[str, str], int] = {}
    spots: dict[int, list] = defaultdict(list)
    names = []
    for pref, city, kana, town, y, x in table:
        number = cities.setdefault((pref, city), len(cities))
        names.append((number, town, city))
    kana_of = {(t[0], t[1]): t[2] for t in table}
    left = np.flatnonzero(alive)
    _, near = tree.query(points[left], k=12, workers=-1)
    found = {}
    for i, candidates in zip(left, near):
        text = address[i]
        best = candidates[0]
        written = [c for c in candidates if names[c][2] in text or names[c][2].split("市")[-1] in text] if len(text) > 3 else []
        exact = [c for c in written if len(names[c][1]) > 1 and names[c][1] in text]
        best = exact[0] if exact else written[0] if written else best
        city, town, _ = names[best]
        found[i] = (town, city)
        spots[city].append(points[i])
    rows = []
    for (pref, city), number in cities.items():
        here = np.median(np.array(spots[number]), axis=0) if spots[number] else None
        if here is None:
            rows.append([pref, city, kana_of[pref, city], 0, 0])
        else:
            here = here / np.linalg.norm(here)
            rows.append([pref, city, kana_of[pref, city], round(math.degrees(math.asin(here[2])), 4), round(math.degrees(math.atan2(here[1], here[0])), 4)])
    return found, rows


if __name__ == "__main__":
    main()
