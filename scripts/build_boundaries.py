"""Build compact SVG paths from the NLSC 1140318 township release.

Optional maintainer tool. Requires pyshp 2.3.1 and shapely 2.1.2.
"""
import hashlib
import io
import json
from pathlib import Path
import sys
import zipfile

import shapefile
import shapely as geo
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[1]
NATIONAL = '全台灣'
ISLANDS = ['澎湖縣', '金門縣', '連江縣']
SOURCE = 'https://data.gov.tw/dataset/7441'
SHA = 'c5dc6c0f9a8cc1aad6758a0a6fb81b203718b37f42c5aa8e684262ca24a7d9dd'


def read(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != SHA:
        raise ValueError('請核對國土測繪中心界線版本及 SHA-256')
    with zipfile.ZipFile(path) as archive:
        data = {ext: io.BytesIO(archive.read('TOWN_MOI_1140318.' + ext))
                for ext in ['shp', 'shx', 'dbf']}
    regions = {}
    for feature in shapefile.Reader(**data).iterShapeRecords():
        city, town = feature.record.COUNTYNAME, feature.record.TOWNNAME
        geom = shape(feature.shape.__geo_interface__)
        # Exclude distant outlying rocks from the viewport, keep all 368 towns.
        parts = [p for p in geo.get_parts(geom) if p.bounds[1] > 21.5 and p.bounds[2] < 122.05
                 and (city != '金門縣' or p.bounds[1] > 24.3)]
        regions.setdefault(city, {})[town] = geo.MultiPolygon(parts)
    expected = json.loads((ROOT / 'districts.json').read_text())
    assert {k: sorted(v) for k, v in regions.items()} == {k: sorted(v) for k, v in expected.items()}
    return regions


def frame(shapes, cx=260, cy=255, width=302, height=476):
    west, south, east, north = geo.total_bounds(list(shapes))
    scale = min(width / ((east - west)*.916), height / (north - south))

    def project(x, y):
        return (round(cx + (x - (west+east)/2)*scale*.916, 1),
                round(cy - (y - (north+south)/2)*scale, 1))
    return scale, project


def view(areas, national=False):
    mainland = {k: v for k, v in areas.items() if k not in ISLANDS and k != '烏坵鄉'}
    scale, project = frame(mainland.values())
    assert geo.coverage_is_valid(list(mainland.values()))
    simplified = geo.coverage_simplify(list(mainland.values()), .62/scale)
    assert geo.coverage_is_valid(simplified)

    def feature(geometry, transform, factor):
        pieces = sorted(geo.get_parts(geometry), key=lambda p: -p.area)
        center = geo.maximum_inscribed_circle(pieces[0], tolerance=.4/factor).coords[0]
        x, y = transform(*center)
        paths = []
        for p in pieces:
            if paths and p.area * factor**2 < .5:
                continue
            for ring in [p.exterior, *p.interiors]:
                coords = [transform(a, b) for a, b in list(ring.coords)[:-1]]
                paths.append('M' + ' '.join(f'{a:g},{b:g}' for a,b in coords) + 'Z')
        return dict(x=x, y=y, path=''.join(paths))

    out = {k: feature(p, project, scale) for k, p in zip(mainland, simplified)}
    if '烏坵鄉' in areas:
        s, proj = frame([areas['烏坵鄉']], 350, 66, 82, 62)
        out['烏坵鄉'] = feature(areas['烏坵鄉'].simplify(.5/s), proj, s)
    if national:
        for i, name in enumerate(ISLANDS):
            # Use the principal cluster in each overview inset. The county
            # view includes all townships, with Wuqiu in its own inset.
            parts = sorted(geo.get_parts(areas[name]), key=lambda p: -p.area)
            radius = [.125, .25, .10][i]
            islands = geo.MultiPolygon([p for p in parts if p.distance(parts[0]) < radius])
            s, proj = frame([islands], 376, 365 + 54*i, 54, 44)
            out[name] = feature(islands.simplify(.26/s), proj, s)
        left = set('桃園市 新竹縣 新竹市 苗栗縣 彰化縣 雲林縣 嘉義縣 嘉義市 臺南市 高雄市 屏東縣'.split())
    else:
        left = set(sorted(out, key=lambda k: out[k]['x'])[:len(out)//2])
    # Push callouts apart in screen order and constrain them to the viewport.
    for side in ('left', 'right'):
        ids = sorted((k for k in out if (k in left) == (side == 'left')), key=lambda k: out[k]['y'])
        gap = min(33, 464/max(1, len(ids)-1))
        top = 22
        # Centre each side around the towns, even in wide, shallow counties.
        ceiling = 487
        for k in reversed(ids):
            out[k]['limit'] = min(ceiling, out[k]['y'])
            ceiling = out[k]['limit'] - gap
        for i,k in enumerate(ids):
            ideal = (out[k].pop('limit') + out[k]['y'])/2
            y = max(top, min(ideal, 487 - (len(ids)-1-i)*gap))
            out[k].update(side=side, label=round(y,1))
            top = y + gap
    return out


def main(path):
    regions = read(path)
    counties = {k: geo.coverage_union_all([p for d,p in towns.items() if d != '烏坵鄉']) for k,towns in regions.items()}
    maps = {NATIONAL: view(counties, True)}
    for city, towns in regions.items():
        maps[city] = view(towns)
    doc = dict(source=SOURCE, version='1140318', sha256=SHA, maps=maps)
    (ROOT / 'public/boundaries.json').write_text(json.dumps(doc, ensure_ascii=False, separators=(',',':')))


if __name__ == '__main__':
    main(Path(sys.argv[1]))
