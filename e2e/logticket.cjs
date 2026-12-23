// Ticket source: New ticket → "Log a call or visit" finds the customer by
// phone number, logs the call (no email is sent), and the ticket shows the
// logged request with its source. The source can be corrected (history notes
// it), shows on the list row, filters the list and fills a saved filter
// chip. Logging straight as resolved works; a bad source is refused. Phone
// layout. Throwaway contact and tickets, removed at the end.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('logticket', async ({ browser, errs, step }) => {
  const tok = 'zqlog' + crypto.randomBytes(4).toString('hex')
  const digits = String(10000 + crypto.randomInt(89999))
  const email = `${tok}@example.invalid`
  const made = { contact: 0 }
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    await page.evaluate(() => localStorage.setItem('wd.ticket.activity', '1')) // these checks read the change lines
    const c = await api(page, 'POST', '/api/contacts', { name: `E2E Ravi ${tok}`, emails: [email], phone: `+91 98 ${digits.slice(0, 2)}-${digits.slice(2)} 00` })
    if (c.status !== 201 && c.status !== 200) throw new Error('contact ' + c.status)
    made.contact = c.body.id ?? c.body.contact?.id
    const mb = Number(sql('SELECT id FROM mailboxes WHERE enabled ORDER BY id LIMIT 1'))
    const outBefore = Number(sql(`SELECT count(*) FROM messages WHERE direction='out'`))

    // The mailbox sends an acknowledgement but no "Ticket resolved" email
    // (answered here, whatever the local workspace has set).
    await page.route('**/api/customer-notifications', (route) => route.fulfill({ json: { items: [
      { event: 'ack', label: 'New ticket acknowledgement', enabled: true, subject: 's', body: 'b', mailboxes: [], sent_30d: 0, updated_at: new Date().toISOString() },
      { event: 'resolved', label: 'Ticket resolved', enabled: false, subject: 's', body: 'b', mailboxes: [], sent_30d: 0, updated_at: new Date().toISOString() },
    ] } }))

    // The switch on New ticket opens the log form.
    await page.goto(`${BASE}/tickets/new`)
    await page.click('nav[aria-label="Kind of ticket"] >> text=Log a call or visit')
    await page.waitForURL(/mode=log/)
    await page.waitForSelector('text=emailed only if you choose to')
    if ((await page.getAttribute('[role=radio]:has-text("Phone")', 'aria-checked')) !== 'true') throw new Error('Phone not the default')

    // Find the caller by the number they gave, however it is typed.
    await page.fill('[aria-label="Customer email"]', `${digits.slice(0, 2)} ${digits.slice(2)}`)
    await page.waitForSelector(`#log-contacts >> text=E2E Ravi ${tok}`)
    await page.keyboard.press('Enter')
    if ((await page.inputValue('[aria-label="Customer email"]')) !== email) throw new Error('email not filled from the contact')
    if ((await page.inputValue('[aria-label="Customer name"]')) !== `E2E Ravi ${tok}`) throw new Error('name not filled from the contact')
    step('caller found by phone number and filled in')
    // (the confirmation email choice is checked below, before logging)

    await page.fill('#log-subject', `Printer jammed ${tok}`)
    await page.fill('#log-body', 'Called about the printer on floor 2.\nAsked them to power-cycle it.')
    // Emailing a confirmation is a choice, off by default. The request is
    // checked and then sent without it, so nothing really goes to the
    // throwaway address.
    const box = page.locator('label:has-text("Email them a confirmation") input')
    if (await box.isChecked()) throw new Error('confirmation email on by default')
    let asked = null
    await box.check()
    await page.waitForSelector('[data-testid=notify-hint] >> text=Sends the “New ticket acknowledgement” email')
    await page.waitForSelector('button[form=log-ticket-form] >> text=Log ticket and email')
    // Logged as resolved it would be the "Ticket resolved" email, which this mailbox does not send.
    await page.check('label:has-text("Already sorted out") input')
    await page.waitForSelector('[data-testid=notify-hint] >> text=This mailbox sends no “Ticket resolved” email')
    if (await box.isEnabled() || await box.isChecked()) throw new Error('confirmation offered without an email to send')
    await page.waitForSelector('button[form=log-ticket-form] >> text=/^Log as resolved$/')
    await page.uncheck('label:has-text("Already sorted out") input')
    if (!(await box.isChecked())) throw new Error('confirmation choice lost')
    await page.route('**/api/tickets/log', (route) => {
      const body = JSON.parse(route.request().postData())
      asked = body.notify
      return route.continue({ postData: JSON.stringify({ ...body, notify: false }) })
    })
    await page.screenshot({ path: path.join(STATE, 'log-form.png') })
    await page.click('button[type=submit][form=log-ticket-form]')
    await page.waitForURL(/\/tickets\/\d+$/)
    const id = Number(/\/tickets\/(\d+)$/.exec(page.url())[1])
    await page.unroute('**/api/tickets/log')
    if (asked !== true) throw new Error('confirmation choice not sent: ' + asked)
    made.tickets = [id]
    const card = page.locator('[data-kind=logged]')
    await card.waitFor()
    for (const want of [`E2E Ravi ${tok}`, 'called', 'Phone', 'logged by', 'Asked them to power-cycle it.']) {
      if (!(await card.textContent()).includes(want)) throw new Error(`logged card lacks "${want}"`)
    }
    if ((await page.inputValue('#prop-source')) !== 'phone') throw new Error('source property not Phone')
    const t = (await api(page, 'GET', `/api/tickets/${id}?peek=1`)).body
    if (t.ticket.status !== 'open' || t.ticket.source !== 'phone' || t.ticket.requester_email !== email || t.messages.length !== 1) throw new Error('ticket ' + JSON.stringify(t.ticket))
    if (Number(sql(`SELECT count(*) FROM messages WHERE direction='out'`)) !== outBefore) throw new Error('an email went out')
    if (Number(sql(`SELECT count(*) FROM customer_notices WHERE ticket_id=${id}`)) !== 0) throw new Error('a customer email was queued')
    await page.screenshot({ path: path.join(STATE, 'log-ticket.png') })
    step('logged: open, the request as the first message, no email sent')

    // Correct the source; history says so.
    await page.selectOption('#prop-source', 'chat')
    for (let i = 0; i < 30 && (await api(page, 'GET', `/api/tickets/${id}?peek=1`)).body.ticket.source !== 'chat'; i++) await page.waitForTimeout(200)
    if ((await api(page, 'GET', `/api/tickets/${id}?peek=1`)).body.ticket.source !== 'chat') throw new Error('source not saved')
    await page.reload()
    await page.waitForSelector('text=Source → Chat')
    if (!(await page.locator('[data-kind=logged]').textContent()).includes('got in touch by chat')) throw new Error('card not following the source')
    step('source corrected to Chat, noted in history')

    // The list row and the Source filter.
    await page.goto(`${BASE}/tickets?view=all&q=${tok}`)
    await page.waitForSelector(`li[data-ticket="${id}"] [data-testid=row-source] >> text=Chat`)
    await page.goto(`${BASE}/tickets?view=all&q=${tok}&source=phone`)
    await page.waitForSelector('text=Source: Phone')
    await page.waitForSelector(`li[data-ticket="${id}"]`, { state: 'detached' })
    await page.goto(`${BASE}/tickets?view=all&q=${tok}&source=chat,in_person`)
    await page.waitForSelector('text=Source: Chat, In person')
    await page.waitForSelector(`li[data-ticket="${id}"]`)
    await page.screenshot({ path: path.join(STATE, 'log-list.png') })
    step('row shows the source; Source filter and chip')

    // Straight to resolved; a bad source is refused.
    const done = await api(page, 'POST', '/api/tickets/log', { mailbox_id: mb, requester_email: email, source: 'in_person', subject: `Reset at the desk ${tok}`, body: 'Reset their password.', resolved: true })
    if (done.status !== 201) throw new Error('log resolved ' + done.status + JSON.stringify(done.body))
    made.tickets.push(done.body.ticket_id)
    if ((await api(page, 'GET', `/api/tickets/${done.body.ticket_id}?peek=1`)).body.ticket.status !== 'resolved') throw new Error('not resolved')
    if (Number(sql(`SELECT count(*) FROM customer_notices WHERE ticket_id=${done.body.ticket_id}`)) !== 0) throw new Error('logging as resolved queued a customer email')
    const bad = await api(page, 'POST', '/api/tickets/log', { mailbox_id: mb, requester_email: email, source: 'email', subject: 'x', body: 'x' })
    if (bad.status !== 400) throw new Error('email source accepted: ' + bad.status)
    step('logged as resolved; a bad source refused')

    // The form keeps a draft; phone layout fits.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    await phone.goto(`${BASE}/tickets/new?mode=log`)
    await phone.click('[role=radio]:has-text("In person")')
    await phone.fill('#log-subject', `Draft ${tok}`)
    await phone.waitForSelector('text=Draft saved')
    await phone.reload()
    await phone.waitForSelector('text=Draft restored')
    if ((await phone.inputValue('#log-subject')) !== `Draft ${tok}`) throw new Error('draft not restored')
    if ((await phone.getAttribute('[role=radio]:has-text("In person")', 'aria-checked')) !== 'true') throw new Error('source not restored')
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('log form scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'log-phone.png'), fullPage: true })
    await phone.click('button:has-text("Discard")')
    await phone.click('button:has-text("Discard draft?")')
    await phone.waitForURL(/\/tickets$/)
    step('draft kept across a reload; fits a phone')
  } finally {
    const ids = made.tickets ?? []
    if (ids.length) sql(`DELETE FROM notifications WHERE href IN (${ids.map((id) => `'/tickets/${id}'`).join(',')}); DELETE FROM activity WHERE entity_type='ticket' AND entity_id IN (${ids.join(',')}); DELETE FROM tickets WHERE id IN (${ids.join(',')})`)
    sql(`DELETE FROM tickets WHERE subject LIKE '%${tok}%'`)
    if (made.contact) sql(`DELETE FROM activity WHERE entity_type='contact' AND entity_id=${made.contact}; DELETE FROM contacts WHERE id=${made.contact}`)
  }
})
