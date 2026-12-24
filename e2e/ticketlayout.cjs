// Ticket page layout: one Reply in the toolbar (note and forward live in the
// editor, the box under the conversation and More); the status is shown once,
// as the first property, with priority and agent right under it; changes
// between messages stay hidden until Activities is on; a note nobody wrote
// gets an icon, not "?"; each message shows one time; and the list pane gives
// way below 1400px so the conversation keeps its room.
const { execFileSync } = require('child_process')
const { BASE, signIn, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('ticketlayout', async ({ browser, errs, step }) => {
  const stamp = Date.now().toString(36)
  const mb = sql(`SELECT id FROM mailboxes WHERE enabled ORDER BY id LIMIT 1`)
  const tid = sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, priority, message_count, last_message_at, created_at)
    VALUES (${mb}, 'E2E layout ${stamp}', 'cust-layout@example.invalid', 'Dana Lee', 'open', 'high', 2, now(), now() - interval '3 days') RETURNING id`).split('\n')[0]
  const boards = []
  try {
    // Six boards: past five the "Create board task in" list gets a search box.
    for (let i = 0; i < 6; i++) boards.push(sql(`INSERT INTO projects (key, name) VALUES ('EPK${i}${stamp.slice(-3).toUpperCase().replace(/[^A-Z]/g, 'X')}', 'E2E pick ${i} ${stamp}') RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, subject, text_body, sent_at) VALUES
      (${tid}, ${mb}, 'in', 'cust-layout@example.invalid', 'Dana Lee', 'E2E layout', 'The printer jams.', now() - interval '3 days'),
      (${tid}, ${mb}, 'in', 'cust-layout@example.invalid', 'Dana Lee', 'Re: E2E layout', 'Still jams.', now() - interval '1 hour'),
      (${tid}, ${mb}, 'note', '', '', '', 'Rule note ${stamp}', now() - interval '30 minutes')`)
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    await page.evaluate(() => { localStorage.removeItem('wd.ticket.activity'); localStorage.setItem('wd.ticket.list', '1') })
    await page.goto(`${BASE}/tickets/${tid}`)
    await page.waitForSelector('[data-message]')

    const bar = page.locator('[role=toolbar][aria-label="Ticket actions"]')
    if (await bar.locator('button:has-text("Reply")').count() !== 1) throw new Error('toolbar should have one Reply')
    for (const gone of ['button[aria-label=Note]', 'button[aria-label=Forward]']) if (await bar.locator(gone).count()) throw new Error(gone + ' still in the toolbar')
    await page.click('[aria-label="More actions"]')
    await page.waitForSelector('[role=menuitem]:has-text("Add a note")')
    await page.waitForSelector('[role=menuitem]:has-text("Forward an email")')
    const boardItems = page.locator('[role=group][aria-label="Create board task in"] [role=menuitem]')
    await page.fill('input[aria-label="Find a board"]', 'E2E pick 3 ' + stamp)
    await page.waitForFunction(() => document.querySelectorAll('[role=group][aria-label="Create board task in"] [role=menuitem]').length === 1)
    if (!(await boardItems.first().innerText()).includes('E2E pick 3')) throw new Error('board search picked the wrong board')
    await page.keyboard.press('Escape')
    step('toolbar: one Reply; note and forward under More; many boards get a search box')

    const who = await page.locator('[data-testid=ticket-requester]').innerText()
    if (!who.includes('Dana Lee')) throw new Error('requester not under the title: ' + who)
    step('the requester shows under the title')

    const head = await page.locator('h1').locator('..').innerText()
    if (/\bOpen\b/.test(head)) throw new Error('status repeated under the title: ' + head)
    const labels = await page.locator('section[aria-label=Properties] label.label').allInnerTexts()
    const first = labels.slice(0, 3).map((x) => x.replace(/\W+$/, '').trim())
    if (first.join(',') !== 'Status,Priority,Agent') throw new Error('properties start with ' + first.join(','))
    step('status once, as the first property; then priority and agent')

    if (await page.locator('text=/\\d+ changes · /').count()) throw new Error('change lines shown by default')
    if (!(await page.locator('button[aria-label=Activities][aria-pressed=false]').count())) throw new Error('Activities not off by default')
    const noteAvatar = await page.locator(`[data-message]:has-text("Rule note ${stamp}") span[aria-hidden]`).first().innerText()
    if (noteAvatar.includes('?')) throw new Error('note avatar shows ?')
    const old = await page.locator('[data-message] time').first().innerText()
    if (old.includes('·') || /ago/.test(old)) throw new Error('older message time: ' + old)
    const recent = await page.locator('[data-message] time').nth(1).innerText()
    if (!/ago/.test(recent)) throw new Error('recent message time: ' + recent)
    step(`changes hidden until Activities; note icon; one time per message ("${old}", "${recent}")`)

    if (!(await page.locator('button[aria-label="Hide ticket list"]').isVisible())) throw new Error('list pane missing at 1440')
    await page.setViewportSize({ width: 1100, height: 760 })
    await page.waitForTimeout(200)
    if (await page.locator('button[aria-label="Hide ticket list"]').isVisible()) throw new Error('list pane squeezes the ticket at 1100')
    const convo = await page.locator('[data-message]').first().evaluate((e) => e.getBoundingClientRect().width)
    if (convo < 420) throw new Error('conversation only ' + convo + 'px wide at 1100')
    step(`below 1400px the list pane gives way (message ${Math.round(convo)}px wide at 1100)`)
    await page.evaluate(() => localStorage.removeItem('wd.ticket.list'))
  } finally {
    sql(`DELETE FROM tickets WHERE id = ${tid}`)
    if (boards.length) sql(`DELETE FROM projects WHERE id IN (${boards.join(',')})`)
  }
})
