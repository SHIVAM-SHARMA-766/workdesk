// Teams, availability, notification preferences and @mentions (WD-4).
// The owner makes a team on its own page, filters tickets by it, sets
// themself away from the sidebar, tunes notification preferences and
// mentions a teammate in a private note. No email is sent: the teammate
// is a database-only user at @example.invalid with email off.
const { execFileSync } = require('child_process')
const path = require('path')
const { BASE, STATE, signIn, api, run, until } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('teams', async ({ browser, errs, step }) => {
  const email = 'teams-agent@example.invalid'
  const teamName = 'E2E team ' + Date.now().toString(36)
  sql(`DELETE FROM users WHERE email='${email}'`)
  const agentId = Number(sql(`INSERT INTO users (email, password_hash, name, role, modules, status, invited_by, notify_email)
    VALUES ('${email}', '', 'Tara Teammate', 'agent', '{tickets,boards}', 'active', 1, false) RETURNING id`).split('\n')[0])
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  let teamId, noteText
  const prefsBefore = (await api(page, 'GET', '/api/notifications/events')).body.prefs
  try {
    // Make a team on its own page.
    const project = (await api(page, 'GET', '/api/ticket-projects')).body.items[0]
    await page.goto(`${BASE}/settings/teams`)
    await page.click('a:has-text("New team")')
    await page.waitForURL(/\/settings\/teams\/new/)
    await page.fill('#tm-name', teamName)
    await page.click('[role=radiogroup][aria-label=Colour] [role=radio] >> nth=2')
    await page.fill('input[aria-label="Find a person"]', 'Tara')
    await page.check('input[aria-label="Member: Tara Teammate"]')
    await page.check('input[aria-label="Lead: Tara Teammate"]')
    await page.check(`input[aria-label="Client: ${project.name}"]`)
    await page.screenshot({ path: path.join(STATE, 'teams-editor.png') })
    await page.click('button:has-text("Create team")')
    await page.waitForURL(/\/settings\/teams\/\d+$/)
    teamId = Number(page.url().split('/').pop())
    const team = (await api(page, 'GET', '/api/teams')).body.items.find((t) => t.id === teamId)
    if (!team || team.lead_id !== agentId || !team.members.includes(agentId) || !team.project_ids.includes(project.project_id)) throw new Error('team not saved as built: ' + JSON.stringify(team))
    await page.goto(`${BASE}/settings/teams`)
    await page.waitForSelector(`text=${teamName}`)
    step('team is created on its own page with a lead and a project')

    // Filter the ticket list by the team; the chip names it.
    await page.goto(`${BASE}/tickets?view=all&team=${teamId}`)
    await page.waitForSelector(`text=Team: ${teamName}`)
    step('ticket list filters by team')

    // Rules can share tickets among a team.
    await page.goto(`${BASE}/settings/rules/new`)
    await page.waitForSelector('option:has-text("Share among a team")', { state: 'attached' })
    step('rules offer "Share among a team"')

    // Away from the sidebar, then back.
    await page.goto(`${BASE}/tickets`)
    await page.click('[data-testid=account-menu]')
    await page.click('[role=menu] button:has-text("Available")')
    await page.click('[role=group][aria-label=Availability] button:has-text("For 1 hour")')
    await until(page, () => fetch('/api/auth/me').then((r) => r.json()).then((j) => j.user.away))
    await page.click('[role=menu] button:has-text("Away")')
    await page.waitForSelector('[role=group][aria-label=Availability] >> text=Away until')
    await page.screenshot({ path: path.join(STATE, 'teams-away.png') })
    await page.click('[role=group][aria-label=Availability] button:has-text("Available")')
    await until(page, () => fetch('/api/auth/me').then((r) => r.json()).then((j) => !j.user.away))
    step('sidebar sets away for an hour and back')

    // An admin marks the teammate away: pickers say so.
    const r = await api(page, 'PUT', `/api/agents/${agentId}/availability`, { away: true, until: null, note: 'On leave' })
    if (r.status >= 300) throw new Error('admin availability: ' + r.status)
    await page.goto(`${BASE}/settings/agents`)
    await page.waitForSelector('text=Tara Teammate')
    await page.locator('li:has-text("Tara Teammate") span:text-is("Away")').waitFor()
    step('admin sets a teammate away; the agents list shows it')

    // Notification preferences: turn off in-app for one event.
    await page.goto(`${BASE}/settings/profile`)
    const box = page.locator('section[aria-label="Notification preferences"] input[aria-label="New ticket for my team: in-app"]')
    await box.waitFor()
    const was = await box.isChecked()
    await box.click()
    await until(page, (want) => fetch('/api/notifications/events').then((r) => r.json()).then((j) => j.prefs?.ticket_new?.app === want), !was)
    step('notification preferences save per event')

    // Mention the teammate in a private note.
    sql(`UPDATE users SET away=false WHERE id=${agentId}`)
    const t = (await api(page, 'GET', '/api/tickets?view=all&limit=100')).body.items.find((x) => !x.requester_email.endsWith('@example.invalid'))
    await page.goto(`${BASE}/tickets/${t.id}`)
    await page.click('button[title^="Add an internal note"]')
    const ta = page.locator('textarea[aria-label=Note]')
    await ta.waitFor()
    noteText = 'E2E mention ' + Date.now().toString(36)
    await ta.type(`${noteText} for @Tar`)
    await page.waitForSelector('[role=listbox][aria-label="Mention someone"] >> text=Tara Teammate')
    await page.keyboard.press('Enter')
    if (!(await ta.inputValue()).includes('@Tara Teammate ')) throw new Error('mention not inserted: ' + await ta.inputValue())
    await page.screenshot({ path: path.join(STATE, 'teams-mention.png') })
    await ta.press('Control+Enter')
    await page.waitForSelector(`[data-mention="${agentId}"]`)
    const stored = sql(`SELECT text_body FROM messages WHERE ticket_id=${t.id} AND text_body LIKE '${noteText}%'`)
    if (!stored.includes(`[[user:${agentId}|Tara Teammate]]`)) throw new Error('note not stored with a token: ' + stored)
    const n = sql(`SELECT count(*) FROM notifications WHERE user_id=${agentId} AND kind='mention' AND href='/tickets/${t.id}'`)
    if (n !== '1') throw new Error('mention notification count ' + n)
    step('@mention picks a teammate, shows a chip and notifies them')
  } finally {
    if (teamId) await api(page, 'DELETE', `/api/teams/${teamId}`)
    await api(page, 'PUT', '/api/auth/availability', { away: false })
    if (prefsBefore) await api(page, 'PATCH', '/api/auth/profile', { notify_prefs: prefsBefore })
    if (noteText) sql(`DELETE FROM messages WHERE direction='note' AND text_body LIKE '${noteText}%'`)
    sql(`DELETE FROM users WHERE email='${email}'`)
  }
})
