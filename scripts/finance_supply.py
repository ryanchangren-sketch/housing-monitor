"""Download official housing finance and supply statistics, with validation."""
import csv
import datetime as dt
import hashlib
import html
from http.cookiejar import CookieJar
import io
import math
import json
from pathlib import Path
import re
import os
import tempfile
import time
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
DISTRICTS = json.loads((ROOT / 'districts.json').read_text())
PIP = 'https://pip.moi.gov.tw/Publicize/Info/'
PUBLISHED = 'https://ryanchangren-sketch.github.io/housing-monitor/finance-supply.json'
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
        if 'Request Rejected' in text:
            raise ValueError('內政部查詢站拒絕此網路來源')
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
        period = str(int(period[:3])+1911) + period[3:]
        group = result.setdefault(key, {})
        if period in group:
            raise ValueError('執照資料重複 ' + key + ' ' + period)
        group[period] = int(value)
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
        month = row[0].replace('M','-')
        if month in out:
            raise ValueError('央行資料期間重複 ' + month)
        out[month] = [int(row[1]),float(row[2])]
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


SOURCES = ('mortgage', 'construction', 'use', 'unsold')


def latest(name, value):
    if name == 'mortgage':
        return max(value)
    if name == 'unsold':
        return value['period']
    return max(value['全台灣|全區'])


def valid_snapshot(doc):
    if not isinstance(doc, dict) or not isinstance(doc.get('updated'), str):
        raise ValueError('資金與供給資料缺少更新日期')
    dt.datetime.fromisoformat(doc['updated'])
    for name in SOURCES:
        if name not in doc or not doc[name] or name not in doc.get('sha256', {}):
            raise ValueError('資金與供給資料缺少 ' + name)
        stamp = doc.get('source_updated', {}).get(name, doc['updated'])
        dt.datetime.fromisoformat(stamp)
        if name != 'unsold' and not re.fullmatch('[a-f0-9]{64}', doc['sha256'][name]):
            raise ValueError(name + ' 摘要錯誤')
        period = latest(name,doc[name])
        if not re.fullmatch(r'\d{4}-(0[1-9]|1[0-2])' if name == 'mortgage' else r'\d{4}Q[1-4]', period):
            raise ValueError(name + ' 統計期錯誤')
    m = doc['mortgage']
    if len(m)<120 or any(not isinstance(v,list) or len(v)!=2 or
                         any(not isinstance(x,(int,float)) or not math.isfinite(x) or x<0 for x in v)
                         for v in m.values()):
        raise ValueError('購屋貸款資料無效')
    for name in ('construction','use'):
        if any(city+'|全區' not in doc[name] for city in DISTRICTS):
            raise ValueError(name + ' 縣市缺漏')
        for values in doc[name].values():
            if not isinstance(values,dict) or any(not re.fullmatch(r'\d{4}Q[1-4]', k) or type(v) is not int or v<0 for k,v in values.items()):
                raise ValueError(name + ' 數值或期間錯誤')
    stock=doc['unsold']['values']
    if len(stock)<360 or any(type(v) is not int or v<0 for v in stock.values()) or \
       any(city+'|全區' not in stock for city in DISTRICTS) or \
       stock['全台灣|全區'] != sum(stock[city+'|全區'] for city in DISTRICTS):
        raise ValueError('待售統計總數錯誤')
    hashes = doc['sha256']['unsold']
    if not isinstance(hashes,dict) or len(hashes)!=23 or any(not re.fullmatch('[a-f0-9]{64}',v) for v in hashes.values()):
        raise ValueError('待售來源摘要錯誤')
    return doc


def pick_baseline(committed, deployed):
    """Choose the most recent valid version for each source independently."""
    valid_snapshot(committed)
    valid_snapshot(deployed)
    result = {'updated': committed['updated'], 'sha256':{}, 'source_updated':{}}
    for name in SOURCES:
        def key(doc):
            return (latest(name, doc[name]), dt.datetime.fromisoformat(doc.get('source_updated', {}).get(name, doc['updated'])))
        selected = max((committed,deployed), key=key)
        result[name] = selected[name]
        result['sha256'][name] = selected['sha256'][name]
        result['source_updated'][name] = selected.get('source_updated', {}).get(name,selected['updated'])
    return result


def refresh(previous, fetchers, timestamp):
    """Refresh each source independently, never replace it with older periods."""
    result = {**previous, 'sha256':dict(previous['sha256']),
              'source_updated':dict(previous['source_updated']), 'source_status':{}}
    result['updated'] = timestamp
    for name in SOURCES:
        try:
            value, digest = fetchers[name]()
            if latest(name,value) < latest(name,previous[name]):
                raise ValueError('官方資料最新期別早於已保存資料')
            candidate = {**result, name:value, 'sha256':{**result['sha256'],name:digest}}
            valid_snapshot(candidate)
            result[name] = value
            result['sha256'][name] = digest
            result['source_updated'][name] = timestamp
            result['source_status'][name] = 'updated'
            print(name + ' 更新成功 ' + latest(name,value),flush=True)
        except Exception as error:
            result['source_status'][name] = 'retained'
            print('::warning::' + name + ' 更新失敗，保留上次資料：' + str(error),flush=True)
    valid_snapshot(result)
    return result


def main():
    session = opener()
    target = ROOT/'public/finance-supply.json'
    committed = json.loads(target.read_text(encoding='utf-8'))
    # Never replace a newer deployed snapshot with the older repository copy.
    # If it cannot be read and validated, fail this build instead of regressing.
    request = urllib.request.Request(PUBLISHED + '?fresh=' + str(time.time_ns()),headers={'Cache-Control':'no-cache','User-Agent':'TaiwanHousingMonitor/1.0'})
    with urllib.request.urlopen(request,timeout=60) as response:
        deployed = json.load(response)
    previous = pick_baseline(committed,deployed)
    fetchers = {'mortgage':lambda:mortgage(session),
                'construction':lambda:permit(session,'1'),
                'use':lambda:permit(session,'3'),
                'unsold':lambda:unsold(session)}
    timestamp = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds')
    result = refresh(previous,fetchers,timestamp)
    with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',dir=target.parent,delete=False) as tmp:
        json.dump(result,tmp,ensure_ascii=False,separators=(',',':'))
    os.replace(tmp.name,target)


if __name__ == '__main__': main()
