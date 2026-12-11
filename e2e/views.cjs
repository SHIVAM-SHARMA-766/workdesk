// Shared views: the owner saves the list's filters as a view and shares it
// (with everyone, then with one team, then back to only me) on the view's
// own page; an agent sees it under "Shared views" with their own count,
// cannot change it, and loses it when it is taken back.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run, totp, freshWindow } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('views', async ({ browser, errs, step }) => {
  const email = 'views-agent@example.invalid'
  const token = 'e2e' + crypto.randomBytes(18).toString('base64url')
  const tag = crypto.randomBytes(3).toString('hex')
  const viewName = `E2E urgent ${tag}`
  sql(`DELETE FROM users WHERE email='${email}'`)
  const aid = Number(sql(`INSERT INTO users (email, password_hash, name, role, modules, status, invited_by, notify_email)
    VALUES ('${email}', '', 'Vani Agent', 'agent', '{tickets}', 'invited', 1, false) RETURNING id`).split('\n')[0])
  sql(`INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (${aid}, 'invite', sha256('${token}'::bytea), now() + interval '1 day')`)
  const team = Number(sql(`INSERT INTO teams (name, color) VALUES ('E2E views ${tag}', '#0ea5e9') RETURNING id`).split('\n')[0])
  sql(`INSERT INTO team_members (team_id, user_id) VALUES (${team}, ${aid})`)
  try {
    const owner = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    owner.on('pageerror', (e) => errs.push('owner: ' + e.message))
    await signIn(owner)
    // Save the filtered list as a view and go on to share it.
    await owner.goto(`${BASE}/tickets?view=all&priority=urgent`)
    await owner.click('button[aria-label="New view"]')
    await owner.fill('#new-view-name', viewName)
    await owner.check('text=Share it with my team next')
    await owner.click('button:has-text("Save view")')
    await owner.waitForURL(/\/tickets\/views\/\d+$/)
    const vid = Number(owner.url().split('/').pop())
    await owner.waitForSelector('dt:has-text("Priority") + dd:has-text("urgent")')
    await owner.click('[role=radio]:has-text("Everyone")')
    await owner.screenshot({ path: path.join(STATE, 'views-editor.png'), fullPage: true })
    await owner.click('button:text-is("Save")')
    await owner.waitForURL(new RegExp(`/tickets\\?sv=${vid}$`))
    await owner.waitForSelector(`ul[aria-label="My views"] >> text=${viewName}`)
    step('owner saves a view and shares it with everyone on its page')

    // The agent joins and finds it under Shared views, read-only.
    const agent = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    agent.on('pageerror', (e) => errs.push('agent: ' + e.message))
    await agent.goto(`${BASE}/invite#${token}`)
    await agent.fill('#inv-pw', 'views-agent-password')
    await agent.click('button:has-text("Join and set up two-factor")')
    await agent.waitForSelector('#code')
    const secret = (await agent.locator('code').first().textContent()).trim()
    await freshWindow()
    await agent.fill('#code', totp(secret))
    await agent.click('button:has-text("Enable 2FA")')
    await agent.click('label:has-text("I have saved") input')
    await agent.click('button:has-text("Continue to workdesk")')
    await agent.waitForSelector('nav[aria-label=Main]')
    await agent.goto(`${BASE}/tickets`)
    await agent.click(`ul[aria-label="Shared views"] >> text=${viewName}`)
    await agent.waitForURL(new RegExp(`sv=${vid}`))
    if (await agent.locator(`button[aria-label="Actions for ${viewName}"]`).count()) throw new Error('agent can manage a shared view')
    await agent.screenshot({ path: path.join(STATE, 'views-shared.png') })
    const denied = await api(agent, 'PATCH', `/api/saved-views/${vid}`, { name: 'mine now' })
    if (denied.status !== 403) throw new Error('agent renamed: ' + denied.status)
    await agent.goto(`${BASE}/tickets/views/${vid}`)
    await agent.waitForSelector('text=Only developer')
    step('agent opens it from Shared views; it is read-only for them')

    // Teams: the agent's team keeps it; back to only me removes it.
    await owner.goto(`${BASE}/tickets/views/${vid}`)
    await owner.click('[role=radio]:has-text("Teams")')
    await owner.check(`fieldset[aria-label=Teams] label:has-text("E2E views ${tag}") input`)
    await owner.click('button:text-is("Save")')
    await owner.waitForURL(/sv=/)
    let seen = (await api(agent, 'GET', '/api/saved-views')).body.items.map((v) => v.id)
    if (!seen.includes(vid)) throw new Error('team member lost the view')
    await owner.goto(`${BASE}/tickets/views/${vid}`)
    await owner.click('[role=radio]:has-text("Only me")')
    await owner.click('button:text-is("Save")')
    await owner.waitForURL(/sv=/)
    seen = (await api(agent, 'GET', '/api/saved-views')).body.items.map((v) => v.id)
    if (seen.includes(vid)) throw new Error('agent still sees an unshared view')
    step('shared with a team, then taken back to only me')

    // Delete from the page (two-step).
    await owner.goto(`${BASE}/tickets/views/${vid}`)
    await owner.click('button[aria-label="Delete view"]')
    await owner.click('button:has-text("Delete view?")')
    await owner.waitForURL(/\/tickets$/)
    step('deleted on its page')
  } finally {
    sql(`DELETE FROM saved_views WHERE name='${viewName}'; DELETE FROM teams WHERE id=${team}; DELETE FROM users WHERE email='${email}'`)
  }
})
