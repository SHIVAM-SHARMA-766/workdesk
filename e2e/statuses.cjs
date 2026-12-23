// Custom statuses: the admin adds "On hold" (behaves like Open, SLA paused)
// on its own page; a ticket is put in it from its properties (SLA pauses,
// the pill shows it), the list shows and filters it, a rule can use it;
// changing its behaviour moves the ticket along, and deleting it puts the
// ticket back on the built-in status. No mail is sent.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run, until } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('statuses', async ({ browser, errs, step }) => {
  const tag = crypto.randomBytes(3).toString('hex')
  const name = `On hold ${tag}`
  const [mb, proj] = sql(`SELECT id, coalesce(project_id, 0) FROM mailboxes WHERE enabled ORDER BY id LIMIT 1`).split('|')
  const tid = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, message_count, last_message_at)
    VALUES (${mb}, 'E2E status ${tag}', 'cust-status@example.invalid', 'Cust Status', 'open', nullif(${proj}, 0), 1, now()) RETURNING id`).split('\n')[0])
  sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, subject, text_body, sent_at)
    VALUES (${tid}, ${mb}, 'in', 'cust-status@example.invalid', 'Cust Status', 'E2E status', 'Please wait for the change window.', now())`)
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)

    // Create it on its own page.
    await page.goto(`${BASE}/settings/ticket-statuses`)
    await page.waitForSelector('ol[aria-label="Ticket statuses"]')
    await page.click('a:has-text("New status")')
    await page.fill('#st-name', 'Resolved')
    await page.waitForSelector('text=is a built-in status')
    await page.fill('#st-name', name)
    await page.click('[role=radiogroup][aria-label="Behaves like"] [role=radio]:has-text("Open")')
    await page.click('[role=radiogroup][aria-label="SLA timer"] [role=radio]:has-text("Paused")')
    await page.click('[role=radiogroup][aria-label=Colour] [role=radio][aria-label="#f59e0b"]')
    await page.screenshot({ path: path.join(STATE, 'statuses-editor.png'), fullPage: true })
    await page.click('button:has-text("Create status")')
    await page.waitForURL(/\/settings\/ticket-statuses\/\d+$/)
    const sid = Number(page.url().split('/').pop())
    await page.goto(`${BASE}/settings/ticket-statuses`)
    await page.waitForSelector(`[aria-label="Statuses like Open"] >> text=${name}`)
    await page.screenshot({ path: path.join(STATE, 'statuses-list.png'), fullPage: true })
    step(`"${name}" created under Open with the SLA paused`)

    // Put the ticket in it from its properties.
    await page.goto(`${BASE}/tickets/${tid}`)
    await page.selectOption('#prop-status', `s${sid}`)
    await until(page, async ([id, n]) => (await (await fetch(`/api/tickets/${id}?peek=1`)).json()).ticket.status_name === n, [tid, name])
    const d = (await api(page, 'GET', `/api/tickets/${tid}?peek=1`)).body.ticket
    if (d.status !== 'open' || d.status_id !== sid || d.status_name !== name || !d.sla_paused) throw new Error('ticket ' + JSON.stringify({ s: d.status, id: d.status_id, n: d.status_name, p: d.sla_paused }))
    await page.screenshot({ path: path.join(STATE, 'statuses-ticket.png') })
    step('the ticket shows it, counts as Open and its SLA is paused')

    // The list shows it and filters by it.
    await page.goto(`${BASE}/tickets?view=all&status=s${sid}`)
    await page.waitForSelector(`li[data-ticket="${tid}"] label span:text-is("${name}")`)
    await page.waitForSelector(`text=Status: ${name}`)
    const plain = (await api(page, 'GET', `/api/tickets?view=all&status=open&q=E2E%20status%20${tag}`)).body.items
    if (plain.some((t) => t.id === tid)) throw new Error('plain Open filter found a ticket in a custom status')
    step('the list shows it on the row and filters by it')

    // A rule can test and set it (saved disabled, then removed).
    const rule = await api(page, 'POST', '/api/automation-rules', { name: `E2E status ${tag}`, enabled: false, trigger: 'update', events: [{ type: 'status' }],
      conditions: [{ field: 'status', op: 'is', value: `s${sid}` }], actions: [{ type: 'set_status', value: `s${sid}` }], performer: 'any' })
    if (rule.status !== 201) throw new Error('rule ' + JSON.stringify(rule))
    await page.goto(`${BASE}/settings/rules/${rule.body.id}`)
    await page.waitForSelector(`select >> option[value="s${sid}"]`, { state: 'attached' })
    await api(page, 'DELETE', `/api/automation-rules/${rule.body.id}`)
    step('rules accept it as a condition and an action')

    // Behaves like Waiting on them now: the ticket moves and keeps it.
    await page.goto(`${BASE}/settings/ticket-statuses/${sid}`)
    await page.waitForSelector(`#st-name[value="${name}"]`)
    await page.click('[role=radiogroup][aria-label="Behaves like"] [role=radio]:has-text("Waiting on them")')
    await page.waitForSelector('text=move to Waiting on them and keep this status')
    await page.click('button:has-text("Save changes")')
    await page.waitForSelector('[role=status]:has-text("Saved")')
    let row = sql(`SELECT status, coalesce(status_id, 0) FROM tickets WHERE id=${tid}`)
    if (row !== `pending|${sid}`) throw new Error('after behaviour change: ' + row)
    step('changing its behaviour moves the ticket to Waiting on them, still in it')

    // Delete (two-step): the ticket stays Waiting on them.
    await page.click('button[aria-label="Delete status"]')
    await page.click('button:has-text("Delete? 1 ticket go back to Waiting on them")')
    await page.waitForURL(/\/settings\/ticket-statuses$/)
    row = sql(`SELECT status, coalesce(status_id, 0) FROM tickets WHERE id=${tid}`)
    if (row !== 'pending|0') throw new Error('after delete: ' + row)
    step('deleting it puts the ticket back on Waiting on them')

    // Phone: the list reads well.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push('phone: ' + e.message))
    await phone.goto(`${BASE}/settings/ticket-statuses`)
    await phone.waitForSelector('ol[aria-label="Ticket statuses"]')
    await phone.screenshot({ path: path.join(STATE, 'statuses-phone.png'), fullPage: true })
    step('phone layout')
  } finally {
    sql(`DELETE FROM ticket_statuses WHERE name='${name}'; DELETE FROM automation_rules WHERE name='E2E status ${tag}'; DELETE FROM tickets WHERE id=${tid}`)
  }
})
