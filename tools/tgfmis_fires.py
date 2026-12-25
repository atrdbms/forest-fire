"""Reads the public "Fire Point Details" report of the TGFMIS portal for the Amarabad TR circle and writes the fires as
JSON for the Forest Fire sheet (apps-script/tgfmis-import.gs puts them there).

- Division, range, section and beat come from the reserve's own beat map, by latitude and longitude, not from the portal.
- Name, designation and place of working come from the Employee Database where the person is found there.
- "notes" says what a person should check. Dates and all other values stay as the portal has them.

    pip install xlrd==2.0.1
    python3 tools/tgfmis_fires.py tgfmis.json
"""
import collections, datetime, difflib, html, http.cookiejar, json, os, re, sys, time, urllib.parse, urllib.request

import xlrd

from fsi_fires import BEATS, OUTSIDE, get, inside, metres

PORTAL = 'https://fmis.telangana.gov.in/Fire/FPMIS/'
FORM, REPORT = PORTAL + 'Crystalfire/FirePointDetails.aspx', PORTAL + 'Crystalfire/RptFirePointDetails.aspx'
CONFIG = 'https://raw.githubusercontent.com/atrdbms/atr-dbms/main/app-config.json'
FIRST_SEASON = 2027   # earlier seasons were entered in the sheet by hand, with other fire IDs
AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
SHORT = {'ABO': 'FBO'}   # designations the portal writes differently


# ---------- portal ----------
def session():
    s = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    s.addheaders = [('User-Agent', AGENT)]   # the report shows its export button only to a known browser
    return s


def post(s, url, fields):
    with s.open(url, urllib.parse.urlencode(fields).encode(), timeout=90) as r:
        return r.read()


def choices(s, method, known, category):
    q = urllib.request.Request(PORTAL + 'Common/Protectionfire.asmx/' + method, headers={'Content-Type': 'application/json'},
                               data=json.dumps({'knownCategoryValues': known, 'category': category}).encode())
    with s.open(q, timeout=60) as r:
        return [(x['name'], x['value']) for x in json.load(r)['d']]


def hidden(page):
    return {n: html.unescape(v) for n, v in re.findall(r'<input type="hidden" name="([^"]+)"[^>]{0,200}?value="([^"]*)"', page)}


def workbook(season):
    """The report of one season, as the Excel file ("data only") that its Export button gives."""
    s = session()
    with s.open(FORM, timeout=60) as r:
        fields = hidden(r.read().decode('utf-8'))
    circle = [v for n, v in choices(s, 'GetCirclesData1', 'Year:%s;' % season, 'Circle') if re.match('ama?rabad', n, re.I)][0]
    c = 'ctl00$ctl00$ContentPlaceHolder1$MidContent$'
    fields.update({c + 'ddYear': season, c + 'ddCircle': circle, c + 'btnretreive': 'Get Report',
                   c + 'ddYear_CascadingDropDown_ClientState': '%s:::%s' % (season, season),
                   c + 'ddCircle_CascadingDropDown_ClientState': '%s:::' % circle})
    for k in ('Division', 'Range', 'Section', 'Beat'):
        fields[c + 'dd' + k] = ''
    fields[c + 'txtDate'] = ''
    post(s, FORM, fields)
    with s.open(REPORT, timeout=90) as r:
        fields = hidden(r.read().decode('utf-8'))
    fields.update({'CrystalReportViewer1$ctl02$ctl00.x': '5', 'CrystalReportViewer1$ctl02$ctl00.y': '5'})
    dialog = re.search(r'crystal_postback="(.*?)";', post(s, REPORT, fields).decode('utf-8'), re.S)
    if not dialog:
        raise ValueError('The portal page has changed: no export')
    fields = {n: html.unescape(v) for n, v in re.findall(r"<input type='hidden' name='([^']+)' value='([^']*)'", dialog.group(1))}
    fields.update({'exportformat': 'RecordToMSExcel', 'isRange': 'all'})
    return post(s, REPORT, fields)


def date(text):
    return datetime.datetime.strptime(text, '%d %b %Y').date().isoformat() if text else ''


def parse(content, season):
    sheet = xlrd.open_workbook(file_contents=content).sheet_by_index(0)
    clean = lambda v: ' '.join(str(v).split())
    # The portal can answer one visitor with the report another visitor just asked for, so the year is checked.
    if not re.search(r'Year:\s*%s\b' % season, ' '.join(clean(v) for v in sheet.row_values(0))):
        raise ValueError('The portal gave another year')
    rows, area = [], 0.0
    for i in range(2, sheet.nrows - 1):
        r = [clean(v) if isinstance(v, str) else v for v in sheet.row_values(i)] + [''] * 18
        if r[0] != i - 1 or not re.match('ama?rabad', r[1], re.I) or not isinstance(r[8], float):
            raise ValueError('The portal report has changed or is of another circle: row %d' % i)
        rows.append({'year': int(season), 'id': int(r[8]), 'portal': dict(zip(('division', 'range', 'section', 'beat'), r[2:6])),
                     'lat': r[6], 'lon': r[7], 'fireDate': date(r[9]), 'visitDate': date(r[10]), 'occurred': r[11],
                     'type': '' if r[12] == 'Select' else r[12], 'area': r[13], 'reason': r[14], 'name': r[16], 'designation': r[17]})
        area += r[13] or 0
    total = next((v for v in sheet.row_values(sheet.nrows - 1) if isinstance(v, float)), 0) if sheet.nrows > 2 else 0
    if abs(total - area) > 0.05:
        raise ValueError('The portal report is not complete: area %.2f, total %.2f' % (area, total))
    if len({f['id'] for f in rows}) != len(rows):
        raise ValueError('The portal report repeats a fire ID')
    return rows


def report(season):
    for wait in (10, 30, None):
        try:
            return parse(workbook(season), season)
        except (OSError, ValueError, xlrd.XLRDError) as e:
            if wait is None:
                raise
            print('Trying again:', e)
            time.sleep(wait)


# ---------- place on the beat map ----------
def beat_map():
    js, beats = get(BEATS), []
    for f in json.loads(js[js.index('{'):js.rindex('}') + 1])['features']:
        g = f['geometry']
        for p in g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]:
            beats.append((f['properties'], [[tuple(c[:2]) for c in r] for r in p]))
    return beats


def locate(fire, beats):
    notes, portal = fire['notes'], fire['portal']
    if isinstance(fire['lat'], float) and isinstance(fire['lon'], float):
        if fire['lat'] > 60 and fire['lon'] < 30:
            fire['lat'], fire['lon'] = fire['lon'], fire['lat']
            notes.append('Latitude and longitude were interchanged in TGFMIS')
        best, x, y = None, fire['lon'], fire['lat']
        for props, polygon in beats:
            if inside(polygon[0], x, y) and not any(inside(hole, x, y) for hole in polygon[1:]):
                best = (0, props)
                break
            away = min(metres(ring, x, y) for ring in polygon)
            if best is None or away < best[0]:
                best = (away, props)
        if best[0] <= OUTSIDE:
            for k in portal:
                fire[k] = best[1][k]
            if best[0] > 200:
                notes.append('%d m outside the beat map; nearest beat taken' % best[0])
            return
        notes.append('Outside the beat map; division, range, section and beat are as in TGFMIS')
    else:
        notes.append('No latitude and longitude in TGFMIS')
    fire.update(portal)


# ---------- officer ----------
def words(name):
    name = re.sub(r'[^a-z ]', ' ', name.lower())
    name = re.sub(r'^\s*(sri|smt|shri|kum)\b|\b(fbo|fso|fro|abo|dyro)\s*$', ' ', name.strip())
    return name.split()


def key(name):
    return ''.join(words(name))


def place_range(text):
    return re.sub(r'^wlm|[^a-z]', '', text.lower().replace('wlm ', ''))


def place(e):
    for k, word in (('beat', 'Beat'), ('section', 'Section'), ('range', 'Range'), ('division', 'Division')):
        if e[k]:
            return e[k] if e[k].endswith(word) else '%s %s' % (e[k], word)
    return ''


def directory():
    url = json.loads(get(CONFIG))['employeeApiUrl']
    q = urllib.request.Request(url, json.dumps({'action': 'getDirectory'}).encode(), {'Content-Type': 'text/plain'})
    with urllib.request.urlopen(q, timeout=90) as r:
        d = json.load(r)
    staff = d['data']['employees'] if d.get('ok') else []
    if len(staff) < 50:
        raise SystemExit('The Employee Database did not answer')
    return staff


def find(name, desig, rng, staff, known):
    """The employee for a name as typed in the portal, or None when nobody or more than one person fits."""
    k, near = key(name), place_range(rng)
    one = lambda found: found[0] if len(found) == 1 else None
    exact = [e for e in staff if key(e['name']) == k]
    hit = one(exact) or one([e for e in exact if e['desig'] == desig])
    if hit or exact:
        return hit
    old = known.get('|'.join((k, desig, near)))
    if old:   # the same name was typed in an earlier season and the officer is known
        return one([e for e in staff if e['name'].strip() == old]) or one([e for e in staff if (e['name'].strip(), e['desig']) == (old, desig)])
    here = [e for e in staff if e['desig'] == desig and place_range(e['range']) == near]
    w = [x for x in words(name) if len(x) > 1]
    part = [e for e in here if w and (set(w) <= set(words(e['name'])) or len(''.join(w)) > 5 and ''.join(w) in key(e['name']))
            and initials_agree(name, e['name'])]
    if part:
        return one(part)
    score = sorted(((difflib.SequenceMatcher(None, k, key(e['name'])).ratio(), i) for i, e in enumerate(here)), reverse=True)
    if score and score[0][0] >= 0.88 and (len(score) == 1 or score[0][0] - score[1][0] >= 0.1) and initials_agree(name, here[score[0][1]]['name']):
        return here[score[0][1]]
    return None


def initials_agree(a, b):
    """"G. Kiran Kumar" and "B. Kiran Kumar" are two people; "Kiran Kumar" can be either."""
    first = lambda n: {w for w in words(n) if len(w) == 1}
    return not first(a) or not first(b) or bool(first(a) & first(b))


def officer(fire, staff, known):
    typed = fire['name']
    if not typed:
        return
    desig = SHORT.get(fire['designation'].upper(), fire['designation'])
    e = find(typed, desig, fire['portal']['range'], staff, known)
    if e:
        fire.update(name=e['name'].strip(), designation=e['desig'], place=place(e))
    else:
        fire['designation'] = desig
        fire['notes'].append('Officer not found in the Employee Database: name as in TGFMIS')
    fire['portal']['name'] = typed


def main():
    now = datetime.datetime.now(datetime.timezone.utc)
    seasons = [v for _, v in choices(session(), 'GetYear1', '', 'Year') if v.isdigit() and int(v) >= FIRST_SEASON][-2:]
    if not seasons:
        raise SystemExit('The portal lists no season from %d' % FIRST_SEASON)
    fires = [f for y in seasons for f in report(y)]
    beats, staff = beat_map(), directory()
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'tgfmis_names.json'), encoding='utf-8') as f:
        known = json.load(f)
    for f in fires:
        f.update(place='', notes=[])
        locate(f, beats)
        officer(f, staff, known)
        if f['visitDate'] and f['visitDate'] < f['fireDate']:
            f['notes'].append('Visit date is before the fire date')
    same = collections.Counter((round(f['lat'], 4), round(f['lon'], 4), f['fireDate']) for f in fires if f['lat'] and f['lon'])
    for f in fires:
        if f['lat'] and f['lon'] and same[round(f['lat'], 4), round(f['lon'], 4), f['fireDate']] > 1:
            f['notes'].append('Same place and date as another fire ID')
    fires.sort(key=lambda f: (f['fireDate'], f['id']))
    with open(sys.argv[1], 'w', encoding='utf-8') as o:
        json.dump({'checked': now.strftime('%Y-%m-%dT%H:%M:%SZ'), 'seasons': [int(y) for y in seasons], 'fires': fires}, o, indent=0, ensure_ascii=False)
    print(len(fires), 'fires,', sum(bool(f['notes']) for f in fires), 'to check')


if __name__ == '__main__':
    main()
