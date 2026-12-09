// An admin limits an agent to one ticket project and one board on the agent
// page; the agent then sees only those. No email is sent: the invitation is
// written straight to the local database.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('scopes', async ({ browser, errs, step }) => {
  const email = 'scope-agent@example.invalid'
  const token = 'e2e' + crypto.randomBytes(18).toString('base64url')
  sql(`DELETE FROM users WHERE email='${email}'`)
  const id = sql(`INSERT INTO users (email, password_hash, name, role, modules, status, invited_by, notify_email)
    VALUES ('${email}', '', 'Scope Agent', 'agent', '{tickets,boards}', 'invited', 1, false) RETURNING id`).split('\n')[0]
  sql(`INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (${id}, 'invite', sha256('${token}'::bytea), now() + interval '1 day')`)

  try {
    const owner = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    owner.on('pageerror', (e) => errs.push('owner: ' + e.message))
    await signIn(owner)
    const projects = (await api(owner, 'GET', '/api/tickets/project-counts')).body.items
    const boards = (await api(owner, 'GET', '/api/projects')).body.items.filter((b) => !b.archived)
    if (projects.length < 2 || boards.length < 1) throw new Error('need 2 ticket projects and a board in the local DB')
    const [pa, pb] = projects
    const board = boards[0]

    // Admin narrows access on the agent's own page.
    await owner.goto(`${BASE}/settings/agents/${id}`)
    await owner.waitForSelector('[data-module=tickets]')
    await owner.click('[data-module=tickets] label:has-text("Only these projects")')
    await owner.waitForSelector('[data-module=tickets] >> text=Pick at least one project.')
    if (await owner.locator('button:has-text("Save changes")').isEnabled()) throw new Error('saved with an empty pick')
    await owner.check(`[data-module=tickets] input[aria-label="project ${pa.name}"]`)
    await owner.click('[data-module=boards] label:has-text("Only these boards")')
    await owner.check(`[data-module=boards] input[aria-label="board ${board.name}"]`)
    await owner.screenshot({ path: path.join(STATE, 'scopes-editor.png'), fullPage: true })
    await owner.click('button:has-text("Save changes")')
    await owner.waitForSelector('text=Saved')
    const saved = (await api(owner, 'GET', `/api/agents/${id}`)).body
    if (JSON.stringify(saved.scopes) !== JSON.stringify({ boards: [board.id], tickets: [pa.project_id] }) &&
        JSON.stringify(saved.scopes) !== JSON.stringify({ tickets: [pa.project_id], boards: [board.id] })) throw new Error('scopes not saved: ' + JSON.stringify(saved.scopes))
    await owner.goto(`${BASE}/settings/agents`)
    await owner.click('[role=tab]:has-text("Invited")')
    await owner.waitForSelector(`[data-agent="${id}"] >> text=/Tickets · 1 project/ >> visible=true`)
    step('admin limited the agent to one project and one board')

    // The agent joins and sees only that project and board.
    const agent = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    agent.on('pageerror', (e) => errs.push('agent: ' + e.message))
    await agent.goto(`${BASE}/invite#${token}`)
    await agent.fill('#inv-pw', 'scope-agent-test-password')
    await agent.click('button:has-text("Join and set up two-factor")')
    await signInAfterJoin(agent)
    await agent.goto(`${BASE}/tickets?view=all`)
    await agent.waitForSelector('h1')
    await agent.waitForTimeout(1500)
    const keys = await agent.locator('li[data-ticket]').evaluateAll((rows) => rows.map((r) => r.textContent))
    if (keys.some((t) => t.includes(pb.key))) throw new Error(`agent sees ${pb.key} tickets`)
    const theirs = (await api(agent, 'GET', '/api/tickets/project-counts')).body.items
    if (theirs.length !== 1 || theirs[0].project_id !== pa.project_id) throw new Error('projects list: ' + JSON.stringify(theirs.map((p) => p.key)))
    const other = (await api(owner, 'GET', `/api/tickets?view=all&projects=${pb.project_id}&limit=1`)).body.items[0]
    if (other) {
      const r = await api(agent, 'GET', `/api/tickets/${other.id}`)
      if (r.status !== 404) throw new Error('other project ticket: ' + r.status)
    }
    await agent.screenshot({ path: path.join(STATE, 'scopes-agent-tickets.png') })
    step(`agent sees only ${pa.key} tickets; ${pb.key} tickets answer 404`)

    await agent.goto(`${BASE}/boards`)
    await agent.waitForSelector(`text=${board.name}`)
    const theirBoards = (await api(agent, 'GET', '/api/projects')).body.items
    if (theirBoards.length !== 1) throw new Error('boards list: ' + theirBoards.length)
    step('agent sees one board')
  } finally {
    sql(`DELETE FROM users WHERE email='${email}'`)
  }
})

// After accepting the invitation the agent must set up two-factor.
async function signInAfterJoin(page) {
  const { totp, freshWindow } = require('./lib.cjs')
  await page.waitForSelector('#code')
  const secret = (await page.locator('code').first().textContent()).trim()
  await freshWindow()
  await page.fill('#code', totp(secret))
  await page.click('button:has-text("Enable 2FA")')
  await page.waitForSelector('text=Save your recovery codes')
  await page.click('label:has-text("I have saved") input')
  await page.click('button:has-text("Continue to workdesk")')
  await page.waitForSelector('nav[aria-label=Main]')
}
