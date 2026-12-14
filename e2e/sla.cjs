// SLA end to end: business hours with a holiday, a policy for one project
// with targets and an escalation, the ticket page showing its due times,
// and the filter options. A ticket's clocks are started in the database.
const { execFileSync } = require('child_process')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('sla', async ({ browser, errs, step }) => {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const tag = Date.now().toString(36).slice(-4)
  let calId, policyId, ticketId
  try {
    // Business hours.
    await page.goto(`${BASE}/settings/business-hours`)
    await page.waitForSelector('text=Around the clock')
    await page.click('a:has-text("New business hours")')
    await page.fill('#bh-name', `E2E Office ${tag}`)
    await page.selectOption('#bh-tz', 'Asia/Kolkata')
    await page.click('label:has-text("Set working hours") input')
    await page.selectOption('[data-day=Monday] select[aria-label="Monday from"]', String(9 * 60 + 30))
    await page.click('[data-day=Monday] button:has-text("Copy to weekdays")')
    // The date picker: open it, page to the month, pick the day.
    await page.click('button[aria-label^="Holiday date"]')
    for (let i = 0; i < 24 && !(await page.locator('[data-day="2026-12-25"]').count()); i++) {
      await page.click(new Date() < new Date('2026-12-01') ? 'button[aria-label="Next month"]' : 'button[aria-label="Previous month"]')
    }
    await page.click('[data-day="2026-12-25"]')
    if ((await page.getAttribute('button[aria-label^="Holiday date"]', 'data-value')) !== '2026-12-25') throw new Error('date picker did not set the day')
    await page.fill('input[aria-label="Holiday name"]', 'Christmas')
    await page.click('button:has-text("Add holiday")')
    await page.waitForSelector('[data-holiday="2026-12-25"]')
    await page.screenshot({ path: path.join(STATE, 'sla-hours.png'), fullPage: true })
    await page.click('button:has-text("Create")')
    await page.waitForURL(/business-hours\/\d+$/)
    calId = Number(page.url().split('/').pop())
    await page.goto(`${BASE}/settings/business-hours`)
    await page.waitForSelector(`[data-calendar="${calId}"] >> text=Mon–Fri 09:30–18:00`)
    step('business hours created (Mon–Fri 09:30–18:00, a holiday)')

    // Start the response and resolution clocks on one SUPPORTD ticket.
    const proj = (await api(page, 'GET', '/api/tickets/project-counts')).body.items.find((p) => p.key === 'SUPPORTD')
    ticketId = Number(sql(`SELECT id FROM tickets WHERE project_id=${proj.project_id} AND status IN ('new','open') AND NOT automated ORDER BY id DESC LIMIT 1`))
    if (!ticketId) ticketId = Number(sql(`SELECT id FROM tickets WHERE project_id=${proj.project_id} ORDER BY id DESC LIMIT 1`))
    sql(`UPDATE tickets SET status='open', automated=false, priority='normal', resp_started_at=now(), res_started_at=now(), first_responded_at=NULL, sla_paused_at=NULL, resp_paused_min=0, res_paused_min=0 WHERE id=${ticketId}`)

    // A policy for that project.
    await page.goto(`${BASE}/settings/sla-policies`)
    await page.waitForSelector('[data-policy] >> text=Default SLA')
    await page.click('a:has-text("New policy")')
    await page.fill('#sp-name', `E2E Acme ${tag}`)
    await page.check(`input[aria-label="Clients: ${proj.name}"]`)
    await page.fill('input[aria-label="Normal first response"]', '2')
    await page.selectOption('select[aria-label="Normal first response unit"]', 'h')
    await page.fill('input[aria-label="Normal resolution"]', '3')
    await page.selectOption('select[aria-label="Normal resolution unit"]', 'd')
    await page.selectOption('select[aria-label="Business hours"]', String(calId))
    await page.selectOption('select[aria-label="Reminder"]', '60')
    await page.click('button:has-text("Add level") >> nth=0')
    if (await page.locator('button:has-text("Create policy")').isEnabled()) throw new Error('saved an escalation with nobody')
    await page.click('[aria-label="Response missed level 1 people"] button >> nth=0')
    await page.screenshot({ path: path.join(STATE, 'sla-policy.png'), fullPage: true })
    await page.click('button:has-text("Create policy")')
    await page.waitForURL(/sla-policies\/\d+$/)
    policyId = Number(page.url().split('/').pop())
    const p = (await api(page, 'GET', '/api/sla-policies')).body.items.find((x) => x.id === policyId)
    if (p.targets.normal.first !== 120 || p.targets.normal.resolve !== 4320 || p.calendar_id !== calId || p.remind_before !== 60 || p.escalations.response[0].users.length !== 1)
      throw new Error('policy saved wrong: ' + JSON.stringify(p))
    await page.goto(`${BASE}/settings/sla-policies`)
    await page.waitForSelector(`[data-policy="${policyId}"]`)
    const order = await page.locator('[data-policy]').evaluateAll((els) => els.map((e) => e.getAttribute('data-policy')))
    if (order[0] !== String(policyId)) throw new Error('new policy is not above the default: ' + order)
    await page.screenshot({ path: path.join(STATE, 'sla-list.png'), fullPage: true })
    step('policy created on its own page; listed above the default')

    // The ticket shows both clocks under the new policy.
    await page.goto(`${BASE}/tickets/${ticketId}`)
    await page.waitForSelector(`text=SLA policy: E2E Acme ${tag}`)
    await page.waitForSelector('[data-sla-row="First response"]')
    await page.waitForSelector('[data-sla-row="Resolution"]')
    await page.screenshot({ path: path.join(STATE, 'sla-ticket.png') })
    step('ticket shows first response and resolution due under the policy')

    // Filters list the SLA options.
    await page.goto(`${BASE}/tickets?view=all`)
    // The panel's open state is restored on render: check once the list is there.
    await page.waitForSelector('li[data-ticket]')
    if (!(await page.locator('aside[aria-label=Filters]').count())) await page.click('button:has-text("Filters")')
    await page.click('aside[aria-label=Filters] button[aria-label="SLA"]')
    for (const o of ['Response overdue', 'Resolution overdue', 'Missed a target']) await page.waitForSelector(`[role=listbox] >> text=${o}`)
    await page.keyboard.press('Escape')
    step('filters offer response / resolution overdue and missed targets')
  } finally {
    if (policyId) await api(page, 'DELETE', `/api/sla-policies/${policyId}`)
    if (calId) await api(page, 'DELETE', `/api/business-hours/${calId}`)
  }
})
