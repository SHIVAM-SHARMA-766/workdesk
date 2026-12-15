// Settings > Clients & groups: a plain list, with a page each for a client
// and a group. Creates a client and a group, edits both, sets auto-resolve,
// archives and restores the client, deletes everything; then the phone
// layout. Everything it makes is its own and is removed.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('clients', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const stamp = Date.now().toString(36).slice(-5)
  const name = `E2E Client ${stamp}`
  const list = async (q = '') => (await api(page, 'GET', '/api/ticket-projects' + q)).body.items
  const find = async () => [...await list(), ...await list('?archived=1')].find((p) => p.name.startsWith(name))
  const group = async () => { const c = await find(); return (await api(page, 'GET', `/api/ticket-groups?project=${c.project_id}`)).body.items[0] }
  try {
    await page.goto(`${BASE}/settings/projects`)
    await page.click('a:has-text("New client")')
    await page.waitForURL(/\/settings\/projects\/new$/)
    await page.fill('#cl-name', name)
    if (!/^[A-Z][A-Z0-9]+$/.test(await page.inputValue('#cl-key'))) throw new Error('no key suggested')
    await page.click('button:has-text("Create client")')
    await page.waitForURL(/\/settings\/projects\?project=\d+$/)
    const id = (await find()).project_id
    const card = page.locator(`[data-client="${id}"]`)
    await card.waitFor()
    step('a client is made on its own page and shows in the list')

    await card.locator('a:has-text("New group")').click()
    await page.waitForURL(new RegExp(`/projects/${id}/groups/new$`))
    await page.fill('#gr-name', 'Newsletters')
    await page.check('label:has-text("Resolve quiet tickets") input[type=checkbox]')
    await page.fill('input[aria-label="Days without a message"]', '0')
    if (await page.locator('button:has-text("Create group")').isEnabled()) throw new Error('0 days accepted')
    await page.fill('input[aria-label="Days without a message"]', '5')
    await page.click('button:has-text("Create group")')
    await card.locator('text=Resolves after 5 quiet days').waitFor()
    if ((await group()).auto_resolve_days !== 5) throw new Error('auto-resolve not saved on create')
    await card.locator('a:text-is("Newsletters")').click()
    await page.waitForURL(/\/groups\/\d+$/)
    await page.fill('#gr-desc', 'Mail nobody answers')
    await page.uncheck('label:has-text("Resolve quiet tickets") input[type=checkbox]')
    await page.click('button:has-text("Save changes")')
    await page.waitForSelector('[role=status]:has-text("Saved")')
    const g = await group()
    if (g.auto_resolve_days !== null || g.description !== 'Mail nobody answers') throw new Error('group not saved: ' + JSON.stringify(g))
    step('a group is made and changed on its own page, with auto-resolve on and off')

    await page.goto(`${BASE}/settings/projects`)
    await card.locator(`a[aria-label="Edit ${name}"]`).click()
    await page.waitForURL(new RegExp(`/projects/${id}$`))
    await page.fill('#cl-key', '1')
    await page.waitForSelector('text=The key needs 2–10 letters')
    await page.fill('#cl-key', 'ZQ' + stamp.toUpperCase())
    await page.fill('#cl-name', name + ' renamed')
    await page.click('button:has-text("Save changes")')
    await page.waitForSelector('[role=status]:has-text("Saved")')
    await page.waitForSelector(`h1:has-text("${name} renamed")`)
    await page.screenshot({ path: path.join(STATE, 'client-editor.png') })
    step('renaming and a new key save; a bad key is explained')

    await page.click('button:has-text("Archive client")')
    await page.click('button:has-text("Archive this client?")')
    await page.waitForURL(/\/settings\/projects$/)
    const old = page.locator('section[aria-label="Archived clients"]')
    await old.locator(`text=${name} renamed`).waitFor()
    if (await card.count()) throw new Error('archived client still in the list')
    await old.locator(`button[aria-label="Restore ${name} renamed"]`).click()
    await card.locator('text=Newsletters').waitFor()
    step('an archived client is listed and can be restored with its groups')
    await page.screenshot({ path: path.join(STATE, 'clients.png') })

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await ctx.storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    await phone.goto(`${BASE}/settings/projects`)
    for (const [url, sel] of [['/settings/projects', `[data-client="${id}"]`], [`/settings/projects/${id}`, '#cl-name'], [`/settings/projects/${id}/groups/${g.id}`, '#gr-name']]) {
      await phone.goto(BASE + url)
      await phone.locator(sel).waitFor()
      const over = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      if (over > 1) throw new Error(`${url} scrolls sideways by ${over}px`)
      await phone.screenshot({ path: path.join(STATE, `clients-phone-${sel.replace(/\W/g, '').slice(0, 6)}.png`) })
    }
    step('list and both pages fit a phone')

    await page.goto(`${BASE}/settings/projects/${id}/groups/${g.id}`)
    await page.click('button[aria-label="Delete group"]')
    await page.click('button:has-text("Delete group?")')
    await page.waitForURL(/\/settings\/projects\?/)
    await page.goto(`${BASE}/settings/projects/${id}`)
    await page.click('button[aria-label="Delete client"]')
    await page.click('button:has-text("Delete client and its groups?")')
    await page.waitForURL(/\/settings\/projects$/)
    await card.waitFor({ state: 'detached' })
    if (await find()) throw new Error('client not deleted')
    step('group and client are deleted from their pages')
  } finally {
    const left = await find()
    if (left) await api(page, 'DELETE', `/api/ticket-projects/${left.project_id}`)
  }
})
