// Date filters: Created, Last activity, Resolved and Due date in the
// Filters panel. A preset stores a relative day (a saved "Last 7 days"
// keeps rolling), shows as a chip, and counts before Apply; a custom range
// shows real dates. Throwaway tickets made in SQL; nothing is emailed.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('datefilters', async ({ browser, errs, step }) => {
  const tok = 'zqdf' + crypto.randomBytes(4).toString('hex')
  const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
  const made = []
  const ticket = (subject, ago) => {
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, last_inbound_at, message_count)
      VALUES (${mb}, '${subject} ${tok}', 'df@example.invalid', '', 'open', nullif(${proj}, 0), now() - interval '${ago} days', now() - interval '${ago} days', now() - interval '${ago} days', 1) RETURNING id`).split('\n')[0])
    made.push(id)
    return id
  }
  const recent = ticket('Recent', 1)
  const done = ticket('Resolved lately', 20)
  sql(`UPDATE tickets SET status='resolved' WHERE id=${done}; UPDATE ticket_status_log SET at=now() - interval '2 days' WHERE ticket_id=${done} AND to_status='resolved'`)
  const promised = ticket('Promised', 40)
  sql(`UPDATE tickets SET due_at = date_trunc('day', now()) + interval '1 day 12 hours' WHERE id=${promised}`)
  const ids = async (qs) => (await api(page, 'GET', `/api/tickets?view=all&q=${tok}&tz=${encodeURIComponent(tz)}&${qs}`)).body.items.map((t) => t.id).sort()
  let page, tz
  try {
    page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify([...b].sort())
    if (!eq(await ids('active_from=-6d'), [recent])) throw new Error('active filter')
    if (!eq(await ids('resolved_from=-6d'), [done])) throw new Error('resolved filter')
    if (!eq(await ids('due_from=%2B1d&due_to=%2B1d'), [promised])) throw new Error('due filter')
    step('API: last activity, resolved and due ranges')

    // Panel: Last activity → Last 7 days. The count shows before Apply.
    await page.goto(`${BASE}/tickets?view=all&q=${tok}`)
    await page.waitForSelector(`li[data-ticket="${recent}"]`)
    if (!(await page.locator('aside[aria-label=Filters]').count())) await page.click('button:has-text("Filters")')
    const pick = async (label, option) => {
      await page.click(`aside[aria-label=Filters] button[aria-label="${label}"]`)
      await page.click(`[role=listbox][aria-label="${label}"] >> text="${option}"`)
    }
    await pick('Last activity', 'Last 7 days')
    await page.waitForSelector('aside[aria-label=Filters] >> text=1 ticket match')
    await page.click('aside[aria-label=Filters] button:has-text("Apply")')
    await page.waitForURL(/active_from=-6d/)
    await page.waitForSelector('button:has-text("Last activity: Last 7 days"), span:has-text("Last activity: Last 7 days")')
    if (await page.locator(`li[data-ticket="${done}"]`).count()) throw new Error('old ticket still listed')
    step('Last activity preset: relative day in the URL, chip, count before Apply')

    // Swap to Due date → Tomorrow, then a custom Resolved range with real dates.
    await pick('Last activity', 'Any time')
    await pick('Due date', 'Tomorrow')
    await page.click('aside[aria-label=Filters] button:has-text("Apply")')
    await page.waitForSelector(`li[data-ticket="${promised}"]`)
    if (await page.locator(`li[data-ticket="${recent}"]`).count()) throw new Error('due filter kept another ticket')
    if (!/due_from=%2B1d|due_from=\+1d/.test(page.url())) throw new Error('due url ' + page.url())
    await pick('Due date', 'Any time')
    await pick('Resolved', 'Last 7 days')
    await pick('Resolved', 'Custom range')
    const fromVal = await page.getAttribute('aside[aria-label=Filters] button[aria-label^="Resolved from:"]', 'data-value')
    const want = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 6); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })
    if (fromVal !== want) throw new Error(`custom from is ${fromVal}, want ${want}`)
    await page.click('aside[aria-label=Filters] button:has-text("Apply")')
    await page.waitForSelector(`li[data-ticket="${done}"]`)
    if (await page.locator(`li[data-ticket="${promised}"]`).count()) throw new Error('resolved range kept an open ticket')
    await page.screenshot({ path: path.join(STATE, 'datefilters.png') })
    step('Due date preset and a custom Resolved range')

    // Saved view keeps the relative day.
    const v = await api(page, 'POST', '/api/saved-views', { name: `E2E dates ${tok}`, params: { view: 'all', q: tok, active_from: '-6d' } })
    if (v.status >= 300) throw new Error('save view ' + v.status)
    if (v.body.params.active_from !== '-6d' || v.body.count !== 1) throw new Error('view ' + JSON.stringify(v.body))
    await api(page, 'DELETE', `/api/saved-views/${v.body.id}`)
    step('saved view keeps "-6d" and counts with it')

    // Phone: the panel's date fields fit.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    await phone.goto(`${BASE}/tickets?view=all&q=${tok}&due_from=today&due_to=%2B6d`)
    await phone.waitForSelector(`li[data-ticket="${promised}"]`)
    await phone.waitForSelector('text=Due date: Next 7 days')
    await phone.waitForSelector('button:has-text("Filters") >> text=(2)')
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('list scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'datefilters-phone.png') })
    step('phone: chip shows the preset name')
  } finally {
    if (made.length) sql(`DELETE FROM activity WHERE entity_type='ticket' AND entity_id IN (${made.join(',')}); DELETE FROM tickets WHERE id IN (${made.join(',')})`)
  }
})
