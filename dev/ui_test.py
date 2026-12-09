# End-to-end UI test against dev/preview.html (mock backend), phone-sized viewport.
# Usage: python3 dev/ui_test.py /path/to/testfiles /path/to/shots
import sys, os, datetime
from playwright.sync_api import sync_playwright

FILES, SHOTS = sys.argv[1], sys.argv[2]
os.makedirs(SHOTS, exist_ok=True)
HERE = os.path.dirname(os.path.abspath(__file__))
today = datetime.date.today()
iso = lambda d: d.isoformat()
results = []

def check(name, cond):
    results.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name)

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text and errors.append(m.text))
    pg.goto('file://' + os.path.join(HERE, 'preview.html'))
    pg.wait_for_selector('text=ยังไม่มีสัตว์เลี้ยง')
    pg.screenshot(path=f'{SHOTS}/01_empty.png')
    check('empty state shown', True)

    def save():
        pg.click('#saveBtn')
        pg.wait_for_selector('#sheet.hidden', state='attached', timeout=8000)
        pg.wait_for_timeout(200)

    def wait_uploads():
        pg.wait_for_function("!document.querySelector('#saveBtn') || !document.querySelector('#saveBtn').disabled", timeout=15000)

    # --- cat ---
    pg.click('text=+ เพิ่มสัตว์เลี้ยง')
    pg.fill('[name=name]', 'ส้มโอ')
    pg.select_option('[name=species]', 'cat')
    pg.fill('[name=breed]', 'วิเชียรมาศ')
    pg.select_option('[name=sex]', 'F')
    pg.fill('[name=birthDate]', '2022-03-01')
    pg.fill('[name=microchipNo]', '985112003456789')
    pg.fill('[name=microchipDate]', '2022-06-01')
    pg.fill('[name=allergies]', 'Amoxicillin')
    pg.set_input_files('#avatarInput', f'{FILES}/big_cat.jpg')
    pg.wait_for_selector('#photoBox img', timeout=15000)
    wait_uploads()
    prep = pg.evaluate('window.__lastPrepared')
    check(f"image auto-resized ({prep['w']}x{prep['h']}, {prep['origSize']}→{prep['newSize']} bytes)", max(prep['w'], prep['h']) <= 1600 and prep['newSize'] < prep['origSize'])
    pg.screenshot(path=f'{SHOTS}/02_pet_form.png')
    save()
    pg.wait_for_selector('text=⚠️ แพ้ยา: Amoxicillin')
    check('cat saved with microchip + allergy', pg.is_visible('text=ชิป 985112003456789'))
    pg.screenshot(path=f'{SHOTS}/03_cat.png')

    # vaccine with sticker
    pg.click('[data-tab=vacc]')
    pg.click('text=+ บันทึกวัคซีน')
    pg.click('#saveBtn')  # empty name -> validation
    pg.wait_for_selector('.toast.err')
    check('validation blocks empty vaccine name', pg.is_visible('#frm'))
    pg.fill('[name=name]', 'FVRCP (หวัดแมว + ไข้หัดแมว)')
    pg.fill('[name=date]', iso(today - datetime.timedelta(days=355)))
    pg.click('[data-q=m12]')
    due_val = pg.input_value('[name=dueDate]')
    check('quick +1 ปี sets due date', due_val == iso((today - datetime.timedelta(days=355)).replace(year=today.year)) or due_val.startswith(str(today.year)))
    pg.fill('[name=clinic]', 'Commercial Drive Vet')
    pg.fill('[name=cost]', '95')
    pg.set_input_files('#fileInput', f'{FILES}/sticker.png')
    pg.wait_for_selector('#fileBox .thumb img', timeout=15000)
    wait_uploads()
    pg.screenshot(path=f'{SHOTS}/04_vaccine_form.png')
    save()
    check('vaccine row with sticker thumbnail', pg.locator('.row .thumb img').count() == 1)
    check('calendar event created for vaccine', pg.evaluate('Object.keys(CalendarApp._events).length') == 1)

    # --- dog ---
    pg.click('[data-nav=home]')
    pg.click('.pet.add')
    pg.fill('[name=name]', 'โบ้')
    pg.select_option('[name=species]', 'dog')
    pg.fill('[name=microchipNo]', '900000000000001')
    pg.fill('[name=conditions]', 'ข้ออักเสบ')
    pg.set_input_files('#avatarInput', f'{FILES}/dog.jpg')
    pg.wait_for_selector('#photoBox img', timeout=15000); wait_uploads()
    save()
    pg.click('[data-tab=med]')
    pg.click('text=+ บันทึกยา')
    opts = pg.eval_on_selector_all('#dl-name option', 'els => els.map(e => e.value)')
    check('deworm preset list offered', 'Drontal Plus' in opts)
    pg.fill('[name=name]', 'Drontal Plus')
    pg.fill('[name=date]', iso(today - datetime.timedelta(days=100)))
    pg.fill('[name=dueDate]', iso(today - datetime.timedelta(days=10)))
    pg.fill('[name=cost]', '25')
    save()
    # custom flea med name
    pg.click('text=+ บันทึกยา')
    pg.select_option('[name=category]', 'flea')
    pg.fill('[name=name]', 'ยาหยดเห็บยี่ห้อใหม่')
    pg.fill('[name=date]', iso(today - datetime.timedelta(days=5)))
    save()
    pg.click('text=+ บันทึกยา')
    pg.select_option('[name=category]', 'flea')
    opts = pg.eval_on_selector_all('#dl-name option', 'els => els.map(e => e.value)')
    check('custom med name added to list', 'ยาหยดเห็บยี่ห้อใหม่' in opts)
    pg.click('#frm >> text=ยกเลิก')

    # visit with PDF
    pg.click('[data-tab=visit]')
    pg.click('#app >> text=+ บันทึก')
    pg.fill('[name=reason]', 'ขาหลังเจ็บ เดินกะเผลก')
    pg.fill('[name=clinic]', 'Main St Animal Hospital')
    pg.fill('[name=diagnosis]', 'กล้ามเนื้ออักเสบ')
    pg.fill('[name=cost]', '180.50')
    pg.set_input_files('#fileInput', f'{FILES}/lab.pdf')
    pg.wait_for_selector('#fileBox .thumb.pdf', timeout=15000); wait_uploads()
    save()
    check('visit saved with PDF attachment', pg.locator('.row .thumb.pdf').count() == 1)

    # weights
    pg.click('[data-tab=weight]')
    for i, (d, w) in enumerate([(60, '20.4'), (30, '20.9'), (1, '21.3')]):
        pg.click('text=+ ชั่งน้ำหนัก')
        pg.fill('[name=date]', iso(today - datetime.timedelta(days=d)))
        pg.fill('[name=kg]', w)
        save()
    check('weight graph has 3 points', pg.locator('#weightChart circle').count() == 3)
    pg.screenshot(path=f'{SHOTS}/05_weight.png', full_page=True)

    # home due list
    pg.click('[data-nav=home]')
    pg.wait_for_selector('.due-item')
    check('home shows 2 due items (overdue + soon)', pg.locator('.due-item').count() == 2)
    check('overdue badge shown', pg.locator('.due-item .badge.red').count() == 1)
    check('due-soon badge shown', pg.locator('.due-item .badge.amber').count() == 1)
    pg.screenshot(path=f'{SHOTS}/06_home.png', full_page=True)
    check('calendar has 2 events (vaccine + deworm)', pg.evaluate('Object.keys(CalendarApp._events).length') == 2)

    # "done" -> new dose supersedes
    pg.click('.due-item:has-text("Drontal") >> text=✓ ทำแล้ว')
    pg.wait_for_selector('#frm')
    check('redo form prefilled', pg.input_value('[name=name]') == 'Drontal Plus')
    pg.click('[data-q=m3]')
    save()
    pg.click('[data-nav=home]')
    check('done item leaves overdue list', pg.locator('.due-item .badge.red').count() == 0)
    check('still 2 calendar events after supersede', pg.evaluate('Object.keys(CalendarApp._events).length') == 2)

    # PDF export (cat)
    pg.click('.pet:has-text("ส้มโอ")')
    pg.click('text=📄 PDF สมุดวัคซีน')
    pg.wait_for_selector('#pdfLink', timeout=8000)
    check('vaccine PDF exported', 'drive.google.com' in pg.get_attribute('#pdfLink', 'href'))
    pg.click('[data-act=close]')

    # costs
    pg.click('[data-nav=costs]')
    total = pg.text_content('#costTotal')
    vy = (today - datetime.timedelta(days=355)).year
    expect = '$300.50' if vy == today.year else '$205.50'
    check(f'cost summary total = {total} (expect {expect})', total == expect)
    pg.screenshot(path=f'{SHOTS}/07_costs.png', full_page=True)

    # edit vaccine due date -> event updated
    pg.click('[data-nav=home]')
    pg.click('.pet:has-text("ส้มโอ")')
    pg.click('[data-tab=vacc]')
    pg.click('.row')
    new_due = iso(today + datetime.timedelta(days=20))
    pg.fill('[name=dueDate]', new_due)
    save()
    d = pg.evaluate("(function(){var e=Object.values(CalendarApp._events).find(x=>x.title.includes('FVRCP'));return e.date.getFullYear()+'-'+String(e.date.getMonth()+1).padStart(2,'0')+'-'+String(e.date.getDate()).padStart(2,'0')})()")
    check('calendar event moved on edit', d == new_due)

    # gallery
    pg.click('[data-tab=photo]')
    pg.set_input_files('#photoInput', [f'{FILES}/big_cat.jpg', f'{FILES}/sticker.png'])
    pg.wait_for_function("document.querySelectorAll('.gallery img').length === 2", timeout=20000)
    check('gallery upload 2 photos', True)
    pg.screenshot(path=f'{SHOTS}/08_gallery.png')

    # archive dog
    pg.click('[data-nav=home]')
    pg.click('.pet:has-text("โบ้")')
    pg.click('text=🗂️ ย้ายไปคลัง')
    pg.click('text=ย้ายไปอยู่บ้านใหม่')
    pg.click('[data-act=doarchive]')
    pg.wait_for_selector('.toast:has-text("ย้ายไปคลังแล้ว")')
    check('archived dog listed in คลัง', pg.locator('#app .row').count() == 1)
    check('archive removed dog calendar events', pg.evaluate('Object.keys(CalendarApp._events).length') == 1)
    pg.click('[data-nav=home]')
    check('home no longer shows dog', pg.locator('.pet:has-text("โบ้")').count() == 0)
    # costs still include archived
    pg.click('[data-nav=costs]')
    check('costs keep archived pet history', pg.text_content('#costTotal') == expect)

    # delete vaccine -> event removed
    pg.click('[data-nav=home]')
    pg.click('.pet:has-text("ส้มโอ")')
    pg.click('[data-tab=vacc]')
    pg.click('.row')
    pg.click('[data-act=del]')
    pg.click('#cYes')
    pg.wait_for_selector('text=ยังไม่มีข้อมูล')
    check('delete vaccine removes calendar event', pg.evaluate('Object.keys(CalendarApp._events).length') == 0)

    # desktop layout smoke
    pg.set_viewport_size({'width': 1200, 'height': 900})
    pg.click('[data-nav=home]')
    pg.screenshot(path=f'{SHOTS}/09_desktop.png')

    check('no JS errors (' + '; '.join(errors)[:300] + ')', not errors)
    b.close()

failed = [n for n, ok in results if not ok]
print(f'\n{len(results) - len(failed)}/{len(results)} UI checks passed')
sys.exit(1 if failed else 0)
