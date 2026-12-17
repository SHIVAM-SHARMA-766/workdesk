// Automation on ticket updates and on a schedule, and scenarios (WD-5).
// The owner builds an update rule on its page and sees it act when a tag
// is added; drafts a scheduled rule from a template (left off, so nothing
// acts on real tickets); makes a scenario and runs it on a ticket and from
// the list. No email is sent: no rule here emails anyone.
const { execFileSync } = require('child_process')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('automation', async ({ browser, errs, step }) => {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const stamp = Date.now().toString(36)
  const tagName = 'e2e-auto-' + stamp
  const ruleName = 'E2E update rule ' + stamp
  const timeName = 'E2E scheduled ' + stamp
  const scName = 'E2E scenario ' + stamp
  const tag = (await api(page, 'POST', '/api/tags', { name: tagName, color: '#6366f1' })).body
  const t = (await api(page, 'GET', '/api/tickets?view=all&limit=100')).body.items.find((x) => !x.requester_email.endsWith('@example.invalid'))
  const before = (await api(page, 'GET', `/api/tickets/${t.id}`)).body.ticket
  let ruleId, timeId, scId
  try {
    // Update rule on its own page: when this tag is added, add a note.
    await page.goto(`${BASE}/settings/rules`)
    await page.click('[role=tab]:has-text("When a ticket is updated")')
    await page.click('a:has-text("New rule")')
    await page.waitForURL(/\/settings\/rules\/new\?trigger=update/)
    await page.waitForSelector('[role=radio][aria-checked=true]:has-text("When a ticket is updated")')
    await page.fill('#r-name', ruleName)
    await page.selectOption('select[aria-label="Event 1"]', 'tag_added')
    await page.selectOption('select[aria-label="Event 1 to"]', String(tag.id))
    await page.selectOption('select[aria-label="Action 1"]', 'add_note')
    await page.fill('textarea[aria-label="Action 1 note"]', 'E2E rule note for #')
    await page.click('[aria-label=Placeholders] button:has-text("Ticket number")')
    if ((await page.inputValue('textarea[aria-label="Action 1 note"]')) !== 'E2E rule note for #{{ticket.id}}') throw new Error('placeholder not inserted at the caret')
    await page.waitForSelector(`aside >> text=a tag is added (${tagName})`)
    await page.screenshot({ path: path.join(STATE, 'automation-update-rule.png') })
    await page.click('button:has-text("Create rule")')
    await page.waitForURL(/\/settings\/rules\?trigger=update/)
    await page.waitForSelector(`text=${ruleName}`)
    ruleId = (await api(page, 'GET', '/api/automation-rules')).body.items.find((r) => r.name === ruleName).id
    step('update rule is built on its own page and listed under its trigger')

    // It acts when the tag is added to a ticket.
    await api(page, 'PUT', `/api/tickets/${t.id}/tags/${tag.id}`)
    await page.goto(`${BASE}/tickets/${t.id}`)
    await page.waitForSelector(`text=E2E rule note for #${t.id}`)
    await page.waitForSelector(`text=Automation · ${ruleName}`)
    step('update rule adds a signed note when the tag is added')

    // Scheduled rule from a template: preview with counts, saved switched off.
    await page.goto(`${BASE}/settings/rules/new?trigger=time`)
    await page.click('[aria-label="Rule templates"] button:has-text("Close resolved")')
    if ((await page.inputValue('select[aria-label="Action 1 status"]')) !== 'closed') throw new Error('template not applied')
    await page.fill('#r-name', timeName)
    await page.waitForSelector('aside >> text=/open tickets? match now/')
    await page.uncheck('label:has-text("Rule is on") input')
    await page.screenshot({ path: path.join(STATE, 'automation-time-rule.png') })
    await page.click('button:has-text("Create rule")')
    await page.waitForURL(/\/settings\/rules\?trigger=time/)
    await page.waitForSelector(`li:has-text("${timeName}") >> text=Every 5 minutes`)
    const tr = (await api(page, 'GET', '/api/automation-rules')).body.items.find((r) => r.name === timeName)
    timeId = tr.id
    if (tr.trigger !== 'time' || tr.enabled) throw new Error('scheduled rule saved wrong: ' + JSON.stringify(tr))
    step('scheduled rule from a template, previewed and saved off')

    // Scenario on its own page.
    await page.goto(`${BASE}/settings/scenarios`)
    await page.click('a:has-text("New scenario")')
    await page.fill('#sc-name', scName)
    await page.selectOption('select[aria-label="Action 1"]', 'set_priority')
    await page.selectOption('select[aria-label="Action 1 priority"]', 'urgent')
    await page.click('button:has-text("Add action")')
    await page.selectOption('select[aria-label="Action 2"]', 'add_note')
    await page.fill('textarea[aria-label="Action 2 note"]', 'E2E scenario note ' + stamp)
    await page.screenshot({ path: path.join(STATE, 'automation-scenario.png') })
    await page.click('button:has-text("Create scenario")')
    await page.waitForURL(/\/settings\/scenarios$/)
    await page.waitForSelector(`text=${scName}`)
    scId = (await api(page, 'GET', '/api/scenarios')).body.items.find((s) => s.name === scName).id
    step('scenario is created on its own page')

    // Run it from the ticket's Scenarios menu.
    await page.goto(`${BASE}/tickets/${t.id}`)
    await page.click('[role=toolbar] button:has-text("Scenarios")')
    await page.click(`[role=menu][aria-label=Scenarios] [role=menuitem]:has-text("${scName}")`)
    await page.waitForSelector(`[role=status]:has-text("Ran “${scName}”")`)
    await page.waitForSelector('text=E2E scenario note ' + stamp)
    if ((await api(page, 'GET', `/api/tickets/${t.id}`)).body.ticket.priority !== 'urgent') throw new Error('scenario did not set priority')
    await page.screenshot({ path: path.join(STATE, 'automation-scenario-run.png') })
    step('scenario runs from the ticket toolbar')

    // And on selected tickets from the list (two steps).
    await api(page, 'PATCH', `/api/tickets/${t.id}`, { priority: before.priority })
    await page.goto(`${BASE}/tickets?view=all`)
    await page.check(`input[aria-label="Select ticket ${t.id}"]`)
    await page.selectOption('select[aria-label="Run scenario"]', String(scId))
    await page.click('[aria-label="Confirm scenario"] button:has-text("Run")')
    await page.waitForSelector(`text=Ran “${scName}” on 1 ticket.`)
    if ((await api(page, 'GET', `/api/tickets/${t.id}`)).body.ticket.priority !== 'urgent') throw new Error('bulk scenario did not set priority')
    step('scenario runs on selected tickets from the list')
  } finally {
    if (ruleId) await api(page, 'DELETE', `/api/automation-rules/${ruleId}`)
    if (timeId) await api(page, 'DELETE', `/api/automation-rules/${timeId}`)
    if (scId) await api(page, 'DELETE', `/api/scenarios/${scId}`)
    await api(page, 'PATCH', `/api/tickets/${t.id}`, { priority: before.priority, status: before.status === 'snoozed' ? undefined : before.status })
    sql(`DELETE FROM entity_tags WHERE tag_id=${tag.id}`)
    sql(`DELETE FROM tags WHERE id=${tag.id}`)
    sql(`DELETE FROM messages WHERE ticket_id=${t.id} AND direction='note' AND (text_body LIKE 'E2E rule note for #%' OR text_body = 'E2E scenario note ${stamp}')`)
  }
})
