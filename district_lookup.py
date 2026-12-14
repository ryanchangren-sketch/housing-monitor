"""以內政部戶政司「全國路名資料」補充分區。https://data.gov.tw/dataset/35321

district_roads.json 取民國 111–115 年 CSV，限新竹市、嘉義市。去除
site_id 的空白和縣市前綴，取 road 去首尾空白且以路、街、道結尾者。
以 (city, road) 匯集五年出現過的區名，只保留聯集恰有一區的路名。
"""

import json
import re
from pathlib import Path


ROADS = json.loads(Path(__file__).with_name("district_roads.json").read_text(encoding="utf-8"))
STREET = re.compile(r"^(.+?[路街道])(?=\d|[一二三四五六七八九十]+段|$)")


def lookup(city, address):
    """Return a unique district for a street address, or '' when uncertain."""
    if city not in ROADS or not address:
        return ""
    address = address.strip()
    while address.startswith(city):
        address = address[len(city):].lstrip()
    match = STREET.match(address)
    return ROADS[city].get(match[1], "") if match else ""
