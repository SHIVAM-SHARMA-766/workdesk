// Ticket list: comfortable cards show full subjects (two lines) and hide the
// property chevrons until hover; compact is a table with a column head, one
// line per ticket, is remembered, keeps status editable in place, and is never
// used on phones. The list pages (25/50/100 a page) instead of loading on scroll,
// and an open filter panel never makes the whole page scroll.
const { execFileSync } = require('child_process')
const { BASE, signIn, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('ticketlist', async ({ browser, errs, step }) => {
  const stamp = Date.now().toString(36)
  const mb = sql(`SELECT id FROM mailboxes WHERE enabled ORDER BY id LIMIT 1`)
  const tid = sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, message_count, last_message_at)
    VALUES (${mb}, 'E2E density ${stamp} a long subject that should be readable in full on the comfortable list without being cut off half way through', 'cust-dens@example.invalid', 'Dana Lee', 'open', 1, now() + interval '1 minute') RETURNING id`).split('\n')[0]
  try {
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  await page.evaluate(() => localStorage.removeItem('wd.tickets.density'))
  await page.goto(BASE + '/tickets?view=all&q=' + encodeURIComponent('E2E density ' + stamp))
  await page.waitForSelector('[data-row="0"]')

  const quiet = await page.evaluate(() => {
    const row = document.querySelector('[data-row="0"]')
    const chev = row.querySelector('label svg.lucide-chevron-down')
    return chev ? getComputedStyle(chev).opacity : 'none'
  })
  if (quiet !== '0') throw new Error('chevron visible without hover: ' + quiet)
  // Comfortable: cards, subjects over two lines, no column head.
  const clamp = await page.evaluate(() => getComputedStyle(document.querySelector('[data-row="0"] .line-clamp-2')).webkitLineClamp)
  if (clamp !== '2') throw new Error('subject not allowed two lines: ' + clamp)
  if (await page.locator('[data-testid=list-head]').count()) throw new Error('column head shown on cards')
  const cardH = await page.locator('[data-row="0"]').evaluate((e) => e.getBoundingClientRect().height)
  step(`comfortable: cards, chevrons hidden until hover, subjects wrap (row ${Math.round(cardH)}px)`)

  await page.click('button[aria-label="Compact rows"]')
  const rowH = await page.locator('[data-row="0"]').evaluate((e) => e.getBoundingClientRect().height)
  if (rowH > 40) throw new Error('compact row too tall: ' + rowH)
  await page.reload()
  await page.waitForSelector('[data-row="0"]')
  if ((await page.locator('button[aria-label="Compact rows"]').getAttribute('aria-pressed')) !== 'true') throw new Error('density not remembered')
  const h2 = await page.locator('[data-row="0"]').evaluate((e) => e.getBoundingClientRect().height)
  if (h2 > 40) throw new Error('compact not restored after reload: ' + h2)
  await page.waitForSelector('[data-testid=list-head] >> text=Subject')
  step(`compact: a table with a column head, ${Math.round(rowH)}px rows, remembered after reload`)

  // Status stays editable in place in compact rows (change and change back).
  const id = tid
  const sel = page.locator(`select[aria-label="Status of ticket ${id}"]`)
  const before = await sel.inputValue()
  const other = before === 'pending' ? 'open' : 'pending'
  await sel.selectOption(other)
  await page.waitForFunction(([i, v]) => document.querySelector(`select[aria-label="Status of ticket ${i}"]`)?.value === v, [id, other])
  await page.locator(`select[aria-label="Status of ticket ${id}"]`).selectOption(before)
  await page.waitForFunction(([i, v]) => document.querySelector(`select[aria-label="Status of ticket ${i}"]`)?.value === v, [id, before])
  step('status editable in place in a compact row')

  // Numbered pages instead of endless scrolling; the size is remembered.
  await page.goto(BASE + '/tickets?view=all')
  await page.waitForSelector('[data-row="0"]')
  await page.selectOption('select[aria-label="Tickets per page"]', '25')
  await page.waitForFunction(() => document.querySelectorAll('[data-row]').length === 25)
  const count1 = await page.textContent('[data-testid=list-count]')
  if (!/^1–25 of \d+$/.test(count1)) throw new Error('page 1 count: ' + count1)
  const first1 = await page.getAttribute('[data-row="0"]', 'data-ticket')
  await page.click('button[aria-label="Next page"]')
  await page.waitForFunction(() => /^26–/.test(document.querySelector('[data-testid=list-count]')?.textContent ?? ''))
  if (new URL(page.url()).searchParams.get('page') !== '2') throw new Error('page not in the URL')
  if (await page.getAttribute('[data-row="0"]', 'data-ticket') === first1) throw new Error('page 2 shows page 1')
  if (await page.locator('[data-testid=list-load-more], button:has-text("Load more")').count()) throw new Error('load more still offered')
  await page.reload()
  await page.waitForFunction(() => /^26–50 of/.test(document.querySelector('[data-testid=list-count]')?.textContent ?? ''))
  await page.click('button[aria-label="Page 1"]')
  await page.waitForFunction(() => /^1–25 of/.test(document.querySelector('[data-testid=list-count]')?.textContent ?? ''))
  step('25 a page, Next goes to page 2 (kept in the URL and after reload), page links go back')
  await page.evaluate(() => localStorage.removeItem('wd.tickets.pageSize'))

  // Filters open on a wide screen do not make the whole page scroll.
  await page.evaluate(() => localStorage.setItem('wd.tickets.filters', '1'))
  await page.reload()
  await page.waitForSelector('aside[aria-label=Filters]')
  const extra = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
  if (extra > 0) throw new Error('page scrolls by ' + extra + 'px with filters open')
  // ...and the toolbar stays one line (sort and Filters side by side).
  const rows = await page.evaluate(() => {
    const top = (el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)
    const filt = [...document.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent.trim().startsWith('Filters'))
    return Math.abs(top(document.querySelector('select[aria-label=Sort]')) - top(filt))
  })
  if (rows > 6) throw new Error('toolbar wraps with filters open')
  await page.evaluate(() => localStorage.removeItem('wd.tickets.filters'))
  step('filters open: the page itself does not scroll, the toolbar stays one line')

  // A view that does not exist says so instead of loading for ever.
  for (const bad of ['new', '99999999']) {
    await page.goto(`${BASE}/tickets/views/${bad}`)
    await page.waitForSelector('[data-testid=view-missing]', { timeout: 5000 })
  }
  step('missing views say "No such view"')
  await page.goto(BASE + '/tickets?view=all')
  await page.waitForSelector('[data-row="0"]')

  // Phones always get cards.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
  if (await page.locator('[data-row="0"].rounded-lg').count() !== 1) throw new Error('phone not using cards in compact mode')
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  if (over > 1) throw new Error('phone list overflows by ' + over)
  step('phone keeps cards')
  // The bulk bar stays two lines on a phone: actions, then a sideways row of dropdowns.
  await page.goto(BASE + '/tickets?view=all')
  await page.locator('[aria-label^="Select ticket"] >> visible=true').first().click()
  const barH = (await page.locator('[role=toolbar][aria-label="Bulk actions"]').boundingBox()).height
  if (barH > 100) throw new Error('phone bulk bar is ' + barH + 'px tall')
  const over2 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  if (over2 > 1) throw new Error('phone bulk bar overflows by ' + over2)
  step(`phone bulk bar is two lines (${Math.round(barH)}px)`)
  await page.evaluate(() => localStorage.removeItem('wd.tickets.density'))
  } finally {
    sql(`DELETE FROM tickets WHERE id = ${tid}`)
  }
})
