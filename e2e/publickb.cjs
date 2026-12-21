// Public articles: an admin turns the help centre on; a published article is
// made public from its Public page and anyone can read, find and link to it
// at /help without signing in; edits stay with the team until the public page
// is updated; the reply box inserts a link; stopping takes it off at once.
// Throwaway category, articles and ticket, and the setting, are put back in
// `finally`. No mail is sent.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('publickb', async ({ browser, errs, step }) => {
  const tok = 'zqpk' + crypto.randomBytes(4).toString('hex')
  const cat = `E2E Help ${tok}`, title = `Reset your password ${tok}`
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const was = (await api(page, 'GET', '/api/settings')).body.help_centre_enabled
  const outside = await browser.newContext({ viewport: { width: 1200, height: 850 } })
  const guest = await outside.newPage()
  guest.on('pageerror', (e) => errs.push('guest: ' + e.message))
  const status = async (p) => (await outside.request.get(BASE + p)).status()
  let space = 0, tid = 0
  const pages = []
  const article = async (t, body) => {
    const r = await api(page, 'POST', '/api/kb/pages', { space_id: space, title: t, body, published: true })
    if (r.status !== 201) throw new Error('article ' + JSON.stringify(r))
    pages.push(r.body.id)
    return r.body.id
  }
  try {
    await api(page, 'PATCH', '/api/settings', { help_centre_enabled: false })
    space = (await api(page, 'POST', '/api/kb/spaces', { name: cat, description: 'Signing in and accounts' })).body.id
    await article(`Internal ${tok}`, 'For the team only.')
    const id = await article(title, `Open **Sign in** and press *Forgot password*.\n\n1. Check your inbox\n2. Pick a new password\n\nSee [[Internal ${tok}]].\n\n\`\`\`sh\nif [[ -f x ]]; then echo ok; fi\n\`\`\``)

    // Off: the article cannot be made public yet, and /help shows nothing.
    if (await status('/help') !== 404) throw new Error('/help open while off')
    await page.goto(`${BASE}/kb/${id}`)
    await page.click('button[aria-label="More"]')
    await page.click('.card button:has-text("Public page")')
    await page.waitForURL(`**/kb/${id}/public`)
    if (await page.locator('button:has-text("Make public")').isEnabled()) throw new Error('can make public while off')
    await page.click('[data-testid=help-off] a')
    await page.waitForURL('**/settings/help-centre')
    await page.locator('label:has(input[aria-label="Public help centre"])').click()
    await page.waitForSelector('input[aria-label="Help centre address"]')
    if (await status('/help') !== 200) throw new Error('/help closed while on')
    step('off by default for articles and visitors; an admin turns it on in Settings')

    await page.goto(`${BASE}/kb/${id}/public`)
    await page.click('button:has-text("Make public")')
    await page.locator('[data-testid=public-card] >> text=shows the latest text').waitFor()
    const url = new URL(await page.inputValue('input[aria-label="Public address"]')).pathname
    if (!url.startsWith(`/help/a/${id}-reset-your-password-`)) throw new Error('address ' + url)
    await page.screenshot({ path: path.join(STATE, 'publickb-manage.png') })
    step('Make public gives a readable, permanent address')

    // Outside: no sign-in; home, search, article.
    await guest.goto(BASE + '/help')
    await guest.locator(`section:has(h2 a:text-is("${cat}")) a:text-is("${title}")`).waitFor()
    if (await guest.locator(`text=Internal ${tok}`).count()) throw new Error('private article listed')
    await guest.screenshot({ path: path.join(STATE, 'publickb-home.png') })
    await guest.fill('input[type=search]', tok)
    await guest.keyboard.press('Enter')
    await guest.click(`main a:text-is("${title}")`)
    await guest.waitForSelector(`h1:text-is("${title}")`)
    const text = await guest.locator('article').innerText()
    if (!text.includes(`See Internal ${tok}.`) || !text.includes('if [[ -f x ]]')) throw new Error('body: ' + text)
    if (await guest.locator('article a').count()) throw new Error('private article linked')
    await guest.screenshot({ path: path.join(STATE, 'publickb-article.png') })
    await guest.setViewportSize({ width: 390, height: 844 })
    for (const p of ['/help', url]) {
      await guest.goto(BASE + p)
      const over = await guest.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      if (over > 1) throw new Error(p + ' overflows on a phone by ' + over)
    }
    await guest.screenshot({ path: path.join(STATE, 'publickb-phone.png') })
    step('anyone can browse, search and read it; private articles stay hidden; fits a phone')

    // An edit waits for "Update public page".
    const v = (await api(page, 'GET', `/api/kb/pages/${id}`)).body
    if (v.public.views !== 2) throw new Error('views ' + v.public.views)
    await api(page, 'PATCH', `/api/kb/pages/${id}`, { body: 'New shorter steps.', version: v.page.version })
    await guest.reload()
    if (!(await guest.locator('article').innerText()).includes('Forgot password')) throw new Error('edit leaked')
    await page.goto(`${BASE}/kb/${id}`)
    await page.click('[data-testid=public-stale] button')
    await page.locator('[data-testid=public-stale]').waitFor({ state: 'detached' })
    await guest.reload()
    await guest.waitForSelector('article >> text=New shorter steps.')
    step('edits stay inside until the public page is updated')

    // The reply box offers the link.
    const mb = sql('SELECT id FROM mailboxes ORDER BY id LIMIT 1')
    tid = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, status, message_count, last_message_at) VALUES (${mb}, 'Password ${tok}', 'a@${tok}.example.invalid', 'open', 1, now()) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${tid}, ${mb}, 'in', 'a@${tok}.example.invalid', 'Help', now())`)
    await page.goto(`${BASE}/tickets/${tid}`)
    await page.click('button:has-text("Reply") >> nth=0')
    await page.click('button[aria-haspopup=menu]:has-text("Insert")')
    await page.fill('input[aria-label="Search templates and articles"]', tok)
    await page.locator(`button[aria-label="Insert link to ${title}"]`).waitFor()
    if (await page.locator(`button[aria-label="Insert link to Internal ${tok}"]`).count()) throw new Error('link offered for a private article')
    await page.screenshot({ path: path.join(STATE, 'publickb-insert.png') })
    await page.click(`button[aria-label="Insert link to ${title}"]`)
    await page.waitForFunction((u) => [...document.querySelectorAll('textarea')].some((t) => t.value.includes(u + ')')), url)
    step('the reply box inserts a link to a public article')

    // Stop being public: gone at once.
    await page.goto(`${BASE}/kb/${id}/public`)
    await page.click('button:has-text("Stop being public")')
    await page.click('button:has-text("Take it off the help centre?")')
    await page.waitForSelector('button:has-text("Make public")')
    if (await status(url) !== 404) throw new Error('still public')
    step('Stop being public takes it off at once')
  } finally {
    if (tid) sql(`DELETE FROM tickets WHERE id=${tid}`)
    for (const p of pages) await api(page, 'DELETE', `/api/kb/pages/${p}`).catch(() => {})
    if (space) await api(page, 'DELETE', `/api/kb/spaces/${space}`).catch(() => {})
    await api(page, 'PATCH', '/api/settings', { help_centre_enabled: !!was })
  }
})
