// Ticket list density: the list is a table with a column head; comfortable rows
// show the subject with a second line of details and hide the property chevrons
// until hover; compact shows one
// line per ticket, is remembered, keeps status editable in place, and is never
// used on phones.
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
  // Table rows: a column header, the subject on one line (full text on hover)
  // with a second line for who, number and tags.
  await page.waitForSelector('[data-testid=list-head]')
  const subj = await page.evaluate(() => {
    const el = [...document.querySelectorAll('[data-row="0"] span[title]')].find((s) => s.textContent.startsWith('E2E density'))
    return el ? el.title : ''
  })
  if (!subj.endsWith('half way through')) throw new Error('full subject not on hover: ' + subj)
  if (!(await page.locator('[data-row="0"]').textContent()).includes('#' + tid)) throw new Error('ticket number not on the row')
  const cardH = await page.locator('[data-row="0"]').evaluate((e) => e.getBoundingClientRect().height)
  if (cardH > 70) throw new Error('comfortable row too tall: ' + cardH)
  step(`comfortable: table head, chevrons hidden until hover, two-line rows (${Math.round(cardH)}px)`)

  await page.click('button[aria-label="Compact rows"]')
  const rowH = await page.locator('[data-row="0"]').evaluate((e) => e.getBoundingClientRect().height)
  if (rowH > 40) throw new Error('compact row too tall: ' + rowH)
  await page.reload()
  await page.waitForSelector('[data-row="0"]')
  if ((await page.locator('button[aria-label="Compact rows"]').getAttribute('aria-pressed')) !== 'true') throw new Error('density not remembered')
  const h2 = await page.locator('[data-row="0"]').evaluate((e) => e.getBoundingClientRect().height)
  if (h2 > 40) throw new Error('compact not restored after reload: ' + h2)
  step(`compact: ${Math.round(rowH)}px rows, remembered after reload`)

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

  // Phones always get cards.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
  if (await page.locator('[data-row="0"].rounded-lg').count() !== 1) throw new Error('phone not using cards in compact mode')
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  if (over > 1) throw new Error('phone list overflows by ' + over)
  step('phone keeps cards')
  await page.evaluate(() => localStorage.removeItem('wd.tickets.density'))
  } finally {
    sql(`DELETE FROM tickets WHERE id = ${tid}`)
  }
})
