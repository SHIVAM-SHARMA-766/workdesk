// The sign-in pages: one wording for the title and the button, a button that
// shows the password, Tab from email to password, what happens after a wrong
// password, and the forgotten-password page keeping the typed email. The
// wrong sign-in uses an address that does not exist; no mail is sent.
const path = require('path')
const { BASE, STATE, signIn, run } = require('./lib.cjs')

run('signin', async ({ browser, errs, step }) => {
  const who = 'nobody-signin@example.invalid'
  for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await (await browser.newContext({ viewport })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await page.goto(BASE)
    await page.waitForSelector('h1:text-is("Sign in")')
    await page.waitForSelector('button:text-is("Sign in")')
    await page.fill('#email', who)
    await page.press('#email', 'Tab')
    if (await page.evaluate(() => document.activeElement.id) !== 'password') throw new Error('Tab from the email does not reach the password')
    await page.keyboard.type('not the password')
    if (await page.getAttribute('#password', 'type') !== 'password') throw new Error('password visible from the start')
    await page.click('button[aria-label="Show password"]')
    if (await page.getAttribute('#password', 'type') !== 'text') throw new Error('password not shown')
    await page.screenshot({ path: path.join(STATE, `signin-${name}.png`) })
    await page.click('button[aria-label="Hide password"]')
    if (await page.getAttribute('#password', 'type') !== 'password') throw new Error('password not hidden again')
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (over > 1) throw new Error(`scrolls sideways by ${over}px`)
    if (name === 'desktop') {
      await page.click('button:text-is("Sign in")')
      await page.waitForSelector('[role=alert]:has-text("Wrong email or password")')
      const sel = await page.evaluate(() => { const a = document.activeElement; return a.id === 'password' && a.selectionStart === 0 && a.selectionEnd === a.value.length && a.value.length > 0 })
      if (!sel) throw new Error('after a wrong password the box is not ready to retype')
      await page.screenshot({ path: path.join(STATE, 'signin-wrong.png') })
    }
    await page.click('a:has-text("Forgot password?")')
    await page.waitForSelector('#fg-email')
    if (await page.inputValue('#fg-email') !== who) throw new Error('forgotten-password page lost the email')
    if (page.url().includes('@')) throw new Error('the email is in the address')
    await page.click('a:has-text("Back to sign in")')
    await page.waitForSelector('h1:text-is("Sign in")')
    step(`${name}: wording, show and hide, Tab order, forgotten password keeps the email`)
  }
  const page = await (await browser.newContext()).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page, { fresh: true })
  step('signing in with password and code still works')
})
