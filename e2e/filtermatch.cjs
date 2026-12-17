// Match all / any: with two or more filters on, the Filters panel switches
// between tickets that match every filter and tickets that match at least
// one. Keywords still narrow the list either way. The choice lives in the
// URL (so saved views keep it), shows as an "Any of" chip that switches
// back, and does not count as a filter itself.
// Throwaway tickets made in SQL, deleted in `finally`.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('filtermatch', async ({ browser, errs, step }) => {
  const tok = 'zqfm' + crypto.randomBytes(4).toString('hex')
  const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
  const made = []
  const ticket = (subject, priority, unread) => {
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, priority, unread, project_id, created_at, last_message_at, message_count)
      VALUES (${mb}, '${subject} ${tok}', 'match@${tok}.example.invalid', 'E2E Match', 'open', '${priority}', ${unread}, nullif(${proj}, 0), now(), now(), 1) RETURNING id`).split('\n')[0])
    made.push(id)
    return id
  }
  const urgent = ticket('Urgent read', 'urgent', false)
  const unread = ticket('Low unread', 'low', true)
  const neither = ticket('Low read', 'low', false)
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    const row = (id) => page.locator(`li[data-ticket="${id}"]`)
    const shown = async (want) => {
      for (const id of made) await row(id).waitFor({ state: want.includes(id) ? 'visible' : 'detached' })
    }

    // All filters (the default): urgent AND unread matches none of them.
    await page.goto(`${BASE}/tickets?view=all&q=${tok}&priority=urgent&unread=1`)
    await page.waitForSelector('text=No tickets match these filters')
    if (!(await page.locator('aside[aria-label=Filters]').count())) await page.click('button:has-text("Filters")')
    const panel = page.locator('aside[aria-label=Filters]')
    const match = panel.locator('[data-testid=filter-match]')
    await match.locator('text=Tickets that match every filter below.').waitFor()
    if ((await match.locator('[role=radio][aria-checked=true]').innerText()) !== 'All filters') throw new Error('All filters not the default')
    step('two filters offer All / Any, All by default')

    // Any filter: urgent OR unread; keywords still narrow it to this test.
    await match.locator('[role=radio]:has-text("Any filter")').click()
    await match.locator('text=Keywords and the view still apply').waitFor()
    await panel.locator('button:has-text("Apply")').click()
    await page.waitForURL(/match=any/)
    await shown([urgent, unread])
    await page.locator('[data-testid=match-any-chip]').waitFor()
    await page.waitForSelector('button:has-text("Filters") >> text=(3)')
    await page.screenshot({ path: path.join(STATE, 'filtermatch-any.png') })
    step('Any filter shows tickets matching either, keywords still apply; match is not counted as a filter')

    // A reload keeps it (it is in the URL, so saved views keep it too).
    await page.reload()
    await shown([urgent, unread])
    if ((await match.locator('[role=radio][aria-checked=true]').innerText()) !== 'Any filter') throw new Error('Any not kept')

    // The chip switches back to All.
    await page.click('[data-testid=match-any-chip]')
    await page.waitForURL((u) => !u.search.includes('match='))
    await page.waitForSelector('text=No tickets match these filters')
    await page.locator('[data-testid=match-any-chip]').waitFor({ state: 'detached' })
    step('the Any of chip switches back to All filters')

    // With one filter left, there is nothing to join: the switch hides.
    await page.goto(`${BASE}/tickets?view=all&q=${tok}&priority=low&match=any`)
    await shown([unread, neither])
    await page.locator('aside[aria-label=Filters] [data-testid=filter-match]').waitFor({ state: 'detached' })
    if (await page.locator('[data-testid=match-any-chip]').count()) throw new Error('Any of chip with one filter')
    step('one filter: no switch, no chip')
  } finally {
    if (made.length) sql(`DELETE FROM tickets WHERE id IN (${made.join(',')})`)
  }
})
