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
  let contactId = 0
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

    // The companies table: counts, links and sorting.
    const person = await api(page, 'POST', '/api/contacts', { name: `Pat ${tag}`, emails: [`pat@eu.${domain}`], company_id: cid })
    contactId = person.body.id
    await page.goto(`${BASE}/contacts/companies`)
    await page.fill('input[placeholder="Search companies"]', name)
    const row = page.locator(`tr:has(button:text-is("${name}"))`)
    await row.waitFor()
    const cells = (await row.locator('td').allInnerTexts()).map((t) => t.trim())
    if (cells[1] !== domain || cells[2] !== '1' || cells[3] !== '1' || cells[4] !== '1' || !/ago|now/.test(cells[5])) throw new Error('row ' + JSON.stringify(cells))
    await page.click(`a[aria-label="1 open tickets from ${name}"]`)
    await page.waitForURL(new RegExp(`view=active.*company=${cid}|company=${cid}.*view=active`))
    await page.waitForSelector(`li[data-ticket="${tid}"]`)
    step('the companies table shows domain, people, open and all tickets, last activity; open count opens their active tickets')

    await page.goto(`${BASE}/contacts/companies`)
    await page.fill('input[placeholder="Search companies"]', name)
    await row.locator('td').nth(2).locator('a').click()
    await page.waitForURL(new RegExp(`/contacts/people\\?company=${cid}`))
    await page.waitForSelector(`text=At ${name}`)
    await page.waitForSelector(`tr >> text=Pat ${tag}`)
    if ((await page.locator('tbody tr').count()) !== 1) throw new Error('people filter')
    await page.click('[aria-label="Show people from every company"]')
    await page.waitForFunction(() => !location.search.includes('company='))
    await api(page, 'DELETE', `/api/contacts/${contactId}`)
    contactId = 0
    step('the people count opens People filtered to the company, with a chip to clear it')

    await page.goto(`${BASE}/contacts/companies`)
    const th = page.locator('th:has(button:text-is("Open tickets"))')
    await th.locator('button').click()
    if ((await th.getAttribute('aria-sort')) !== 'descending') throw new Error('sort ' + await th.getAttribute('aria-sort'))
    const open = (await page.locator('tbody tr td:nth-child(4)').allInnerTexts()).map((t) => Number(t.replace(/\D/g, '')))
    if (open.some((n, i) => i && n > open[i - 1])) throw new Error('not sorted ' + open)
    await th.locator('button').click()
    if ((await th.getAttribute('aria-sort')) !== 'ascending') throw new Error('sort flip')
    await page.reload()
    await page.waitForSelector('th[aria-sort=ascending]:has(button:text-is("Open tickets"))')
    await page.locator('th:has(button:text-is("Company")) button').click()
    await page.locator('th:has(button:text-is("Company")) button').click()
    if ((await page.locator('th:has(button:text-is("Company"))').getAttribute('aria-sort')) !== 'descending') throw new Error('name sort')
    await page.locator('th:has(button:text-is("Company")) button').click()
    step('columns sort both ways (numbers start biggest first) and the choice is kept')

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
    if (contactId) await api(page, 'DELETE', `/api/contacts/${contactId}`)
    await api(page, 'DELETE', `/api/companies/${cid}`)
  }
})
