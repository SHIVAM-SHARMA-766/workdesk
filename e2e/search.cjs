// The search page: the header box lands on it and the top bar (bell, New)
// stays; results carry their context (contact's company and email, page's
// space and date) with Markdown stripped from snippets; type tabs narrow the
// list and live in the URL; arrow keys move from the box into the results;
// Ctrl+K there keeps the query; phones do not scroll sideways. Uses a
// throwaway company, contact and knowledge page, deleted at the end.
const crypto = require('crypto')
const { BASE, signIn, api, run } = require('./lib.cjs')

run('search', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const tag = `zq${crypto.randomBytes(3).toString('hex')}`
  const made = { company: 0, contact: 0, page: 0 }

  try {
    made.company = (await api(page, 'POST', '/api/companies', { name: `E2E ${tag} Corp` })).body.id
    made.contact = (await api(page, 'POST', '/api/contacts', { name: `E2E ${tag} Person`, emails: [`${tag}@example.invalid`], company_id: made.company, title: 'Buyer' })).body.id
    const spaces = (await api(page, 'GET', '/api/kb/spaces')).body.items
    const space = spaces.find((s) => s.kind === 'normal')
    made.page = (await api(page, 'POST', '/api/kb/pages', { space_id: space.id, title: `E2E ${tag} runbook`, body: `## Plan\n- [ ] **${tag}** rollout checklist\n- [x] done item` })).body.id

    await page.goto(`${BASE}/`)
    await page.fill('input[aria-label="Search everything"]', tag)
    await page.press('input[aria-label="Search everything"]', 'Enter')
    await page.waitForURL(new RegExp(`/search\\?q=${tag}$`))
    await page.waitForSelector('h1:has-text("Search")')
    if (!(await page.locator('header button:has-text("New")').isVisible())) throw new Error('top bar gone on the search page')
    if (await page.locator('input[aria-label="Search everything"]').count()) throw new Error('two search boxes on the search page')
    step('header box lands on the search page; the top bar stays, without a second box')

    const kb = page.locator('section[aria-label="Knowledge"] li', { hasText: `E2E ${tag} runbook` })
    await kb.waitFor()
    const kbText = await kb.innerText()
    if (!kbText.includes(space.name)) throw new Error(`page result lacks its space: ${kbText}`)
    if (/\[ \]|\*\*|##/.test(kbText)) throw new Error(`Markdown in the snippet: ${kbText}`)
    if (!(await kb.locator('mark', { hasText: tag }).count())) throw new Error('search word not highlighted')
    if (!/ago|just now|on /i.test(kbText)) throw new Error(`page result has no date: ${kbText}`)
    const person = page.locator('section[aria-label="Contacts"] li', { hasText: `E2E ${tag} Person` })
    const personText = await person.innerText()
    if (!personText.includes(`E2E ${tag} Corp · Buyer`) || !personText.includes(`${tag}@example.invalid`)) throw new Error(`contact result lacks company/email: ${personText}`)
    step('results show where they live, when they changed, highlighted plain-text snippets')

    await page.click('nav[aria-label="Result types"] button:has-text("Contacts")')
    await page.waitForURL(/type=contact/)
    await page.waitForSelector('text=1 contact matching')
    if (await page.locator('section[aria-label="Knowledge"]').count()) throw new Error('other types still listed after narrowing')
    await page.reload()
    await page.waitForSelector('section[aria-label="Contacts"] li')
    if (await page.locator('section[aria-label="Knowledge"]').count()) throw new Error('narrowing lost on reload')
    await page.click('nav[aria-label="Result types"] button:has-text("All")')
    await page.waitForSelector('section[aria-label="Knowledge"]')
    if (page.url().includes('type=')) throw new Error('All kept the type in the URL')
    step('type tabs narrow the list and survive a reload')

    const bad = await api(page, 'GET', `/api/search?q=${tag}&type=nope`)
    if (bad.status !== 400) throw new Error(`unknown type gave ${bad.status}`)

    await page.focus('input[aria-label="Search"]')
    await page.keyboard.press('ArrowDown')
    const first = await page.evaluate(() => document.activeElement?.getAttribute('data-result') !== null && document.activeElement?.tagName)
    if (first !== 'A') throw new Error('ArrowDown did not move into the results')
    await page.keyboard.press('ArrowUp')
    if (!(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Search'))) throw new Error('ArrowUp from the first result did not return to the box')
    await page.keyboard.press('Control+k')
    await page.waitForTimeout(300)
    if (!page.url().includes(`q=${tag}`)) throw new Error('Ctrl+K on the search page dropped the query')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await page.waitForURL((u) => !u.pathname.startsWith('/search'))
    step('arrow keys move between box and results, Enter opens; Ctrl+K keeps the query')

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    await phone.goto(`${BASE}/search?q=${tag}`)
    await phone.waitForSelector('section[aria-label="Contacts"] li')
    const wide = await phone.evaluate(() => document.querySelector('main').scrollWidth > document.querySelector('main').clientWidth)
    if (wide) throw new Error('search page scrolls sideways on a phone')
    await phone.context().close()
    step('phone: results fit the screen')
  } finally {
    if (made.page) await api(page, 'DELETE', `/api/kb/pages/${made.page}`)
    if (made.contact) await api(page, 'DELETE', `/api/contacts/${made.contact}`)
    if (made.company) await api(page, 'DELETE', `/api/companies/${made.company}`)
  }
})
