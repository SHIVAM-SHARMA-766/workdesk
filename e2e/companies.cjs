// Domain → company: the admin adds email domains to a company (a free-mail
// domain is refused); a ticket from a subdomain shows the company in the
// contact panel, its row shows it, and "All their tickets" filters the list
// by it. No mail is sent.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('companies', async ({ browser, errs, step }) => {
  const tag = crypto.randomBytes(3).toString('hex')
  const name = `E2E Co ${tag}`
  const domain = `e2e-${tag}.example`
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const made = await api(page, 'POST', '/api/companies', { name })
  if (made.status !== 201 && made.status !== 200) throw new Error('company ' + JSON.stringify(made))
  const cid = made.body.id
  const [mb] = sql(`SELECT id FROM mailboxes WHERE enabled ORDER BY id LIMIT 1`).split('|')
  const tid = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, message_count, last_message_at)
    VALUES (${mb}, 'E2E company ${tag}', 'pat@eu.${domain}', 'Pat Company', 'open', 1, now()) RETURNING id`).split('\n')[0])
  sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, subject, text_body, sent_at)
    VALUES (${tid}, ${mb}, 'in', 'pat@eu.${domain}', 'Pat Company', 'E2E company', 'Hello from the EU office.', now())`)
  try {
    // Domains on the company.
    await page.goto(`${BASE}/contacts/companies?company=${cid}`)
    await page.waitForSelector('text=Email domains')
    const input = page.locator(`#dom-in-${cid}`)
    await input.fill('gmail.com')
    await page.click(`form:has(#dom-in-${cid}) button:has-text("Add")`)
    await page.waitForSelector('text=gmail.com is a free email provider')
    await input.fill(`https://www.${domain}/about`)
    await page.click(`form:has(#dom-in-${cid}) button:has-text("Add")`)
    await page.waitForSelector(`ul[aria-label="Domains of ${name}"] >> text=${domain}`)
    if ((await input.inputValue()) !== '') throw new Error('input not cleared')
    await page.screenshot({ path: path.join(STATE, 'companies-domains.png'), fullPage: true })
    step(`${domain} added to ${name} (cleaned from a URL); gmail.com refused`)

    // The ticket shows the company.
    await page.goto(`${BASE}/tickets/${tid}`)
    // The contact column starts folded below 1536 px; open it from the rail.
    const rail = page.locator('nav[aria-label="Ticket sidebar"] button[aria-label="Contact info"]')
    await rail.waitFor()
    if ((await rail.getAttribute('aria-pressed')) !== 'true') await rail.click()
    const box = page.locator('[data-testid=ticket-company]')
    await box.locator(`text=${name}`).waitFor()
    await page.screenshot({ path: path.join(STATE, 'companies-ticket.png') })
    step('a ticket from eu.' + domain + ' shows the company in the contact panel')

    await box.locator('button:has-text("All their tickets")').click()
    await page.waitForURL(new RegExp(`company=${cid}`))
    await page.waitForSelector(`text=Company: ${name}`)
    await page.waitForSelector(`li[data-ticket="${tid}"] [title=Company] >> text=${name}`)
    const rows = await page.locator('li[data-ticket]').count()
    if (rows !== 1) throw new Error('rows ' + rows)
    const res = await api(page, 'GET', `/api/tickets?view=all&company=${cid}`)
    if (res.body.items.length !== 1 || res.body.items[0].company_name !== name) throw new Error('api ' + JSON.stringify(res.body).slice(0, 200))
    step('"All their tickets" filters the list by the company; the row shows it')

    // Removing the domain unlinks the ticket.
    await page.goto(`${BASE}/contacts/companies?company=${cid}`)
    await page.click(`[aria-label="Remove ${domain}"]`)
    await page.waitForSelector(`ul[aria-label="Domains of ${name}"]`, { state: 'detached' })
    const after = (await api(page, 'GET', `/api/tickets/${tid}?peek=1`)).body.ticket
    if (after.company_id !== null) throw new Error('still linked')
    step('removing the domain unlinks the ticket')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${BASE}/tickets?view=all&company=${cid}`)
    await page.waitForSelector(`text=Company: ${name}`)
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (over > 1) throw new Error('phone overflow ' + over)
    step('phone layout')
  } finally {
    sql(`DELETE FROM tickets WHERE id = ${tid}`)
    await api(page, 'DELETE', `/api/companies/${cid}`)
  }
})
