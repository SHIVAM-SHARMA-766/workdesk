// Spam: a spam ticket shows a banner that blocks its sender (address or
// whole domain), unblocks, and releases it with Not spam; the Spam view says
// what happens to spam and bulk-releases; Settings › Spam blocks and
// unblocks senders (shared services refused) and previews moving old spam to
// Trash (the save is answered by the check itself, so no real spam moves).
// Mail from a blocked sender becoming spam is covered by the Go tests.
// Throwaway tickets made in SQL; blocks are on a throwaway
// <tok>.example.invalid domain, removed in `finally`. Phone layout.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('spam', async ({ browser, errs, step }) => {
  const tok = 'zqsp' + crypto.randomBytes(4).toString('hex')
  const dom = `${tok}.example.invalid`
  const from = `pest@${dom}`
  const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
  const made = []
  const ticket = (subject, status) => {
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, message_count)
      VALUES (${mb}, '${subject} ${tok}', '${from}', 'E2E Pest', '${status}', nullif(${proj}, 0), now(), now(), 1) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${id}, ${mb}, 'in', '${from}', 'Cheap watches', now())`)
    made.push(id)
    return id
  }
  const a = ticket('Cheap watches', 'spam')
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    const blocked = () => sql(`SELECT string_agg(pattern, ',' ORDER BY pattern) FROM blocked_senders WHERE pattern LIKE '%${tok}%'`)

    // The banner: block the address, unblock, block the domain.
    await page.goto(`${BASE}/tickets/${a}`)
    const banner = page.locator('[data-testid=spam-banner]')
    await banner.locator('text=Marked as spam').waitFor()
    await banner.locator(`button:has-text("Block ${from}")`).click()
    await banner.locator(`text=Mail from ${from} is blocked`).waitFor()
    if (blocked() !== from) throw new Error('address not blocked: ' + blocked())
    await page.screenshot({ path: path.join(STATE, 'spam-banner.png') })
    await banner.locator('button:has-text("Unblock")').click()
    await banner.locator(`button:has-text("Block all of ${dom}")`).click()
    await banner.locator(`text=(the whole domain)`).waitFor()
    if (blocked() !== dom) throw new Error('domain not blocked: ' + blocked())
    await banner.locator('button:has-text("Unblock")').click()
    await banner.locator(`button:has-text("Block ${from}")`).waitFor()
    if (blocked()) throw new Error('not unblocked')
    step('spam banner blocks the address or the domain, and unblocks')

    // Not spam: back to open, banner gone.
    await banner.locator('button:has-text("Not spam")').click()
    await banner.waitFor({ state: 'detached' })
    if (sql(`SELECT status FROM tickets WHERE id=${a}`) !== 'open') throw new Error('not released')
    step('Not spam releases it')

    // The Spam view: a note, and bulk Not spam.
    sql(`UPDATE tickets SET status='spam' WHERE id=${a}`)
    const b = ticket('Free crypto', 'spam')
    await page.goto(`${BASE}/tickets?view=spam&q=${tok}`)
    await page.waitForSelector('[data-testid=spam-info] >> text=Mail from blocked senders lands here')
    await page.waitForSelector(`li[data-ticket="${b}"]`)
    await page.check(`[aria-label="Select ticket ${a}"]`)
    await page.check(`[aria-label="Select ticket ${b}"]`)
    if (await page.locator('[aria-label="Bulk actions"] button:text-is("Spam")').count()) throw new Error('Spam offered in the Spam view')
    await page.click('[aria-label="Bulk actions"] button:has-text("Not spam")')
    await page.waitForSelector(`li[data-ticket="${b}"]`, { state: 'detached' })
    if (sql(`SELECT string_agg(status, ',') FROM tickets WHERE id IN (${a}, ${b})`) !== 'open,open') throw new Error('bulk not spam')
    step('Spam view explains itself; bulk Not spam')

    // Settings › Spam: block from the form, refused shared domains, unblock.
    await page.goto(`${BASE}/settings/spam`)
    await page.fill('#blk-pattern', 'gmail.com')
    await page.click('form[aria-label="Block a sender"] button:has-text("Block")')
    await page.waitForSelector('text=would block everyone who uses it')
    await page.fill('#blk-pattern', `@${dom.toUpperCase()}`)
    await page.fill('#blk-note', 'E2E junk')
    await page.click('form[aria-label="Block a sender"] button:has-text("Block")')
    await page.waitForSelector(`[role=status] >> text=${dom} is blocked.`)
    const row = page.locator(`li[data-blocked="${dom}"]`)
    await row.locator('text=Whole domain').waitFor()
    await row.locator('text=E2E junk').waitFor()
    await row.locator('text=Nothing stopped yet').waitFor()
    await page.fill('[aria-label="Search blocked senders"]', tok)
    await row.waitFor()
    await page.fill('[aria-label="Search blocked senders"]', tok + 'nomatch')
    await page.waitForSelector('text=No blocked sender matches.')
    await page.fill('[aria-label="Search blocked senders"]', tok)
    await page.screenshot({ path: path.join(STATE, 'spam-settings.png'), fullPage: true })
    await row.locator(`button[aria-label="Unblock ${dom}"]`).click()
    await row.locator('button:has-text("Unblock?")').click()
    await row.waitFor({ state: 'detached' })
    if (blocked()) throw new Error('not unblocked from settings')
    step('Settings › Spam blocks a domain with a note, searches, refuses gmail.com, unblocks')

    // Old spam to Trash: the preview counts; the save is answered here.
    let saved = null
    await page.route('**/api/settings', async (route) => {
      const req = route.request()
      if (req.method() === 'PATCH') { saved = JSON.parse(req.postData()).spam_delete_days; return route.fulfill({ json: { spam_delete_days: saved } }) }
      const res = await route.fetch()
      const body = await res.json()
      return route.fulfill({ json: saved == null ? body : { ...body, spam_delete_days: saved } })
    })
    await page.goto(`${BASE}/settings/spam`)
    await page.click('[role=radio]:has-text("After 30 days")')
    await page.waitForSelector('[data-testid=spam-preview] >> text=/older than that|No spam is that old yet/')
    if (saved !== 30) throw new Error('setting not sent: ' + saved)
    await page.goto(`${BASE}/tickets?view=spam`)
    await page.waitForSelector('[data-testid=spam-info] >> text=Spam moves to Trash 30 days after it was marked.')
    await page.unroute('**/api/settings')
    step('old spam setting previews and saves; the Spam view says when it goes')

    // Phone.
    sql(`UPDATE tickets SET status='spam' WHERE id=${a}`)
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    for (const url of [`/tickets/${a}`, '/settings/spam']) {
      await phone.goto(`${BASE}${url}`)
      await phone.waitForSelector(url.includes('settings') ? '#blk-pattern' : '[data-testid=spam-banner] >> text=Not spam')
      if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error(`${url} scrolls sideways on a phone`)
    }
    await phone.goto(`${BASE}/tickets/${a}`)
    await phone.waitForSelector('[data-testid=spam-banner]')
    await phone.screenshot({ path: path.join(STATE, 'spam-phone.png') })
    step('fits a phone')
  } finally {
    sql(`DELETE FROM blocked_senders WHERE pattern LIKE '%${tok}%'`)
    if (made.length) sql(`DELETE FROM tickets WHERE id IN (${made.join(',')})`)
  }
})
