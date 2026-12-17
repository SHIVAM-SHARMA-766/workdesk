// Shared helpers for the browser end-to-end checks (see README.md).
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core')

const BASE = process.env.BASE || 'http://127.0.0.1:18080'
const STATE = process.env.E2E_STATE || path.join(__dirname, '.state')
const SECRET_FILE = path.join(STATE, 'owner-totp.txt')
// The owner's session cookies from the last sign-in, so a check does not wait
// up to 30 s for a fresh two-factor window when the session still works.
const SESSION_FILE = path.join(STATE, 'owner-session.json')

function b32(s) {
  const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  const out = []
  for (const c of s.toUpperCase().replace(/[^A-Z2-7]/g, '')) bits += a.indexOf(c).toString(2).padStart(5, '0')
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(out)
}
function totp(secret) {
  const ctr = Buffer.alloc(8)
  ctr.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const h = crypto.createHmac('sha1', b32(secret)).update(ctr).digest()
  const o = h[h.length - 1] & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0')
}
// The server refuses a code twice, so wait for a fresh 30-second window.
// Checked against the clock, which may be set back while waiting.
const freshWindow = async () => {
  const from = Math.floor(Date.now() / 30000)
  while (Date.now() < (from + 1) * 30000 + 300) await new Promise((r) => setTimeout(r, (from + 1) * 30000 + 320 - Date.now()))
}

async function launch() {
  return chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', headless: true })
}

// Signs a page in with password + TOTP. On a first sign-in it sets up 2FA and
// keeps the secret in .state/ (never committed) for the next run. The owner's
// session is reused while it is valid; fresh: true (or E2E_FRESH_SIGNIN=1)
// always signs in, for checks that count or end sessions.
async function signIn(page, { email, password, secretFile = SECRET_FILE, fresh = false } = {}) {
  const owner = !email && secretFile === SECRET_FILE
  if (owner && !fresh && process.env.E2E_FRESH_SIGNIN !== '1' && fs.existsSync(SESSION_FILE)) {
    try {
      await page.context().addCookies(JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')))
      await page.goto(BASE)
      await page.waitForSelector('nav[aria-label=Main], #email', { timeout: 15000 })
      if (await page.locator('nav[aria-label=Main]').count()) return
    } catch { /* sign in below */ }
    await page.context().clearCookies()
  }
  email = email || process.env.EMAIL
  password = password || process.env.PASSWORD
  await page.goto(BASE)
  await page.fill('#email', email)
  await page.fill('#password', password)
  await page.click('button:text-is("Sign in")')
  await page.waitForSelector('#code, input[autocomplete=one-time-code]')
  if (await page.locator('text=Set up two-factor authentication').count()) {
    const secret = (await page.locator('code').first().textContent()).trim()
    fs.mkdirSync(path.dirname(secretFile), { recursive: true })
    fs.writeFileSync(secretFile, secret, { mode: 0o600 })
    await freshWindow()
    await page.fill('#code', totp(secret))
    await page.click('button:has-text("Enable 2FA")')
    await page.waitForSelector('text=Save your recovery codes')
    await page.click('label:has-text("I have saved") input')
    await page.click('button:has-text("Continue to workdesk")')
  } else {
    const secret = fs.readFileSync(secretFile, 'utf8').trim()
    await freshWindow()
    await page.fill('input[autocomplete=one-time-code]', totp(secret))
    await page.click('button:has-text("Verify")')
  }
  await page.waitForSelector('nav[aria-label=Main]')
  if (owner) {
    const tmp = `${SESSION_FILE}.${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(await page.context().cookies()), { mode: 0o600 })
    fs.renameSync(tmp, SESSION_FILE)
  }
}

// fetch from inside the signed-in page (cookies + CSRF header).
const api = (page, method, p, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { 'X-Workdesk': '1', 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })
  return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) }
}, [method, p, body])

// until polls an async check in the page (a fetch, usually) until it is
// truthy. page.waitForFunction does not wait for an async check's promise:
// it treats the promise itself as truthy and returns at once.
async function until(page, fn, arg, timeout = 15000) {
  const end = Date.now() + timeout
  for (;;) {
    if (await page.evaluate(fn, arg)) return
    if (Date.now() > end) throw new Error('until: condition not met in ' + timeout + ' ms')
    await page.waitForTimeout(200)
  }
}

function run(name, fn) {
  ;(async () => {
    const browser = await launch()
    const errs = []
    try {
      await fn({ browser, errs, step: (s) => console.log('STEP', s) })
      if (errs.length) throw new Error('page errors: ' + errs.join(' | '))
      console.log('ALL OK', name)
    } catch (e) {
      const at = (e.stack || '').split('\n').find((l) => /e2e\/(?!lib)/.test(l)) || ''
      console.log('FAIL', name, e.message.split('\n')[0], at.trim())
      process.exitCode = 1
      // Every open page as it was when the step failed: .state/fail-<name>-<n>.png
      let n = 0
      for (const ctx of browser.contexts()) for (const pg of ctx.pages()) {
        await pg.screenshot({ path: path.join(STATE, `fail-${name}-${++n}.png`) }).catch(() => {})
        console.log('FAIL screenshot', path.join(STATE, `fail-${name}-${n}.png`), pg.url())
      }
    } finally {
      await browser.close()
    }
  })()
}

module.exports = { BASE, STATE, totp, freshWindow, launch, signIn, api, run, until }
