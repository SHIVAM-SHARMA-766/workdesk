// IP restrictions (AD-25): an admin lists networks and turns the restriction
// on; elsewhere the app says so instead of a sign-in form; customer pages stay
// open; a change that would lock the admin out is refused. Addresses come from
// X-Forwarded-For, which the server believes from this machine. This machine's
// own address is listed first, so other checks running now keep working.
const { execFileSync } = require('child_process')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()
const ok = (cond, msg) => { if (!cond) throw new Error(msg) }
const HOME = '203.0.113.50', CAFE = '198.51.100.9'

run('ipaccess', async ({ browser, errs, step }) => {
  if (sql(`SELECT count(*) FROM app_settings WHERE key='ip_access_on' AND value='true'`) !== '0' || sql('SELECT count(*) FROM ip_networks') !== '0') throw new Error('this database already has IP restrictions; not touching them')
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const from = (ip) => ctx.setExtraHTTPHeaders({ 'X-Forwarded-For': ip })
  try {
    sql(`INSERT INTO ip_networks (network, label) VALUES ('127.0.0.0/8', 'This machine'), ('::1/128', 'This machine')`)
    await from(HOME)
    await page.goto(`${BASE}/settings`)
    await page.click('a[href="/settings/ip-restrictions"] >> visible=true')
    const on = page.locator('button:text-is("Turn on")')
    await on.waitFor()
    ok(await on.isDisabled(), 'can be turned on from a network that is not listed')
    await page.click('button:has-text("Use the network I am on")')
    const form = page.locator('form[aria-label="Add a network"]')
    ok(await form.getByLabel('Address or range').inputValue() === HOME, 'did not fill in this address')
    await form.getByLabel('Name (optional)').fill('Head office')
    await form.locator('button:has-text("Add")').click()
    const mine = page.locator(`[data-network="${HOME}/32"]`)
    await mine.locator('text=You are here').waitFor()
    ok(await form.getByLabel('Address or range').inputValue() === '', 'the form kept the last address')
    await form.getByLabel('Address or range').fill('nonsense')
    await form.locator('button:has-text("Add")').click()
    await page.waitForSelector('[role=alert]:has-text("Enter an address like")')
    step('networks are listed, the one in use is marked, a bad one is explained')

    await on.click()
    await page.waitForSelector('text=Only the networks below can get in')
    await page.screenshot({ path: path.join(STATE, 'ipaccess-admin.png'), fullPage: true })
    await mine.locator(`button[aria-label="Remove ${HOME}"]`).click()
    await mine.locator('button:has-text("Click again to remove")').click()
    await page.waitForSelector('[role=alert]:has-text("That would lock you out")')
    await mine.locator(`button[aria-label="Change ${HOME}"]`).click()
    const edit = page.locator(`form[aria-label="Change ${HOME}"]`)
    await edit.getByLabel('Address or range').fill('203.0.113.0/24')
    await edit.locator('button:has-text("Save")').click()
    await page.locator('[data-network="203.0.113.0/24"] >> text=You are here').waitFor()
    step('it turns on, and refuses a change that would lock the admin out')

    // The open app notices on its next request; a fresh visit says it too.
    await from(CAFE)
    await page.locator('nav[aria-label=Main] a[href="/tickets"]').click()
    await page.waitForSelector('text=You cannot sign in from this network')
    ok((await page.textContent('[data-testid=blocked-ip]')).trim() === CAFE, 'does not show the address')
    ok((await api(page, 'GET', '/api/tickets')).status === 403, 'the API still answers')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${BASE}/forgot`)
    await page.waitForSelector('text=You cannot sign in from this network')
    await page.screenshot({ path: path.join(STATE, 'ipaccess-blocked.png') })
    const help = await page.request.get(`${BASE}/help`)
    ok(help.status() !== 403, 'the help centre is closed to customers')
    step('elsewhere the app is closed and says why; customer pages are not')

    // Back on a listed network the same session goes on.
    await from(HOME)
    await page.goto(`${BASE}/settings/ip-restrictions`)
    await page.waitForSelector('text=Only the networks below can get in')
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the page scrolls sideways on a phone')
    await page.screenshot({ path: path.join(STATE, 'ipaccess-phone.png'), fullPage: true })
    await page.click('button:text-is("Turn off")')
    await page.click('button:has-text("Click again to open to all")')
    await page.waitForSelector('text=Off: your team can sign in from anywhere')
    await from(CAFE)
    ok((await api(page, 'GET', '/api/tags')).status === 200, 'still closed after turning it off')
    step('back on a listed network it opens; off lets everyone in')
  } finally {
    sql(`DELETE FROM app_settings WHERE key='ip_access_on'; DELETE FROM ip_networks`)
  }
})
