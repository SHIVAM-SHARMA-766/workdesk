// Merging tickets: from a ticket's more-menu and from list bulk actions, on
// the merge page (search to add, pick the primary, two-step confirm). The
// merged ticket points at the primary and refuses replies; the primary has
// the whole conversation and the other requester as Cc. Nothing is emailed.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('merge', async ({ browser, errs, step }) => {
  const tok = 'zqmerge' + crypto.randomBytes(4).toString('hex')
  const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
  const made = []
  const ticket = (subject, req, hoursAgo) => {
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, last_inbound_at, message_count)
      VALUES (${mb}, '${subject} ${tok}', '${req}', '', 'open', nullif(${proj}, 0), now() - interval '${hoursAgo} hours', now() - interval '${hoursAgo} hours', now() - interval '${hoursAgo} hours', 1) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${id}, ${mb}, 'in', '${req}', 'Message for ${subject}', now() - interval '${hoursAgo} hours')`)
    made.push(id)
    return id
  }
  const a = ticket('Printer broken', 'ravi@example.invalid', 30)
  const b = ticket('Printer still broken', 'ravi@example.invalid', 20)
  const c = ticket('Office printer down', 'meena@example.invalid', 10)
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    await page.evaluate(() => localStorage.setItem('wd.ticket.activity', '1')) // these checks read the change lines

    // From ticket B's more-menu to the merge page with B already in it.
    await page.goto(`${BASE}/tickets/${b}`)
    await page.click('button[aria-label="More actions"]')
    await page.click('text=Merge with other tickets…')
    await page.waitForURL(new RegExp(`/tickets/merge\\?ids=${b}$`))
    await page.waitForSelector(`section[aria-label="Tickets to merge"] >> text=#${b}`)
    // Ravi's other ticket is suggested; Meena's is found by number.
    await page.click(`ul[aria-label="Search results"] button:has-text("#${a}")`)
    await page.fill('#merge-search', `#${c}`)
    await page.click(`ul[aria-label="Search results"] button:has-text("#${c}")`)
    await page.waitForURL(new RegExp(`ids=${b}%2C${a}%2C${c}|ids=${b},${a},${c}`))
    // The oldest (A) is the primary by default; Meena is offered as Cc.
    if (!(await page.isChecked(`input[aria-label="Keep #${a} as the primary"]`))) throw new Error('oldest ticket is not the default primary')
    await page.waitForSelector('section[aria-label="Merge summary"] >> text=meena@example.invalid')
    await page.waitForSelector(`button:has-text("Merge 3 tickets into #${a}")`)
    await page.screenshot({ path: path.join(STATE, 'merge-page.png'), fullPage: true })
    await page.click(`button:has-text("Merge 3 tickets into #${a}")`)
    await page.click('button:has-text("Merge for good?")')
    await page.waitForURL(new RegExp(`/tickets/${a}$`))
    step(`merged #${b} and #${c} into #${a} from the ticket page`)

    // The primary: all three messages, Meena on Cc, the merge in the activity.
    await page.waitForSelector('text=Message for Office printer down')
    await page.waitForSelector('text=Message for Printer still broken')
    await page.waitForSelector('div[aria-label="Cc on replies"] >> text=meena@example.invalid')
    await page.waitForSelector(`text=Merged #${b}, #${c} into this ticket`)
    const pa = (await api(page, 'GET', `/api/tickets/${a}?peek=1`)).body.ticket
    if (pa.message_count !== 3 || pa.cc_emails.join() !== 'meena@example.invalid') throw new Error('primary ' + JSON.stringify(pa))
    // A reply would prefill the Cc (not sent: closed again unsent).
    await page.click('button[title="Reply (r)"]')
    await page.waitForFunction(() => [...document.querySelectorAll('input, textarea')].some((x) => x.value.includes('meena@example.invalid')))
    await page.screenshot({ path: path.join(STATE, 'merge-primary.png') })
    step('primary holds the whole conversation; Cc prefilled on reply')

    // The merged ticket: banner, link, no reply, no property edits.
    await page.goto(`${BASE}/tickets/${c}`)
    await page.waitForSelector(`[role=status] >> text=This ticket was merged into`)
    await page.waitForSelector(`text=Replies and notes go on`)
    if (await page.locator('button[title="Reply (r)"]').count()) throw new Error('reply offered on a merged ticket')
    if (!(await page.isDisabled('#prop-priority'))) throw new Error('properties editable on a merged ticket')
    const blocked = await api(page, 'POST', `/api/tickets/${c}/notes`, { body: 'late' })
    if (blocked.status !== 409) throw new Error('note on merged ticket: ' + blocked.status)
    await page.screenshot({ path: path.join(STATE, 'merge-merged.png') })
    await page.click(`a:has-text("Open #${a}")`)
    await page.waitForURL(new RegExp(`/tickets/${a}$`))
    step('merged ticket points at the primary and refuses work')

    // Bulk: select two in the list, merge, keep the newer one this time.
    const d = ticket('Invoice question', 'sita@example.invalid', 5)
    const e = ticket('Invoice question again', 'sita@example.invalid', 2)
    await page.goto(`${BASE}/tickets?view=all&q=${tok}%20invoice`)
    await page.check(`input[aria-label="Select ticket ${d}"]`)
    await page.check(`input[aria-label="Select ticket ${e}"]`)
    await page.click('button[title="Merge the selected tickets into one"]')
    await page.waitForURL(/\/tickets\/merge\?ids=/)
    await page.check(`input[aria-label="Keep #${e} as the primary"]`)
    if (await page.locator('section[aria-label="Merge summary"] input[type=checkbox]').count()) throw new Error('Cc offered for the same requester')
    await page.click(`button:has-text("Merge 2 tickets into #${e}")`)
    await page.click('button:has-text("Merge for good?")')
    await page.waitForURL(new RegExp(`/tickets/${e}$`))
    const pd = (await api(page, 'GET', `/api/tickets/${d}?peek=1`)).body.ticket
    if (pd.merged_into_id !== e || pd.status !== 'closed') throw new Error('bulk merge ' + JSON.stringify(pd))
    await page.goto(`${BASE}/tickets?view=all&q=${tok}%20invoice`)
    await page.waitForSelector(`text=Merged into #${e}`)
    step(`bulk-merged #${d} into #${e} (picked the newer as primary)`)

    // Phone layout of the merge page.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    const f = ticket('Phone check', 'x@example.invalid', 1)
    const g = ticket('Phone check two', 'y@example.invalid', 1)
    await phone.goto(`${BASE}/tickets/merge?ids=${f},${g}`)
    await phone.waitForSelector(`button:has-text("Merge 2 tickets")`)
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    if (overflow) throw new Error('merge page scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'merge-phone.png'), fullPage: true })
    step('merge page fits a phone')
  } finally {
    if (made.length) sql(`DELETE FROM activity WHERE entity_type='ticket' AND entity_id IN (${made.join(',')}); DELETE FROM tickets WHERE id IN (${made.join(',')})`)
  }
})
