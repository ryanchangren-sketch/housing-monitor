"""Download official housing finance and supply statistics, with validation."""
import csv
import datetime as dt
import hashlib
import html
from http.cookiejar import CookieJar
import io
import json
from pathlib import Path
import re
import os
import tempfile
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
DISTRICTS = json.loads((ROOT / 'districts.json').read_text())
PIP = 'https://pip.moi.gov.tw/Publicize/Info/'
CBC = 'https://www.cbc.gov.tw/public/data/OpenData/%E7%B6%93%E7%A0%94%E8%99%95/EH45M01.csv'


def opener():
    session = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
    session.addheaders = [('User-Agent', 'TaiwanHousingMonitor/1.0')]
    return session


def get(session, url, data=None):
    return session.open(url, None if data is None else urllib.parse.urlencode(data).encode(), timeout=120).read()


def form(session, page):
    raw = get(session, PIP + page)
    text = raw.decode('utf-8')
    token = re.search(r'name="__RequestVerificationToken"[^>]*value="([^"]+)', text)
    if not token:
        raise ValueError('官方查詢頁缺少驗證欄位')
    return text, token.group(1)


def table(blob):
    return list(csv.reader(io.StringIO(blob.decode('utf-8-sig'))))


def permit(session, number):
    _, token = form(session, 'E3030')
    data = {'__RequestVerificationToken': token, 'Command': '匯出CSV檔', 'T': '2', 'K': '4', 'N': number, 'F01': '2'}
    blob = get(session, PIP + 'E3030', data)
    rows = table(blob)
    name = '建造執照總宅數' if number == '1' else '使用執照總宅數'
    if rows[0] != ['資料期別', '縣市', '鄉鎮市區', name]:
        raise ValueError('執照資料欄位變動')
    result = {}
    for period, city, district, value in rows[1:]:
        period = period.upper()
        if not re.fullmatch(r'\d{3}Q[1-4]', period) or not value.isdigit():
            raise ValueError('執照資料格式異常')
        city, district = city.replace('台','臺'), district.replace('台','臺')
        key = ('全台灣' if city == '全國' else city) + '|' + (district or '全區')
        result.setdefault(key, {})[str(int(period[:3])+1911) + period[3:]] = int(value)
    if not {'全台灣|全區', *(c+'|全區' for c in DISTRICTS)} <= set(result):
        raise ValueError('執照縣市資料不完整')
    return result, hashlib.sha256(blob).hexdigest()


def mortgage(session):
    blob = get(session, CBC)
    rows = table(blob)
    if rows[0][:3] != ['期間', '購屋貸款-金額', '購屋貸款-利率']:
        raise ValueError('央行資料欄位變動')
    out = {}
    for row in rows[1:]:
        if len(row) < 3 or not re.fullmatch(r'\d{4}M\d{2}', row[0]):
            raise ValueError('央行資料期間異常')
        out[row[0].replace('M','-')] = [int(row[1]),float(row[2])]
    if len(out) < 120:
        raise ValueError('央行資料長度不足')
    return out, hashlib.sha256(blob).hexdigest()


def unsold(session):
    text, token = form(session, 'E1040')
    quarter = re.search(r'id="q6_ddate_sel".*?</select>', text, re.S)
    periods = re.findall(r'value="(\d{3}Q[1-4])"', quarter.group(0))
    if not periods:
        raise ValueError('待售統計期別缺失')
    period = periods[0]
    cities = re.search(r'id="q6_city_sel".*?</select>', text, re.S).group(0)
    options = [(code, html.unescape(name)) for code, name in re.findall(r'<option value="(\d{5})">([^<]+)</option>', cities)]
    if len(options) != 23:
        raise ValueError('待售縣市清單不完整')
    out = {}
    hashes = {}
    for code, city in options:
        payload = {'F01':'DataGroup4','F02':period,'F03':code,'__RequestVerificationToken':token}
        blob = get(session, PIP+'E1040', payload)
        rows = table(blob)
        if rows[0] != (['縣市', period+'宅數'] if city == '全國' else ['縣市','鄉鎮市區',period+'宅數']):
            raise ValueError('待售資料欄位變動 '+city+' '+str(rows[0]))
        hashes[code] = hashlib.sha256(blob).hexdigest()
        for row in rows[1:]:
            area, count = (row[0], row[1]) if city == '全國' else (row[1], row[2])
            city, area = city.replace('台','臺'), area.replace('台','臺')
            if not count.isdigit():
                raise ValueError('待售數值異常 '+city+' '+area)
            if city == '全國': key = ('全台灣' if area == '全國' else area)+'|全區'
            else: key = city+'|'+area
            out[key] = int(count)
    expected = {'全台灣|全區', *(c+'|全區' for c in DISTRICTS)}
    if not expected <= set(out) or len(out) < 360:
        raise ValueError('待售統計地區資料缺漏')
    if out['全台灣|全區'] != sum(out[c+'|全區'] for c in DISTRICTS):
        raise ValueError('待售全國與縣市合計不符')
    return {'period':str(int(period[:3])+1911)+period[3:], 'values':out}, hashes


def main():
    session = opener()
    rates, rh = mortgage(session)
    construction, ch = permit(session, '1')
    use, uh = permit(session, '3')
    stock, sh = unsold(session)
    result = {'updated':dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds'),
              'mortgage':rates, 'construction':construction, 'use':use, 'unsold':stock,
              'sha256':{'mortgage':rh,'construction':ch,'use':uh,'unsold':sh}}
    target = ROOT/'public/finance-supply.json'
    with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',dir=target.parent,delete=False) as tmp:
        json.dump(result,tmp,ensure_ascii=False,separators=(',',':'))
    os.replace(tmp.name,target)


if __name__ == '__main__': main()
