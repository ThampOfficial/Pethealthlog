/**
 * สมุดสุขภาพสัตว์เลี้ยง (Pet Health Log)
 * Google Apps Script + Google Sheet + Google Drive + Google Calendar
 *
 * วิธีติดตั้งดูที่ README.md
 */

var APP_TITLE = 'สมุดสุขภาพสัตว์เลี้ยง';
var ROOT_FOLDER_NAME = 'Pet Health Log';
var CAL_NAME = 'สัตว์เลี้ยง';
var MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

var SCHEMA = {
  Pets: ['id', 'name', 'species', 'speciesOther', 'breed', 'sex', 'birthDate', 'color',
    'microchipNo', 'microchipDate', 'microchipSite', 'neutered', 'neuteredDate',
    'allergies', 'conditions', 'notes', 'photoId', 'status', 'archivedReason', 'archivedDate',
    'createdAt', 'updatedAt'],
  Vaccines: ['id', 'petId', 'name', 'date', 'dueDate', 'clinic', 'batchNo', 'cost', 'notes',
    'files', 'calEventId', 'createdAt', 'updatedAt'],
  Meds: ['id', 'petId', 'category', 'name', 'date', 'dueDate', 'dose', 'cost', 'notes',
    'files', 'calEventId', 'createdAt', 'updatedAt'],
  Visits: ['id', 'petId', 'date', 'clinic', 'vet', 'reason', 'diagnosis', 'treatment', 'cost',
    'dueDate', 'notes', 'files', 'calEventId', 'createdAt', 'updatedAt'],
  Weights: ['id', 'petId', 'date', 'kg', 'notes', 'createdAt', 'updatedAt'],
  Photos: ['id', 'petId', 'fileId', 'caption', 'date', 'createdAt', 'updatedAt'],
  Lists: ['id', 'type', 'name', 'createdAt', 'updatedAt']
};

var DUE_TABLES = { Vaccines: true, Meds: true, Visits: true };
var JSON_FIELDS = { files: true };
var NUM_FIELDS = { cost: true, kg: true };
var MED_CATS = { deworm: 'ถ่ายพยาธิ', flea: 'เห็บหมัด', other: 'ยาอื่นๆ' };

/* ---------------- Web app ---------------- */

function doGet() {
  setup_();
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle(APP_TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** รันครั้งแรกจาก editor เพื่อกดอนุญาตสิทธิ์ (Sheet / Drive / Calendar / Docs) */
function setup() {
  setup_();
  getRootFolder_();
  getCalendar_();
  return 'ตั้งค่าเรียบร้อย';
}

/* ---------------- Public API (google.script.run) ---------------- */

function api_getAll() {
  setup_();
  var out = { today: today_() };
  Object.keys(SCHEMA).forEach(function (t) { out[t] = readTable_(t); });
  return out;
}

function api_save(table, rec) {
  assertTable_(table);
  return withLock_(function () {
    rec = clean_(table, rec || {});
    validate_(table, rec);
    var rows = readTable_(table);
    var existing = null;
    for (var i = 0; i < rows.length; i++) if (rows[i].id === rec.id) existing = rows[i];
    var now = new Date().toISOString();
    if (existing) {
      // keep server-owned fields
      rec.createdAt = existing.createdAt;
      rec.calEventId = existing.calEventId || '';
      if (table === 'Pets') {
        rec.status = existing.status || 'active';
        rec.archivedReason = existing.archivedReason || '';
        rec.archivedDate = existing.archivedDate || '';
      }
    } else {
      rec.createdAt = now;
      if (table === 'Pets') rec.status = 'active';
      if (DUE_TABLES[table]) rec.calEventId = '';
    }
    rec.updatedAt = now;
    writeRecord_(table, rec);

    if (table === 'Pets') {
      renamePetFolder_(rec);
      if (existing && existing.name !== rec.name) resyncPet_(rec.id);
    }
    if (DUE_TABLES[table]) {
      syncGroup_(table, rec.petId, groupKey_(table, rec));
      if (existing && groupKey_(table, existing) !== groupKey_(table, rec)) {
        syncGroup_(table, existing.petId, groupKey_(table, existing));
      }
    }
    if (table === 'Vaccines' || table === 'Meds') rememberName_(table, rec);
    return api_getAll();
  });
}

function api_delete(table, id) {
  assertTable_(table);
  if (table === 'Pets') throw new Error('ลบสัตว์ไม่ได้ ใช้ "ย้ายไปคลัง" แทน');
  return withLock_(function () {
    var rec = findById_(table, id);
    if (!rec) return api_getAll();
    if (rec.calEventId) deleteEvent_(rec.calEventId);
    (rec.files || []).forEach(function (f) { trashFile_(f.id); });
    if (table === 'Photos' && rec.fileId) trashFile_(rec.fileId);
    deleteRecord_(table, id);
    if (DUE_TABLES[table]) syncGroup_(table, rec.petId, groupKey_(table, rec));
    return api_getAll();
  });
}

function api_archivePet(id, reason) {
  return withLock_(function () {
    var pet = findById_('Pets', id);
    if (!pet) throw new Error('ไม่พบสัตว์');
    pet.status = 'archived';
    pet.archivedReason = String(reason || '').slice(0, 200);
    pet.archivedDate = today_();
    pet.updatedAt = new Date().toISOString();
    writeRecord_('Pets', pet);
    resyncPet_(id);
    return api_getAll();
  });
}

function api_restorePet(id) {
  return withLock_(function () {
    var pet = findById_('Pets', id);
    if (!pet) throw new Error('ไม่พบสัตว์');
    pet.status = 'active';
    pet.archivedReason = '';
    pet.archivedDate = '';
    pet.updatedAt = new Date().toISOString();
    writeRecord_('Pets', pet);
    resyncPet_(id);
    return api_getAll();
  });
}

/** อัปโหลดไฟล์ (base64) เข้าโฟลเดอร์ของสัตว์ใน Drive */
function api_upload(petId, petName, fileName, mime, base64) {
  if (!/^(image\/(jpeg|png|webp|gif|heic|heif)|application\/pdf)$/.test(mime || '')) {
    throw new Error('รองรับเฉพาะรูปภาพหรือ PDF');
  }
  var bytes = Utilities.base64Decode(base64);
  if (bytes.length > MAX_UPLOAD_BYTES) throw new Error('ไฟล์ใหญ่เกิน 15 MB');
  var folder = getPetFolder_(petId, petName);
  var blob = Utilities.newBlob(bytes, mime, safeName_(fileName));
  var file = folder.createFile(blob);
  share_(file);
  return { id: file.getId(), name: file.getName(), mime: mime, url: file.getUrl() };
}

/** ลบไฟล์ที่อัปแล้วแต่ไม่ได้บันทึก (กดยกเลิกฟอร์ม) */
function api_trashFiles(ids) {
  (ids || []).forEach(function (id) { trashFile_(id); });
  return true;
}

/** สร้าง PDF สมุดวัคซีน (ผ่าน Google Docs เพื่อให้ฟอนต์ไทยถูกต้อง) */
function api_exportVaccinePdf(petId) {
  var pet = findById_('Pets', petId);
  if (!pet) throw new Error('ไม่พบสัตว์');
  var vacc = readTable_('Vaccines').filter(function (r) { return r.petId === petId; })
    .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  var meds = readTable_('Meds').filter(function (r) { return r.petId === petId; })
    .sort(function (a, b) { return a.date < b.date ? -1 : 1; });

  var doc = DocumentApp.create('สมุดวัคซีน - ' + pet.name);
  var body = doc.getBody();
  body.appendParagraph('สมุดวัคซีน: ' + pet.name).setHeading(DocumentApp.ParagraphHeading.HEADING1);
  body.appendParagraph('พิมพ์เมื่อ ' + thDate_(today_()));
  var info = [
    ['ชนิด', speciesLabel_(pet)],
    ['สายพันธุ์', pet.breed || '-'],
    ['เพศ', sexLabel_(pet.sex)],
    ['วันเกิด', pet.birthDate ? thDate_(pet.birthDate) : '-'],
    ['สี/ลักษณะ', pet.color || '-'],
    ['ไมโครชิป', pet.microchipNo ? (pet.microchipNo + (pet.microchipDate ? ' (ฝัง ' + thDate_(pet.microchipDate) + ')' : '')) : '-'],
    ['ทำหมัน', neuterLabel_(pet)],
    ['แพ้ยา', pet.allergies || '-'],
    ['โรคประจำตัว', pet.conditions || '-']
  ];
  body.appendTable(info);
  body.appendParagraph('ประวัติวัคซีน').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  var vt = [['วันที่ฉีด', 'วัคซีน', 'Lot/Batch', 'คลินิก', 'ครบกำหนดครั้งถัดไป']];
  vacc.forEach(function (v) {
    vt.push([thDate_(v.date), v.name || '', v.batchNo || '', v.clinic || '', v.dueDate ? thDate_(v.dueDate) : '']);
  });
  if (vt.length === 1) vt.push(['-', 'ยังไม่มีข้อมูล', '', '', '']);
  styleHeader_(body.appendTable(vt));
  body.appendParagraph('ยาถ่ายพยาธิ / เห็บหมัด / ยาอื่นๆ').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  var mt = [['วันที่', 'ประเภท', 'ชื่อยา', 'ขนาด', 'ครั้งถัดไป']];
  meds.forEach(function (m) {
    mt.push([thDate_(m.date), MED_CATS[m.category] || 'ยาอื่นๆ', m.name || '', m.dose || '', m.dueDate ? thDate_(m.dueDate) : '']);
  });
  if (mt.length === 1) mt.push(['-', 'ยังไม่มีข้อมูล', '', '', '']);
  styleHeader_(body.appendTable(mt));
  doc.saveAndClose();

  var docFile = DriveApp.getFileById(doc.getId());
  var pdf = docFile.getAs('application/pdf');
  var name = 'สมุดวัคซีน_' + safeName_(pet.name) + '_' + today_() + '.pdf';
  pdf.setName(name);
  var file = getPetFolder_(petId, pet.name).createFile(pdf);
  share_(file);
  docFile.setTrashed(true);
  return { id: file.getId(), name: name, url: file.getUrl() };
}

/* ---------------- Calendar ---------------- */

function groupKey_(table, rec) {
  if (table === 'Visits') return 'visit';
  return String(rec.name || '').trim().toLowerCase();
}

/** ในกลุ่มเดียวกัน (สัตว์ตัวเดียวกัน + ชื่อวัคซีน/ยาเดียวกัน) นับเฉพาะรายการล่าสุด
 *  รายการเก่ากว่าจะถูกลบนัดในปฏิทินออก */
function syncGroup_(table, petId, key) {
  var pet = findById_('Pets', petId);
  var rows = readTable_(table).filter(function (r) {
    return r.petId === petId && groupKey_(table, r) === key;
  });
  rows.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return a.createdAt < b.createdAt ? 1 : -1;
  });
  rows.forEach(function (r, i) {
    var want = i === 0 && r.dueDate && pet && pet.status !== 'archived';
    var before = r.calEventId || '';
    if (want) {
      r.calEventId = upsertEvent_(table, r, pet) || '';
    } else if (r.calEventId) {
      deleteEvent_(r.calEventId);
      r.calEventId = '';
    }
    if (before !== r.calEventId) writeRecord_(table, r);
  });
}

function resyncPet_(petId) {
  Object.keys(DUE_TABLES).forEach(function (table) {
    var keys = {};
    readTable_(table).forEach(function (r) { if (r.petId === petId) keys[groupKey_(table, r)] = true; });
    Object.keys(keys).forEach(function (k) { syncGroup_(table, petId, k); });
  });
}

function eventTitle_(table, r, pet) {
  var icon = table === 'Vaccines' ? '💉' : table === 'Meds' ? '💊' : '🩺';
  var what = table === 'Visits' ? 'นัดหมอ' + (r.clinic ? ' ' + r.clinic : '') : r.name;
  return icon + ' ' + pet.name + ': ' + what;
}

function upsertEvent_(table, r, pet) {
  var cal = getCalendar_();
  if (!cal) return r.calEventId || '';
  var title = eventTitle_(table, r, pet);
  var date = parseDate_(r.dueDate);
  var desc = 'จาก' + APP_TITLE + '\nครั้งก่อน: ' + thDate_(r.date) + (r.notes ? '\n' + r.notes : '');
  var ev = null;
  if (r.calEventId) {
    try { ev = cal.getEventById(r.calEventId); } catch (e) { ev = null; }
  }
  if (ev) {
    ev.setTitle(title);
    ev.setAllDayDate(date);
    ev.setDescription(desc);
    return ev.getId();
  }
  ev = cal.createAllDayEvent(title, date, { description: desc });
  try {
    ev.addPopupReminder(7 * 24 * 60); // 7 วันก่อน
    ev.addPopupReminder(15 * 60);     // เย็นวันก่อน (9 โมงเช้าวันก่อนหน้า)
  } catch (e) { /* ignore */ }
  return ev.getId();
}

function deleteEvent_(id) {
  if (!id) return;
  try {
    var cal = getCalendar_();
    var ev = cal && cal.getEventById(id);
    if (ev) ev.deleteEvent();
  } catch (e) { /* event already gone */ }
}

function getCalendar_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('calendarId');
  var cal = null;
  try {
    if (id) cal = CalendarApp.getCalendarById(id);
    if (!cal) {
      var list = CalendarApp.getCalendarsByName(CAL_NAME);
      cal = list && list.length ? list[0] : CalendarApp.createCalendar(CAL_NAME, { color: CalendarApp.Color.ORANGE });
      props.setProperty('calendarId', cal.getId());
    }
  } catch (e) {
    return null;
  }
  return cal;
}

/* ---------------- Drive ---------------- */

function getRootFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('rootFolderId');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* recreate */ }
  }
  var f = DriveApp.createFolder(ROOT_FOLDER_NAME);
  props.setProperty('rootFolderId', f.getId());
  return f;
}

function getPetFolder_(petId, nameHint) {
  if (!/^[\w-]{4,60}$/.test(petId || '')) throw new Error('petId ไม่ถูกต้อง');
  var props = PropertiesService.getScriptProperties();
  var key = 'folder_' + petId;
  var id = props.getProperty(key);
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* recreate */ }
  }
  var f = getRootFolder_().createFolder(folderName_(nameHint, petId));
  props.setProperty(key, f.getId());
  return f;
}

function renamePetFolder_(pet) {
  var id = PropertiesService.getScriptProperties().getProperty('folder_' + pet.id);
  if (!id) return;
  try { DriveApp.getFolderById(id).setName(folderName_(pet.name, pet.id)); } catch (e) { /* ignore */ }
}

function folderName_(name, id) {
  return safeName_(name || 'สัตว์ใหม่') + ' (' + String(id).slice(0, 6) + ')';
}

function share_(file) {
  // ให้คนในบ้านที่เปิดแอพผ่านลิงก์ดูรูป/ไฟล์ได้
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { /* domain may block */ }
}

function trashFile_(id) {
  if (!id) return;
  try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* already gone */ }
}

/* ---------------- Sheet storage ---------------- */

function getSS_() {
  var ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
  if (ss) return ss;
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('spreadsheetId');
  if (id) return SpreadsheetApp.openById(id);
  ss = SpreadsheetApp.create(APP_TITLE);
  props.setProperty('spreadsheetId', ss.getId());
  return ss;
}

function setup_() {
  var ss = getSS_();
  Object.keys(SCHEMA).forEach(function (t) {
    var sh = ss.getSheetByName(t);
    var cols = SCHEMA[t];
    if (!sh) {
      sh = ss.insertSheet(t);
      sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@'); // เก็บเป็นข้อความ กันวันที่เพี้ยน
      sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
      sh.setFrozenRows(1);
      return;
    }
    // เพิ่มคอลัมน์ที่ขาด (กรณีอัปเดตเวอร์ชัน)
    var lastCol = Math.max(sh.getLastColumn(), 1);
    var header = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    cols.forEach(function (c) {
      if (header.indexOf(c) < 0) {
        header = header.filter(function (h) { return h !== ''; });
        header.push(c);
        sh.getRange(1, header.length).setValue(c);
        sh.getRange(1, header.length, sh.getMaxRows(), 1).setNumberFormat('@');
      }
    });
  });
}

function headerOf_(sh) {
  return sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
}

function readTable_(table) {
  var sh = getSS_().getSheetByName(table);
  if (!sh) return [];
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  var header = values[0];
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    if (!row[0]) continue;
    var o = {};
    header.forEach(function (h, j) { if (h) o[h] = fromCell_(h, row[j]); });
    out.push(o);
  }
  return out;
}

function fromCell_(key, v) {
  if (v instanceof Date) {
    return /At$/.test(key) ? v.toISOString() : Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  if (JSON_FIELDS[key]) {
    if (!v) return [];
    try { return JSON.parse(v); } catch (e) { return []; }
  }
  if (NUM_FIELDS[key]) return v === '' || v === null ? '' : Number(v);
  return v === null || v === undefined ? '' : String(v);
}

function toCell_(key, v) {
  if (JSON_FIELDS[key]) return JSON.stringify(v || []);
  if (v === null || v === undefined) return '';
  return NUM_FIELDS[key] ? (v === '' ? '' : String(v)) : String(v);
}

function writeRecord_(table, rec) {
  var sh = getSS_().getSheetByName(table);
  var header = headerOf_(sh);
  var row = header.map(function (h) { return toCell_(h, rec[h]); });
  var idx = findRowIndex_(sh, rec.id);
  if (idx > 0) sh.getRange(idx, 1, 1, row.length).setValues([row]);
  else sh.getRange(sh.getLastRow() + 1, 1, 1, row.length).setValues([row]);
}

function deleteRecord_(table, id) {
  var sh = getSS_().getSheetByName(table);
  var idx = findRowIndex_(sh, id);
  if (idx > 0) sh.deleteRow(idx);
}

function findRowIndex_(sh, id) {
  var last = sh.getLastRow();
  if (last < 2) return -1;
  var ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 2;
  return -1;
}

function findById_(table, id) {
  var rows = readTable_(table);
  for (var i = 0; i < rows.length; i++) if (rows[i].id === id) return rows[i];
  return null;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('มีคนกำลังบันทึกอยู่ ลองใหม่อีกครั้ง');
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ---------------- Validation ---------------- */

function assertTable_(t) {
  if (!SCHEMA[t]) throw new Error('ไม่รู้จักตาราง ' + t);
}

function clean_(table, rec) {
  var o = {};
  SCHEMA[table].forEach(function (k) {
    var v = rec[k];
    if (JSON_FIELDS[k]) {
      o[k] = Array.isArray(v) ? v.filter(function (f) { return f && f.id; }).map(function (f) {
        return { id: String(f.id), name: String(f.name || ''), mime: String(f.mime || ''), url: String(f.url || '') };
      }) : [];
    } else if (NUM_FIELDS[k]) {
      o[k] = v === '' || v === null || v === undefined ? '' : Number(v);
    } else {
      o[k] = v === null || v === undefined ? '' : String(v).trim().slice(0, 2000);
    }
  });
  if (!/^[\w-]{4,60}$/.test(o.id)) o.id = Utilities.getUuid();
  return o;
}

function validate_(table, r) {
  var isDate = function (s) { return !s || /^\d{4}-\d{2}-\d{2}$/.test(s); };
  SCHEMA[table].forEach(function (k) {
    if (/(^date$|Date$)/.test(k) && !isDate(r[k])) throw new Error('รูปแบบวันที่ไม่ถูกต้อง (' + k + ')');
  });
  if (table !== 'Pets' && table !== 'Lists') {
    if (!r.petId || !findById_('Pets', r.petId)) throw new Error('ไม่พบสัตว์ของรายการนี้');
    if (!r.date) throw new Error('กรุณาใส่วันที่');
  }
  if (r.dueDate && r.date && r.dueDate < r.date) throw new Error('วันครบกำหนดต้องไม่ก่อนวันที่บันทึก');
  if (NUM_FIELDS.cost && r.cost !== '' && r.cost !== undefined && (isNaN(r.cost) || r.cost < 0)) throw new Error('ค่าใช้จ่ายไม่ถูกต้อง');
  if (table === 'Pets') {
    if (!r.name) throw new Error('กรุณาใส่ชื่อ');
    if (['cat', 'dog', 'other'].indexOf(r.species) < 0) throw new Error('กรุณาเลือกชนิดสัตว์');
  }
  if ((table === 'Vaccines' || table === 'Meds') && !r.name) throw new Error('กรุณาใส่ชื่อวัคซีน/ยา');
  if (table === 'Meds' && !MED_CATS[r.category]) throw new Error('กรุณาเลือกประเภทยา');
  if (table === 'Weights' && (!(r.kg > 0) || r.kg > 500)) throw new Error('น้ำหนักไม่ถูกต้อง');
  if (table === 'Photos' && !r.fileId) throw new Error('ไม่มีไฟล์รูป');
  if (table === 'Lists' && !r.name) throw new Error('กรุณาใส่ชื่อ');
}

function rememberName_(table, rec) {
  var type = table === 'Vaccines' ? 'vaccine' : 'med_' + rec.category;
  var name = String(rec.name || '').trim();
  if (!name) return;
  var exists = readTable_('Lists').some(function (l) {
    return l.type === type && l.name.toLowerCase() === name.toLowerCase();
  });
  if (exists) return;
  var now = new Date().toISOString();
  writeRecord_('Lists', { id: Utilities.getUuid(), type: type, name: name, createdAt: now, updatedAt: now });
}

/* ---------------- Helpers ---------------- */

function today_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function parseDate_(s) {
  var p = String(s).split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
}

var TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
function thDate_(s) {
  if (!s) return '';
  var p = String(s).split('-');
  return Number(p[2]) + ' ' + TH_MONTHS[Number(p[1]) - 1] + ' ' + p[0];
}

function speciesLabel_(p) {
  return p.species === 'cat' ? 'แมว' : p.species === 'dog' ? 'สุนัข' : (p.speciesOther || 'อื่นๆ');
}
function sexLabel_(s) { return s === 'M' ? 'ผู้' : s === 'F' ? 'เมีย' : '-'; }
function neuterLabel_(p) {
  if (p.neutered === 'yes') return 'ทำแล้ว' + (p.neuteredDate ? ' (' + thDate_(p.neuteredDate) + ')' : '');
  if (p.neutered === 'no') return 'ยังไม่ทำ';
  return '-';
}

function safeName_(s) {
  return String(s || 'file').replace(/[\\\/:*?"<>|#\n\r]+/g, ' ').trim().slice(0, 80) || 'file';
}

function styleHeader_(table) {
  try { table.getRow(0).editAsText().setBold(true); } catch (e) { /* ignore */ }
  return table;
}
