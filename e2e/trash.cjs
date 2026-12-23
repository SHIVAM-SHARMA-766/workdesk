// Trash: deleting a ticket from its page (two-step) or in bulk (with Undo)
// moves it to Trash, out of every other view. In Trash the ticket is read
// only, with a banner saying when it goes for good; Restore brings it back;
// admins delete for good (one, several, or Empty trash). Desktop and phone.
// Throwaway tickets made in SQL; nothing is emailed.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('trash', async ({ browser, errs, step }) => {
  const tok = 'zqtrash' + crypto.randomBytes(4).toString('hex')
  const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
  const made = []
  const ticket = (subject, req, hoursAgo) => {
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, last_inbound_at, message_count)
      VALUES (${mb}, '${subject} ${tok}', '${req}', '', 'open', nullif(${proj}, 0), now() - interval '${hoursAgo} hours', now() - interval '${hoursAgo} hours', now() - interval '${hoursAgo} hours', 1) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${id}, ${mb}, 'in', '${req}', 'Message for ${subject}', now() - interval '${hoursAgo} hours')`)
    made.push(id)
    return id
  }
  const peek = async (page, id) => (await api(page, 'GET', `/api/tickets/${id}?peek=1`))
  const a = ticket('Printer broken', 'ravi@example.invalid', 30)
  const b = ticket('Invoice copy', 'meena@example.invalid', 20)
  const c = ticket('Password reset', 'sita@example.invalid', 10)
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    await page.evaluate(() => localStorage.setItem('wd.ticket.activity', '1')) // these checks read the change lines

    // From the ticket's more-menu: a second click moves it to Trash.
    await page.goto(`${BASE}/tickets/${a}`)
    await page.waitForSelector('text=Message for Printer broken')
    await page.click('button[aria-label="More actions"]')
    await page.click('[role=menu] button:has-text("Delete")')
    await page.click('button:has-text("Click again: move to Trash and open the next ticket")')
    await page.waitForURL((u) => !u.pathname.endsWith(`/tickets/${a}`))
    const pa = (await peek(page, a)).body.ticket
    if (!pa.deleted_at || !pa.deleted_by || !pa.purge_at) throw new Error('not in trash ' + JSON.stringify(pa))
    const all = await api(page, 'GET', `/api/tickets?view=all&q=${tok}`)
    if (all.body.items.some((t) => t.id === a)) throw new Error('trashed ticket still in All tickets')
    step(`#${a} moved to Trash from its page; gone from All tickets`)

    // Trash view: the row says when it goes; the ticket is read only.
    await page.goto(`${BASE}/tickets?view=trash&q=${tok}`)
    await page.waitForSelector('nav[aria-label="Ticket views"] button[aria-current=page]:has-text("Deleted tickets")')
    await page.waitForSelector('text=Deleted tickets stay here for 30 days')
    await page.waitForSelector(`li[data-ticket="${a}"] >> text=gone for good in 30 days`)
    if (!(await page.isDisabled(`li[data-ticket="${a}"] select[aria-label="Status of ticket ${a}"]`))) throw new Error('status editable in Trash')
    await page.screenshot({ path: path.join(STATE, 'trash-list.png') })
    await page.click(`li[data-ticket="${a}"]`)
    await page.waitForURL(new RegExp(`/tickets/${a}`))
    await page.waitForSelector('[role=status] >> text=In Trash')
    await page.waitForSelector('[role=status] >> text=unless restored')
    await page.waitForSelector('text=Restore this ticket to reply or add notes.')
    if (await page.locator('button[title="Reply (r)"]').count()) throw new Error('reply offered in Trash')
    if (!(await page.isDisabled('#prop-priority'))) throw new Error('properties editable in Trash')
    const blocked = await api(page, 'POST', `/api/tickets/${a}/notes`, { body: 'late' })
    if (blocked.status !== 409) throw new Error('note in Trash: ' + blocked.status)
    await page.screenshot({ path: path.join(STATE, 'trash-ticket.png') })
    step('in Trash: banner, read only, notes refused')

    // Restore brings it back as it was.
    await page.click('[role=status] button:has-text("Restore")')
    await page.waitForSelector('button[title="Reply (r)"]')
    if ((await page.locator('[role=status] >> text=In Trash').count()) > 0) throw new Error('banner after restore')
    if ((await peek(page, a)).body.ticket.deleted_at) throw new Error('still deleted after restore')
    // The two changes fold into one line until opened.
    await page.click('button:has-text("2 changes")')
    await page.waitForSelector('text=Moved to Trash')
    await page.waitForSelector('text=Restored from Trash')
    step('restored from the banner; history says so')

    // Bulk delete with Undo, then delete again.
    await page.goto(`${BASE}/tickets?view=all&q=${tok}`)
    await page.check(`input[aria-label="Select ticket ${b}"]`)
    await page.check(`input[aria-label="Select ticket ${c}"]`)
    await page.click('div[aria-label="Bulk actions"] button:has-text("Delete")')
    await page.waitForSelector('[role=status] >> text=Moved 2 tickets to Trash.')
    await page.waitForSelector(`li[data-ticket="${b}"]`, { state: 'detached' })
    await page.click('[role=status] button:has-text("Undo")')
    await page.waitForSelector('[role=status] >> text=Restored 2 tickets.')
    await page.waitForSelector(`li[data-ticket="${b}"]`)
    await page.check(`input[aria-label="Select ticket ${b}"]`)
    await page.check(`input[aria-label="Select ticket ${c}"]`)
    await page.click('div[aria-label="Bulk actions"] button:has-text("Delete")')
    await page.waitForSelector('[role=status] >> text=Moved 2 tickets to Trash.')
    step('bulk delete, undo, delete again')

    // Trash: the bulk bar only restores or deletes for good.
    await page.goto(`${BASE}/tickets?view=trash&q=${tok}`)
    await page.check(`input[aria-label="Select ticket ${b}"]`)
    for (const gone of ['Set status', 'Assign to', 'Add tag']) {
      if (await page.locator(`div[aria-label="Bulk actions"] [aria-label="${gone}"]`).count()) throw new Error(`${gone} offered in Trash`)
    }
    await page.click('div[aria-label="Bulk actions"] button:has-text("Delete forever")')
    await page.click('button:has-text("Delete 1 ticket for good? This cannot be undone")')
    await page.waitForSelector('[role=status] >> text=Deleted 1 ticket for good.')
    if ((await peek(page, b)).status !== 404) throw new Error('deleted ticket still opens')
    if (Number(sql(`SELECT count(*) FROM messages WHERE ticket_id = ${b}`)) !== 0) throw new Error('messages left')
    if (Number(sql(`SELECT count(*) FROM activity WHERE entity_type='ticket' AND entity_id=${b} AND action='deleted_forever'`)) !== 1) throw new Error('no audit line')
    step(`#${b} deleted for good from Trash; audit line kept`)

    // Phone: Trash view and the banner fit.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    await phone.goto(`${BASE}/tickets?view=trash&q=${tok}`)
    await phone.waitForSelector(`li[data-ticket="${c}"]`)
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('Trash scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'trash-phone.png') })
    await phone.goto(`${BASE}/tickets/${c}`)
    await phone.waitForSelector('[role=status] >> text=In Trash')
    await phone.waitForSelector('[role=status] button:has-text("Delete forever")')
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('trashed ticket scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'trash-phone-ticket.png') })
    step('Trash fits a phone')

    // Empty trash, only when everything in it is ours (never someone's real tickets).
    const inTrash = (await api(page, 'GET', '/api/tickets?view=trash&limit=200')).body.items.map((t) => t.id)
    if (inTrash.every((id) => made.includes(id))) {
      await page.goto(`${BASE}/tickets?view=trash`)
      await page.click('button:has-text("Empty trash")')
      await page.click(`button:has-text("Delete all ${inTrash.length} for good? This cannot be undone")`)
      await page.waitForSelector(`[role=status] >> text=Deleted ${inTrash.length} ticket`)
      await page.waitForSelector('text=No deleted tickets')
      if ((await peek(page, c)).status !== 404) throw new Error('empty trash left #' + c)
      step('Empty trash')
    } else {
      step(`Empty trash skipped: Trash holds ${inTrash.length - inTrash.filter((id) => made.includes(id)).length} other tickets`)
    }
  } finally {
    if (made.length) sql(`DELETE FROM activity WHERE entity_type='ticket' AND entity_id IN (${made.join(',')}); DELETE FROM tickets WHERE id IN (${made.join(',')})`)
  }
})
