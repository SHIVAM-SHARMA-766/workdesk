// Custom roles (AD-03): the owner makes a role on its own page, gives it to
// someone, and that person's screens follow it: no reply, delete or reports,
// but the automation rules are theirs. No email is sent: the invitation is
// written straight to the local database.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run, totp, freshWindow } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()
const ok = (cond, msg) => { if (!cond) throw new Error(msg) }

run('roles', async ({ browser, errs, step }) => {
  const email = 'roles-agent@example.invalid'
  const token = 'e2e' + crypto.randomBytes(18).toString('base64url')
  const roleName = 'E2E L1 ' + Date.now().toString(36)
  const clean = () => sql(`DELETE FROM users WHERE email='${email}'; DELETE FROM custom_roles WHERE name LIKE 'E2E L1 %'`)
  clean()
  try {
    const id = sql(`INSERT INTO users (email, password_hash, name, role, modules, status, invited_by, notify_email)
      VALUES ('${email}', '', 'Rolf Role', 'agent', '{tickets,boards,kb,contacts}', 'invited', 1, false) RETURNING id`).split('\n')[0]
    sql(`INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (${id}, 'invite', sha256('${token}'::bytea), now() + interval '1 day')`)

    const owner = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    owner.on('pageerror', (e) => errs.push('owner: ' + e.message))
    await signIn(owner)

    // Make a role on its own page.
    await owner.goto(`${BASE}/settings/roles`)
    await owner.click('a:has-text("New role")')
    await owner.waitForURL(/\/settings\/roles\/new$/)
    const create = owner.locator('button:has-text("Create role")')
    ok(await create.isDisabled(), 'a role without a name can be created')
    await owner.fill('#ro-name', roleName)
    await owner.fill('#ro-desc', 'First line')
    for (const p of ['reply', 'delete_tickets', 'export', 'reports', 'delete_contacts', 'publish']) await owner.uncheck(`[data-permission=${p}] input`)
    await owner.check('[data-permission=manage_rules] input')
    await owner.waitForSelector('section[aria-label="In short"] >> text=/Cannot:.*Reply to customers/')
    await owner.click('[role=radio]:has-text("Viewer")')
    ok(await owner.locator('[data-permission=manage_rules]').count() === 0, 'a viewer role offers settings')
    await owner.click('[role=radio]:has-text("Agent")')
    ok(await owner.isChecked('[data-permission=manage_rules] input'), 'switching the base lost a choice')
    await owner.screenshot({ path: path.join(STATE, 'roles-editor.png'), fullPage: true })
    await create.click()
    await owner.waitForURL(/\/settings\/roles\/\d+$/)
    const roleId = Number(owner.url().split('/').pop())
    await owner.waitForSelector('section[aria-label="People with this role"] >> text=Nobody yet')
    step('a role is made on its own page')

    // Give it to someone; the page says what it means, and what a limit turns off.
    await owner.goto(`${BASE}/settings/agents/${id}`)
    await owner.click(`[data-custom-role="${roleName}"]`)
    await owner.waitForSelector('[data-testid=role-diff] >> text=/Can also change:.*Automation rules/')
    await owner.click('[data-module=tickets] label:has-text("Only these clients")')
    await owner.waitForSelector('[data-testid=role-diff] >> text=/Off for this person: Automation rules/')
    await owner.screenshot({ path: path.join(STATE, 'roles-agent-page.png'), fullPage: true })
    await owner.click('[data-module=tickets] label:has-text("All clients")')
    await owner.click('button:has-text("Save changes")')
    await owner.waitForSelector('text=Saved')
    const saved = (await api(owner, 'GET', `/api/agents/${id}`)).body
    ok(saved.role_id === roleId && saved.role === 'agent', 'role not saved: ' + JSON.stringify(saved))
    await owner.goto(`${BASE}/settings/roles`)
    await owner.waitForSelector(`[data-role-row="${roleName}"] >> text=1 person`)
    await owner.screenshot({ path: path.join(STATE, 'roles-list.png'), fullPage: true })
    await owner.click(`[data-role-row="${roleName}"] button`)
    await owner.waitForSelector('section[aria-label="People with this role"] >> text=Rolf Role')
    ok(await owner.locator('button:has-text("Delete role")').count() === 0, 'a role in use offers Delete')
    step('it is picked on the agent page, listed with its people, and cannot be deleted while in use')

    // Their own screens follow it.
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push('agent: ' + e.message))
    await page.goto(`${BASE}/invite#${token}`)
    await page.fill('#inv-pw', 'roles-agent-test-password')
    await page.click('button:has-text("Join and set up two-factor")')
    await page.waitForSelector('#code')
    const secret = (await page.locator('code').first().textContent()).trim()
    await freshWindow()
    await page.fill('#code', totp(secret))
    await page.click('button:has-text("Enable 2FA")')
    await page.waitForSelector('text=Save your recovery codes')
    await page.click('label:has-text("I have saved") input')
    await page.click('button:has-text("Continue to workdesk")')
    await page.waitForSelector('nav[aria-label=Main]')
    ok((await page.textContent('[data-testid=account-menu]')).includes(roleName), 'the sidebar does not name the role')
    ok(await page.locator('nav[aria-label=Main] a:has-text("Reports")').count() === 0, 'Reports is in the menu')
    await page.goto(`${BASE}/reports`)
    await page.waitForSelector('text=Your role leaves this out')

    await page.goto(`${BASE}/tickets?view=all`)
    await page.waitForSelector('li[data-ticket]')
    ok(await page.locator('a[aria-label="Download as CSV"]').count() === 0, 'the CSV download shows')
    await page.locator('li[data-ticket] input[type=checkbox]').first().check()
    const bar = page.locator('[role=toolbar][aria-label="Bulk actions"]')
    await bar.waitFor()
    ok(await bar.locator('button:text-is("Delete")').count() === 0, 'bulk Delete shows')
    ok(await bar.locator('button:text-is("Resolve")').count() === 1, 'bulk Resolve is gone')

    const t = (await api(page, 'GET', '/api/tickets?view=all&limit=50')).body.items.find((x) => !x.merged_into_id)
    await page.goto(`${BASE}/tickets/${t.id}`)
    const tools = page.locator('[role=toolbar][aria-label="Ticket actions"]')
    await tools.locator('button[aria-label=Note]').waitFor()
    ok(await tools.locator('button:has-text("Reply")').count() === 0, 'Reply shows')
    ok(await tools.locator('button[aria-label=Forward]').count() === 0, 'Forward shows')
    await page.keyboard.press('r')
    await page.waitForSelector('text=Your role does not reply to customers')
    await tools.locator('button[aria-label="More actions"]').click()
    await page.waitForSelector('[role=menu] >> text=Mark as spam')
    ok(await page.locator('[role=menu] button:text-is("Delete")').count() === 0, 'the menu offers Delete')
    await page.keyboard.press('Escape')
    await page.screenshot({ path: path.join(STATE, 'roles-ticket.png') })
    await page.goto(`${BASE}/tickets/${t.id}`)
    await page.click('text=Your role does not reply to customers')
    await page.waitForSelector('section[aria-label="Add a note"]')
    ok(await page.locator('section[aria-label="Add a note"] [role=tab]').count() === 1, 'the editor offers Reply or Forward')
    const refused = await api(page, 'POST', '/api/tickets/trash', { ids: [] })
    ok(refused.status === 403 && refused.body.error.code === 'not_allowed', 'trash: ' + JSON.stringify(refused))
    step('no reply, forward, delete, download or reports: on screen and in the API')

    // New ticket goes straight to logging a call.
    await page.goto(`${BASE}/tickets/new`)
    await page.waitForSelector('text=Logs a phone call')
    ok(await page.locator('nav[aria-label="Kind of ticket"]').count() === 0, 'sending an email is offered')

    // The settings the role adds, and only those.
    await page.goto(`${BASE}/settings`)
    await page.waitForSelector('[data-setting=rules]')
    for (const k of ['mailboxes', 'agents', 'roles', 'sla-policies', 'templates', 'organisation']) ok(await page.locator(`[data-setting=${k}]`).count() === 0, `settings shows ${k}`)
    await page.screenshot({ path: path.join(STATE, 'roles-settings.png') })
    await page.goto(`${BASE}/settings/rules/new`)
    await page.waitForSelector('option:has-text("Share among a team")', { state: 'attached' })
    await page.goto(`${BASE}/settings/roles`)
    await page.waitForURL(/\/settings$/)
    ok((await api(page, 'PATCH', `/api/roles/${roleId}`, { name: roleName, base: 'agent', permissions: ['purge_tickets'] })).status === 403, 'they can change their own role')
    await page.goto(`${BASE}/settings/profile`)
    await page.waitForSelector('section:has-text("Role and access") >> text=/Can also change:/')
    step('they get the automation rules and nothing else in Settings')

    // A change to the role reaches them at once.
    await owner.check('[data-permission=reply] input')
    await owner.click('button:has-text("Save changes")')
    await owner.waitForSelector('text=Saved')
    await page.goto(`${BASE}/tickets/${t.id}`)
    await tools.locator('button:has-text("Reply")').waitFor()
    step('allowing replies on the role shows Reply to them')

    // Phones.
    const phone = await owner.context().newPage()
    await phone.setViewportSize({ width: 390, height: 844 })
    for (const [u, f] of [[`/settings/roles/${roleId}`, 'roles-phone.png'], ['/settings/roles', 'roles-list-phone.png']]) {
      await phone.goto(BASE + u)
      await phone.waitForSelector(`text=${roleName} >> visible=true`)
      ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), u + ' scrolls sideways on a phone')
      await phone.screenshot({ path: path.join(STATE, f), fullPage: true })
    }
    await phone.close()

    // Back to Agent, then the role can go.
    ok((await api(owner, 'PATCH', `/api/agents/${id}`, { name: 'Rolf Role', role: 'agent', role_id: null, modules: ['tickets'] })).body.role_id === null, 'role not taken off')
    await owner.reload()
    await owner.click('button:has-text("Delete role")')
    await owner.click('button:has-text("Click again to delete it")')
    await owner.waitForURL(/\/settings\/roles$/)
    ok(sql(`SELECT count(*) FROM custom_roles WHERE id=${roleId}`) === '0', 'role still there')
    step('with nobody on it, the role is deleted')
  } finally {
    clean()
  }
})
