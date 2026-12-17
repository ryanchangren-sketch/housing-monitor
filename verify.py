"""Offline validation for the public housing dashboard, with optional raw-data checks."""
import argparse
from collections import Counter, defaultdict, deque
from datetime import date, datetime, timedelta
import json
import math
from pathlib import Path
import re
import sqlite3
from statistics import median

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "public" / "data"
DATABASE = ROOT / "housing.sqlite"
ALL = "全部住宅"
MARKETS = ("預售屋", "新成屋", "中古／其他成屋")
TYPES = ("住宅大樓", "華廈", "公寓", "透天厝", "套房")
CATEGORIES = (ALL, "成屋合計", *MARKETS, *TYPES)
MOI = "https://plvr.land.moi.gov.tw/"


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def unique_keys(pairs):
    result = dict(pairs)
    check(len(result) == len(pairs), "JSON 出現重複欄名")
    return result


def read(path):
    with path.open(encoding="utf-8") as stream:
        return json.load(stream, object_pairs_hook=unique_keys)


def month_number(value):
    year, month = divmod(value, 12)
    return f"{year:04d}-{month + 1:02d}"


def validate_meta(meta):
    districts = read(ROOT / "districts.json")
    check(districts == meta["districts"], "行政區選單與官方字典不一致")
    check(len(districts) == 22 and sum(map(len, districts.values())) == 368, "縣市或行政區缺漏")
    for city, names in districts.items():
        check(len(set(names)) == len(names) and "全區" not in names, f"{city} 行政區重複")
    files = {p.stem for p in DATA.glob("*.json")}
    check(files == {"meta", "全台灣", *districts}, "資料檔案與縣市清單不符")

    updated = datetime.fromisoformat(meta["updated"])
    release = date.fromisoformat(meta["release"])
    check(updated.utcoffset() == timedelta(hours=8) and release <= updated.date(), "更新時間或發布日錯誤")
    first = date.fromisoformat(meta["start"] + "-01")
    start = first.year * 12 + first.month - 1
    months = [month_number(i) for i in range(start - 46, start + 120)]
    check(meta["months"] == months[46:], "可選月份須連續 120 個月")
    check(months[-1] == meta["end"] == meta["latest"] <= meta["release"][:7], "最新交易月異常")
    check(meta["recommendedMonth"] == months[-3] and meta["partialFrom"] == months[-2],
          "建議月份或補登區間超出範圍")

    sources = meta["sources"]
    check(meta["officialSeries"] is True and sources, "缺少完整官方來源")
    check(len(set(s["tag"] for s in sources)) == len(sources), "批次重複")
    next_dates = {}
    for source in sources:
        tag = source["tag"]
        if re.fullmatch(r"\d{3}S[1-4]", tag):
            url = MOI + f"DownloadSeason?fileName=lvr_landcsv.zip&season={tag}&type=zip"
        elif tag == release.strftime("%Y%m%d"):
            url = MOI + "Download?fileName=lvr_landcsv.zip&type=zip"
        else:
            datetime.strptime(tag, "%Y%m%d")
            url = MOI + f"DownloadHistory?type=history&fileName={tag}"
        check(url == source["source"] and re.fullmatch("[a-f0-9]{64}", source["sha256"]),
              f"{tag} 來源網址或摘要不符")
        check(0 < source["accepted"] <= source["rows_read"] - source["invalid_dates"], f"{tag} 筆數異常")
        for prefix in ("", "presale_"):
            begin = date.fromisoformat(source[prefix + "start"])
            end = date.fromisoformat(source[prefix + "end"])
            check(begin == next_dates.get(prefix, begin) and begin <= end <= release,
                  f"{tag} {prefix}發布區間不連續或超出發布日")
            next_dates[prefix] = end + timedelta(days=1)
    check(sources[-1]["tag"] == release.strftime("%Y%m%d"), "本期發布日期與批次不一致")
    check(sources[0]["start"][:7] <= months[0] and sources[-1]["end"][:7] >= months[-1],
          "發布期間未涵蓋交易與年增率基準月")
    return months


def load_city(city, districts, months):
    payload = read(DATA / f"{city}.json")
    groups = defaultdict(dict)
    valid_months = set(months)
    for key, rows in payload.items():
        district, category = key.split("|")
        label = f"{city} {key}"
        check(district in districts and category in CATEGORIES, f"{label} 類別或區名不符")
        check(isinstance(rows, list) and rows, f"{label} 序列為空")
        previous = ""
        counts = {}
        for month, count, unit, total, three, six in rows:
            check(month in valid_months and month > previous, f"{label} {month} 月份重複或順序錯誤")
            check(type(count) is int and count > 0, f"{label} {month} 件數須為正整數")
            check(all(type(n) in (int, float) and math.isfinite(n) and n > 0 for n in (unit, total)),
                  f"{label} {month} 單價或總價無效")
            counts[month] = count
            end = months.index(month) + 1
            for n, pooled in ((3, three), (6, six)):
                block = [counts.get(m) for m in months[max(0, end-n):end]]
                if len(block) == n and all(block) and sum(block) >= 30:
                    check(isinstance(pooled, (float, int)) and math.isfinite(pooled) and pooled > 0,
                          f"{label} {month} 期間單價缺漏")
                else:
                    check(pooled is None, f"{label} {month} 樣本不足不得顯示期間單價")
            groups[month, district][category] = (count, unit, total, three, six)
            previous = month
    check("全區|全部住宅" in payload, f"{city} 缺少整體住宅序列")
    for (month, district), series in groups.items():
        count = series[ALL][0]
        check(series.get("成屋合計", (0,))[0] + series.get("預售屋", (0,))[0] == count,
              f"{label} 成屋與預售屋件數不符")
        for categories in (MARKETS, TYPES):
            subtotal = sum(series[c][0] for c in categories if c in series)
            check(subtotal == count, f"{city} {district} {month} 分類件數 {subtotal} 與總數 {count} 不符")
    return groups


def validate_static(meta, months):
    by_month = defaultdict(dict)
    national = Counter()
    cities = Counter()
    unassigned = Counter()
    market_totals = Counter()
    for city in ("全台灣", *meta["districts"]):
        districts = {"全區", *meta["districts"].get(city, [])}
        groups = load_city(city, districts, months)
        remaining = Counter()
        for (month, district), series in groups.items():
            for category, values in series.items():
                by_month[month][city, district, category] = values
                count = values[0]
                if city == "全台灣":
                    national[month, category] = count
                    if month >= meta["start"] and category in MARKETS:
                        market_totals[category] += count
                elif district == "全區":
                    cities[month, category] += count
                    remaining[month, category] += count
                else:
                    remaining[month, category] -= count
        for (month, category), missing in remaining.items():
            check(missing >= 0, f"{city} {month} {category} 分區件數超過全市")
            if category == ALL and month >= meta["start"] and missing:
                unassigned[city] += missing
    check(all(national[m, ALL] > 0 for m in months), "全台交易月或年增率基準月缺漏")
    check(national == cities, "全台各月分類成交量與縣市加總不符")
    check(dict(unassigned) == meta["unassigned"], "未分區件數與分區加總差額不符")
    check(dict(market_totals) == meta["markets"], "市場別件數與總覽不符")
    check(sum(market_totals.values()) == meta["records"], "120 個月住宅筆數與總覽不符")
    return by_month


def validate_atlas(meta, months, by_month):
    areas = [(city, area) for city, names in meta["districts"].items() for area in ["全區", *names]]
    for kind in CATEGORIES:
        atlas = read(DATA / "atlas" / (kind + ".json"))
        check(atlas["updated"] == meta["updated"] and atlas["months"] == months
              and atlas["kind"] == kind, f"{kind} 地圖版本不符")
        check(len(atlas["groups"]) == 390, "地圖應涵蓋 22 縣市和 368 行政區")
        for city, area in areas:
            expected = []
            for m in months:
                v = by_month[m].get((city, area, kind))
                expected.append([v[0], v[3], v[4]] if v else None)
            check(atlas["groups"][city + "|" + area] == expected, f"{city}{area} {kind} 地圖資料不符")


def validate_database(meta, by_month):
    # Recompute from individual records, including the baseline months.
    with sqlite3.connect(DATABASE.as_uri() + "?mode=ro", uri=True) as db:
        db.row_factory = sqlite3.Row
        imports = [dict(row) for row in db.execute("SELECT * FROM imports ORDER BY start")]
        check(imports == meta["sources"], "資料庫批次資訊與網站不一致")
        history = deque(maxlen=6)
        for month, published in sorted(by_month.items()):
            prices = defaultdict(list)
            for city, district, market, kind, unit, total in db.execute(
                    "SELECT city,district,market,kind,unit,total FROM tx WHERE month=?", (month,)):
                for category in ((ALL, market, kind) if market == "預售屋" else (ALL, market, kind, "成屋合計")):
                    prices["全台灣", "全區", category].append((unit, total))
                    prices[city, "全區", category].append((unit, total))
                    if district:
                        prices[city, district, category].append((unit, total))
            check(prices.keys() == published.keys(), f"{month} 分組與資料庫不符")
            history.append({key: [pair[0] for pair in values] for key, values in prices.items()})
            for key, observations in prices.items():
                units, totals = zip(*observations)
                actual = (len(observations), median(units), median(totals))
                for size in (3, 6):
                    windows = [history[-i] for i in range(1, size + 1)] if len(history) >= size else []
                    valid = windows and all(key in group for group in windows)
                    sample = [u for group in windows for u in group[key]] if valid else []
                    actual += (median(sample) if valid and len(sample) >= 30 else None,)
                check(actual == published[key], f"{month} {key} 件數或中位數與資料庫不符")


def main():
    parser = argparse.ArgumentParser(description="離線檢查房市儀表板的資料完整性")
    parser.add_argument("--static-only", action="store_true", help="僅驗證公開資料與行政區字典")
    args = parser.parse_args()
    meta = read(DATA / "meta.json")
    months = validate_meta(meta)
    by_month = validate_static(meta, months)
    validate_atlas(meta, months, by_month)
    print("地圖核對通過，所有住宅分類、區域與月份均符合網站統計。")
    print(f"靜態資料通過：22 縣市、368 行政區、120 個交易月與 46 個基準月，共 {meta['records']:,} 筆住宅成交。")
    if not args.static_only and DATABASE.is_file():
        validate_database(meta, by_month)
        print("SQLite 核對通過：所有分組的成交件數、單價中位數及總價中位數均一致。")


if __name__ == "__main__":
    main()
