// Ticket <-> task sync: a task made from a ticket shows the ticket's emails
// in its "Ticket thread" tab, and a comment on the task appears on the
// ticket as a private note linking back. No email is sent.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('sync', async ({ browser, errs, step }) => {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const t = (await api(page, 'GET', '/api/tickets?view=all&limit=100')).body.items.find((x) => !x.requester_email.endsWith('@example.invalid'))
  const board = (await api(page, 'GET', '/api/projects')).body.items.find((b) => !b.archived)
  let issueId
  try {
    // Make the task from the ticket's fields, then open it.
    await page.goto(`${BASE}/tickets/${t.id}`)
    await page.click('section[aria-label=Properties] button:has-text("Create task")')
    await page.click(`[role=menu] button[role=menuitem]:has-text("${board.name}")`)
    await page.waitForSelector('section[aria-label=Properties] [aria-label="Just created"]')
    const link = (await api(page, 'GET', `/api/links?type=ticket&id=${t.id}`)).body.items.filter((l) => l.type === 'issue').pop()
    issueId = link.entity_id
    await page.click('section[aria-label=Properties] [data-ticket-task]:has([aria-label="Just created"]) a[data-full-page]')
    await page.waitForURL(/\/tasks\/[A-Z0-9]+-\d+$/)

    // Ticket thread tab shows the ticket's emails.
    await page.click('[role=tab]:has-text("Ticket thread")')
    await page.waitForSelector(`a[href="/tickets/${t.id}"]`)
    await page.waitForSelector('[data-thread-item]')
    await page.screenshot({ path: path.join(STATE, 'sync-thread.png') })
    step('task shows the ticket thread')

    // A comment on the task becomes a note on the ticket.
    const text = 'E2E sync comment ' + Date.now().toString(36)
    await page.click('[role=tab]:has-text("Comments")')
    await page.waitForSelector('text=Also added to the linked ticket as a private note.')
    await page.fill('textarea[aria-label="Write a comment"]', text)
    await page.press('textarea[aria-label="Write a comment"]', 'Control+Enter')
    await page.waitForFunction((tx) => document.body.innerText.includes(tx), text)
    await page.goto(`${BASE}/tickets/${t.id}`)
    await page.waitForSelector(`text=${text}`)
    await page.waitForSelector('a:has-text("From task")')
    await page.screenshot({ path: path.join(STATE, 'sync-note.png') })
    step('comment appears on the ticket as a private note from the task')
  } finally {
    if (issueId) await api(page, 'DELETE', `/api/issues/${issueId}`)
  }
})
