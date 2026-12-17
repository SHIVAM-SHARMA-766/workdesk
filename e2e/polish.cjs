// The small things: shortcuts are named the way the person's keyboard has
// them, the canvas toolbar has a name on every tool, a new tag's colour is
// picked from swatches, and settings pages carry no filler rows.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('polish', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const storageState = await ctx.storageState()
  const open = async (opts, init) => {
    const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState, ...opts })
    if (init) await c.addInitScript(init)
    const p = await c.newPage()
    p.on('pageerror', (e) => errs.push(e.message))
    return p
  }
  const mac = await open({}, () => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }))
  const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const over = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

  const ticket = (await api(page, 'GET', '/api/tickets?view=all&limit=100')).body.items.find((x) => !x.requester_email.endsWith('@example.invalid')).id
  for (const [p, want, not] of [[page, 'Ctrl', '⌘'], [mac, '⌘', 'Ctrl']]) {
    await p.goto(BASE + '/settings/shortcuts')
    await p.getByText('Send and resolve').waitFor()
    const text = await p.locator('body').innerText()
    if (!text.includes(want) || text.includes(not)) throw new Error(`shortcuts page shows ${not}, not ${want}`)
    await p.goto(`${BASE}/tickets/${ticket}`)
    await p.locator('section[aria-label=Reply], button:has-text("Reply")').first().waitFor()
    await p.keyboard.press('n')
    const ph = await p.locator('textarea[aria-label=Note]').getAttribute('placeholder')
    if (!ph.includes(want) || ph.includes(not)) throw new Error(`note box says “${ph}”`)
  }
  await mac.goto(BASE + '/settings/shortcuts')
  await mac.waitForSelector('kbd')
  await mac.screenshot({ path: path.join(STATE, 'polish-mac.png') })
  step('shortcuts: Ctrl on a PC, ⌘ on a Mac')

  const d = (await api(page, 'POST', '/api/drawings', { title: `E2E polish ${Date.now()}`, mode: 'clean' })).body
  try {
    for (const [name, p] of [['desktop', page], ['phone', phone]]) {
      await p.goto(`${BASE}/canvas/${d.id}`)
      await p.waitForSelector('.excalidraw canvas', { timeout: 30000 })
      for (const tool of ['Shapes', 'Layout', 'Arrange', 'From text', 'Export', 'History']) {
        const b = p.locator('button', { hasText: new RegExp(`^${tool}$`) }).first()
        if (!(await b.isVisible())) throw new Error(`${name}: no tool called ${tool}`)
        const box = await b.boundingBox()
        if (box.x < 0 || box.x + box.width > p.viewportSize().width) throw new Error(`${name}: ${tool} is off the screen`)
      }
      await p.locator('button', { hasText: /^Layout$/ }).click()
      const item = p.getByRole('menuitem', { name: 'Left to right' })
      await item.waitFor()
      const box = await item.boundingBox()
      if (box.x < 0 || box.x + box.width > p.viewportSize().width) throw new Error(`${name}: the layout menu is off the screen`)
      await p.screenshot({ path: path.join(STATE, `polish-canvas-${name}.png`) })
      await p.keyboard.press('Escape')
      await item.waitFor({ state: 'detached' })
      await p.locator('button', { hasText: /^Export$/ }).click()
      const [file] = await Promise.all([p.waitForEvent('download'), p.getByRole('menuitem', { name: '.excalidraw file' }).click()])
      if (!file.suggestedFilename().endsWith('.excalidraw')) throw new Error(`export gave ${file.suggestedFilename()}`)
      if (await over(p) > 1) throw new Error(`${name}: the canvas page scrolls sideways`)
    }
  } finally {
    await page.goto(BASE + '/canvas')
    await api(page, 'DELETE', `/api/drawings/${d.id}`)
  }
  step('canvas: every tool has a name, layout and export are menus, desktop and phone')

  const name = `e2e-colour-${Date.now()}`
  const tags = async () => (await api(page, 'GET', '/api/tags')).body.items.filter((t) => t.name === name)
  try {
    await phone.goto(BASE + '/settings/tags')
    await phone.getByRole('radio', { name: '#10b981' }).click()
    await phone.getByLabel('New tag').fill(name)
    await phone.getByRole('button', { name: 'Add', exact: true }).click()
    await phone.getByText(name).waitFor()
    if ((await tags())[0]?.color !== '#10b981') throw new Error('the picked colour was not saved')
    await phone.screenshot({ path: path.join(STATE, 'polish-tags.png') })
  } finally {
    for (const t of await tags()) await api(page, 'DELETE', `/api/tags/${t.id}`)
  }
  step('a tag’s colour is picked from swatches on a phone')

  await page.route('**/api/ticket-statuses', (r) => r.fulfill({ json: { items: [] } }))
  await page.goto(BASE + '/settings/ticket-statuses')
  await page.getByText('Done for good.').waitFor()
  if (await page.locator('ol[aria-label="Ticket statuses"] > li').count() !== 6) throw new Error('filler rows between the built-in statuses')
  await page.screenshot({ path: path.join(STATE, 'polish-statuses.png') })
  await page.goto(BASE + '/settings/clipper')
  await page.getByText('Clip to workdesk').click()
  await page.getByText('Clicking does nothing here').waitFor()
  await page.screenshot({ path: path.join(STATE, 'polish-clipper.png') })
  await page.goto(BASE + '/settings/profile')
  await page.getByLabel('What you can open').scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(STATE, 'polish-profile.png') })
  await page.goto(BASE + '/settings/business-hours')
  await page.waitForSelector('[data-calendar]')
  await page.screenshot({ path: path.join(STATE, 'polish-hours.png') })
  step('statuses without filler rows; the clipper says what to do when it is clicked')
})
