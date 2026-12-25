/**
 * Puts the TGFMIS fire records into this sheet (tab FFMS-details). Bound to the FFMIS Google Sheet, account of the modules.
 *
 * The records come from tgfmis.json, which .github/workflows/tgfmis-fires.yml in atrdbms/forest-fire reads from the
 * portal and matches with the beat map and the Employee Database (tools/tgfmis_fires.py).
 *
 * - A new fire is added below the last record. A fire already in the sheet (same year and ID, or same place and date) is
 *   not added again.
 * - When TGFMIS changes a fire later (it was attended, the area was corrected), only the changed cells are written, so a
 *   correction made by hand in the sheet stays.
 * - Nothing is ever deleted. The tab "TGFMIS import" lists every imported fire and what to check.
 *
 * Set up once: run setup().
 */
var SOURCE = 'https://raw.githubusercontent.com/atrdbms/forest-fire/tgfmis-data/tgfmis.json';
var RECORDS = 'FFMS-details', PLACES = 'Place of working', LOG = 'TGFMIS import';
var TYPE_COLUMN = 17;   // Q: "Type". Column P (Place of working) fills itself and is never written.
var FIELDS = ['year', 'id', 'division', 'range', 'section', 'beat', 'lat', 'lon', 'fireDate', 'visitDate', 'occurred', 'area',
  'reason', 'name', 'designation'];   // columns A to O
var LOG_HEAD = ['Year', 'Fire ID', 'Fire date', 'To check', 'Name in TGFMIS', 'Beat in TGFMIS', 'Last change', 'Values from TGFMIS'];

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'importTgfmis') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('importTgfmis').timeBased().everyMinutes(30).create();
  importTgfmis();
}

function importTgfmis() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var data = JSON.parse(UrlFetchApp.fetch(SOURCE + '?t=' + Date.now()).getContentText());
    var book = SpreadsheetApp.getActiveSpreadsheet(), sheet = book.getSheetByName(RECORDS);
    var head = sheet.getRange(1, 1, 1, TYPE_COLUMN).getValues()[0].map(function (h) { return String(h).toLowerCase().replace(/[^a-z]/g, ''); });
    ['year', 'fireid', 'division', 'range', 'section', 'beat', 'lat', 'long', 'firedate', 'visitdate', 'fireoccur', 'area', 'reason', 'name',
      'designation', 'placeofwork'].forEach(function (name, i) {
      if (head[i].indexOf(name) !== 0) throw new Error('Column ' + (i + 1) + ' of ' + RECORDS + ' is not "' + name + '". Nothing was changed.');
    });
    if (!head[TYPE_COLUMN - 1]) sheet.getRange(1, TYPE_COLUMN).setValue('Type');
    else if (head[TYPE_COLUMN - 1] !== 'type') throw new Error('Column ' + TYPE_COLUMN + ' of ' + RECORDS + ' is in use. Nothing was changed.');

    var zone = book.getSpreadsheetTimeZone();
    var rows = sheet.getRange(1, 1, sheet.getMaxRows(), FIELDS.length).getValues(), last = 1, byId = {}, byPlace = {};
    rows.forEach(function (r, i) {
      if (!i || r[1] === '' && r[2] === '') return;
      last = i + 1;
      byId[r[0] + '|' + r[1]] = i + 1;
      byPlace[placeKey(r[6], r[7], r[8] instanceof Date ? Utilities.formatDate(r[8], zone, 'yyyy-MM-dd') : '')] = i + 1;
    });
    var log = book.getSheetByName(LOG) || newLog(book), logged = {};
    log.getRange(1, 1, log.getLastRow(), LOG_HEAD.length).getValues().forEach(function (r, i) {
      if (i) logged[r[0] + '|' + r[1]] = {row: i + 1, check: r[3], saved: r[7]};
    });

    var added = [], addedLog = [], changed = 0, now = Utilities.formatDate(new Date(), zone, 'dd-MM-yyyy HH:mm');
    data.fires.forEach(function (f) {
      var id = f.year + '|' + f.id, values = FIELDS.map(function (k) { return safe(f[k]); }).concat(safe(f.type));
      var row = byId[id] || byPlace[placeKey(f.lat, f.lon, f.fireDate)], old = logged[id];
      var entry = [f.year, f.id, f.fireDate, f.notes.join('. '), safe(f.portal.name), safe(f.portal.beat), now, JSON.stringify(values)];
      if (!row && !old) {
        added.push(values);
        addedLog.push(entry);
      } else if (!old) {   // the fire was entered by hand before: fill only its empty cells
        var mine = rows[row - 1];
        values.slice(0, FIELDS.length).forEach(function (v, c) { if (v !== '' && mine[c] === '') write(sheet, row, c, v); });
        if (values[FIELDS.length] !== '' && sheet.getRange(row, TYPE_COLUMN).getValue() === '') write(sheet, row, FIELDS.length, values[FIELDS.length]);
        addedLog.push(entry);
      } else if (old.saved !== entry[7] || String(old.check) !== entry[3]) {
        var before = JSON.parse(old.saved);
        // No row: a person deleted the record from the sheet. It stays deleted.
        if (row) values.forEach(function (v, c) { if (c > 1 && v !== before[c]) write(sheet, row, c, v); });
        log.getRange(old.row, 1, 1, entry.length).setValues([entry]);
        changed++;
      }
    });

    if (added.length) {
      var first = last + 1, missing = first + added.length - 1 - sheet.getMaxRows();
      if (missing > 0) sheet.insertRowsAfter(sheet.getMaxRows(), missing);
      sheet.getRange(last, 1, 1, TYPE_COLUMN).copyFormatToRange(sheet, 1, TYPE_COLUMN, first, first + added.length - 1);
      sheet.getRange(first, 9, added.length, 2).setNumberFormat('dd/MM/yyyy');
      sheet.getRange(first, 1, added.length, FIELDS.length).setValues(added.map(function (v) { return v.slice(0, FIELDS.length); }));
      sheet.getRange(first, TYPE_COLUMN, added.length, 1).setValues(added.map(function (v) { return [v[FIELDS.length]]; }));
    }
    if (addedLog.length) log.getRange(log.getLastRow() + 1, 1, addedLog.length, LOG_HEAD.length).setValues(addedLog);
    addPlaces(book, data.fires);
    console.log(added.length + ' added, ' + changed + ' changed, portal read ' + data.checked);
  } finally {
    lock.releaseLock();
  }
}

/** Column c counts from 0 in the order of FIELDS; the one after FIELDS is Type. */
function write(sheet, row, c, value) {
  var cell = sheet.getRange(row, c === FIELDS.length ? TYPE_COLUMN : c + 1);
  if (c === 8 || c === 9) cell.setNumberFormat('dd/MM/yyyy');
  cell.setValue(value);
}

/** An officer who has no place yet in the tab "Place of working" gets the one of the Employee Database. */
function addPlaces(book, fires) {
  var tab = book.getSheetByName(PLACES), have = {}, more = [];
  tab.getRange(1, 1, tab.getLastRow(), 2).getValues().forEach(function (r) { have[r[0] + '|' + r[1]] = true; });
  fires.forEach(function (f) {
    var k = f.name + '|' + f.designation;
    if (f.place && !have[k]) { have[k] = true; more.push([safe(f.name), safe(f.designation), safe(f.place)]); }
  });
  if (more.length) tab.getRange(tab.getLastRow() + 1, 1, more.length, 3).setValues(more);
}

function newLog(book) {
  var log = book.insertSheet(LOG, book.getSheets().length);
  log.getRange(1, 1, 1, LOG_HEAD.length).setValues([LOG_HEAD]).setFontWeight('bold');
  log.getRange('C:C').setNumberFormat('dd/MM/yyyy');
  log.getRange('G:H').setNumberFormat('@');
  log.setFrozenRows(1);
  return log;
}

function placeKey(lat, lon, day) {
  return day && lat !== '' && lon !== '' ? Number(lat).toFixed(4) + '|' + Number(lon).toFixed(4) + '|' + day : 'none';
}

/** Text typed in the portal must not become a formula. */
function safe(v) {
  return typeof v === 'string' ? v.replace(/^[=+@-]+/, '').trim() : v == null ? '' : v;
}
