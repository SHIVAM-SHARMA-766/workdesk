// "My views" and the journal are personal: what the owner saves or writes
// is invisible to an agent, and the agent gets their own daily page.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const { BASE, signIn, api, run, totp, freshWindow } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('personal', async ({ browser, errs, step }) => {
  const email = 'personal-agent@example.invalid'
  const token = 'e2e' + crypto.randomBytes(18).toString('base64url')
  const viewName = 'E2E view ' + Date.now().toString(36)
  sql(`DELETE FROM users WHERE email='${email}'`)
  const id = sql(`INSERT INTO users (email, password_hash, name, role, modules, status, invited_by, notify_email)
    VALUES ('${email}', '', 'Personal Agent', 'agent', '{tickets,kb,journal}', 'invited', 1, false) RETURNING id`).split('\n')[0]
  sql(`INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (${id}, 'invite', sha256('${token}'::bytea), now() + interval '1 day')`)
  let ownerPage
  try {
    ownerPage = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    ownerPage.on('pageerror', (e) => errs.push('owner: ' + e.message))
    await signIn(ownerPage)

    // Owner saves a view from the views column.
    await ownerPage.goto(`${BASE}/tickets?view=all&priority=urgent`)
    await ownerPage.waitForSelector('button[aria-label="New view"], button[title="New view"], [aria-label="My views"]').catch(() => {})
    const r = await api(ownerPage, 'POST', '/api/saved-views', { name: viewName, params: { view: 'all', priority: 'urgent' } })
    if (r.status !== 201) throw new Error('save view: ' + r.status)
    await ownerPage.reload()
    await ownerPage.waitForSelector(`text=${viewName}`)
    // Owner opens today's log from Knowledge.
    await ownerPage.goto(BASE + '/kb')
    await ownerPage.click('button[title="Today\'s log"] >> visible=true')
    await ownerPage.waitForURL(/\/kb\/\d+/)
    const ownerDaily = Number(ownerPage.url().match(/\/kb\/(\d+)/)[1])
    step(`owner saved "${viewName}" and opened their log (page ${ownerDaily})`)

    const agent = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    agent.on('pageerror', (e) => errs.push('agent: ' + e.message))
    await agent.goto(`${BASE}/invite#${token}`)
    await agent.fill('#inv-pw', 'personal-agent-password')
    await agent.click('button:has-text("Join and set up two-factor")')
    await agent.waitForSelector('#code')
    const secret = (await agent.locator('code').first().textContent()).trim()
    await freshWindow()
    await agent.fill('#code', totp(secret))
    await agent.click('button:has-text("Enable 2FA")')
    await agent.click('label:has-text("I have saved") input')
    await agent.click('button:has-text("Continue to workdesk")')
    await agent.waitForSelector('nav[aria-label=Main]')

    await agent.goto(`${BASE}/tickets?view=all`)
    await agent.waitForSelector('text=My views')
    await agent.waitForTimeout(800)
    if (await agent.locator(`text=${viewName}`).count()) throw new Error("agent sees the owner's view")
    const daily = await api(agent, 'GET', '/api/kb/daily')
    if (daily.status !== 200 || daily.body.id === ownerDaily) throw new Error('agent daily: ' + JSON.stringify(daily))
    const peek = await api(agent, 'GET', `/api/kb/pages/${ownerDaily}`)
    if (peek.status !== 404) throw new Error("agent opened the owner's log: " + peek.status)
    await agent.goto(`${BASE}/kb/${daily.body.id}`)
    await agent.waitForSelector('h1')
    step('agent sees no owner view, has their own daily page, cannot open the owner\'s')
  } finally {
    sql(`DELETE FROM users WHERE email='${email}'`)
    if (ownerPage) {
      const v = (await api(ownerPage, 'GET', '/api/saved-views')).body.items.find((x) => x.name === viewName)
      if (v) await api(ownerPage, 'DELETE', `/api/saved-views/${v.id}`)
    }
  }
})
