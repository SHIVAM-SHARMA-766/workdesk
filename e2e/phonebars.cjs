// Phone toolbars: the ticket toolbar keeps Reply, Resolve and More on one
// line with nothing cut off; Note, Snooze and Scenarios live in More, where
// Snooze opens in place and the menu stays on screen. The board header folds
// its filters behind one button that counts the ones on. Uses its own ticket;
// no mail is sent.
const { execFileSync } = require('child_process')
const { BASE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('phonebars', async ({ browser, errs, step }) => {
  const stamp = Date.now().toString(36)
  const mb = sql(`SELECT id FROM mailboxes WHERE enabled ORDER BY id LIMIT 1`)
  const tid = sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, message_count, last_message_at)
    VALUES (${mb}, 'E2E phone bar ${stamp}', 'cust-phone@example.invalid', 'Pat Phone', 'open', 1, now()) RETURNING id`).split('\n')[0]
  sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, subject, text_body, sent_at)
    VALUES (${tid}, ${mb}, 'in', 'cust-phone@example.invalid', 'Pat Phone', 'E2E phone bar', 'Hello from a small screen.', now())`)
  try {
    const desk = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
    await signIn(desk)
    const state = await desk.context().storageState()
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: state, isMobile: true, hasTouch: true })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    const onScreen = (sel) => page.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth && r.width > 0 })

    await page.goto(`${BASE}/tickets/${tid}`)
    const bar = page.locator('[role=toolbar][aria-label="Ticket actions"]')
    await bar.locator('button:has-text("Reply")').waitFor()
    const fits = await bar.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)
    if (!fits) throw new Error('ticket toolbar scrolls sideways')
    for (const sel of ['button:has-text("Reply")', 'button:has-text("Resolve")', '[aria-label="More actions"]']) {
      if (!(await onScreen(`[aria-label="Ticket actions"] ${sel}`))) throw new Error(sel + ' off screen')
    }
    for (const hidden of ['Note', 'Snooze', 'Scenarios']) {
      if (await bar.locator(`[aria-label="${hidden}"]`).isVisible()) throw new Error(hidden + ' still in the phone toolbar')
    }
    step('phone ticket toolbar: Reply, Resolve and More fit on one line')

    await page.click('[aria-label="More actions"]')
    const menu = page.locator('[data-popover]')
    await menu.locator('text=Add a note').waitFor()
    if (!(await onScreen('[data-popover]'))) throw new Error('More menu runs off screen')
    await menu.locator('text=Snooze…').click()
    await menu.locator('text=Snooze until').waitFor()
    await menu.locator('button:has-text("Tomorrow")').first().click()
    for (let i = 0; i < 20; i++) {
      if ((await api(page, 'GET', `/api/tickets/${tid}?peek=1`)).body.ticket.status === 'snoozed') break
      if (i === 19) throw new Error('not snoozed')
      await page.waitForTimeout(250)
    }
    step('More holds Note, Snooze and Scenarios; Snooze picks a time in place and stays on screen')

    await page.click('[aria-label="More actions"]')
    await menu.locator('text=Add a note').click()
    await page.waitForSelector('textarea[aria-label=Note]')
    step('Add a note from More opens the note editor')

    const project = sql(`SELECT id FROM projects WHERE NOT archived ORDER BY id LIMIT 1`)
    await page.goto(`${BASE}/boards/${project}`)
    const toggle = page.locator('[aria-controls=board-filters]')
    await toggle.waitFor()
    if (await page.locator('#board-filters').isVisible()) throw new Error('filters open by default on a phone')
    const head = await page.locator('#board-filters').evaluate((e) => e.parentElement.getBoundingClientRect().height)
    if (head > 140) throw new Error('board header too tall: ' + head)
    await toggle.click()
    await page.selectOption('select[aria-label=Assignee]', 'me')
    await page.waitForSelector('[aria-controls=board-filters][aria-label="Filters, 1 on"]')
    await toggle.click()
    if (await page.locator('#board-filters').isVisible()) throw new Error('filters did not fold')
    if (!(await onScreen('a:has-text("New")'))) throw new Error('New off screen')
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (over > 1) throw new Error('board page overflows ' + over)
    step(`phone board header ${Math.round(head)}px; filters fold behind one button that counts them`)
  } finally {
    sql(`DELETE FROM tickets WHERE id = ${tid}`)
  }
})
