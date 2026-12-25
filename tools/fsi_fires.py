"""Reads the public fire point search of the Forest Survey of India for Telangana, Amrabad TR circle, and writes
the fire points as JSON for the "FSI alerts" page in a browser (the portal does not let other websites read it).
Same rules as the ATR-DBMS app (FirePoints.java, BeatMap.java): beat names come from the reserve's own beat map.

    python3 tools/fsi_fires.py fires.json
"""
import datetime, html, json, math, re, sys, time, urllib.request

PORTAL = ('https://fsiforestfire.gov.in/FirePointSearch/Search?FromDate=%s&__Invariant=FromDate&ToDate=%s'
          '&__Invariant=ToDate&Source=Both&State=32&Circle=272&Division=')
BEATS = 'https://raw.githubusercontent.com/atrdbms/atr-dbms/main/assets/map/beats.js'
DAYS = 400
EDGE, OUTSIDE = 200, 2000   # metres, as in BeatMap.java


def get(url):
    for wait in (5, 15, None):
        try:
            with urllib.request.urlopen(url, timeout=40) as r:
                return r.read().decode('utf-8')
        except OSError:
            if wait is None:
                raise
            time.sleep(wait)


def parse(page):
    table = re.search(r'<table[^>]*firepoint-search-dt.*?</table>', page, re.S | re.I)
    if not table:
        if 'firepoint-search-dt' in page:   # no fire points: the portal leaves the table out
            return []
        raise SystemExit('The portal page has changed: no result table')
    head, out = None, {}
    for row in re.findall(r'<tr[^>]*>(.*?)</tr>', table.group(), re.S | re.I):
        cells = re.findall(r'<t([hd])(?:\s[^>]*)?>(.*?)</t[hd]>', row, re.S | re.I)
        text = [' '.join(html.unescape(re.sub(r'<[^>]*>', ' ', c)).split()) for _, c in cells]
        if any(k.lower() == 'h' for k, _ in cells):
            head = [t.lower() for t in text]
            continue
        if not head or len(text) < len(head):
            continue
        r = dict(zip(head, text))
        if not (re.fullmatch(r'\d{4}-\d\d-\d\d', r['fire date']) and re.fullmatch(r'-?[\d.]+', r['lat']) and re.fullmatch(r'-?[\d.]+', r['lon'])):
            raise SystemExit('The portal page has changed: unexpected values')
        if not re.search('AMA?RABAD', r['circle'], re.I):
            continue
        key = (r['fire date'], r['time'], r['lat'], r['lon'])
        if key in out:   # on a boundary the portal lists the fire once for each beat
            if r['beat'] not in out[key]['beat'].split(' / '):
                out[key]['beat'] += ' / ' + r['beat']
            continue
        out[key] = {'date': r['fire date'], 'time': r['time'], 'source': r.get('source', ''), 'lat': r['lat'], 'lon': r['lon'],
                    'division': r.get('division', ''), 'range': r.get('range', ''), 'beat': r['beat']}
    return list(out.values())


def inside(ring, x, y):
    odd = False
    for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            odd = not odd
    return odd


def metres(ring, x, y):
    kx, ky, best = math.cos(math.radians(y)) * 111320, 110574, math.inf
    for (px, py), (qx, qy) in zip(ring, ring[1:]):
        ax, ay = (px - x) * kx, (py - y) * ky
        dx, dy = (qx - x) * kx - ax, (qy - y) * ky - ay
        n = dx * dx + dy * dy
        t = 0 if n == 0 else max(0, min(1, -(ax * dx + ay * dy) / n))
        best = min(best, math.hypot(ax + t * dx, ay + t * dy))
    return best


def name(fire, beats):
    x, y, found = float(fire['lon']), float(fire['lat']), []
    for props, polygon in beats:
        within = inside(polygon[0], x, y) and not any(inside(hole, x, y) for hole in polygon[1:])
        away = 0 if within else min(metres(r, x, y) for r in polygon)
        if within or away <= OUTSIDE:
            found.append((away, props))
    if found:
        p = min(found, key=lambda f: f[0])[1]
        for k in ('division', 'range', 'beat'):
            fire[k] = '%s %s' % (p[k], k)


def main():
    now = datetime.datetime.now(datetime.timezone.utc)
    today = (now + datetime.timedelta(hours=5, minutes=30)).date()
    fires = parse(get(PORTAL % (today - datetime.timedelta(days=DAYS), today)))
    if fires:
        js = get(BEATS)
        beats = []
        for f in json.loads(js[js.index('{'):js.rindex('}') + 1])['features']:
            g = f['geometry']
            for p in g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]:
                beats.append((f['properties'], [[tuple(c[:2]) for c in r] for r in p]))
        for f in fires:
            name(f, beats)
    fires.sort(key=lambda f: (f['date'], f['time']), reverse=True)
    with open(sys.argv[1], 'w') as o:
        json.dump({'checked': now.strftime('%Y-%m-%dT%H:%M:%SZ'), 'from': str(today - datetime.timedelta(days=DAYS)), 'fires': fires}, o, indent=0)
    print(len(fires), 'fire points')


if __name__ == '__main__':
    main()
