// Reply template folders: a template gets a folder in its editor (a chip
// for an existing one); Settings lists templates by folder with search; a
// folder is renamed in place and removed (its templates stay, with no
// folder). The reply box's Insert menu opens folders and goes back; a
// search shows each match's folder. Nothing is sent. Throwaway templates
// (E2E …) and ticket are deleted afterwards.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('tplfolders', async ({ browser, errs, step }) => {
  const s = crypto.randomBytes(3).toString('hex')
  const BILL = `E2E Billing ${s}`, SHIP = `E2E Shipping ${s}`
  const made = []
  let ticket = 0
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    const mk = async (name, folder, body) => {
      const r = await api(page, 'POST', '/api/reply-templates', { name: `E2E ${name} ${s}`, body, folder })
      if (r.status !== 201) throw new Error('create ' + r.status + JSON.stringify(r.body))
      made.push(r.body.id)
      return r.body
    }
    await mk('Refund issued', BILL, 'Your refund of the order is on its way.')
    await mk('Invoice copy', BILL.toLowerCase(), 'Here is a copy of your invoice.')
    await mk('Parcel late', SHIP, 'Your parcel is running late.')
    const all = (await api(page, 'GET', '/api/reply-templates')).body.items.filter((t) => t.name.endsWith(s))
    if (!all.every((t) => t.folder === (t.name.includes('Parcel') ? SHIP : BILL))) throw new Error('folder casing not joined: ' + JSON.stringify(all.map((t) => t.folder)))

    // Editor: pick the existing folder from its chip.
    await page.goto(`${BASE}/settings/templates/new`)
    await page.fill('#tpl-name', `E2E Card declined ${s}`)
    await page.fill('#tpl-body', 'Your card was declined, {{requester.first_name}}.')
    await page.click(`[aria-label="Existing folders"] button:has-text("${BILL}")`)
    if ((await page.inputValue('#tpl-folder')) !== BILL) throw new Error('chip did not fill the folder')
    await page.click('button:has-text("Create template")')
    await page.waitForURL(/\/settings\/templates\/\d+$/)
    made.push(Number(page.url().split('/').pop()))
    const created = (await api(page, 'GET', '/api/reply-templates')).body.items.find((t) => t.id === made[3])
    if (created.folder !== BILL) throw new Error('saved folder ' + created.folder)
    step('editor: folder picked from a chip, saved')

    // Settings list: grouped, searchable.
    await page.goto(`${BASE}/settings/templates`)
    const bill = page.locator(`section[data-folder="${BILL}"]`)
    await bill.waitFor()
    if ((await bill.locator('li').count()) !== 3) throw new Error('Billing folder should hold 3')
    await page.fill('input[aria-label="Search templates"]', `parcel late ${s}`)
    await page.waitForSelector(`section[data-folder="${SHIP}"]`)
    if (await bill.count()) throw new Error('search kept a folder with no match')
    await page.fill('input[aria-label="Search templates"]', s)
    await bill.waitFor()
    await page.screenshot({ path: path.join(STATE, 'tpl-folders.png') })
    step('Settings groups templates by folder; search filters')

    // Rename in place, then remove the folder (templates stay).
    await page.fill('input[aria-label="Search templates"]', '')
    const NEW = `E2E Payments ${s}`
    await page.click(`button[aria-label="Rename folder ${BILL}"]`)
    await page.fill('input[aria-label="Folder name"]', NEW)
    await page.click('button:has-text("Rename")')
    await page.waitForSelector(`section[data-folder="${NEW}"]`)
    const list = async () => (await api(page, 'GET', '/api/reply-templates')).body.items.filter((t) => made.includes(t.id))
    if ((await list()).filter((t) => t.folder === NEW).length !== 3) throw new Error('rename did not move all three')
    await page.click(`button[aria-label="Remove folder ${SHIP}"]`)
    await page.click(`section[data-folder="${SHIP}"] button:has-text("Click again: templates stay")`)
    await page.waitForSelector(`section[data-folder="${SHIP}"]`, { state: 'detached' })
    const parcel = (await list()).find((t) => t.name.includes('Parcel'))
    if (!parcel || parcel.folder !== '') throw new Error('removed folder lost its template')
    step('folder renamed in place; removed folder keeps its templates')

    // Insert menu: open the folder, go back, search shows the folder.
    const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
    ticket = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, last_inbound_at, message_count)
      VALUES (${mb}, 'Template folders ${s}', 'tpl@example.invalid', 'Priya Shah', 'open', nullif(${proj}, 0), now(), now(), now(), 1) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${ticket}, ${mb}, 'in', 'tpl@example.invalid', 'Hello', now())`)
    await page.goto(`${BASE}/tickets/${ticket}`)
    await page.click('[role=toolbar][aria-label="Ticket actions"] button:has-text("Reply")')
    const box = 'textarea[aria-label="Reply"]'
    await page.waitForSelector(box)
    await page.evaluate((id) => localStorage.removeItem(`wd.draft.ticket.${id}`), ticket)
    await page.fill(box, '')
    await page.click('button[title="Insert a reply template or a knowledge article"]')
    await page.click(`[role=menu] button[data-folder="${NEW}"]`)
    await page.waitForSelector(`[role=menu] button:has-text("E2E Refund issued ${s}")`)
    if (await page.isVisible(`[role=menu] button:has-text("E2E Parcel late ${s}")`)) throw new Error('folder view shows a template from outside it')
    await page.keyboard.press('Backspace')
    await page.waitForSelector(`[role=menu] button[data-folder="${NEW}"]`)
    await page.click(`[role=menu] button[data-folder="${NEW}"]`)
    await page.click(`[role=menu] button:has-text("E2E Card declined ${s}")`)
    if (!(await page.inputValue(box)).includes('Your card was declined, Priya.')) throw new Error('insert: ' + await page.inputValue(box))
    await page.fill(box, '')
    await page.click('button[title="Insert a reply template or a knowledge article"]')
    await page.fill('input[aria-label="Search templates and articles"]', `invoice copy ${s}`)
    await page.waitForSelector(`[role=menu] button:has-text("E2E Invoice copy ${s}") >> text=${NEW} ·`)
    await page.screenshot({ path: path.join(STATE, 'tpl-insert.png') })
    await page.keyboard.press('Escape')
    step('Insert menu opens a folder, goes back, search shows the folder')

    // Phone: the grouped list fits.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    await phone.goto(`${BASE}/settings/templates`)
    await phone.fill('input[aria-label="Search templates"]', s)
    await phone.waitForSelector(`section[data-folder="${NEW}"]`)
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('templates list scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'tpl-phone.png') })
    step('fits a phone')
  } finally {
    if (made.length) sql(`DELETE FROM reply_templates WHERE id IN (${made.join(',')})`)
    if (ticket) sql(`DELETE FROM activity WHERE entity_type='ticket' AND entity_id=${ticket}; DELETE FROM tickets WHERE id=${ticket}`)
  }
})
