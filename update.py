"""Build the public monthly aggregates from Taiwan MOI transaction archives."""
import argparse
import collections
import csv
import datetime as dt
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
import sqlite3
import statistics
import tempfile
import time
import urllib.request
import zipfile

from district_lookup import lookup

VISIBLE = 120
# Three previous years, six-month windows and five preceding monthly indicators.
HISTORY = VISIBLE + 36 + 5 + 5
ROOT = Path(__file__).resolve().parent
DATA = ROOT / "public" / "data"
CACHE = ROOT / ".cache" / "official"
DATABASE = ROOT / "housing.sqlite"
BASE = "https://plvr.land.moi.gov.tw/"
INDEX = BASE + "DownloadHistory_ajax_list"
CURRENT = BASE + "Download?fileName=lvr_landcsv.zip&type=zip"
TAIPEI = dt.timezone(dt.timedelta(hours=8))
DISTRICTS = json.loads((ROOT / "districts.json").read_text(encoding="utf-8"))
CITIES = dict(zip("abcdefghijkmnopqtuvwxz", (
    "臺北市", "臺中市", "基隆市", "臺南市", "高雄市", "新北市", "宜蘭縣", "桃園市",
    "嘉義市", "新竹縣", "苗栗縣", "南投縣", "彰化縣", "新竹市", "雲林縣", "嘉義縣",
    "屏東縣", "花蓮縣", "臺東縣", "金門縣", "澎湖縣", "連江縣",
)))
USES = {"住家用", "住宅", "住商用", "住工用"}
KINDS = {"住宅大樓", "華廈", "透天厝", "公寓", "套房"}
MAIN = re.compile(r"([a-z])_lvr_land_([ab])\.csv")
FIELDS = {0: "鄉鎮市區", 1: "交易標的", 2: "土地位置建物門牌", 7: "交易年月日",
          11: "建物型態", 12: "主要用途", 14: "建築完成年月", 15: "建物移轉總面積平方公尺",
          21: "總價元", 22: "單價元平方公尺", 24: "車位移轉總面積平方公尺",
          25: "車位總價元", 26: "備註", 27: "編號"}
csv.field_size_limit(2_000_000)


def shift(month, offset):
    year, m = map(int, month.split("-"))
    year, m = divmod(year * 12 + m - 1 + offset, 12)
    return f"{year:04}-{m+1:02}"


def fetch(url):
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "TaiwanHousingMonitor/1.0"})
            with urllib.request.urlopen(req, timeout=100) as response:
                data = response.read()
            if url != INDEX and not zipfile.is_zipfile(io.BytesIO(data)):
                raise ValueError(f"回應不是 ZIP：{url}")
            return data
        except (OSError, ValueError):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def get_zip(key, url, refresh=False):
    path = CACHE / (key + ".zip")
    if refresh or not zipfile.is_zipfile(path):
        print(f"下載官方壓縮檔 {key}", flush=True)
        blob = fetch(url)
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            if archive.testzip() or "manifest.csv" not in archive.namelist():
                raise ValueError(f"壓縮檔驗證失敗：{key}")
        with tempfile.NamedTemporaryFile(dir=CACHE, delete=False) as tmp:
            tmp.write(blob)
        os.replace(tmp.name, path)
    return path


def parse_period(text, label, legacy=False):
    dates = [dt.date(int(y) + 1911, int(m), int(d))
             for y, m, d in re.findall(r"(\d{3})年(\d{1,2})月(\d{1,2})", text)]
    if legacy and len(dates) == 4 and "預售" in text:
        return tuple(dates)
    if len(dates) != 6:
        raise ValueError(f"無法驗證發布涵蓋期間：{label}")
    return dates[0], dates[1], dates[4], dates[5]


def source_period(path, listed=None):
    with zipfile.ZipFile(path) as z:
        if "build_time.xml" not in z.namelist() and listed and path.stem < "107S1":
            # Older releases publish the reporting period only in the official index.
            return parse_period(listed, path.name, legacy=True)
        return parse_period(z.read("build_time.xml").decode("utf-8-sig"), path.name)


def official_sources(refresh):
    index = fetch(INDEX).decode("utf-8-sig")
    seasons = dict(re.findall(r"m\.set\('(\d{3}S[1-4])','([^']+)'", index))
    days = sorted(set(re.findall(r"downloadLast\('(\d{8})'\)", index)))
    current = get_zip("current", CURRENT, True)
    with zipfile.ZipFile(current) as z:
        release = dt.date(*z.getinfo("build_time.xml").date_time[:3])
    end = source_period(current)[1].isoformat()[:7]
    first = shift(end, 1 - HISTORY)
    # Early quarter labels do not align with calendar quarters.
    sources = []
    for key, description in sorted(seasons.items()):
        if key < "102S1":
            continue
        dates = parse_period(description, key, legacy=key < "107S1")
        if max(dates[1], dates[3]).isoformat()[:7] < first:
            continue
        url = BASE + f"DownloadSeason?fileName=lvr_landcsv.zip&season={key}&type=zip"
        sources.append((key, url, get_zip(key, url, refresh)))
    for key in days:
        url = BASE + "DownloadHistory?type=history&fileName=" + key
        sources.append((key, url, get_zip(key, url, refresh)))
    sources.append((release.strftime("%Y%m%d"), CURRENT, current))
    previous = None
    checked = []
    for key, url, path in sources:
        period = source_period(path, seasons.get(key))
        if not previous and max(period[0], period[2]).isoformat() > first + "-01":
            raise ValueError("歷史季檔清單不完整")
        checked.append((key, url, path, period))
        if previous and (period[0] != previous[1] + dt.timedelta(days=1)
                         or period[2] != previous[3] + dt.timedelta(days=1)):
            raise ValueError(f"官方買賣或預售發布期間不連續：{key}，稍後重試")
        previous = period
    return checked, release


def number(text):
    try:
        value = float(text)
        return value if math.isfinite(value) else 0
    except (ValueError, TypeError):
        return 0


def district_for(city, district, address):
    district = district.strip().replace("台", "臺")
    if district in DISTRICTS[city]:
        return district, "欄位"
    street = address.strip()
    while street.startswith(city):
        street = street[len(city):].lstrip()
    for name in DISTRICTS[city]:
        if street.startswith(name):
            return name, "地址"
    inferred = lookup(city, address)
    return (inferred, "唯一區路名") if inferred else ("", "未分區")


def classify(row, sale, year, cancelled):
    kind = re.split(r"[(（]", row[11], maxsplit=1)[0].strip()
    if cancelled or "建物" not in row[1] or row[26].strip():
        return None
    if kind not in KINDS or row[12].strip() not in USES:
        return None
    area, total, unit = map(number, (row[15], row[21], row[22]))
    if min(area, total, unit) <= 0:
        return None
    parking, price = number(row[24]), number(row[25])
    if parking > 0 and price > 0:
        if area <= parking or total <= price:
            return None
        unit = (total - price) / (area - parking)
    completed = row[14].strip()
    new = False
    if len(completed) in {3, 5, 7} and completed.isdigit():
        age = year - (int(completed[:3]) + 1911)
        new = 0 <= age <= 2
    market = "預售屋" if sale == "b" else "新成屋" if new else "中古／其他成屋"
    return market, kind, unit / 0.3025 / 10000, total / 10000


def init(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS tx (
          id TEXT PRIMARY KEY, city TEXT, district TEXT, month TEXT, market TEXT,
          kind TEXT, unit REAL, total REAL, source TEXT, district_method TEXT
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS imports (
          tag TEXT PRIMARY KEY, source TEXT, sha256 TEXT, rows_read INTEGER,
          accepted INTEGER, invalid_dates INTEGER, start TEXT, end TEXT,
          presale_start TEXT, presale_end TEXT
        );
        CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT);
    """)


def ingest(db, path, tag, url, period):
    scanned = accepted = invalid = 0
    with zipfile.ZipFile(path) as archive:
        main = {Path(n).name.lower(): n for n in archive.namelist() if MAIN.fullmatch(Path(n).name.lower())}
        manifest = next(n for n in archive.namelist() if Path(n).name.lower() == "manifest.csv")
        manifest_rows = csv.reader(io.StringIO(archive.read(manifest).decode("utf-8-sig")))
        listed = {r[0].lower(): r[2] for r in manifest_rows if len(r) >= 3 and MAIN.fullmatch(r[0].lower())}
        if set(listed) != set(main) or not all(any(n.endswith(f"_{t}.csv") for n in main) for t in "ab"):
            raise ValueError(f"{tag} 主檔與官方 manifest 不符")
        for name, member in main.items():
            code, sale = MAIN.fullmatch(name).groups()
            city = CITIES[code]
            if city not in listed[name].replace("台", "臺"):
                raise ValueError(f"{name} 的縣市代碼不符")
            raw = archive.read(member)
            try:
                text = raw.decode("utf-8-sig")
            except UnicodeDecodeError:
                text = raw.decode("cp950")
            # Two 110S4 presale records have a lone quote in the final unit label.
            text = re.sub(r',"(棟[03]號)(?=\r?$)', r',\1', text.replace("\x00", ""), flags=re.M)
            rows = csv.reader(io.StringIO(text, newline=""))
            header = next(rows)
            if header[24] == "車位移轉總面積(平方公尺)":
                header[24] = FIELDS[24]
            if any(header[i] != field for i, field in FIELDS.items()):
                raise ValueError(f"{name} 主檔欄位已變動")
            has_cancel = "解約情形" in header
            if has_cancel and header[-1] != "解約情形":
                raise ValueError(f"{name} 解約欄位已變動")
            # A later release may withdraw a previously eligible transaction.
            # Track rejected IDs too, keeping only the last occurrence per file.
            batch = {}
            cutoff = period[3 if sale == "b" else 1]
            for row in rows:
                if not row or row[0].lower().startswith("the villages"):
                    continue
                if len(row) < len(header) or not row[27].strip():
                    raise ValueError(f"{tag}/{name} 第 {rows.line_num} 列欄位不完整")
                scanned += 1
                uid = code + sale + row[27].strip()
                batch[uid] = None
                value = row[7].strip()
                try:
                    if len(value) != 7 or not value.isdigit():
                        raise ValueError
                    date = dt.date(int(value[:3]) + 1911, int(value[3:5]), int(value[5:]))
                    if date > cutoff:
                        raise ValueError
                except ValueError:
                    invalid += 1
                    continue
                # Some unit labels contain unquoted commas after the ID.
                result = classify(row, sale, date.year, has_cancel and row[-1].strip())
                if result is None:
                    continue
                district, method = district_for(city, row[0], row[2])
                batch[uid] = (uid, city, district, date.isoformat()[:7], *result, tag, method)
            db.executemany("DELETE FROM tx WHERE id=?",
                           ((key,) for key, item in batch.items() if item is None))
            valid = [item for item in batch.values() if item is not None]
            db.executemany("INSERT OR REPLACE INTO tx VALUES (?,?,?,?,?,?,?,?,?,?)", valid)
            accepted += len(valid)
    if not accepted:
        raise ValueError(f"{tag} 未讀到有效交易")
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    db.execute("INSERT OR REPLACE INTO imports VALUES(?,?,?,?,?,?,?,?,?,?)",
               (tag, url, digest, scanned, accepted, invalid, *(d.isoformat() for d in period)))
    print(f"{tag} 讀取 {scanned:,}，住宅樣本 {accepted:,}", flush=True)


def dumps(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def export_atlas(result, target, meta):
    """One small cross-county series per housing filter, without transaction details."""
    folder = target / "atlas"
    folder.mkdir()
    timeline = [row[0] for row in result["全台灣"]["全區|全部住宅"]]
    for kind in ("全部住宅", "預售屋", "成屋合計", "新成屋", "中古／其他成屋", *sorted(KINDS)):
        groups = {}
        for city, areas in DISTRICTS.items():
            for district in ["全區", *areas]:
                rows = result[city].get(district + "|" + kind, [])
                values = {r[0]: [r[1], r[4], r[5]] for r in rows}
                groups[city + "|" + district] = [values.get(m) for m in timeline]
        payload = dict(updated=meta["updated"], kind=kind, months=timeline, groups=groups)
        (folder / (kind + ".json")).write_text(dumps(payload), encoding="utf-8")


def export(db, target, official=True):
    db.row_factory = sqlite3.Row
    sources = [dict(r) for r in db.execute("SELECT * FROM imports ORDER BY start")]
    if not sources:
        raise ValueError("沒有已驗證的資料來源")
    now = dt.datetime.now(TAIPEI)
    through = min(now.strftime("%Y-%m"), sources[-1]["end"][:7])
    latest = db.execute("SELECT max(month) FROM tx WHERE month <= ?", (through,)).fetchone()[0]
    if not latest:
        raise ValueError("找不到涵蓋期間內的可用交易")
    release = db.execute("SELECT value FROM settings WHERE name='release'").fetchone()
    months = [shift(latest, i) for i in range(1 - VISIBLE, 1)]
    first = months[0]
    start_prior = shift(latest, 1 - HISTORY)
    result = collections.defaultdict(lambda: collections.defaultdict(list))
    unassigned = collections.Counter()
    inferred = collections.Counter()
    records = 0
    markets = collections.Counter()
    # Keep the last six months of unit prices for pooled medians. National and city medians are
    # always computed from individual transactions rather than district medians.
    history = collections.deque(maxlen=6)
    for offset in range(1 - HISTORY, 1):
        month = shift(latest, offset)
        groups = collections.defaultdict(lambda: ([], []))
        query = "SELECT city,district,market,kind,unit,total,district_method FROM tx WHERE month=?"
        for city, district, market, kind, unit, total, method in db.execute(query, (month,)):
            if month >= first:
                records += 1
                markets[market] += 1
                if not district:
                    unassigned[city] += 1
                if method == "唯一區路名":
                    inferred[city] += 1
            for region, area in (("全台灣", "全區"), (city, "全區"), (city, district)):
                if not area:
                    continue
                categories = ["全部住宅", market, kind]
                if market != "預售屋":
                    categories.append("成屋合計")
                for category in categories:
                    units, totals = groups[region, area, category]
                    units.append(unit)
                    totals.append(total)
        history.append({key: pair[0] for key, pair in groups.items()})
        for key, (units, totals) in groups.items():
            city, area, category = key
            row = [month, len(units), statistics.median(units), statistics.median(totals)]
            for size in (3, 6):
                parts = [entry.get(key) for entry in list(history)[-size:]]
                price = None
                if len(parts) == size and all(parts) and sum(map(len, parts)) >= 30:
                    price = statistics.median(value for part in parts for value in part)
                row.append(price)
            result[city][area + "|" + category].append(row)
    if not records or set(CITIES.values()) != set(DISTRICTS) or sum(map(len, DISTRICTS.values())) != 368:
        raise ValueError("資料或行政區字典不完整")
    national = result["全台灣"]["全區|全部住宅"]
    if official and (len(national) != HISTORY or national[0][0] != start_prior or len(result) != 23):
        raise ValueError("交易月份或縣市有缺漏，保留上次成功資料")
    if sum(r[1] for r in national if r[0] >= first) != records:
        raise ValueError("全台月成交量加總錯誤")
    for city in ["全台灣", *CITIES.values()]:
        (target / (city + ".json")).write_text(dumps(result[city]), encoding="utf-8")
    last = sources[-1]
    recommended = shift(latest, -2)
    if not any(r[0] == recommended for r in national):
        recommended = latest
    meta = {
        "updated": now.isoformat(timespec="seconds"), "release": release[0] if release else None,
        "districts": DISTRICTS, "records": records, "start": first, "end": latest,
        "months": months, "latest": latest, "recommendedMonth": recommended,
        "partialFrom": shift(latest, -1), "markets": markets,
        "unassigned": unassigned, "streetMatched": inferred,
        "coverage": ("" if official else "僅含手動匯入的批次。") +
                    f"買賣登記至 {last['end']}，預售交易至 {last['presale_end']}。",
        "sources": sources, "officialSeries": official,
    }
    export_atlas(result, target, meta)
    (target / "meta.json").write_text(dumps(meta), encoding="utf-8")
    print(first, "至", latest, f"共 {records:,} 筆", dict(markets), flush=True)


def build(args, folder):
    db_file = folder / "housing.sqlite"
    target = folder / "data"
    target.mkdir()
    if args.export_only or args.zip:
        if DATABASE.exists():
            shutil.copyfile(DATABASE, db_file)
        elif args.export_only:
            raise ValueError("找不到已匯入的資料庫")
    with sqlite3.connect(db_file) as db:
        db.execute("PRAGMA cache_size=-160000")
        db.execute("PRAGMA synchronous=OFF")
        init(db)
        if args.zip:
            sources = []
            for path in args.zip:
                digest = hashlib.sha256(path.read_bytes()).hexdigest()
                sources.append((digest[:16], "手動匯入", path, source_period(path)))
            sources.sort(key=lambda entry: source_period(entry[2])[0])
            db.execute("DELETE FROM settings")
        elif args.export_only:
            sources = []
        else:
            sources, release = official_sources(args.history)
            db.execute("INSERT INTO settings VALUES('release', ?)", (release.isoformat(),))
        for tag, url, path, period in sources:
            ingest(db, path, tag, url, period)
        db.execute("CREATE INDEX IF NOT EXISTS by_month ON tx(month)")
        db.commit()
        official = db.execute("SELECT 1 FROM settings WHERE name='release'").fetchone() is not None
        export(db, target, official)
    db.close()
    # Stage both outputs first. A failed source or validation never replaces the site.
    backup = folder / "old-data"
    if DATA.exists():
        DATA.rename(backup)
    try:
        target.rename(DATA)
        os.replace(db_file, DATABASE)
    except BaseException:
        if DATA.exists():
            DATA.rename(target)
        if backup.exists():
            backup.rename(DATA)
        raise


def main():
    parser = argparse.ArgumentParser(description="更新內政部實價登錄近十年住宅統計")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--history", action="store_true", help="重新下載所有官方季檔與前期檔")
    mode.add_argument("--zip", nargs="+", type=Path, help="匯入手動下載的官方 ZIP")
    mode.add_argument("--export-only", action="store_true", help="從已建立的資料庫重新彙整")
    args = parser.parse_args()
    CACHE.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT, prefix=".build-") as tmp:
        build(args, Path(tmp))


if __name__ == "__main__":
    main()
