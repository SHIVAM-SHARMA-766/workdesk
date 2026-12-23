// Unified inbox: rows name their mailbox while the list mixes several, the
// header switches mailbox with counts of the open list and keeps it across
// default views, one email that reached two mailboxes says so in the list and
// on the ticket, and after a merge it shows once. Desktop and phone. A
// throwaway paused mailbox and tickets made in SQL; nothing is emailed.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('unifiedinbox', async ({ browser, errs, step }) => {
  const tok = 'zquni' + crypto.randomBytes(4).toString('hex')
  const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes WHERE enabled ORDER BY id LIMIT 1').split('|')
  const made = []
  let box = 0
  try {
    box = Number(sql(`INSERT INTO mailboxes (email, username, display_name, color, password_enc, enabled, project_id)
      VALUES ('sales-${tok}@example.invalid', 'x', 'Sales ${tok}', '#10b981', '\\x00', false, nullif(${proj}, 0)) RETURNING id`).split('\n')[0])
    const ticket = (inbox, subject, req, msgid, mins) => {
      const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, last_inbound_at, message_count, unread)
        VALUES (${inbox}, '${subject} ${tok}', '${req}', '', 'open', nullif(${proj}, 0), now() - interval '${mins} minutes', now() - interval '${mins} minutes', now() - interval '${mins} minutes', 1, true) RETURNING id`).split('\n')[0])
      made.push(id)
      sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, message_id, from_email, text_body, sent_at)
        VALUES (${id}, ${inbox}, 'in', '${msgid}-${tok}@example.invalid', '${req}', 'Please send a quote', now() - interval '${mins} minutes')`)
      return id
    }
    const a = ticket(mb, 'Quote for ten seats', `ravi-${tok}@example.invalid`, 'q1', 20)
    const b = ticket(box, 'Quote for ten seats', `ravi-${tok}@example.invalid`, 'q1', 19)
    const c = ticket(box, 'Delivery date', `meena-${tok}@example.invalid`, 'd1', 10)

    const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
    const page = await ctx.newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    await page.evaluate(() => { localStorage.removeItem('wd.tickets.density'); localStorage.removeItem('wd.tickets.views') })
    await page.goto(`${BASE}/tickets?view=all&q=${tok}`)
    const row = (id) => page.locator(`li[data-ticket="${id}"]`)
    await row(a).waitFor()
    const tag = async (id) => (await row(id).locator('[data-testid=row-mailbox]').innerText()).trim()
    if (await tag(b) !== `Sales ${tok}`) throw new Error('row names its mailbox: ' + await tag(b))
    if (!(await row(a).locator('[data-testid=row-copies]').innerText()).includes(`#${b}`)) throw new Error('copy not marked on a')
    if (await row(c).locator('[data-testid=row-copies]').count()) throw new Error('a single email marked as a copy')
    step('rows name their mailbox and mark the email that reached two')

    // The switcher counts this list, and picking narrows it.
    const sw = page.locator('[data-testid=mailbox-switcher]')
    if (!(await sw.innerText()).includes('All mailboxes')) throw new Error('switcher label')
    await sw.click()
    const pick = (id) => page.locator(`[data-mailbox-pick="${id}"]`)
    await pick(box).locator('text=2 unread').waitFor()
    await pick(mb).locator('text=1 unread').waitFor()
    await page.screenshot({ path: path.join(STATE, 'unified-switcher.png') })
    await pick(box).click()
    await row(a).waitFor({ state: 'detached' })
    await row(c).waitFor()
    if (await row(c).locator('[data-testid=row-mailbox]').count()) throw new Error('mailbox repeated on every row of a one-mailbox list')
    if (!(await sw.innerText()).includes(`Sales ${tok}`)) throw new Error('switcher does not name the pick')
    step('switcher: counts per mailbox, picking one narrows the list')

    // Moving to another default view stays in the mailbox, with its counts.
    await page.goto(`${BASE}/tickets?mailbox=${box}`)
    await row(c).waitFor()
    const col = page.getByRole('button', { name: /^Unassigned tickets/ }).first()
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /^Unassigned tickets\s*2$/.test(x.innerText.trim())))
    await col.click()
    await page.waitForURL((u) => u.searchParams.get('view') === 'unassigned' && u.searchParams.get('mailbox') === String(box))
    await row(b).waitFor()
    await sw.click()
    await page.getByRole('menuitemradio', { name: /^All mailboxes/ }).click()
    await page.waitForURL((u) => !u.searchParams.get('mailbox'))
    step('the mailbox stays across default views, with its own counts; All mailboxes clears it')

    // On the ticket: said once, linked, and mergeable.
    await page.goto(`${BASE}/tickets/${a}`)
    const banner = page.locator('[data-testid=copies-banner]')
    await banner.waitFor()
    const text = await banner.innerText()
    if (!text.includes(`sales-${tok}@example.invalid`) || !text.includes(`#${b}`) || !/unassigned/.test(text)) throw new Error('banner: ' + text)
    await page.screenshot({ path: path.join(STATE, 'unified-ticket.png') })
    await banner.getByRole('link', { name: /Merge/ }).click()
    await page.waitForURL(/\/tickets\/merge/)
    await page.locator(`input[aria-label="Keep #${a} as the primary"]`).check()
    const go = page.getByRole('button', { name: /Merge/ }).last()
    await go.click()
    await page.waitForTimeout(200)
    if (/\/merge/.test(page.url())) await page.getByRole('button', { name: /Merge/ }).last().click()
    await page.waitForURL(new RegExp(`/tickets/${a}$`))
    await page.locator('[data-testid=also-in]').waitFor()
    if (await page.locator('[data-message]').count() !== 1) throw new Error('the merged email shows more than once')
    if (await banner.count()) throw new Error('banner after merge')
    step('ticket: the other copy is linked; merged, the email shows once')

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    await phone.goto(`${BASE}/tickets?view=all&q=${tok}`)
    await phone.locator(`li[data-ticket="${c}"]`).waitFor()
    await phone.locator('[data-testid=mailbox-switcher]').click()
    await phone.locator(`[data-mailbox-pick="${box}"]`).waitFor()
    await phone.screenshot({ path: path.join(STATE, 'unified-phone.png') })
    const over = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (over > 1) throw new Error('phone overflows by ' + over)
    await phone.locator(`[data-mailbox-pick="${box}"]`).click()
    await phone.waitForURL((u) => u.searchParams.get('mailbox') === String(box))
    step(`phone: the switcher fits and works`)
  } finally {
    if (made.length) {
      sql(`DELETE FROM activity WHERE entity_type='ticket' AND entity_id IN (${made.join(',')})`)
      sql(`UPDATE tickets SET merged_into_id=NULL WHERE id IN (${made.join(',')})`)
      sql(`DELETE FROM tickets WHERE id IN (${made.join(',')})`)
    }
    if (box) sql(`DELETE FROM mailboxes WHERE id=${box}`)
  }
})
