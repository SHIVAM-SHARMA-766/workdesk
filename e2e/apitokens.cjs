// API tokens (API-06): make a read-only token on its own page, see it once,
// use it from outside the browser, see when it was last used, revoke it.
// The token only reads; nothing is changed and no email is sent.
const { execFileSync } = require('child_process')
const path = require('path')
const { BASE, STATE, signIn, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()
const ok = (cond, msg) => { if (!cond) throw new Error(msg) }

run('apitokens', async ({ browser, errs, step }) => {
  const name = 'E2E token ' + Date.now().toString(36)
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const call = (secret, method, p, data) => fetch(BASE + p, {
    method, headers: { Authorization: `Bearer ${secret}`, ...(data ? { 'Content-Type': 'application/json' } : {}) }, body: data ? JSON.stringify(data) : undefined,
  })
  try {
    await page.goto(`${BASE}/settings`)
    await page.click('a[href="/settings/api-tokens"] >> visible=true')
    await page.click('a:has-text("New token")')
    await page.waitForURL(/\/settings\/api-tokens\/new$/)
    const create = page.locator('button:has-text("Create token")')
    ok(await create.isDisabled(), 'a token without a name can be made')
    await page.fill('#tk-name', name)
    ok(await page.getByRole('radio', { name: /Read only/ }).getAttribute('aria-checked') === 'true', 'read only is not the default')
    await page.selectOption('select', { label: '7 days' })
    await page.screenshot({ path: path.join(STATE, 'apitokens-new.png'), fullPage: true })
    await create.click()
    const shown = page.locator('[data-testid=token-secret]')
    await shown.waitFor()
    const secret = (await shown.textContent()).trim()
    ok(/^wd_[A-Za-z0-9_-]{43}$/.test(secret), 'odd token: ' + secret.slice(0, 6))
    await page.click('button:has-text("Copy")')
    await page.waitForSelector('button:has-text("Copied")')
    ok(await page.evaluate(() => navigator.clipboard.readText()) === secret, 'copy did not copy the token')
    ok(sql(`SELECT count(*) FROM api_tokens WHERE name='${name}' AND token_hash = sha256('${secret}'::bytea) AND NOT can_write`) === '1', 'not stored as its hash')
    step('a read-only token is made on its own page and shown once')

    // From outside the browser.
    let r = await call(secret, 'GET', '/api/tickets?limit=1')
    ok(r.status === 200 && Array.isArray((await r.json()).items), 'cannot read tickets: ' + r.status)
    r = await call(secret, 'POST', '/api/tags', { name: 'e2e-never' })
    ok(r.status === 403 && (await r.json()).error.code === 'read_only_token', 'a read-only token wrote: ' + r.status)
    step('a script reads with it and cannot write')

    await page.click('a:has-text("Done")')
    const row = page.locator(`[aria-label="Your tokens"] [data-token="${name}"]`)
    await row.locator('text=Read only').waitFor()
    await row.locator('text=/Used .* from/').waitFor()
    await row.locator(`text=${secret.slice(0, 10)}…`).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the page scrolls sideways on a phone')
    await page.screenshot({ path: path.join(STATE, 'apitokens-phone.png'), fullPage: true })
    await page.setViewportSize({ width: 1500, height: 950 })
    await page.screenshot({ path: path.join(STATE, 'apitokens-list.png'), fullPage: true })
    await row.locator('button:has-text("Revoke")').click()
    await row.locator('button:has-text("Click again to revoke")').click()
    await row.waitFor({ state: 'detached' })
    r = await call(secret, 'GET', '/api/tickets?limit=1')
    ok(r.status === 401, 'a revoked token still works: ' + r.status)
    step('the list shows its last use; once revoked it stops working')
  } finally {
    sql(`DELETE FROM api_tokens WHERE name LIKE 'E2E token %'`)
  }
})
