// A task beside its board: clicking a card opens two panels (Details and
// Activity) next to the board instead of leaving it. Checks the linked
// ticket's card (status, group, SLA), saving a property, comments, next and
// previous, kept drafts, Esc, Back, full page, new tab, the list and epics
// views, a narrower window (one panel) and a phone (over the board).
// Uses its own tasks and ticket on the first board and deletes them.
const { execFileSync } = require('child_process')
const path = require('path')
const { BASE, STATE, signIn, api, run, until } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('taskdrawer', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const board = (await api(page, 'GET', '/api/projects')).body.items.find((b) => !b.archived)
  const stamp = 'zq' + Date.now().toString(36)
  const issues = []
  let ticket
  const add = async (b) => {
    const r = await api(page, 'POST', `/api/projects/${board.id}/issues`, b)
    if (r.status !== 201) throw new Error('make task: ' + r.status)
    issues.push(r.body.id)
    return (await api(page, 'GET', `/api/issues/${r.body.id}`)).body.issue
  }
  const drawer = page.locator('section[data-drawer]')
  const details = page.locator('section[data-drawer] [role=region][aria-label=Details]')
  const card = (is) => page.locator(`[data-card][data-task="${is.key}"]`)
  const at = (key) => page.waitForURL((u) => (u.searchParams.get('task') ?? '') === key && u.pathname === `/boards/${board.id}`)

  try {
    // A ticket in a group with a missed target, and a task made from it.
    const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
    const group = sql(`SELECT id, name FROM ticket_groups WHERE project_id = ${proj} ORDER BY id LIMIT 1`).split('|')
    ticket = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, priority, project_id, group_id, sla_due_at, response_breached, last_message_at, message_count)
      VALUES (${mb}, 'E2E drawer ${stamp}', 'ravi@example.invalid', 'Ravi Kumar', 'open', 'high', nullif(${proj}, 0), ${group[0] || 'NULL'}, now() + interval '90 minutes', true, now(), 1) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${ticket}, ${mb}, 'in', 'ravi@example.invalid', 'The drawer is stuck ${stamp}', now())`)
    const made = await api(page, 'POST', `/api/tickets/${ticket}/issue`, { project_id: board.id })
    if (made.status !== 201) throw new Error('task from ticket: ' + made.status)
    issues.push(made.body.id)
    const first = (await api(page, 'GET', `/api/issues/${made.body.id}`)).body.issue
    const second = await add({ title: `E2E second ${stamp}` })
    const sub = await add({ title: `E2E child ${stamp}`, parent_id: second.id })
    const epic = await add({ title: `E2E epic ${stamp}`, type: 'epic' })

    // Open from the board.
    const home = `${BASE}/boards/${board.id}?sprint=all&q=${stamp}`
    await page.goto(home)
    await card(first).click()
    await at(first.key)
    await details.waitFor()
    await page.locator('#task-activity').waitFor()
    if (!(await card(first).isVisible())) throw new Error('board hidden')
    if ((await card(first).getAttribute('aria-current')) !== 'true') throw new Error('open card not marked')
    if (await page.locator('[aria-modal=true]').count()) throw new Error('opened as a dialog')
    // Measure once the panels have finished sliding in.
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((x) => x.finished)))
    const boxes = [await details.boundingBox(), await page.locator('#task-activity').boundingBox()]
    if (boxes[1].x < boxes[0].x + boxes[0].width - 1) throw new Error('panels are not side by side')
    const c = await card(first).boundingBox()
    if (c.x + c.width > boxes[0].x) throw new Error('open card is under the panels')
    step('a card opens Details and Activity beside the board, with its card in view')

    const tk = drawer.locator(`[data-ticket="${ticket}"]`)
    await tk.waitFor()
    const text = await tk.innerText()
    for (const want of [`#${ticket}`, 'Open', 'High', 'Ravi Kumar', 'due in 1 h', 'Response target missed', ...(group[1] ? [group[1]] : [])]) {
      if (!text.includes(want)) throw new Error(`ticket card misses "${want}": ${text}`)
    }
    await page.screenshot({ path: path.join(STATE, 'drawer-double.png') })
    step('the linked ticket shows its status, group, priority, requester and SLA')

    // A property saves and the board follows.
    await drawer.locator('#f-priority').selectOption('urgent')
    await drawer.locator('[role=status]:has-text("Saved")').waitFor()
    await card(first).locator('[title="urgent priority"]').waitFor()
    step('a change in Details saves and shows on the card')

    // Comments, history, ticket emails.
    const box = page.locator('#task-activity textarea[aria-label="Write a comment"]')
    await box.pressSequentially('@')
    const people = page.locator('#task-activity [role=listbox]')
    if (await people.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
      const r = await people.boundingBox()
      if (r.y < 0 || r.y + r.height > 950) throw new Error('mention list runs off the screen')
      step('the @ list opens inside the screen')
    }
    await box.fill(`Looking **now** ${stamp}`)
    await box.press('Control+Enter')
    await page.waitForSelector(`#task-activity li:has-text("Looking now ${stamp}")`)
    await page.click('#task-activity [role=tab]:has-text("History")')
    await page.waitForSelector('#task-activity >> text=changed the priority from')
    await page.click('#task-activity [role=tab]:has-text("Ticket thread")')
    await page.waitForSelector(`#task-activity [data-thread-item]:has-text("The drawer is stuck ${stamp}")`)
    step('Activity has comments, history and the ticket emails')

    // An unfinished comment survives moving between tasks.
    await page.click('#task-activity [role=tab]:has-text("Comments")')
    await box.fill('half a thought')
    await card(second).click()
    await at(second.key)
    await page.waitForSelector(`section[data-drawer][aria-label="Task ${second.key}"] textarea[aria-label=Title]`)
    if (await box.inputValue()) throw new Error('draft leaked into another task')
    const prev = drawer.locator('button[aria-label="Previous task"]')
    const next = drawer.locator('button[aria-label="Next task"]')
    await ((await prev.isEnabled()) ? prev : next).click()
    await page.waitForURL((u) => u.searchParams.get('task') !== second.key)
    await card(first).click()
    await at(first.key)
    await page.waitForFunction(() => document.querySelector('#task-activity textarea[aria-label="Write a comment"]')?.value === 'half a thought')
    await box.fill('')
    step('next and previous walk the board; an unfinished comment is kept per task')

    // Esc: not while typing, then closes and returns to the card.
    await box.press('Escape')
    if (!(await drawer.count())) throw new Error('Esc closed the task while typing')
    await drawer.focus()
    await page.keyboard.press('Escape')
    await at('')
    await drawer.waitFor({ state: 'detached' })
    await page.waitForFunction((k) => document.activeElement?.getAttribute('data-task') === k, first.key)
    if (!page.url().includes(`q=${stamp}`)) throw new Error('closing lost the filter')
    await page.keyboard.press('Enter')
    await at(first.key)
    await details.waitFor()
    await page.goBack()
    await at('')
    step('Esc closes and returns to the card; Enter opens; Back closes')

    // Folding Activity away is remembered.
    await card(second).click()
    await details.waitFor()
    await page.click('button[aria-label="Hide activity"]')
    await page.locator('#task-activity').waitFor({ state: 'detached' })
    await page.reload()
    await details.waitFor()
    if (await page.locator('#task-activity').count()) throw new Error('hidden activity came back')
    await page.click('button[aria-label^="Show activity"]')
    await page.locator('#task-activity').waitFor()
    step('a link opens the task on its board; hiding Activity is remembered')

    // Links to other tasks stay in the panels; the full page is one click away.
    await details.locator(`a:has-text("E2E child ${stamp}")`).click()
    await at(sub.key)
    await details.locator(`a:has-text("E2E second ${stamp}")`).click()
    await at(second.key)
    const [tab] = await Promise.all([ctx.waitForEvent('page'), card(first).click({ modifiers: ['Control'] })])
    await tab.waitForURL(new RegExp(`/tasks/${first.key}$`))
    await tab.close()
    await page.click('a[aria-label="Open as a full page"]')
    await page.waitForURL(new RegExp(`/tasks/${second.key}$`))
    await page.waitForSelector('aside[aria-label=Details]')
    step('subtask and parent open in the panels; Ctrl-click a new tab; full page')

    // List and Epics open the same way.
    await page.goto(home + '&view=list')
    await page.click(`tr a:has-text("E2E second ${stamp}")`)
    await at(second.key)
    await details.waitFor()
    await page.screenshot({ path: path.join(STATE, 'drawer-list.png') })
    await page.goto(`${BASE}/boards/${board.id}?view=epics`)
    await page.click(`a:has-text("E2E epic ${stamp}")`)
    await at(epic.key)
    await details.locator('h2:has-text("Issues in this epic")').waitFor()
    await page.goto(`${BASE}/boards/${board.id}?task=${board.key}-999999`)
    await page.waitForSelector('section[data-drawer] >> text=not found')
    await page.click('button[aria-label="Close task"]')
    await at('')
    step('List and Epics open tasks beside them too; an unknown key says so')

    // A narrower window: one panel with a switch.
    await page.setViewportSize({ width: 1100, height: 800 })
    await page.goto(`${home}&task=${first.key}`)
    await page.waitForSelector('section[data-drawer=single]')
    await drawer.locator('[role=tab]:has-text("Activity")').click()
    await box.waitFor()
    if (await details.count()) throw new Error('both panels in a narrow window')
    await page.screenshot({ path: path.join(STATE, 'drawer-single.png') })
    step('a narrower window shows one panel with Details and Activity')

    // Phone: over the board, no sideways scrolling, closes back to it.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    await phone.goto(home)
    await phone.locator(`[data-card][data-task="${first.key}"]`).click()
    await phone.waitForSelector('section[data-drawer=cover] textarea[aria-label=Title]')
    await phone.waitForSelector(`[data-ticket="${ticket}"]`)
    const over = await phone.evaluate(() => {
      const d = document.querySelector('section[data-drawer] [role=region]')
      return Math.max(document.documentElement.scrollWidth - innerWidth, d.scrollWidth - d.clientWidth)
    })
    if (over > 1) throw new Error(`phone scrolls sideways by ${over}px`)
    await phone.screenshot({ path: path.join(STATE, 'drawer-phone.png') })
    await phone.click('section[data-drawer] [role=tab]:has-text("Activity")')
    await phone.waitForSelector(`li:has-text("Looking now ${stamp}")`)
    await phone.screenshot({ path: path.join(STATE, 'drawer-phone-activity.png') })
    await phone.click('button[aria-label="Close task"]')
    await phone.locator(`[data-card][data-task="${first.key}"]`).waitFor()
    step('phone: the task covers the board, fits, and closes back to it')

    // Delete closes the panels and removes the card.
    await page.setViewportSize({ width: 1500, height: 950 })
    await page.goto(`${home}&task=${second.key}`)
    await page.click('button:has-text("Delete task")')
    await page.click(`button:has-text("Delete ${second.key} and 1 subtask?")`)
    await at('')
    await card(second).waitFor({ state: 'detached' })
    await until(page, async (id) => (await fetch(`/api/issues/${id}`)).status === 404, second.id)
    step('deleting from the panel closes it and removes the card')
  } finally {
    for (const id of issues.reverse()) await api(page, 'DELETE', `/api/issues/${id}`)
    if (ticket) sql(`DELETE FROM activity WHERE entity_type='ticket' AND entity_id = ${ticket}; DELETE FROM tickets WHERE id = ${ticket}`)
  }
})
