// Webhooks (AU-15, API-05, API-14, API-15): make one on its own page, see
// its secret, send a test, get a real event signed with an extra header,
// watch a failure wait for a retry, turn it off, make a new secret, delete
// it. The receiver is a server inside this script; the only data made is a
// throwaway contact at example.invalid, deleted at the end. No email is sent.
const crypto = require('crypto')
const http = require('http')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const ok = (cond, msg) => { if (!cond) throw new Error(msg) }

run('webhooks', async ({ browser, errs, step }) => {
  const tag = Date.now().toString(36)
  const name = 'E2E hook ' + tag
  const got = []
  let answer = 200
  const recv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => { got.push({ headers: req.headers, body }); res.writeHead(answer); res.end(answer === 200 ? 'fine' : 'broken on purpose') })
  })
  await new Promise((r) => recv.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${recv.address().port}/hook`
  const wait = async (pred, what, ms = 15000) => {
    const end = Date.now() + ms
    for (;;) {
      const hit = got.find(pred)
      if (hit) return hit
      if (Date.now() > end) throw new Error('nothing received: ' + what)
      await new Promise((r) => setTimeout(r, 200))
    }
  }
  const signed = (m, secret) => m.headers['x-workdesk-signature'] === 'sha256=' + crypto.createHmac('sha256', secret).update(`${m.headers['x-workdesk-timestamp']}.${m.body}`).digest('hex')

  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  let hookId = 0
  let contactId = 0
  try {
    await page.goto(`${BASE}/settings`)
    await page.click('a[href="/settings/webhooks"] >> visible=true')
    await page.click('a:has-text("New webhook")')
    await page.waitForURL(/\/settings\/webhooks\/new$/)
    const create = page.locator('button:has-text("Create webhook")')
    ok(await create.isDisabled(), 'an empty webhook can be made')
    await page.fill('#wh-name', name)
    await page.fill('#wh-url', url)
    await page.getByLabel(/Ticket updated/).check()
    await page.getByLabel(/Contact created/).check()
    await page.click('button:has-text("Add header")')
    await page.fill('[aria-label="Header 1 name"]', 'X-E2E-Key')
    await page.fill('[aria-label="Header 1 value"]', 'k-' + tag)
    await page.screenshot({ path: path.join(STATE, 'webhooks-new.png'), fullPage: true })
    await create.click()
    await page.waitForURL(/\/settings\/webhooks\/\d+$/)
    hookId = Number(page.url().split('/').pop())
    const secret = (await page.locator('[data-testid=webhook-secret]').textContent()).trim()
    ok(/^whsec_[A-Za-z0-9_-]{32}$/.test(secret), 'odd secret: ' + secret.slice(0, 8))
    step('a webhook is made on its own page and its secret shown')

    await page.click('button:has-text("Send test")')
    const ping = await wait((m) => m.headers['x-workdesk-event'] === 'ping', 'ping')
    ok(signed(ping, secret), 'ping signature does not match')
    ok(ping.headers['x-e2e-key'] === 'k-' + tag, 'extra header missing')
    await page.locator('[aria-label="Deliveries"] li', { hasText: 'ping' }).locator('text=Delivered').waitFor({ timeout: 10000 })
    step('a test is received, signed, and logged as delivered')

    const made = await api(page, 'POST', '/api/contacts', { name: 'E2E Hook ' + tag, emails: [`hook-${tag}@example.invalid`] })
    ok(made.status === 201 || made.status === 200, 'contact not made: ' + made.status)
    contactId = made.body.id
    const ev = await wait((m) => m.headers['x-workdesk-event'] === 'contact.created', 'contact.created')
    ok(signed(ev, secret), 'event signature does not match')
    const body = JSON.parse(ev.body)
    ok(body.contact && body.contact.id === contactId && body.contact.emails[0] === `hook-${tag}@example.invalid`, 'payload: ' + ev.body.slice(0, 200))
    ok(body.actor && body.actor.email, 'no actor in payload')
    ok(String(body.delivery_id) === ev.headers['x-workdesk-delivery'], 'delivery id differs')
    step('a real change arrives with the contact, who did it and the delivery id')

    // A failure waits for a retry, with the reason shown on the row.
    answer = 500
    const before = got.length
    await page.click('button:has-text("Send test")')
    await wait((m, i) => got.indexOf(m) >= before && m.headers['x-workdesk-event'] === 'ping', 'failing ping')
    await page.click('[role=tab]:has-text("Waiting")')
    const row = page.locator('[aria-label="Deliveries"] li', { hasText: 'ping' }).first()
    await row.locator('text=500').waitFor({ timeout: 10000 })
    await row.locator('button').first().click()
    await row.locator('text=The receiver answered 500').waitFor()
    await row.locator('text=broken on purpose').waitFor()
    await page.screenshot({ path: path.join(STATE, 'webhooks-detail.png'), fullPage: true })
    step('a failed delivery waits for a retry and says why')

    // Show and renew the secret.
    await page.click('button:has-text("Show")')
    await page.locator('[data-testid=secret-value]', { hasText: secret }).waitFor()
    await page.click('button:has-text("Make a new secret")')
    await page.click('button:has-text("Click again")')
    await page.waitForFunction((s) => { const t = document.querySelector('[data-testid=secret-value]')?.textContent || ''; return t.startsWith('whsec_') && t !== s }, secret)
    step('the secret can be shown and replaced')

    // Turn it off from its edit page; the list says so.
    await page.click('a:has-text("Edit")')
    await page.waitForURL(/\/edit$/)
    await page.getByLabel(/^On/).uncheck()
    await page.click('button:has-text("Save")')
    await page.locator('text=Saved').waitFor()
    await page.goto(`${BASE}/settings/webhooks`)
    await page.locator(`[data-webhook="${name}"]`).locator('text=Off').waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the list scrolls sideways on a phone')
    await page.goto(`${BASE}/settings/webhooks/${hookId}`)
    await page.locator('h1', { hasText: name }).waitFor()
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the webhook page scrolls sideways on a phone')
    await page.screenshot({ path: path.join(STATE, 'webhooks-phone.png'), fullPage: true })
    await page.setViewportSize({ width: 1500, height: 950 })
    step('it can be turned off and reads well on a phone')

    // Delete it from its edit page.
    await page.goto(`${BASE}/settings/webhooks/${hookId}/edit`)
    await page.click('button:has-text("Delete webhook")')
    await page.click('button:has-text("Click again to delete")')
    await page.waitForURL(/\/settings\/webhooks$/)
    ok(await page.locator(`[data-webhook="${name}"]`).count() === 0, 'still listed after delete')
    ok((await api(page, 'GET', `/api/webhooks/${hookId}`)).status === 404, 'still there after delete')
    hookId = 0
    step('deleting it removes it and its log')
  } finally {
    if (hookId) await api(page, 'DELETE', `/api/webhooks/${hookId}`).catch(() => {})
    if (contactId) await api(page, 'DELETE', `/api/contacts/${contactId}`).catch(() => {})
    recv.close()
  }
})
