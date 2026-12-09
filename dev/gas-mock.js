/* In-memory mock of the Google Apps Script services used by Code.gs.
 * Used for local testing only (Node tests + browser preview). Not deployed. */
(function (root) {
  var uid = 0;
  function nid(p) { uid++; return (p || 'id') + '_' + uid + '_' + Math.random().toString(36).slice(2, 8); }

  // ---------- Spreadsheet ----------
  function Sheet(name) { this.name = name; this.data = []; }
  Sheet.prototype.getName = function () { return this.name; };
  Sheet.prototype.getLastRow = function () {
    for (var i = this.data.length - 1; i >= 0; i--) if (this.data[i].some(function (v) { return v !== '' && v != null; })) return i + 1;
    return 0;
  };
  Sheet.prototype.getLastColumn = function () {
    var m = 0; this.data.forEach(function (r) { for (var j = r.length - 1; j >= 0; j--) if (r[j] !== '' && r[j] != null) { m = Math.max(m, j + 1); break; } }); return m;
  };
  Sheet.prototype.getMaxRows = function () { return 1000; };
  Sheet.prototype.setFrozenRows = function () { return this; };
  Sheet.prototype.deleteRow = function (i) { this.data.splice(i - 1, 1); };
  Sheet.prototype.getRange = function (r, c, nr, nc) { return new Range(this, r, c, nr || 1, nc || 1); };
  Sheet.prototype.getDataRange = function () { return new Range(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1)); };
  function Range(sh, r, c, nr, nc) { this.sh = sh; this.r = r; this.c = c; this.nr = nr; this.nc = nc; }
  Range.prototype.getValues = function () {
    var out = [];
    for (var i = 0; i < this.nr; i++) {
      var row = this.sh.data[this.r - 1 + i] || [];
      var o = [];
      for (var j = 0; j < this.nc; j++) { var v = row[this.c - 1 + j]; o.push(v == null ? '' : v); }
      out.push(o);
    }
    return out;
  };
  Range.prototype.setValues = function (vals) {
    if (vals.length !== this.nr || vals[0].length !== this.nc) throw new Error('setValues size mismatch');
    for (var i = 0; i < this.nr; i++) {
      var ri = this.r - 1 + i;
      while (this.sh.data.length <= ri) this.sh.data.push([]);
      for (var j = 0; j < this.nc; j++) this.sh.data[ri][this.c - 1 + j] = vals[i][j];
    }
    return this;
  };
  Range.prototype.setValue = function (v) { return this.setValues([[v]]); };
  Range.prototype.setNumberFormat = function () { return this; };
  Range.prototype.setFontWeight = function () { return this; };
  function SS() { this.sheets = {}; this.id = nid('ss'); }
  SS.prototype.getId = function () { return this.id; };
  SS.prototype.getSheetByName = function (n) { return this.sheets[n] || null; };
  SS.prototype.insertSheet = function (n) { return (this.sheets[n] = new Sheet(n)); };
  var activeSS = new SS();
  root.SpreadsheetApp = {
    getActiveSpreadsheet: function () { return activeSS; },
    openById: function () { return activeSS; },
    create: function () { return activeSS; },
    _ss: activeSS
  };

  // ---------- Properties / Lock / Session ----------
  var props = {};
  root.PropertiesService = { getScriptProperties: function () {
    return { getProperty: function (k) { return k in props ? props[k] : null; }, setProperty: function (k, v) { props[k] = String(v); } };
  } };
  var lockState = { held: false, count: 0 };
  root.LockService = { _state: lockState, getScriptLock: function () {
    return {
      tryLock: function () { if (lockState.held) return false; lockState.held = true; lockState.count++; return true; },
      waitLock: function () { lockState.held = true; lockState.count++; },
      releaseLock: function () { lockState.held = false; }
    };
  } };
  root.Session = { getScriptTimeZone: function () { return 'America/Vancouver'; } };

  // ---------- Utilities ----------
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function b64ToBytes(b64) {
    if (typeof Buffer !== 'undefined') return Array.from(Buffer.from(b64, 'base64'));
    var s = atob(b64), a = []; for (var i = 0; i < s.length; i++) a.push(s.charCodeAt(i)); return a;
  }
  function bytesToB64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] & 255); return btoa(s);
  }
  function Blob(bytes, mime, name) { this.bytes = bytes || []; this.mime = mime; this.name = name; }
  Blob.prototype.getBytes = function () { return this.bytes; };
  Blob.prototype.setName = function (n) { this.name = n; return this; };
  Blob.prototype.getName = function () { return this.name; };
  Blob.prototype.getContentType = function () { return this.mime; };
  root.Utilities = {
    getUuid: function () { return 'u' + nid('').replace(/_/g, '') + Math.random().toString(36).slice(2, 10); },
    formatDate: function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); },
    base64Decode: b64ToBytes,
    base64Encode: bytesToB64,
    newBlob: function (bytes, mime, name) { return new Blob(bytes, mime, name); }
  };

  // ---------- Drive ----------
  var files = {}, folders = {};
  function DFile(blob, parent) {
    this.id = nid('file'); this.name = blob.name; this.mime = blob.mime; this.bytes = blob.bytes;
    this.parent = parent; this.trashed = false; this.sharing = null; files[this.id] = this;
  }
  DFile.prototype.getId = function () { return this.id; };
  DFile.prototype.getName = function () { return this.name; };
  DFile.prototype.getUrl = function () { return 'https://drive.google.com/file/d/' + this.id + '/view'; };
  DFile.prototype.setSharing = function (a, p) { this.sharing = a + ':' + p; };
  DFile.prototype.setTrashed = function (t) { this.trashed = t; };
  DFile.prototype.getAs = function (mime) { return new Blob([37, 80, 68, 70], mime, this.name + '.pdf'); };
  DFile.prototype.dataUrl = function () { return 'data:' + this.mime + ';base64,' + bytesToB64(this.bytes); };
  function DFolder(name, parent) { this.id = nid('folder'); this.name = name; this.parent = parent; folders[this.id] = this; }
  DFolder.prototype.getId = function () { return this.id; };
  DFolder.prototype.setName = function (n) { this.name = n; return this; };
  DFolder.prototype.getName = function () { return this.name; };
  DFolder.prototype.createFolder = function (n) { return new DFolder(n, this); };
  DFolder.prototype.createFile = function (blob) { return new DFile(blob, this); };
  root.DriveApp = {
    Access: { ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' }, Permission: { VIEW: 'VIEW' },
    createFolder: function (n) { return new DFolder(n, null); },
    getFolderById: function (id) { if (!folders[id]) throw new Error('no folder'); return folders[id]; },
    getFileById: function (id) { if (!files[id]) throw new Error('no file'); return files[id]; },
    _files: files, _folders: folders
  };

  // ---------- Calendar ----------
  var events = {};
  function Ev(title, date, opts) {
    this.id = nid('ev') + '@google.com'; this.title = title; this.date = date; this.desc = (opts || {}).description || ''; this.reminders = [];
    events[this.id] = this;
  }
  Ev.prototype.getId = function () { return this.id; };
  Ev.prototype.setTitle = function (t) { this.title = t; };
  Ev.prototype.setAllDayDate = function (d) { this.date = d; };
  Ev.prototype.setDescription = function (d) { this.desc = d; };
  Ev.prototype.addPopupReminder = function (m) { this.reminders.push(m); };
  Ev.prototype.deleteEvent = function () { delete events[this.id]; };
  var cal = null;
  function Cal(name) { this.id = nid('cal'); this.name = name; }
  Cal.prototype.getId = function () { return this.id; };
  Cal.prototype.createAllDayEvent = function (t, d, o) { return new Ev(t, d, o); };
  Cal.prototype.getEventById = function (id) { return events[id] || null; };
  root.CalendarApp = {
    Color: { ORANGE: 'orange' },
    getCalendarById: function (id) { return cal && cal.id === id ? cal : null; },
    getCalendarsByName: function (n) { return cal && cal.name === n ? [cal] : []; },
    createCalendar: function (n) { cal = new Cal(n); return cal; },
    _events: events
  };

  // ---------- Docs ----------
  var docs = [];
  function chain() { var o = { setHeading: function () { return o; }, setBold: function () { return o; } }; return o; }
  root.DocumentApp = {
    ParagraphHeading: { HEADING1: 'H1', HEADING2: 'H2' },
    create: function (name) {
      var content = [];
      var f = new DFile(new Blob([], 'application/vnd.google-apps.document', name), null);
      var doc = {
        content: content,
        getId: function () { return f.id; },
        getBody: function () { return {
          appendParagraph: function (t) { content.push(t); return chain(); },
          appendTable: function (rows) { content.push(rows); return { getRow: function () { return { editAsText: function () { return chain(); } }; } }; }
        }; },
        saveAndClose: function () {}
      };
      docs.push(doc); return doc;
    },
    _docs: docs
  };

  // ---------- Html (doGet) ----------
  root.HtmlService = {
    XFrameOptionsMode: { ALLOWALL: 'ALLOWALL' },
    createHtmlOutputFromFile: function () { var o = { setTitle: function () { return o; }, addMetaTag: function () { return o; }, setXFrameOptionsMode: function () { return o; } }; return o; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
