/**
 * Reads the public "Fire Point Details" report of the TGFMIS portal for the Amarabad TR circle and matches it:
 * - division, range, section and beat come from the reserve's own beat map, by latitude and longitude, not from the portal;
 * - name, designation and place of working come from the Employee Database where the person is found there;
 * - "notes" says what a person should check. Dates and all other values stay as the portal has them.
 *
 * tgfmisFires() gives the list to importTgfmis() in tgfmis-import.gs.
 */
var PORTAL = 'https://fmis.telangana.gov.in/Fire/FPMIS/';
var BEAT_MAP = 'https://raw.githubusercontent.com/atrdbms/atr-dbms/main/assets/map/beats.js';
var APP_CONFIG = 'https://raw.githubusercontent.com/atrdbms/atr-dbms/main/app-config.json';
var KNOWN_NAMES = 'https://raw.githubusercontent.com/atrdbms/forest-fire/main/tools/tgfmis_names.json';
var FIRST_SEASON = 2027;   // earlier seasons were entered in the sheet by hand, with other fire IDs
var EDGE_METRES = 200, OUTSIDE_METRES = 2000;
var SHORT = {ABO: 'FBO'};   // designations the portal writes differently

function tgfmisFires() {
  var seasons = portalChoices({}, 'GetYear1', '', 'Year').filter(function (y) { return Number(y.value) >= FIRST_SEASON; }).slice(-2);
  if (!seasons.length) throw new Error('The portal lists no season from ' + FIRST_SEASON);
  var fires = [];
  seasons.forEach(function (y) { fires = fires.concat(readSeason(y.value)); });
  if (!fires.length) return fires;
  var beats = beatMap(), staff = employees(), known = JSON.parse(UrlFetchApp.fetch(KNOWN_NAMES).getContentText()), same = {};
  var spot = function (f) { return Number(f.lat).toFixed(4) + '|' + Number(f.lon).toFixed(4) + '|' + f.fireDate; };
  fires.forEach(function (f) {
    locate(f, beats);
    matchOfficer(f, staff, known);
    if (f.visitDate && f.visitDate < f.fireDate) f.notes.push('Visit date is before the fire date');
    if (f.lat && f.lon) same[spot(f)] = (same[spot(f)] || 0) + 1;
  });
  fires.forEach(function (f) { if (f.lat && f.lon && same[spot(f)] > 1) f.notes.push('Same place and date as another fire ID'); });
  return fires.sort(function (a, b) { return a.fireDate < b.fireDate ? -1 : a.fireDate > b.fireDate ? 1 : a.id - b.id; });
}

// ---------- portal ----------
function portalFetch(jar, url, options) {
  options = options || {};
  options.headers = {Cookie: Object.keys(jar).map(function (k) { return k + '=' + jar[k]; }).join('; ')};
  var r = UrlFetchApp.fetch(url, options), set = r.getAllHeaders()['Set-Cookie'] || [];
  [].concat(set).forEach(function (c) { var m = /^([^=]+)=([^;]*)/.exec(c); if (m) jar[m[1]] = m[2]; });
  return r;
}

function portalChoices(jar, method, known, category) {
  return JSON.parse(portalFetch(jar, PORTAL + 'Common/Protectionfire.asmx/' + method, {method: 'post', contentType: 'application/json',
    payload: JSON.stringify({knownCategoryValues: known, category: category})}).getContentText()).d;
}

function hiddenFields(page) {
  var out = {}, re = /<input type="hidden" name="([^"]+)"[^>]{0,200}?value="([^"]*)"/g, m;
  while ((m = re.exec(page))) out[m[1]] = m[2].replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(n); }).replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  return out;
}

/** The report of one season, as the Excel file ("data only") that its Export button gives. */
function seasonFile(season) {
  var jar = {}, form = PORTAL + 'Crystalfire/FirePointDetails.aspx', report = PORTAL + 'Crystalfire/RptFirePointDetails.aspx';
  var fields = hiddenFields(portalFetch(jar, form).getContentText()), c = 'ctl00$ctl00$ContentPlaceHolder1$MidContent$';
  var circle = portalChoices(jar, 'GetCirclesData1', 'Year:' + season + ';', 'Circle').filter(function (x) { return /^ama?rabad/i.test(x.name); })[0].value;
  fields[c + 'ddYear'] = season;
  fields[c + 'ddCircle'] = circle;
  ['ddDivision', 'ddRange', 'ddSection', 'ddBeat', 'txtDate'].forEach(function (k) { fields[c + k] = ''; });
  fields[c + 'btnretreive'] = 'Get Report';
  fields[c + 'ddYear_CascadingDropDown_ClientState'] = season + ':::' + season;
  fields[c + 'ddCircle_CascadingDropDown_ClientState'] = circle + ':::';
  portalFetch(jar, form, {method: 'post', payload: fields});
  fields = hiddenFields(portalFetch(jar, report).getContentText());
  fields.__EVENTTARGET = 'CrystalReportViewer1';
  fields.__EVENTARGUMENT = 'export';
  fields.exportformat = 'RecordToMSExcel';
  fields.isRange = 'all';
  return portalFetch(jar, report, {method: 'post', payload: fields}).getContent();
}

function readSeason(season) {
  for (var turn = 1; ; turn++) {
    try {
      return seasonRows(xlsRows(seasonFile(season)), season);
    } catch (e) {
      if (turn === 3) throw e;
      Utilities.sleep(turn * 10000);
    }
  }
}

function seasonRows(sheet, season) {
  var clean = function (v) { return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v == null ? '' : v; };
  // The portal can answer one visitor with the report another visitor just asked for, so the year is checked.
  if (!new RegExp('Year:\\s*' + season + '\\b').test(sheet[0].map(clean).join(' '))) throw new Error('The portal gave another year');
  var fires = [], area = 0, ids = {}, last = sheet.length - 1;
  for (var i = 2; i < last; i++) {
    var r = [];
    for (var c = 0; c < 18; c++) r.push(clean((sheet[i] || [])[c]));
    if (r[0] !== i - 1 || !/^ama?rabad/i.test(r[1]) || typeof r[8] !== 'number') throw new Error('The portal report has changed or is of another circle: row ' + i);
    if (ids[r[8]]) throw new Error('The portal report repeats a fire ID');
    ids[r[8]] = true;
    area += Number(r[13]) || 0;
    fires.push({year: Number(season), id: r[8], portal: {division: r[2], range: r[3], section: r[4], beat: r[5]}, lat: r[6], lon: r[7],
      fireDate: isoDate(r[9]), visitDate: isoDate(r[10]), occurred: r[11], type: r[12] === 'Select' ? '' : r[12], area: r[13], reason: r[14],
      name: r[16], designation: r[17], place: '', notes: []});
  }
  var total = last > 1 ? (sheet[last] || []).filter(function (v) { return typeof v === 'number'; })[0] || 0 : 0;
  if (Math.abs(total - area) > 0.05) throw new Error('The portal report is not complete: area ' + area + ', total ' + total);
  return fires;
}

function isoDate(text) {
  if (!text) return '';
  var m = /^(\d\d) ([A-Z][a-z]{2}) (\d{4})$/.exec(text), month = m ? 'JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[2]) / 3 + 1 : 0;
  if (!m || month < 1 || month % 1) throw new Error('Unexpected date in the portal report: ' + text);
  return m[3] + '-' + ('0' + month).slice(-2) + '-' + m[1];
}

/** The first sheet of an old Excel file (.xls) as rows of text and numbers. */
function xlsRows(content) {
  var d = new Uint8Array(content), v = new DataView(d.buffer), out = [], strings = [];
  if (d.length < 512 || v.getUint32(0) !== 0xD0CF11E0) throw new Error('The portal gave no Excel file');
  var size = 1 << v.getUint16(30, true), fat = [], at = function (sector) { return (sector + 1) * size; };
  for (var i = 0; i < 109; i++) {
    var s = v.getInt32(76 + 4 * i, true);
    if (s >= 0) for (var j = 0; j < size / 4; j++) fat.push(v.getInt32(at(s) + 4 * j, true));
  }
  var chain = function (s) {
    var parts = [], n = 0, sectors = [];
    for (; s >= 0 && sectors.length <= fat.length; s = fat[s]) sectors.push(s);
    parts = new Uint8Array(sectors.length * size);
    sectors.forEach(function (x) { parts.set(d.subarray(at(x), at(x) + size), n); n += size; });
    return parts;
  };
  var dir = chain(v.getInt32(48, true)), dv = new DataView(dir.buffer), book = null;
  for (var e = 0; e < dir.length; e += 128) {
    var name = '';
    for (var k = 0; k < dv.getUint16(e + 64, true) - 2; k += 2) name += String.fromCharCode(dv.getUint16(e + k, true));
    if (name.toLowerCase() === 'workbook' && dv.getUint32(e + 120, true) >= 4096) book = chain(dv.getInt32(e + 116, true)).slice(0, dv.getUint32(e + 120, true));
  }
  if (!book) throw new Error('The portal gave an Excel file without a sheet');
  var b = new DataView(book.buffer), sheets = 0;
  var put = function (row, col, value) { while (out.length <= row) out.push([]); out[row][col] = value; };
  var rk = function (p) {
    var n = b.getInt32(p, true), x;
    if (n & 2) x = n >> 2;
    else { var t = new DataView(new ArrayBuffer(8)); t.setInt32(4, n & ~3, true); x = t.getFloat64(0, true); }
    return n & 1 ? x / 100 : x;
  };
  for (var p = 0; p + 4 <= book.length;) {
    var type = b.getUint16(p, true), len = b.getUint16(p + 2, true), q = p + 4;
    p = q + len;
    if (type === 0x809) { if (++sheets > 2) break; }   // the workbook itself, then its first sheet
    else if (type === 0xFC) {
      var blocks = [[q, q + len]];
      while (p + 4 <= book.length && b.getUint16(p, true) === 0x3C) { blocks.push([p + 4, p + 4 + b.getUint16(p + 2, true)]); p = blocks[blocks.length - 1][1]; }
      strings = sharedStrings(b, blocks);
    } else if (type === 0xFD) put(b.getUint16(q, true), b.getUint16(q + 2, true), strings[b.getUint32(q + 6, true)]);
    else if (type === 0x203) put(b.getUint16(q, true), b.getUint16(q + 2, true), b.getFloat64(q + 6, true));
    else if (type === 0x27E) put(b.getUint16(q, true), b.getUint16(q + 2, true), rk(q + 6));
    else if (type === 0xBD) for (var m = 0; m < (len - 6) / 6; m++) put(b.getUint16(q, true), b.getUint16(q + 2, true) + m, rk(q + 6 + 6 * m));
    else if (type === 0x204) {
      var text = '', wide = book[q + 8] & 1;
      for (var h = 0; h < b.getUint16(q + 6, true); h++) text += String.fromCharCode(wide ? b.getUint16(q + 9 + 2 * h, true) : book[q + 9 + h]);
      put(b.getUint16(q, true), b.getUint16(q + 2, true), text);
    }
  }
  if (!out.length) throw new Error('The portal gave an empty Excel file');
  return out;
}

/** The text table of the file. A text can go on in the next block, which then starts with a new width flag. */
function sharedStrings(b, blocks) {
  var n = 0, p = blocks[0][0] + 8, count = b.getUint32(blocks[0][0] + 4, true), out = [];
  var next = function () { if (p >= blocks[n][1]) { n++; p = blocks[n][0]; return true; } return false; };
  var skip = function (size) { while (size > 0) { next(); var step = Math.min(size, blocks[n][1] - p); p += step; size -= step; } };
  while (out.length < count) {
    next();
    var chars = b.getUint16(p, true), flags = b.getUint8(p + 2), text = [], extra = 0;
    p += 3;
    if (flags & 8) { extra += 4 * b.getUint16(p, true); p += 2; }
    if (flags & 4) { extra += b.getUint32(p, true); p += 4; }
    var wide = flags & 1;
    while (chars--) {
      if (next()) wide = b.getUint8(p++) & 1;
      text.push(String.fromCharCode(wide ? b.getUint16(p, true) : b.getUint8(p)));
      p += wide ? 2 : 1;
    }
    skip(extra);
    out.push(text.join(''));
  }
  return out;
}

// ---------- place on the beat map ----------
function beatMap() {
  var js = UrlFetchApp.fetch(BEAT_MAP).getContentText(), beats = [];
  JSON.parse(js.slice(js.indexOf('{'), js.lastIndexOf('}') + 1)).features.forEach(function (f) {
    (f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates]).forEach(function (rings) {
      var xs = rings[0].map(function (c) { return c[0]; }), ys = rings[0].map(function (c) { return c[1]; });
      beats.push({at: f.properties, rings: rings, box: [Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs), Math.max.apply(null, ys)]});
    });
  });
  return beats;
}

function insideRing(ring, x, y) {
  for (var odd = false, i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    var a = ring[j], b = ring[i];
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) odd = !odd;
  }
  return odd;
}

function metresToRing(ring, x, y) {
  var kx = Math.cos(y * Math.PI / 180) * 111320, ky = 110574, best = Infinity;
  for (var i = 1; i < ring.length; i++) {
    var ax = (ring[i - 1][0] - x) * kx, ay = (ring[i - 1][1] - y) * ky, dx = (ring[i][0] - x) * kx - ax, dy = (ring[i][1] - y) * ky - ay;
    var n = dx * dx + dy * dy, t = n ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / n)) : 0;
    best = Math.min(best, Math.sqrt(Math.pow(ax + t * dx, 2) + Math.pow(ay + t * dy, 2)));
  }
  return best;
}

function locate(fire, beats) {
  var keys = ['division', 'range', 'section', 'beat'], best = null, near = 0.03;   // degrees, more than OUTSIDE_METRES
  if (typeof fire.lat === 'number' && typeof fire.lon === 'number') {
    if (fire.lat > 60 && fire.lon < 30) {
      var swap = fire.lat;
      fire.lat = fire.lon;
      fire.lon = swap;
      fire.notes.push('Latitude and longitude were interchanged in TGFMIS');
    }
    var x = fire.lon, y = fire.lat;
    beats.some(function (b) {
      if (x < b.box[0] - near || x > b.box[2] + near || y < b.box[1] - near || y > b.box[3] + near) return false;
      var within = insideRing(b.rings[0], x, y) && !b.rings.slice(1).some(function (hole) { return insideRing(hole, x, y); });
      var away = within ? 0 : Math.min.apply(null, b.rings.map(function (r) { return metresToRing(r, x, y); }));
      if (!best || away < best.away) best = {away: away, at: b.at};
      return within;
    });
    if (best && best.away <= OUTSIDE_METRES) {
      keys.forEach(function (k) { fire[k] = best.at[k]; });
      if (best.away > EDGE_METRES) fire.notes.push(Math.round(best.away) + ' m outside the beat map; nearest beat taken');
      return;
    }
    fire.notes.push('Outside the beat map; division, range, section and beat are as in TGFMIS');
  } else fire.notes.push('No latitude and longitude in TGFMIS');
  keys.forEach(function (k) { fire[k] = fire.portal[k]; });
}

// ---------- officer ----------
function employees() {
  var url = JSON.parse(UrlFetchApp.fetch(APP_CONFIG).getContentText()).employeeApiUrl;
  var d = JSON.parse(UrlFetchApp.fetch(url, {method: 'post', contentType: 'text/plain', payload: '{"action":"getDirectory"}'}).getContentText());
  if (!d.ok || d.data.employees.length < 50) throw new Error('The Employee Database did not answer');
  return d.data.employees;
}

function nameWords(name) {
  return name.toLowerCase().replace(/[^a-z ]/g, ' ').trim().replace(/^(sri|smt|shri|kum)\b|\b(fbo|fso|fro|abo|dyro)$/g, ' ').split(' ').filter(String);
}

function nameKey(name) { return nameWords(name).join(''); }

function rangeKey(text) { return text.toLowerCase().replace(/^wlm/, '').replace(/[^a-z]/g, ''); }

/** "G. Kiran Kumar" and "B. Kiran Kumar" are two people; "Kiran Kumar" can be either. */
function initialsAgree(a, b) {
  var first = function (n) { return nameWords(n).filter(function (w) { return w.length === 1; }); };
  a = first(a); b = first(b);
  return !a.length || !b.length || a.some(function (w) { return b.indexOf(w) >= 0; });
}

/** Likeness of two texts from 0 to 1: twice the letters in common blocks, longest block first, by their total length. */
function likeness(a, b) {
  var common = function (a, b) {
    var n = 0, x = 0, y = 0, before = [];
    for (var i = 0; i < a.length; i++) {
      var row = [];
      for (var j = 0; j < b.length; j++) if (a[i] === b[j]) {
        row[j] = (before[j - 1] || 0) + 1;
        if (row[j] > n) { n = row[j]; x = i - n + 1; y = j - n + 1; }
      }
      before = row;
    }
    return n ? n + common(a.slice(0, x), b.slice(0, y)) + common(a.slice(x + n), b.slice(y + n)) : 0;
  };
  return a.length + b.length ? 2 * common(a, b) / (a.length + b.length) : 1;
}

/** The employee for a name as typed in the portal, or null when nobody or more than one person fits. */
function findEmployee(name, desig, range, staff, known) {
  var k = nameKey(name), near = rangeKey(range);
  var one = function (test) { var f = staff.filter(test); return f.length === 1 ? f[0] : null; };
  var exact = function (e) { return nameKey(e.name) === k; };
  if (staff.some(exact)) return one(exact) || one(function (e) { return exact(e) && e.desig === desig; });
  var old = known[[k, desig, near].join('|')];
  if (old) {   // the same name was typed in an earlier season and the officer is known
    return one(function (e) { return e.name.trim() === old; }) || one(function (e) { return e.name.trim() === old && e.desig === desig; });
  }
  var here = staff.filter(function (e) { return e.desig === desig && rangeKey(e.range) === near; });
  var words = nameWords(name).filter(function (w) { return w.length > 1; });
  var part = here.filter(function (e) {
    var mine = nameWords(e.name);
    return words.length && initialsAgree(name, e.name)
      && (words.every(function (w) { return mine.indexOf(w) >= 0; }) || words.join('').length > 5 && nameKey(e.name).indexOf(words.join('')) >= 0);
  });
  if (part.length) return part.length === 1 ? part[0] : null;
  var score = here.map(function (e) { return {e: e, n: likeness(k, nameKey(e.name))}; }).sort(function (a, b) { return b.n - a.n; });
  var sure = score.length && score[0].n >= 0.88 && (score.length === 1 || score[0].n - score[1].n >= 0.1);
  return sure && initialsAgree(name, score[0].e.name) ? score[0].e : null;
}

function matchOfficer(fire, staff, known) {
  var typed = fire.name, desig = SHORT[String(fire.designation).toUpperCase()] || fire.designation;
  if (!typed) return;
  var e = findEmployee(typed, desig, fire.portal.range, staff, known);
  fire.portal.name = typed;
  fire.designation = e ? e.desig : desig;
  if (!e) return void fire.notes.push('Officer not found in the Employee Database: name as in TGFMIS');
  fire.name = e.name.trim();
  [['beat', 'Beat'], ['section', 'Section'], ['range', 'Range'], ['division', 'Division']].some(function (p) {
    if (e[p[0]]) fire.place = new RegExp(p[1] + '$').test(e[p[0]]) ? e[p[0]] : e[p[0]] + ' ' + p[1];
    return fire.place;
  });
}
