// Board settings are a page of their own (no popup over the board): add a
// column, set its WIP limit and what it counts as, see the board explain the
// "n / limit" count, then delete the column. The board is left as it was.
const { BASE, signIn, api, run } = require('./lib.cjs')

run('boardsettings', async ({ browser, errs, step }) => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const board = (await api(page, 'GET', '/api/projects')).body.items.find((b) => !b.archived)
  if (!board) throw new Error('no board to test with')
  const name = 'E2E col ' + Date.now().toString(36).slice(-4)
  const colId = async () => (await api(page, 'GET', `/api/projects/${board.id}/board`)).body.columns.find((c) => c.name === name)?.id

  try {
    await page.goto(`${BASE}/boards/${board.id}`)
    await page.click('a[aria-label="Board settings"]')
    await page.waitForURL(new RegExp(`/boards/${board.id}/settings$`))
    await page.waitForSelector(`h1:has-text("${board.name} settings")`)
    if (await page.locator('.fixed.inset-0').count()) throw new Error('settings still open over the board')
    for (const s of ['Board', 'Columns', 'Sprints', 'Archive']) await page.waitForSelector(`section[aria-label="${s}"]`)
    await page.waitForSelector('nav[aria-label=Breadcrumb] >> text=Boards')
    step('Settings opens its own page with board, columns, sprints and archive')

    await page.fill('input[aria-label="New column name"]', name)
    await page.click('button:has-text("Add column")')
    const row = page.locator(`li[data-column="${name}"]`)
    await row.waitFor()
    await row.locator(`select[aria-label="${name} counts as"]`).selectOption('todo')
    await page.waitForSelector('[role=status]:has-text("Column saved")')
    await row.locator(`input[aria-label="${name} WIP limit"]`).fill('2')
    await row.locator(`input[aria-label="${name} WIP limit"]`).blur()
    await page.waitForFunction(async ([pid, n]) => {
      const b = await (await fetch(`/api/projects/${pid}/board`)).json()
      const c = b.columns.find((x) => x.name === n)
      return c && c.wip_limit === 2 && c.category === 'todo'
    }, [board.id, name])
    step('column added; counts as and WIP limit save as you change them')

    await page.click('nav[aria-label=Breadcrumb] a:has-text("' + board.name + '")')
    await page.waitForURL(new RegExp(`/boards/${board.id}(\\?.*)?$`))
    const count = page.locator(`span[title^="0 tasks; WIP limit 2"]`)
    await count.waitFor()
    if ((await count.textContent()).trim() !== '0 / 2') throw new Error('count: ' + await count.textContent())
    step('board shows "0 / 2" with a tooltip that explains the limit')

    await page.goto(`${BASE}/boards/${board.id}/settings`)
    await page.click(`button[aria-label="Delete ${name}"]`)
    await page.click(`button:has-text("Delete column?")`)
    await page.locator(`li[data-column="${name}"]`).waitFor({ state: 'detached' })
    step('column deleted from the page')

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    await phone.goto(`${BASE}/boards/${board.id}/settings`)
    await phone.waitForSelector('section[aria-label="Columns"] li')
    const over = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (over > 1) throw new Error('phone page scrolls sideways by ' + over + 'px')
    await phone.screenshot({ path: require('path').join(require('./lib.cjs').STATE, 'boardsettings-phone.png'), fullPage: true })
    step('phone: settings fit the screen')
  } finally {
    const id = await colId()
    if (id) await api(page, 'DELETE', `/api/columns/${id}`)
  }
})
