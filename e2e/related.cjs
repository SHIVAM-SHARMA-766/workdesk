// Related tickets: linking from the ticket's fields (same requester's tickets
// suggested, search by #number), the link showing on both tickets and in
// their history, Esc closing the search without leaving the ticket, and
// unlinking from the other side. Desktop and phone. Throwaway tickets made in
// SQL; nothing is emailed.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('related', async ({ browser, errs, step }) => {
  const tok = 'zqrel' + crypto.randomBytes(4).toString('hex')
  const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
  const made = []
  const ticket = (subject, req, hoursAgo) => {
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, last_inbound_at, message_count)
      VALUES (${mb}, '${subject} ${tok}', '${req}', '', 'open', nullif(${proj}, 0), now() - interval '${hoursAgo} hours', now() - interval '${hoursAgo} hours', now() - interval '${hoursAgo} hours', 1) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${id}, ${mb}, 'in', '${req}', 'Message for ${subject}', now() - interval '${hoursAgo} hours')`)
    made.push(id)
    return id
  }
  const req = `ravi-${tok}@example.invalid`
  const a = ticket('Site A down', req, 30)
  const b = ticket('Site A still down', req, 20)
  const c = ticket('Billing for site A', 'meena@example.invalid', 10)
  const block = 'div[data-testid=related-tickets]'
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    await page.evaluate(() => localStorage.setItem('wd.ticket.activity', '1')) // these checks read the change lines

    // Empty, then the requester's other ticket is offered first.
    await page.goto(`${BASE}/tickets/${a}`)
    await page.waitForSelector(`${block} >> text=None.`)
    await page.click(`${block} button:has-text("Link ticket")`)
    await page.waitForSelector(`${block} >> text=Other tickets from this requester`)
    await page.click(`button[aria-label="Link #${b}"]`)
    await page.waitForSelector(`${block} li[data-related="${b}"]`)
    if (await page.locator(`button[aria-label="Link #${b}"]`).count()) throw new Error('linked ticket still offered')
    step(`linked #${b} from the requester's suggestions`)

    // Search by number for someone else's ticket.
    await page.fill('input[aria-label="Find a ticket to link"]', `#${c}`)
    await page.click(`button[aria-label="Link #${c}"]`)
    await page.waitForSelector(`${block} li[data-related="${c}"]`)
    await page.screenshot({ path: path.join(STATE, 'related-linking.png') })
    // Esc closes the search, not the ticket.
    await page.press('input[aria-label="Find a ticket to link"]', 'Escape')
    await page.waitForSelector('input[aria-label="Find a ticket to link"]', { state: 'detached' })
    if (!page.url().endsWith(`/tickets/${a}`)) throw new Error('Esc left the ticket: ' + page.url())
    const rel = (await api(page, 'GET', `/api/tickets/${a}/related`)).body.items.map((x) => x.id)
    if (rel.length !== 2 || !rel.includes(b) || !rel.includes(c)) throw new Error('related ' + JSON.stringify(rel))
    step(`linked #${c} by number; Esc only closed the search`)

    // The other side shows it, with the history line; unlink from there.
    await page.goto(`${BASE}/tickets/${c}`)
    await page.waitForSelector(`${block} li[data-related="${a}"]`)
    await page.waitForSelector(`text=Linked to #${a}`)
    await page.hover(`${block} li[data-related="${a}"]`)
    await page.click(`button[aria-label="Unlink #${a}"]`)
    await page.waitForSelector(`${block} li[data-related="${a}"]`, { state: 'detached' })
    // Two changes in a row fold into one line until opened.
    await page.click('button:has-text("2 changes")')
    await page.waitForSelector(`text=Unlinked from #${a}`)
    const left = (await api(page, 'GET', `/api/tickets/${a}/related`)).body.items.map((x) => x.id)
    if (left.join() !== String(b)) throw new Error('after unlink ' + JSON.stringify(left))
    // Linking to itself is refused by the server.
    const self = await api(page, 'POST', `/api/tickets/${a}/related`, { ticket_id: a })
    if (self.status !== 400) throw new Error('self link: ' + self.status)
    step('shows on both tickets; unlinked from the other side')

    // Phone: the block sits in Properties and fits.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    await phone.goto(`${BASE}/tickets/${a}`)
    await phone.click('button[role=tab]:has-text("Properties")')
    await phone.waitForSelector(`${block} li[data-related="${b}"]`)
    await phone.locator(block).scrollIntoViewIfNeeded()
    await phone.click(`${block} button:has-text("Link ticket")`)
    await phone.waitForSelector('input[aria-label="Find a ticket to link"]')
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('related block scrolls sideways on a phone')
    if (!(await phone.isVisible(`button[aria-label="Unlink #${b}"]`))) throw new Error('unlink hidden on touch')
    await phone.screenshot({ path: path.join(STATE, 'related-phone.png') })
    step('fits a phone; unlink visible without hover')
  } finally {
    if (made.length) {
      const ids = made.join(',')
      sql(`DELETE FROM links WHERE (src_type='ticket' AND src_id IN (${ids})) OR (dst_type='ticket' AND dst_id IN (${ids})); DELETE FROM activity WHERE entity_type='ticket' AND entity_id IN (${ids}); DELETE FROM tickets WHERE id IN (${ids})`)
    }
  }
})
