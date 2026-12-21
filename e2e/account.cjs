// Settings in four areas (Channels, Ticket workflow, Team, Workspace) and
// your own things in the menu under your name: availability, profile,
// security, shortcuts and sign out. The collapsed rail opens the same menu
// instead of signing out on one click. Agents see only what they may open
// (checked by answering /api/auth/me as an agent). Nothing is changed.
const { BASE, signIn, run } = require('./lib.cjs')

const MENU = '[role=menu][aria-label="Your account"]'

run('account', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)

  await page.goto(BASE + '/settings')
  await page.waitForSelector('#group-channels')
  const heads = await page.locator('main section[id^="group-"] h2').allTextContents()
  if (heads.join('|') !== 'Channels|Ticket workflow|Team|Workspace') throw new Error('hub areas: ' + heads.join('|'))
  if (await page.locator('#group-account').count()) throw new Error('your account should not be a hub area')
  await page.waitForSelector('[data-testid=account-links] a:text-is("security")')
  const nav = await page.locator('nav[aria-label="Settings areas"] > div > a').allTextContents()
  if (nav.some((t) => t.includes('Your account'))) throw new Error('left nav lists your account: ' + nav.join('|'))
  await page.fill('input[aria-label="Search settings"]', 'recovery codes')
  await page.waitForSelector('a[data-setting="security"]')
  step('hub shows four areas in setup order; your own pages are linked and searchable, not an area')

  await page.click('[data-testid=account-menu]')
  await page.waitForSelector(`${MENU} >> text=${process.env.EMAIL}`)
  for (const t of ['Profile', 'Security', 'Keyboard shortcuts', 'Sign out']) await page.waitForSelector(`${MENU} [role=menuitem]:has-text("${t}")`)
  await page.click(`${MENU} [role=menuitem]:has-text("Security")`)
  await page.waitForURL(/\/settings\/security$/)
  if (await page.locator(MENU).count()) throw new Error('menu stayed open after navigating')
  await page.waitForSelector('nav[aria-label="Settings areas"] a:has-text("Your account")')
  const side = await page.locator('nav[aria-label="Settings areas"] > div > a').allTextContents()
  if (side.length !== 1 || !side[0].includes('Your account')) throw new Error('account page side nav: ' + side.join('|'))
  if (await page.locator('nav[aria-label=Breadcrumb] a:has-text("Your account")').count()) throw new Error('breadcrumb links to a hub area that does not exist')
  await page.waitForSelector('a:has-text("Keyboard shortcuts")') // next page steps within your own
  step('account menu: email, profile/security/shortcuts, sign out; pages list only your own')

  await page.click('[data-testid=account-menu]')
  await page.click(`${MENU} [role=menuitem]:has-text("Available"), ${MENU} [role=menuitem]:has-text("Away")`)
  await page.waitForSelector('[role=group][aria-label=Availability]')
  await page.keyboard.press('Escape')
  await page.waitForSelector(MENU, { state: 'detached' })
  step('availability opens inside the menu; Esc closes it')

  // Collapsed rail: the avatar opens the menu, it does not sign out.
  await page.click('button[aria-label="Collapse sidebar"]')
  try {
    await page.click('[data-testid=account-menu]')
    await page.waitForSelector(MENU)
    const me = await page.evaluate(() => fetch('/api/auth/me').then((r) => r.status))
    if (me !== 200) throw new Error('clicking the avatar signed out')
    await page.screenshot({ path: require('path').join(require('./lib.cjs').STATE, 'account-collapsed.png') })
    await page.keyboard.press('Escape')
  } finally {
    await page.click('button[aria-label="Expand sidebar"]')
  }
  step('collapsed rail: avatar opens the account menu, still signed in')

  // An agent: only Scenarios (Ticket workflow) and About (Workspace).
  const agent = await ctx.newPage()
  agent.on('pageerror', (e) => errs.push(e.message))
  await agent.route('**/api/auth/me', async (route) => {
    const res = await route.fetch()
    const j = await res.json()
    j.user.role = 'agent'
    j.user.permissions = j.user.permissions.filter((p) => !/^(manage|purge)_/.test(p)) // what the server gives a plain agent
    await route.fulfill({ response: res, json: j })
  })
  await agent.goto(BASE + '/settings')
  await agent.waitForSelector('a[data-setting="scenarios"]')
  const cards = await agent.locator('main a[data-setting]').evaluateAll((as) => as.map((a) => a.dataset.setting))
  if (cards.sort().join() !== 'about,scenarios') throw new Error('agent hub cards: ' + cards.join())
  const aheads = await agent.locator('main section[id^="group-"] h2').allTextContents()
  if (aheads.join('|') !== 'Ticket workflow|Workspace') throw new Error('agent hub areas: ' + aheads.join('|'))
  await agent.close()
  step('agents see only scenarios and about; empty areas are hidden')

  // Phone: the account menu sits in the drawer and closes it on navigating.
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() })).newPage()
  phone.on('pageerror', (e) => errs.push(e.message))
  await phone.goto(BASE + '/tickets')
  await phone.click('button[aria-label="More: the full menu"]')
  await phone.click('[role=dialog][aria-label=Menu] [data-testid=account-menu]')
  await phone.click(`${MENU} [role=menuitem]:has-text("Profile")`)
  await phone.waitForURL(/\/settings\/profile$/)
  await phone.waitForSelector('[role=dialog][aria-label=Menu]', { state: 'detached' })
  step('phone: account menu in the drawer, drawer closes on navigating')
})
