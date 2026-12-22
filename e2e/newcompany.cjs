// Adding a company: from the list (desktop and phone) to its own page, typed
// name carried over from the search, a name already in use pointed out
// before saving, then the new company's page. No mail is sent.
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')
const ok = (cond, msg) => { if (!cond) throw new Error(msg) }

run('newcompany', async ({ browser, errs, step }) => {
  const tag = crypto.randomBytes(3).toString('hex')
  const name = `E2E Hiring Co ${tag}`
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const made = []
  try {
    // Searching for a company that is not there offers to add it.
    await page.goto(`${BASE}/contacts/companies`)
    await page.fill('input[placeholder="Search companies"]', name)
    await page.click(`a:has-text("Add “${name}”")`)
    await page.waitForURL(/\/contacts\/companies\/new\?name=/)
    ok(await page.getByRole('textbox', { name: 'Name', exact: true }).inputValue() === name, 'the searched name was not carried over')
    await page.getByLabel('Email domains').fill(`hiring-${tag}.example, jobs-${tag}.example`)
    await page.getByLabel('Location').fill('Bengaluru')
    await page.screenshot({ path: path.join(STATE, 'newcompany-form.png') })
    await page.click('button:has-text("Add company")')
    await page.waitForURL(/\/contacts\/companies\/\d+$/)
    made.push(Number(page.url().split('/').pop()))
    await page.waitForSelector(`h1:has-text("${name}")`)
    await page.waitForSelector(`text=hiring-${tag}.example`)
    await page.locator('section[aria-label="Knowledge and links"]').waitFor()
    step('a company is added on its own page, with domains, and opens')

    // Its knowledge page: made from the company page, linked to it.
    const card = page.locator('section[aria-label="Knowledge and links"]')
    await card.locator('a:has-text("New page")').click()
    await page.waitForURL(/\/kb\/new\?company=\d+$/)
    await page.waitForSelector(`[data-testid=for-company] >> text=${name}`)
    ok(await page.getByRole('textbox', { name: 'Title', exact: true }).inputValue() === name, 'the title is not the company name')
    await page.locator('button[aria-pressed=true]:has-text("Company profile")').waitFor({ timeout: 10000 }).catch(() => { throw new Error('the company profile template is not picked') })
    await page.screenshot({ path: path.join(STATE, 'newcompany-kb.png') })
    await page.click('button:has-text("Create")')
    await page.waitForURL(/\/kb\/\d+\?edit=1$/)
    made.page = Number(page.url().match(/\/kb\/(\d+)/)[1])
    await page.goto(`${BASE}/contacts/companies/${made[0]}`)
    await card.locator(`a[href="/kb/${made.page}"]`).waitFor()
    step('a knowledge page for it starts from the company profile and shows on the company')

    // The same name again is pointed out before anything is sent.
    await page.goto(`${BASE}/contacts/companies`)
    await page.click('a:has-text("New company")')
    await page.waitForURL(/\/contacts\/companies\/new$/)
    const add = page.locator('button:has-text("Add company")')
    ok(await add.isDisabled(), 'an empty company can be added')
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name.toLowerCase())
    await page.waitForSelector(`#company-taken >> text=${name} is already a company`)
    ok(await add.isDisabled(), 'a taken name can be added')
    const dup = await api(page, 'POST', '/api/companies', { name })
    ok(dup.status === 409 && dup.body.error.message === 'A company with that name exists.', 'conflict reads badly: ' + JSON.stringify(dup.body))
    step('a name already in use is caught, and the server says so plainly')

    // Phones reach it the same way.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${BASE}/contacts/companies`)
    await page.click('a:has-text("New company")')
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(`${name} phone`)
    await page.click('button:has-text("Add company")')
    await page.waitForURL(/\/contacts\/companies\/\d+$/)
    made.push(Number(page.url().split('/').pop()))
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the company page scrolls sideways on a phone')
    step('on a phone too')
  } finally {
    if (made.page) await api(page, 'DELETE', `/api/kb/pages/${made.page}`)
    for (const id of made) await api(page, 'DELETE', `/api/companies/${id}`)
  }
})
