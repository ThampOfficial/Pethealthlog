// Runs Code.gs against the in-memory GAS mock. Usage: node dev/backend.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const dir = path.join(__dirname, '..');
vm.runInThisContext(fs.readFileSync(path.join(__dirname, 'gas-mock.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(dir, 'Code.gs'), 'utf8'), { filename: 'Code.gs' });

let pass = 0;
function t(name, fn) { fn(); pass++; console.log('✓', name); }
const evCount = () => Object.keys(CalendarApp._events).length;
const evs = () => Object.values(CalendarApp._events);

doGet();
let D = api_getAll();
t('setup creates all tabs', () => {
  ['Pets', 'Vaccines', 'Meds', 'Visits', 'Weights', 'Photos', 'Lists'].forEach(n => assert(SpreadsheetApp._ss.getSheetByName(n), n));
  assert.strictEqual(D.Pets.length, 0);
});

D = api_save('Pets', { id: 'catA123', name: 'ส้มโอ', species: 'cat', breed: 'ไทย', sex: 'F', birthDate: '2022-03-01', microchipNo: '985112003456789', microchipDate: '2022-06-01', allergies: 'Amoxicillin', neutered: 'yes', neuteredDate: '2022-09-01' });
D = api_save('Pets', { id: 'dogB123', name: 'โบ้', species: 'dog', microchipNo: '900000000000001', conditions: 'ข้ออักเสบ' });
const cat = D.Pets.find(p => p.id === 'catA123');
t('add cat + dog with microchip/allergy', () => {
  assert.strictEqual(D.Pets.length, 2);
  assert.strictEqual(cat.microchipNo, '985112003456789');
  assert.strictEqual(cat.allergies, 'Amoxicillin');
  assert.strictEqual(cat.status, 'active');
});

t('validation errors', () => {
  assert.throws(() => api_save('Pets', { name: '', species: 'cat' }), /ชื่อ/);
  assert.throws(() => api_save('Vaccines', { petId: 'catA123', name: 'FVRCP', date: '2026-01-10', dueDate: '2025-01-10' }), /ครบกำหนด/);
  assert.throws(() => api_save('Weights', { petId: 'catA123', date: '2026-01-10', kg: -1 }), /น้ำหนัก/);
  assert.throws(() => api_save('Vaccines', { petId: 'nope', name: 'x', date: '2026-01-10' }), /ไม่พบสัตว์/);
  assert.throws(() => api_delete('Pets', 'catA123'), /คลัง/);
  assert.strictEqual(LockService._state.held, false, 'lock released after error');
});

const sticker = api_upload('catA123', 'ส้มโอ', 'sticker.jpg', 'image/jpeg', Buffer.from('fakejpeg').toString('base64'));
t('upload photo to pet folder, shared by link', () => {
  const f = DriveApp._files[sticker.id];
  assert(f && f.parent.name.startsWith('ส้มโอ'));
  assert.strictEqual(f.sharing, 'ANYONE_WITH_LINK:VIEW');
  assert.throws(() => api_upload('catA123', 'x', 'a.exe', 'application/x-msdownload', 'AA=='), /รองรับ/);
});

D = api_save('Vaccines', { id: 'vac1xx', petId: 'catA123', name: 'FVRCP', date: '2025-12-20', dueDate: '2026-12-20', files: [sticker] });
t('vaccine with sticker + calendar event created', () => {
  const v = D.Vaccines[0];
  assert.strictEqual(v.files[0].id, sticker.id);
  assert(v.calEventId);
  const ev = CalendarApp._events[v.calEventId];
  assert(ev.title.includes('ส้มโอ') && ev.title.includes('FVRCP'));
  assert.strictEqual(ev.reminders.length, 2);
});

t('custom vaccine/med name remembered in Lists', () => {
  assert(D.Lists.some(l => l.type === 'vaccine' && l.name === 'FVRCP'));
});

D = api_save('Vaccines', { id: 'vac1xx', petId: 'catA123', name: 'FVRCP', date: '2025-12-20', dueDate: '2026-12-28', files: [sticker] });
t('calendar event updated on edit (same id)', () => {
  assert.strictEqual(evCount(), 1);
  assert.strictEqual(evs()[0].date.getDate(), 28);
});

D = api_save('Vaccines', { id: 'vac2xx', petId: 'catA123', name: 'fvrcp', date: '2026-12-01', dueDate: '2027-12-01' });
t('newer dose supersedes older: old event removed', () => {
  assert.strictEqual(evCount(), 1);
  assert.strictEqual(D.Vaccines.find(v => v.id === 'vac1xx').calEventId, '');
  assert(D.Vaccines.find(v => v.id === 'vac2xx').calEventId);
});

D = api_save('Vaccines', { id: 'vac2xx', petId: 'catA123', name: 'fvrcp', date: '2026-12-01', dueDate: '' });
t('clearing due date deletes event', () => { assert.strictEqual(evCount(), 0); });

D = api_save('Meds', { id: 'med1xx', petId: 'dogB123', category: 'deworm', name: 'Drontal Plus', date: '2026-09-01', dueDate: '2026-12-01', cost: 25 });
t('deworm med saved, event + list', () => {
  assert.strictEqual(evCount(), 1);
  assert(D.Lists.some(l => l.type === 'med_deworm' && l.name === 'Drontal Plus'));
});

const pdf = api_upload('dogB123', 'โบ้', 'lab.pdf', 'application/pdf', Buffer.from('%PDF-1.4').toString('base64'));
D = api_save('Visits', { id: 'vis1xx', petId: 'dogB123', date: '2026-11-15', clinic: 'Main St Vet', reason: 'ขาเจ็บ', cost: 180.5, dueDate: '2026-12-15', files: [pdf] });
t('vet visit with PDF + follow-up event', () => {
  assert.strictEqual(D.Visits[0].files[0].mime, 'application/pdf');
  assert.strictEqual(D.Visits[0].cost, 180.5);
  assert.strictEqual(evCount(), 2);
});

['2026-10-01', '2026-11-01', '2026-12-01'].forEach((d, i) => { D = api_save('Weights', { petId: 'dogB123', date: d, kg: 20 + i * 0.4 }); });
t('3 weights saved', () => { assert.strictEqual(D.Weights.filter(w => w.petId === 'dogB123').length, 3); });

const r = api_exportVaccinePdf('catA123');
t('vaccine PDF exported via Docs, temp doc trashed', () => {
  assert(r.url && r.name.endsWith('.pdf'));
  const doc = DocumentApp._docs[0];
  assert(JSON.stringify(doc.content).includes('985112003456789'));
  assert(JSON.stringify(doc.content).includes('FVRCP'));
  assert(DriveApp._files[doc.getId()].trashed);
});

D = api_archivePet('dogB123', 'ย้ายไปอยู่กับญาติ');
t('archive removes reminders', () => {
  assert.strictEqual(D.Pets.find(p => p.id === 'dogB123').status, 'archived');
  assert.strictEqual(evCount(), 0);
});
D = api_restorePet('dogB123');
t('restore recreates reminders', () => { assert.strictEqual(evCount(), 2); });

D = api_save('Pets', Object.assign({}, D.Pets.find(p => p.id === 'dogB123'), { name: 'โบ้โบ้' }));
t('rename pet updates event titles', () => { assert(evs().every(e => e.title.includes('โบ้โบ้'))); });

D = api_delete('Visits', 'vis1xx');
t('delete visit deletes event + trashes file', () => {
  assert.strictEqual(evCount(), 1);
  assert(DriveApp._files[pdf.id].trashed);
});

t('dates/text stay strings, ids stable', () => {
  assert.strictEqual(D.Pets.find(p => p.id === 'catA123').birthDate, '2022-03-01');
  assert.strictEqual(D.Pets.length, 2);
  assert(LockService._state.count > 5);
});

console.log(`\nALL ${pass} BACKEND TESTS PASSED`);
