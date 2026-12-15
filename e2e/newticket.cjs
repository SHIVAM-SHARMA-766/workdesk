// The New ticket page: Cc and Bcc open on demand; agent, tags, priority go
// with the send in one request; plain Enter never sends, two quick
// Ctrl+Enters send once; a bounced address asks first; a draft survives
// leaving and can be discarded; "sent but properties not saved" does not
// offer to send again. Nothing is emailed: POST /api/tickets is answered by
// this script. The tag made here is deleted at the end.
const crypto = require('crypto')
const { BASE, signIn, api, run } = require('./lib.cjs')

run('newticket', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const tag = `E2E nt ${crypto.randomBytes(3).toString('hex')}`
  const to = 'nt-cust@example.invalid'
  let tagId = 0
  const posts = []
  let reply = { status: 400, json: { error: { code: 'invalid', message: 'mocked refusal' } } }
  await ctx.route('**/api/tickets', async (r) => {
    if (r.request().method() !== 'POST') return r.continue()
    posts.push(r.request().postDataJSON())
    await new Promise((ok) => setTimeout(ok, 300))
    return r.fulfill(reply)
  })
  const field = (label) => page.locator(`label:has(> span:text-is("${label}")) input`)
  const saved = () => page.waitForSelector('text=Draft saved')

  try {
    await page.goto(`${BASE}/tickets/new`)
    await field('To').waitFor()
    if (await field('Cc').count() || await field('Bcc').count()) throw new Error('Cc/Bcc open from the start')
    await page.click('button:text-is("Cc")')
    await field('Cc').fill('boss@example.invalid')
    await page.click('button:text-is("Bcc")')
    await field('Bcc').waitFor()
    if (await page.locator('button:text-is("Cc"), button:text-is("Bcc")').count()) throw new Error('Cc/Bcc buttons still there')
    step('Cc and Bcc open when asked for')

    await field('To').fill(to)
    await field('Subject').fill('E2E new ticket')
    await page.fill('textarea[aria-label="Message"]', 'Hello there')
    await field('Subject').press('Enter')
    await page.click('button[aria-label="Add tags"]')
    await page.fill('input[aria-label="Search or create a tag"]', tag)
    await page.keyboard.press('Enter')
    await page.waitForSelector(`button[aria-label="Remove tag ${tag}"]`)
    tagId = (await api(page, 'GET', '/api/tags')).body.items.find((t) => t.name === tag).id
    await page.keyboard.press('Escape')
    await page.click('button:has-text("Assign to me")')
    const me = Number(await page.inputValue('#nt-agent'))
    if (!me) throw new Error('Assign to me did nothing')
    await page.click('[role=radiogroup][aria-label=Priority] button:has-text("High")')
    await page.waitForTimeout(400)
    if (posts.length) throw new Error('something other than Send sent the email')
    step('agent, tags and priority are set here; plain Enter and the tag menu never send')

    await saved()
    await page.click('nav[aria-label=Main] a:has-text("Home")')
    await page.waitForURL(`${BASE}/`)
    await page.goto(`${BASE}/tickets/new`)
    await page.waitForSelector('text=Draft restored')
    // The agent and tag names load after the text.
    await page.waitForFunction((id) => Number(document.querySelector('#nt-agent')?.value) === id, me)
    await page.waitForSelector(`button[aria-label="Remove tag ${tag}"]`)
    if (await field('To').inputValue() !== to || await field('Cc').inputValue() !== 'boss@example.invalid' || await page.inputValue('textarea[aria-label="Message"]') !== 'Hello there'
      || Number(await page.inputValue('#nt-agent')) !== me || !(await page.locator(`button[aria-label="Remove tag ${tag}"]`).count())) throw new Error('draft not fully restored')
    step('leaving keeps the draft, properties included')

    await page.focus('textarea[aria-label="Message"]')
    await page.keyboard.press('Control+Enter'); await page.keyboard.press('Control+Enter')
    await page.waitForSelector('text=mocked refusal')
    if (posts.length !== 1) throw new Error(`two quick Ctrl+Enters sent ${posts.length} emails`)
    const p = posts[0]
    if (p.assignee_id !== me || p.tag_ids[0] !== tagId || p.priority !== 'high' || p.to[0] !== to || p.cc[0] !== 'boss@example.invalid') throw new Error('request: ' + JSON.stringify(p))
    step('one request carries the email and its properties; a double Ctrl+Enter sends once; a refusal keeps the form')

    await ctx.route('**/api/bounces?emails=*', (r) => r.fulfill({ json: { items: [{ email: to, reason: 'User unknown', status: '5.1.1', last_at: new Date().toISOString(), bounces: 1 }] } }))
    await page.reload()
    await page.waitForSelector('[data-testid=bounce-warning]')
    await page.click('button:text-is("Send")')
    await page.waitForSelector('button:has-text("Send anyway")')
    if (posts.length !== 1) throw new Error('sent to a bounced address without asking')
    reply = { status: 201, json: { ticket_id: 999999, properties_saved: false } }
    await page.click('button:has-text("Send anyway")')
    await page.waitForSelector('h1:has-text("Your email was sent")')
    if (posts.length !== 2 || posts[1].send_to_bounced !== true) throw new Error('Send anyway did not confirm')
    if (await page.locator('button:has-text("Send")').count()) throw new Error('offers to send again')
    step('a bounced address asks first; sent-but-properties-failed never offers a second send')

    await page.goto(`${BASE}/tickets/new`)
    await field('To').waitFor()
    if (await field('To').inputValue()) throw new Error('draft left behind after sending')
    await field('Subject').fill('Throw this away')
    await saved()
    await page.click('button:text-is("Discard")')
    await page.click('button:has-text("Discard draft?")')
    await page.waitForURL(`${BASE}/tickets*`)
    await page.goto(`${BASE}/tickets/new`)
    await field('Subject').waitFor()
    if (await field('Subject').inputValue()) throw new Error('discarded draft came back')
    step('sending clears the draft; Discard asks, then forgets it')

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    await phone.goto(`${BASE}/tickets/new`)
    await phone.waitForSelector('#nt-agent')
    if (await phone.locator('text=/Ctrl/ >> visible=true').count()) throw new Error('keyboard hint on a phone')
    if (await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.querySelector('main').scrollWidth > document.querySelector('main').clientWidth)) throw new Error('scrolls sideways on a phone')
    step('phone: no keyboard hint, nothing off screen')
  } finally {
    if (tagId) await api(page, 'DELETE', `/api/tags/${tagId}`)
  }
})
