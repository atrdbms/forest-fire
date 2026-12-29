/**
 * Fire points of the Amrabad circle from the public FSI fire portal, for the "FSI alerts" page in a browser.
 * The portal does not let other websites read it. Stand-alone script of the account of the modules, deployed as a
 * web app (execute as: me, access: anyone). It takes no input, reads only this portal and circle, and opens no Google file.
 *
 * Same rules as the ATR-DBMS app (FirePoints.java): the beat names come from the reserve's own beat map.
 */
var PORTAL = 'https://fsiforestfire.gov.in/FirePointSearch/Search';
var BEATS = 'https://raw.githubusercontent.com/atrdbms/atr-dbms/main/assets/map/beats.js';
var DAYS = 400, OUTSIDE = 2000;   // days shown; metres outside the map that still count as the nearest beat

function doGet() {
  var out;
  try { out = JSON.stringify(list()); } catch (e) { out = JSON.stringify({error: String(e.message || e)}); }
  return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.JSON);
}

/** The portal is asked at most once in 4 minutes, however many people have the page open. */
function list() {
  var cache = CacheService.getScriptCache(), saved = cache.get('fires');
  if (saved) return JSON.parse(saved);
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    saved = cache.get('fires');
    if (saved) return JSON.parse(saved);
    var now = new Date(), from = day(new Date(now.getTime() - DAYS * 864e5));
    // the portal shows 10 fire points a page unless asked for more
    var url = PORTAL + '?PageSize=100&FromDate=' + from + '&__Invariant=FromDate&ToDate=' + day(now) +
      '&__Invariant=ToDate&Source=Both&State=32&Circle=272&Division=';
    var fires = [], seen = {};
    for (var n = 1; n <= 30; n++) {
      var page = UrlFetchApp.fetch(n == 1 ? url : url + '&page=' + n).getContentText();
      parse(page, fires, seen);
      if (page.indexOf(';page=' + (n + 1) + '"') < 0 && page.indexOf('&page=' + (n + 1) + '"') < 0) break;
    }
    nameBeats(fires);
    fires.sort(function (a, b) { return (b.date + b.time).localeCompare(a.date + a.time); });
    var out = {checked: now.toISOString(), from: from, fires: fires};
    try { cache.put('fires', JSON.stringify(out), 240); } catch (e) { /* too large to keep: read again next time */ }
    return out;
  } finally { lock.releaseLock(); }
}

function day(d) { return Utilities.formatDate(d, 'Asia/Kolkata', 'yyyy-MM-dd'); }

/** Adds the fire points of one page to `out`; `seen` finds those listed already. */
function parse(page, out, seen) {
  var table = page.match(/<table[^>]*firepoint-search-dt[\s\S]*?<\/table>/i);
  if (!table) {
    if (page.indexOf('firepoint-search-dt') >= 0) return;   // no fire points: the portal leaves the table out
    throw new Error('The FSI portal page has changed');
  }
  var head = null;
  (table[0].match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || []).forEach(function (row) {
    var cells = row.match(/<t[hd](?:\s[^>]*)?>[\s\S]*?<\/t[hd]>/gi) || [];
    var text = cells.map(function (c) {
      return c.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    });
    if (/<th[\s>]/i.test(row)) { head = text.map(function (t) { return t.toLowerCase(); }); return; }
    if (!head || text.length < head.length) return;
    var r = {};
    head.forEach(function (h, i) { r[h] = text[i]; });
    if (!/^\d{4}-\d\d-\d\d$/.test(r['fire date']) || !/^-?[\d.]+$/.test(r.lat) || !/^-?[\d.]+$/.test(r.lon)) throw new Error('The FSI portal page has changed');
    if (!/AMA?RABAD/i.test(r.circle)) return;
    var key = [r['fire date'], r.time, r.lat, r.lon].join('|'), same = seen[key];
    if (same) {   // on a boundary the portal lists the fire once for each beat
      if (same.beat.split(' / ').indexOf(r.beat) < 0) same.beat += ' / ' + r.beat;
      return;
    }
    out.push(seen[key] = {date: r['fire date'], time: r.time, source: r.source || '', lat: r.lat, lon: r.lon, division: r.division || '', range: r.range || '', beat: r.beat});
  });
}

/** Names of places already looked up are kept, so the beat map is read only when there is a new fire. */
function nameBeats(fires) {
  var cache = CacheService.getScriptCache(), key = function (f) { return 'at ' + f.lat + ',' + f.lon; };
  var known = fires.length ? cache.getAll(fires.map(key)) : {}, fresh = {}, beats = null;
  fires.forEach(function (f) {
    var p = known[key(f)] ? JSON.parse(known[key(f)]) : null;
    if (!p) {
      if (!beats) {
        var js = UrlFetchApp.fetch(BEATS).getContentText();
        beats = JSON.parse(js.slice(js.indexOf('{'), js.lastIndexOf('}') + 1)).features;
      }
      p = nearest(beats, +f.lon, +f.lat) || {};
      fresh[key(f)] = JSON.stringify(p);
    }
    ['division', 'range', 'beat'].forEach(function (k) { if (p[k]) f[k] = p[k] + ' ' + k; });
  });
  if (Object.keys(fresh).length) cache.putAll(fresh, 21600);
}

function nearest(beats, x, y) {
  var best = null, away = OUTSIDE;
  for (var i = 0; i < beats.length; i++) {
    var g = beats[i].geometry, polygons = g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates], p = beats[i].properties;
    for (var j = 0; j < polygons.length; j++) {
      var rings = polygons[j], hole = false;
      for (var k = 1; k < rings.length; k++) hole = hole || inside(rings[k], x, y);
      if (!hole && inside(rings[0], x, y)) return {division: p.division, range: p.range, beat: p.beat};
      for (k = 0; k < rings.length; k++) {
        var m = metres(rings[k], x, y);
        if (m <= away) { away = m; best = {division: p.division, range: p.range, beat: p.beat}; }
      }
    }
  }
  return best;
}

function inside(r, x, y) {
  var odd = false;
  for (var i = 0, j = r.length - 1; i < r.length; j = i++)
    if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) odd = !odd;
  return odd;
}

function metres(r, x, y) {
  var kx = Math.cos(y * Math.PI / 180) * 111320, ky = 110574, best = Infinity;
  for (var i = 1; i < r.length; i++) {
    var ax = (r[i - 1][0] - x) * kx, ay = (r[i - 1][1] - y) * ky, dx = (r[i][0] - x) * kx - ax, dy = (r[i][1] - y) * ky - ay;
    var n = dx * dx + dy * dy, t = n ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / n)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
