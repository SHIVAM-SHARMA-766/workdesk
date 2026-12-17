// Settings > Security: the signed-in device list and recovery codes. Signs
// out only a session this check made. "Sign out all others", "everywhere"
// and new recovery codes are mocked: the real ones would touch the owner's
// own sessions and codes.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('security', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const before = new Set((await api(page, 'GET', '/api/auth/devices')).body.items.map((d) => d.id))
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' })
  const phone = await phoneCtx.newPage()
  phone.on('pageerror', (e) => errs.push(e.message))
  await phone.goto(BASE)
  // The phone layout has no side nav to wait for, so sign in on a wide view.
  await phone.setViewportSize({ width: 1200, height: 900 })
  await signIn(phone, { fresh: true })
  await phone.setViewportSize({ width: 390, height: 844 })
  const mine = (await api(page, 'GET', '/api/auth/devices')).body.items.filter((d) => !before.has(d.id))
  if (mine.length !== 1) throw new Error('expected one new device, got ' + mine.length)
  const id = mine[0].id
  try {
    await page.goto(`${BASE}/settings/security`)
    const list = page.locator('ul[aria-label="Signed-in devices"]')
    await list.locator('li').first().waitFor()
    if (!(await list.locator('li').first().innerText()).includes('This device')) throw new Error('this device is not first')
    if (await list.locator('li').first().locator('button').count()) throw new Error('this device offers Sign out in the list')
    const row = list.locator(`[data-device="${id}"]`)
    await row.locator('text=Safari on iPhone').waitFor()
    await page.screenshot({ path: path.join(STATE, 'security.png') })
    step('devices are listed by browser, this one first and marked')

    await phone.goto(`${BASE}/settings/security`)
    await phone.waitForSelector('ul[aria-label="Signed-in devices"] li')
    const over = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    if (over > 1) throw new Error(`phone scrolls sideways by ${over}px`)
    await phone.screenshot({ path: path.join(STATE, 'security-phone.png'), fullPage: true })
    step('fits a phone')

    await row.locator('button').click()
    await row.locator('button:has-text("Sign it out?")').click()
    await row.waitFor({ state: 'detached' })
    await phone.goto(`${BASE}/settings/security`)
    await phone.waitForSelector('#password')
    step('signing out one device ends its session at once')

    const make = page.locator('button:has-text("Make new codes")')
    if (await make.isEnabled()) throw new Error('new codes offered with an empty field')
    await page.fill('#rc-code', '12 34a')
    if (await make.isEnabled()) throw new Error('new codes offered with 4 digits')
    let sent = 0
    const codes = Array.from({ length: 10 }, (_, i) => `test-code-${i}`)
    await ctx.route('**/api/auth/recovery-codes', (r) => { sent++; return r.fulfill({ json: { recovery_codes: codes } }) })
    await page.fill('#rc-code', '123 456')
    await make.click()
    await page.waitForSelector('text=test-code-9')
    if (sent !== 1) throw new Error('codes requested ' + sent + ' times')
    await page.click('button:has-text("I have saved them")')
    await make.waitFor()
    step('new recovery codes need 6 digits, show once, then close')

    const calls = []
    for (const p of ['logout-others', 'logout-all']) await ctx.route('**/api/auth/' + p, (r) => { calls.push(p); return r.fulfill({ status: 204 }) })
    await page.route('**/api/auth/devices', (r) => r.fulfill({ json: { items: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: n, user_agent: n % 2 ? 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0' : 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0', ip: '203.0.113.' + n, created_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), current: n === 1 })) } }))
    await page.reload()
    await list.locator('text=Edge on Windows').first().waitFor()
    if (await list.locator('li').count() !== 5) throw new Error('long list not shortened')
    await page.click('button:has-text("Show all 7")')
    if (await list.locator('li').count() !== 7) throw new Error('Show all did not')
    await page.click('button:has-text("Sign out all others")')
    if (calls.length) throw new Error('signed out without asking')
    await page.click('button:has-text("Sign out 6 other devices?")')
    await page.waitForFunction(() => !document.body.innerText.includes('Sign out 6 other devices?'))
    if (calls.join() !== 'logout-others') throw new Error('calls: ' + calls)
    step('a long list folds; signing out the others asks first')
  } finally {
    await api(page, 'DELETE', `/api/auth/devices/${id}`)
  }
})
