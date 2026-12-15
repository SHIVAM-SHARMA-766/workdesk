// Finding your way between a board's columns: on a phone a strip of columns
// with counts, opening at the first column with work; on a desktop the
// columns shrink to fit, and a button names the ones still out of sight.
// Uses its own task on the first board and deletes it.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('boardcolumns', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const board = (await api(page, 'GET', '/api/projects')).body.items.find((b) => !b.archived)
  const cols = (await api(page, 'GET', `/api/projects/${board.id}/board?sprint=all`)).body.columns
  if (cols.length < 4) throw new Error('the board needs at least 4 columns')
  const open = cols.filter((c) => c.category !== 'done')
  const target = open[open.length - 1], first = cols[0], last = cols[cols.length - 1]
  const stamp = 'zqcol' + Date.now().toString(36)
  const made = await api(page, 'POST', `/api/projects/${board.id}/issues`, { title: `E2E column ${stamp}`, column_id: target.id })
  if (made.status !== 201) throw new Error('make task: ' + made.status)
  const url = `${BASE}/boards/${board.id}?sprint=all&q=${stamp}`
  const inView = (p, id) => p.waitForFunction((i) => {
    const r = document.querySelector(`[data-column="${i}"]`)?.getBoundingClientRect()
    return r && r.left >= -1 && r.right <= innerWidth + 1
  }, id)
  try {
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await ctx.storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    await phone.goto(url)
    await inView(phone, target.id)
    const strip = phone.locator('[role=group][aria-label=Columns]')
    await strip.locator(`button[aria-current=true][aria-label="${target.name}, 1 task"]`).waitFor()
    await phone.screenshot({ path: path.join(STATE, 'columns-phone.png') })
    step('phone: opens at the first column with work, marked in the strip with its count')
    await strip.locator(`button[aria-label="${first.name}, 0 tasks"]`).click()
    await inView(phone, first.id)
    await strip.locator(`button[aria-current=true][aria-label^="${first.name},"]`).waitFor()
    const over = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    if (over > 1) throw new Error(`page scrolls sideways by ${over}px`)
    step('phone: tapping a column goes to it; the page itself does not scroll sideways')

    await page.setViewportSize({ width: 1000, height: 800 })
    await page.goto(url)
    if (await page.locator('[role=group][aria-label=Columns]').isVisible()) throw new Error('strip shown on a desktop')
    const more = page.locator('[data-more=right]')
    await more.waitFor()
    if (!(await more.getAttribute('aria-label')).includes(last.name)) throw new Error('the button does not name the hidden column')
    await page.screenshot({ path: path.join(STATE, 'columns-desktop.png') })
    for (let i = 0; i < 5 && (await more.count()); i++) { await more.click(); await page.waitForTimeout(600) }
    await inView(page, last.id)
    await page.locator('[data-more=left]').waitFor()
    step('desktop: a button names the hidden columns, goes there, and one leads back')

    await page.setViewportSize({ width: 250 + cols.length * 340, height: 900 })
    await page.locator('[data-more]').first().waitFor({ state: 'detached' })
    step('with room for every column there is no button')
  } finally {
    await api(page, 'DELETE', `/api/issues/${made.body.id}`)
  }
})
