// Archive: a resolved ticket is archived from its menu and becomes read only
// with a banner; bulk Archive in the list takes only resolved/closed tickets
// (the note says how many were left out) and Undo brings them back; the
// Archive view lists them and unarchives in bulk; Unarchive on the ticket
// page; history lines; the API refuses changes to an archived ticket.
// Settings › Archive previews how many tickets a delay would archive (the
// save is answered by the check itself, so no real ticket is archived).
// Phone layout. Throwaway tickets made in SQL; nothing is emailed.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('archive', async ({ browser, errs, step }) => {
  const tok = 'zqarc' + crypto.randomBytes(4).toString('hex')
  const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
  const made = []
  const ticket = (subject, status) => {
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, status_changed_at, message_count)
      VALUES (${mb}, '${subject} ${tok}', 'arc@example.invalid', 'E2E Arc', '${status}', nullif(${proj}, 0), now() - interval '3 days', now() - interval '3 days', now() - interval '2 days', 1) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${id}, ${mb}, 'in', 'arc@example.invalid', 'Message for ${subject}', now() - interval '3 days')`)
    made.push(id)
    return id
  }
  const a = ticket('Printer fixed', 'resolved'), b = ticket('Invoice sent', 'closed'), c = ticket('Still open', 'open')
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    await page.evaluate(() => localStorage.setItem('wd.ticket.activity', '1')) // these checks read the change lines
    const peek = async (id) => (await api(page, 'GET', `/api/tickets/${id}?peek=1`)).body.ticket

    // From the ticket's menu: archived, read only, with a banner.
    await page.goto(`${BASE}/tickets/${a}`)
    await page.click('button[aria-label="More actions"]')
    await page.click('[role=menu] >> text=Archive')
    await page.waitForSelector('[data-testid=archived-banner] >> text=Archived by')
    await page.waitForSelector('text=Unarchive this ticket to reply or add notes.')
    if (!(await page.isDisabled('#prop-status'))) throw new Error('status editable on an archived ticket')
    if ((await peek(a)).archived_at == null) throw new Error('not archived')
    const refused = await api(page, 'PATCH', `/api/tickets/${a}`, { status: 'open' })
    if (refused.status !== 409) throw new Error('status change on archived: ' + refused.status)
    const note = await api(page, 'POST', `/api/tickets/${a}/notes`, { body: 'x' })
    if (note.status !== 409) throw new Error('note on archived: ' + note.status)
    await page.screenshot({ path: path.join(STATE, 'archive-ticket.png') })
    step('archived from the ticket menu: banner, read only, changes refused')

    // Bulk in the list: only closed work goes; Undo.
    await page.goto(`${BASE}/tickets?view=all&q=${tok}`)
    await page.waitForSelector(`li[data-ticket="${b}"]`)
    if (await page.locator(`li[data-ticket="${a}"]`).count()) throw new Error('archived ticket still in All tickets')
    await page.check(`[aria-label="Select ticket ${b}"]`)
    await page.check(`[aria-label="Select ticket ${c}"]`)
    await page.click('[aria-label="Bulk actions"] >> button[title="More actions"]')
    await page.click('[role=menuitem]:has-text("Archive")')
    await page.waitForSelector('text=Archived 1 ticket. 1 ticket not resolved or closed was left as it was.')
    await page.waitForSelector(`li[data-ticket="${b}"]`, { state: 'detached' })
    if ((await peek(c)).archived_at != null) throw new Error('open ticket archived')
    await page.click('[role=status] >> button:has-text("Undo")')
    await page.waitForSelector(`li[data-ticket="${b}"]`)
    if ((await peek(b)).archived_at != null) throw new Error('undo did not unarchive')
    step('bulk archive takes only resolved/closed; Undo')

    // The Archive view: listed, bulk Unarchive.
    const r = await api(page, 'POST', '/api/tickets/archive', { ids: [b] })
    if (r.body.changed !== 1) throw new Error('archive via API: ' + JSON.stringify(r.body))
    await page.goto(`${BASE}/tickets?view=archive&q=${tok}`)
    await page.waitForSelector(`li[data-ticket="${a}"]`)
    await page.waitForSelector(`li[data-ticket="${b}"]`)
    await page.waitForSelector('text=a new email from the customer brings one back')
    await page.screenshot({ path: path.join(STATE, 'archive-view.png') })
    await page.check(`[aria-label="Select ticket ${b}"]`)
    await page.click('[aria-label="Bulk actions"] >> button:has-text("Unarchive")')
    await page.waitForSelector('text=Unarchived 1 ticket.')
    await page.waitForSelector(`li[data-ticket="${b}"]`, { state: 'detached' })
    step('Archive view lists them; bulk Unarchive')

    // Unarchive from the ticket page; history has both lines.
    await page.goto(`${BASE}/tickets/${a}`)
    await page.click('[data-testid=archived-banner] >> button:has-text("Unarchive")')
    await page.waitForSelector('[data-testid=archived-banner]', { state: 'detached' })
    await page.click('button:has-text("2 changes")')
    await page.waitForSelector(':text-is("Archived")')
    await page.waitForSelector(':text-is("Unarchived")')
    if (await page.isDisabled('#prop-status')) throw new Error('still read only after unarchiving')
    step('unarchived from the banner; history notes both')

    // Settings › Archive: the preview counts; the save is answered here.
    let saved = null
    await page.route('**/api/settings', async (route) => {
      const req = route.request()
      if (req.method() === 'PATCH') { saved = JSON.parse(req.postData()).archive_after_days; return route.fulfill({ json: { archive_after_days: saved } }) }
      const res = await route.fetch()
      const body = await res.json()
      return route.fulfill({ json: saved == null ? body : { ...body, archive_after_days: saved } })
    })
    await page.goto(`${BASE}/settings/archive`)
    await page.waitForSelector('[role=radio][aria-checked=true]')
    await page.click('[role=radio]:has-text("After 90 days")')
    await page.waitForSelector('[data-testid=archive-preview] >> text=/go(es)? to the Archive|old enough/')
    if (saved !== 90) throw new Error('saved ' + saved)
    if ((await page.getAttribute('[role=radio]:has-text("After 90 days")', 'aria-checked')) !== 'true') throw new Error('choice not kept')
    const due = (await api(page, 'GET', '/api/tickets/archive-due?days=90')).body.tickets
    const text = await page.textContent('[data-testid=archive-preview]')
    if (due > 0 && !text.includes(String(due))) throw new Error(`preview "${text}" lacks ${due}`)
    await page.screenshot({ path: path.join(STATE, 'archive-settings.png') })
    await page.unroute('**/api/settings')
    step('settings preview counts what a delay would archive')

    // Phone: the archived banner and the Archive view fit.
    await api(page, 'POST', '/api/tickets/archive', { ids: [a] })
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    for (const url of [`/tickets/${a}`, `/tickets?view=archive&q=${tok}`, '/settings/archive']) {
      await phone.goto(BASE + url)
      await phone.waitForSelector(url.includes('view=') ? `li[data-ticket="${a}"]` : url.includes('settings') ? '[role=radiogroup]' : '[data-testid=archived-banner]')
      if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error(`${url} scrolls sideways on a phone`)
    }
    await phone.goto(`${BASE}/tickets/${a}`)
    await phone.waitForSelector('[data-testid=archived-banner]')
    await phone.screenshot({ path: path.join(STATE, 'archive-phone.png') })
    step('fits a phone')
  } finally {
    if (made.length) sql(`DELETE FROM notifications WHERE href IN (${made.map((id) => `'/tickets/${id}'`).join(',')}); DELETE FROM activity WHERE entity_type='ticket' AND entity_id IN (${made.join(',')}); DELETE FROM tickets WHERE id IN (${made.join(',')})`)
  }
})
