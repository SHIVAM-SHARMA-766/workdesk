// Due dates: set on the ticket with a quick pick (saves by itself), shown as
// "Due in …"; once passed it turns red, the row says "Overdue by …", the
// ticket is in Overdue and in the "Due date passed" filter; Clear removes it.
// History notes each change. Desktop and phone. Throwaway tickets made in
// SQL; nothing is emailed.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('duedate', async ({ browser, errs, step }) => {
  const tok = 'zqdue' + crypto.randomBytes(4).toString('hex')
  const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
  const made = []
  const ticket = (subject) => {
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, last_inbound_at, message_count)
      VALUES (${mb}, '${subject} ${tok}', 'due@example.invalid', '', 'open', nullif(${proj}, 0), now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', 1) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${id}, ${mb}, 'in', 'due@example.invalid', 'Message for ${subject}', now() - interval '2 hours')`)
    made.push(id)
    return id
  }
  const a = ticket('Fix the export')
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    await page.evaluate(() => localStorage.setItem('wd.ticket.activity', '1')) // these checks read the change lines
    const peek = async () => (await api(page, 'GET', `/api/tickets/${a}?peek=1`)).body.ticket

    // Quick pick: tomorrow 17:00 local, saved on its own.
    await page.goto(`${BASE}/tickets/${a}`)
    await page.waitForSelector('label[for=prop-due]')
    await page.click('button:has-text("Tomorrow")')
    await page.waitForSelector('[data-testid=due-state] >> text=Due in')
    let due = null
    for (let i = 0; i < 30 && !due; i++) { due = (await peek()).due_at; if (!due) await page.waitForTimeout(200) }
    if (!due) throw new Error('due date not saved')
    const want = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(17, 0, 0, 0); return d.toISOString() })
    if (new Date(due).toISOString() !== want) throw new Error(`due ${due}, want ${want}`)
    await page.screenshot({ path: path.join(STATE, 'due-set.png') })
    step('Tomorrow 5 pm set from the quick pick, saved by itself')

    // Past due: red on the ticket, "Overdue by" in the list, in Overdue and the filter.
    const past = new Date(Date.now() - 3 * 3600_000).toISOString()
    const r = await api(page, 'PATCH', `/api/tickets/${a}`, { due_at: past })
    if (r.status !== 200) throw new Error('patch ' + r.status)
    await page.reload()
    await page.waitForSelector('[data-testid=due-state] span.text-red-600 >> text=Overdue by')
    await page.goto(`${BASE}/tickets?view=all&q=${tok}`)
    await page.waitForSelector(`li[data-ticket="${a}"] [data-testid=row-due] >> text=Overdue by`)
    await page.waitForSelector(`li[data-ticket="${a}"] >> text=Overdue`)
    await page.screenshot({ path: path.join(STATE, 'due-list.png') })
    const ov = await api(page, 'GET', `/api/tickets?view=overdue&q=${tok}`)
    if (!ov.body.items.some((t) => t.id === a)) throw new Error('not in Overdue')
    const fl = await api(page, 'GET', `/api/tickets?view=all&due=date_overdue&q=${tok}`)
    if (!fl.body.items.some((t) => t.id === a)) throw new Error('not in the Due date passed filter')
    step('past due: red, Overdue badge, Overdue view and filter')

    // Clear, and the history has all three.
    await page.goto(`${BASE}/tickets/${a}`)
    await page.click('[data-testid=due-state] button:has-text("Clear")')
    await page.waitForSelector('button:has-text("In a week")')
    for (let i = 0; i < 30 && (await peek()).due_at; i++) await page.waitForTimeout(200)
    if ((await peek()).due_at) throw new Error('not cleared')
    await page.click('button:has-text("changes")')
    await page.waitForSelector('text=Due by')
    await page.waitForSelector('text=Due date cleared')
    step('cleared; history notes each change')

    // Phone: the field fits in Properties.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    await phone.goto(`${BASE}/tickets/${a}`)
    await phone.click('button[role=tab]:has-text("Properties")')
    await phone.locator('label[for=prop-due]').scrollIntoViewIfNeeded()
    await phone.click('button:has-text("In a week")')
    await phone.waitForSelector('[data-testid=due-state] >> text=Due in')
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('due field scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'due-phone.png') })
    step('fits a phone')
  } finally {
    if (made.length) sql(`DELETE FROM notifications WHERE href IN (${made.map((id) => `'/tickets/${id}'`).join(',')}); DELETE FROM activity WHERE entity_type='ticket' AND entity_id IN (${made.join(',')}); DELETE FROM tickets WHERE id IN (${made.join(',')})`)
  }
})
