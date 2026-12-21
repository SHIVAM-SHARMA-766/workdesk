// Team notifications (AD-17): an admin sets the default for an event and
// fixes another for everyone; Profile follows, shows what is locked and can
// go back to the defaults. Only turns things off, so no email is sent; the
// teammate is a database-only user at @example.invalid with email off.
const { execFileSync } = require('child_process')
const path = require('path')
const { BASE, STATE, signIn, api, run, until } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()
const ok = (cond, msg) => { if (!cond) throw new Error(msg) }

run('notifyrules', async ({ browser, errs, step }) => {
  const email = 'notifyrules@example.invalid'
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const me = (await api(page, 'GET', '/api/auth/me')).body.user
  const rulesBefore = sql(`SELECT coalesce(json_agg(r), '[]') FROM notify_rules r`)
  const prefsBefore = sql(`SELECT notify_prefs FROM users WHERE id=${me.id}`)
  const lit = (s) => `'${s.replaceAll("'", "''")}'`
  try {
    sql(`DELETE FROM users WHERE email='${email}'; DELETE FROM notify_rules; UPDATE users SET notify_prefs='{}' WHERE id=${me.id}`)
    sql(`INSERT INTO users (email, password_hash, name, role, modules, status, invited_by, notify_email, notify_prefs)
      VALUES ('${email}', '', 'Nora Notified', 'agent', '{tickets}', 'active', 1, false, '{"mention":{"app":false}}')`)

    // Found from the settings hub.
    await page.goto(`${BASE}/settings`)
    await page.click('a[href="/settings/team-notifications"] >> visible=true')
    const row = (key) => page.locator(`section[aria-label="Notifications by event"] [data-event=${key}]`)
    const pick = async (key, label, choice) => {
      const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/settings/notifications/'))
      await page.getByLabel(label, { exact: true }).selectOption({ label: choice })
      ok((await saved).status() === 200, `${label} not saved`)
      await page.waitForSelector('[role=status]:has-text("Saved")')
    }
    await row('mention').locator('[data-own]:has-text("Nora Notified")').waitFor()
    ok((await page.textContent('[data-testid=email-off]')).includes('Nora Notified'), 'does not say whose email is off')
    ok(await page.locator('button:has-text("Original defaults")').count() === 0, 'offers a reset with nothing changed')
    step('the page shows each event, and who chose differently')

    await pick('ticket_new', 'New ticket for my team: in-app', 'Off by default')
    await pick('mention', 'Mentioned: in-app', 'Always on')
    ok(await row('mention').locator('[data-own]').count() === 0, 'an own choice still counts under a lock')
    await page.reload()
    await row('mention').waitFor()
    ok(await page.getByLabel('Mentioned: in-app', { exact: true }).inputValue() === 'always', 'the lock did not stick')
    await page.screenshot({ path: path.join(STATE, 'notifyrules-admin.png'), fullPage: true })
    step('a default and a lock save as they are picked')

    // Profile follows the default, and may differ from it, but not from a lock.
    await page.goto(`${BASE}/settings/profile`)
    const card = page.locator('section[aria-label="Notification preferences"]')
    const fresh = card.getByLabel('New ticket for my team: in-app', { exact: true })
    await fresh.waitFor()
    ok(!(await fresh.isChecked()), 'the new default did not reach Profile')
    const locked = card.getByLabel('Mentioned: in-app, set for everyone by an admin')
    ok(await locked.isChecked() && await locked.isDisabled(), 'a locked event can be changed')
    ok((await api(page, 'PATCH', '/api/auth/profile', { notify_prefs: { mention: { app: false } } })).status === 409, 'the server let a locked event change')
    const back = card.locator('button:has-text("Go back to the workspace defaults")')
    ok(await back.count() === 0, 'offers the defaults to someone who has them')
    await fresh.click()
    await back.waitFor()
    await until(page, () => fetch('/api/notifications/events').then((r) => r.json()).then((j) => j.prefs.ticket_new.app))
    await card.screenshot({ path: path.join(STATE, 'notifyrules-profile.png') })
    ok(sql(`SELECT notify_prefs FROM users WHERE id=${me.id}`) === '{"ticket_new": {"app": true}}', 'stored more than the one choice')
    await back.click()
    await back.waitFor({ state: 'detached' })
    await until(page, () => fetch('/api/notifications/events').then((r) => r.json()).then((j) => !j.prefs.ticket_new.app))
    step('Profile follows the defaults, shows the lock and goes back')

    // Phone: nothing runs off the side.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${BASE}/settings/team-notifications`)
    await row('sla').waitFor()
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the page scrolls sideways on a phone')
    await page.screenshot({ path: path.join(STATE, 'notifyrules-phone.png'), fullPage: true })
    await page.setViewportSize({ width: 1500, height: 950 })

    await page.click('button:has-text("Original defaults")')
    await page.click('button:has-text("Click again to go back")')
    await page.locator('button:has-text("Original defaults")').waitFor({ state: 'detached' })
    ok(sql('SELECT count(*) FROM notify_rules') === '0', 'rules left after the reset')
    await page.goto(`${BASE}/settings/audit-log?area=setup`)
    await page.waitForSelector('text=Notifications: Mentioned')
    await page.waitForSelector('text=on by default → on for everyone')
    step('back to the original defaults; the audit log has the changes in words')
  } finally {
    sql(`DELETE FROM users WHERE email='${email}'; DELETE FROM notify_rules;
      INSERT INTO notify_rules SELECT * FROM json_populate_recordset(NULL::notify_rules, ${lit(rulesBefore)});
      UPDATE users SET notify_prefs=${lit(prefsBefore)} WHERE id=${me.id}`)
  }
})
