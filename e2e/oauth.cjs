// Mailbox sign-in with Google / Microsoft (OAuth): the Sign-in apps page
// shows the redirect URI and saves an app (the secret never comes back);
// connecting a mailbox with "Google account" goes to Google with PKCE and
// offline access (Google is answered here, nothing leaves the machine); the
// callback page explains a cancelled sign-in and a failed one, and lands on
// the mailbox with a banner when it works (the finish call is answered here);
// an OAuth mailbox offers "Sign in again" and a way back to an app password;
// an app in use cannot be removed. Phone layout.
// Skipped when this server already has real sign-in apps set up.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('oauth', async ({ browser, errs, step }) => {
  if (sql('SELECT count(*) FROM oauth_apps') !== '0') {
    step('skipped: this server has real sign-in apps')
    return
  }
  const tok = 'zqoa' + crypto.randomBytes(4).toString('hex')
  const since = sql('SELECT now()')
  let mbId = 0
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    // Google's pages are answered here.
    const toGoogle = []
    await page.route('https://accounts.google.com/**', (route) => {
      toGoogle.push(route.request().url())
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Fake Google</h1>' })
    })

    // The Sign-in apps page, from Mailboxes.
    await page.goto(`${BASE}/settings/mailboxes`)
    await page.click('a:has-text("Sign-in apps")')
    await page.waitForSelector('h1:has-text("Sign-in apps")')
    const uri = await page.textContent('[data-testid=redirect-uri]')
    if (!uri.endsWith('/settings/mailboxes/oauth/callback')) throw new Error('redirect uri ' + uri)
    const google = page.locator('form[aria-label="Google app"]')
    if (!(await google.locator('button:has-text("Set up Google sign-in")').isDisabled())) throw new Error('save enabled while empty')
    await google.locator('input[id=oa-google-client]').fill(`${tok}.apps.googleusercontent.com`)
    await google.locator('input[id=oa-google-secret]').fill('GOCSPX-' + tok)
    await google.locator('button:has-text("Set up Google sign-in")').click()
    await google.locator('[role=status]:has-text("Saved")').waitFor()
    await page.waitForSelector('section:has(h2:text-is("Google")) >> text=Set up')
    const listed = await api(page, 'GET', '/api/mailboxes/oauth-apps')
    if (JSON.stringify(listed.body).includes('GOCSPX')) throw new Error('secret sent back')
    if (listed.body.items[0].client_id !== `${tok}.apps.googleusercontent.com`) throw new Error('client id not saved')
    await page.screenshot({ path: path.join(STATE, 'oauth-apps.png'), fullPage: true })
    step('Sign-in apps: redirect URI shown, Google app saved, secret never returned')

    // Connect a mailbox with the Google account.
    await page.goto(`${BASE}/settings/mailboxes/new`)
    await page.click('[role=radio]:has-text("Microsoft account")')
    await page.waitForSelector('text=needs your own OAuth app first')
    await page.click('[role=radio]:has-text("Google account")')
    if (await page.locator('#mb-email').count() || await page.locator('#mb-pw').count()) throw new Error('address or password asked for a Google sign-in')
    await page.fill('#mb-name', 'E2E OAuth')
    await page.click('button:has-text("Continue to Google")')
    await page.waitForSelector('h1:has-text("Fake Google")')
    const q = new URL(toGoogle[toGoogle.length - 1]).searchParams
    if (q.get('client_id') !== `${tok}.apps.googleusercontent.com` || q.get('redirect_uri') !== uri || q.get('access_type') !== 'offline' ||
      q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('state') || !q.get('scope').includes('https://mail.google.com/')) throw new Error('google url ' + q)
    const state = q.get('state')
    if (sql(`SELECT options->>'display_name' FROM oauth_states WHERE state='${state}'`) !== 'E2E OAuth') throw new Error('options not kept for the return')
    step('Google account: goes to Google with PKCE, offline access and the redirect URI')

    // Coming back: cancelled, failed, then a working one (the finish answered here).
    await page.goto(`${BASE}/settings/mailboxes/oauth/callback?error=access_denied&state=${state}`)
    await page.waitForSelector('text=The sign-in was cancelled')
    await page.route('**/api/mailboxes/oauth/finish', (route) => route.fulfill({ status: 400, contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'invalid', message: 'Signing in failed: Google refused: invalid_client' } }) }))
    await page.goto(`${BASE}/settings/mailboxes/oauth/callback?state=${state}&code=abc`)
    await page.waitForSelector('[role=alert] >> text=Google refused: invalid_client')
    await page.screenshot({ path: path.join(STATE, 'oauth-failed.png') })
    await page.unroute('**/api/mailboxes/oauth/finish')
    // A paused Google mailbox stands in for the one a real sign-in makes.
    mbId = Number(sql(`INSERT INTO mailboxes (email, username, password_enc, auth_method, enabled, display_name) VALUES ('${tok}@example.invalid', '${tok}@example.invalid', '\\x00', 'google', false, 'E2E OAuth') RETURNING id`).split('\n')[0])
    let sent = null
    await page.route('**/api/mailboxes/oauth/finish', async (route) => {
      sent = route.request().postDataJSON()
      const r = await api(page, 'GET', '/api/mailboxes')
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(r.body.items.find((m) => m.id === mbId)) })
    })
    await page.goto(`${BASE}/settings/mailboxes/oauth/callback?state=${state}&code=good-code`)
    await page.waitForURL(new RegExp(`/settings/mailboxes/${mbId}\\?signed_in=1`))
    await page.waitForSelector(`[role=status] >> text=Signed in with Google as`)
    if (!sent || sent.state !== state || sent.code !== 'good-code') throw new Error('finish got ' + JSON.stringify(sent))
    await page.unroute('**/api/mailboxes/oauth/finish')
    step('callback page: cancelled and failed sign-ins explained; success lands on the mailbox')

    // The OAuth mailbox: sign in again, or back to an app password.
    await page.waitForSelector('[data-testid=mailbox-signin] >> text=Signs in with its Google account')
    if (await page.locator('#mb-pw').count()) throw new Error('password field on a Google mailbox')
    await page.screenshot({ path: path.join(STATE, 'oauth-mailbox.png'), fullPage: true })
    await page.click('button:has-text("Sign in again")')
    await page.waitForSelector('h1:has-text("Fake Google")')
    const again = new URL(toGoogle[toGoogle.length - 1]).searchParams
    if (again.get('login_hint') !== `${tok}@example.invalid`) throw new Error('sign in again without the address hint')
    await page.goto(`${BASE}/settings/mailboxes/${mbId}`)
    await page.click('button:has-text("Use an app password instead")')
    await page.waitForSelector('#mb-pw')
    await page.waitForSelector('text=Replaces the account sign-in on save.')
    await page.click('button:has-text("Keep the sign-in")')
    await page.waitForSelector('[data-testid=mailbox-signin]')
    // The list says how it signs in.
    await page.goto(`${BASE}/settings/mailboxes`)
    await page.waitForSelector(`a[data-mailbox="${mbId}"] >> text=Google sign-in`)
    step('Google mailbox: sign in again (with the address), or switch to an app password')

    // An app in use cannot be removed.
    await page.goto(`${BASE}/settings/mailboxes/sign-in-apps`)
    await page.click('button[aria-label="Remove Google app"]')
    await page.click('button:has-text("Remove Google sign-in?")')
    await page.waitForSelector('text=1 mailbox signs in with it')
    sql(`DELETE FROM mailboxes WHERE id=${mbId}`)
    mbId = 0
    await page.reload()
    await page.click('button[aria-label="Remove Google app"]')
    await page.click('button:has-text("Remove Google sign-in?")')
    await page.waitForSelector('section:has(h2:text-is("Google")) >> text=Not set up')
    if (sql('SELECT count(*) FROM oauth_apps') !== '0') throw new Error('app not removed')
    step('an app in use is kept; removed once unused')

    // Phone.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    await phone.goto(`${BASE}/settings/mailboxes/sign-in-apps`)
    await phone.waitForSelector('[data-testid=redirect-uri]')
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('sign-in apps scroll sideways on a phone')
    await phone.goto(`${BASE}/settings/mailboxes/new`)
    await phone.click('[role=radio]:has-text("Google account")')
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('new mailbox scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'oauth-phone.png') })
    step('fits a phone')
  } finally {
    if (mbId) sql(`DELETE FROM mailboxes WHERE id=${mbId}`)
    sql(`DELETE FROM mailboxes WHERE email LIKE '${tok}%'`)
    sql(`DELETE FROM oauth_states WHERE created_at >= '${since}'`)
    sql(`DELETE FROM oauth_apps WHERE client_id LIKE '${tok}%'`)
  }
})
