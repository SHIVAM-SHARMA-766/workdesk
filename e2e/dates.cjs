// Dates: one workspace date format (Settings › Organisation) used everywhere,
// and one date picker (a calendar under the field) driven by mouse or keys.
const { BASE, signIn, api, run } = require('./lib.cjs')

run('dates', async ({ browser, errs, step }) => {
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 }, locale: 'en-GB' })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const before = (await api(page, 'GET', '/api/settings')).body.locale ?? ''
  try {
    const label = async () => page.getAttribute('button[aria-label^="From date"]', 'aria-label')
    // US format, set the way an admin would.
    await page.goto(BASE + '/settings/organisation')
    await page.selectOption('#org-locale', 'en-US')
    // Leaving before the save has answered would cancel it.
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/api/settings') && r.ok()),
      page.click('button:has-text("Save changes")'),
    ])
    await page.goto(BASE + '/reports?period=custom&from=2026-11-15&to=2026-12-01')
    await page.waitForSelector('button[aria-label^="From date"]')
    const us = await label()
    if (!/[A-Z][a-z]{2} \d{1,2}, \d{4}/.test(us)) throw new Error('not US format: ' + us)
    step('US format applies: ' + us)

    const r = await api(page, 'PATCH', '/api/settings', { locale: 'en-GB' })
    if (r.status !== 200) throw new Error('set en-GB: ' + r.status)
    await page.reload()
    await page.waitForSelector('button[aria-label^="From date"]')
    const gb = await label()
    if (!/\d{1,2} [A-Z][a-z]{2} \d{4}/.test(gb)) throw new Error('not UK format: ' + gb)
    if ((await api(page, 'PATCH', '/api/settings', { locale: 'xx-YY' })).status !== 400) throw new Error('unknown locale accepted')
    step('UK format after a change: ' + gb + '; unknown formats refused')

    // Keyboard: open, one day back, Enter.
    const from = await page.getAttribute('button[aria-label^="From date"]', 'data-value')
    await page.click('button[aria-label^="From date"]')
    await page.waitForSelector('[role=grid]')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Enter')
    await page.waitForFunction((f) => document.querySelector('button[aria-label^="From date"]')?.getAttribute('data-value') !== f, from)
    const d = new Date(from + 'T00:00:00'); d.setDate(d.getDate() - 1)
    const want = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const got = await page.getAttribute('button[aria-label^="From date"]', 'data-value')
    if (got !== want) throw new Error(`keyboard pick: ${got} want ${want}`)
    if (!page.url().includes('from=' + want)) throw new Error('report range not updated: ' + page.url())
    step('picker: arrow keys + Enter pick a day and the report follows')

    if (await page.locator('input[type=date], input[type=datetime-local], input[type=time]').count()) throw new Error('native date input left on reports')
    step('no native date inputs')
  } finally {
    await api(page, 'PATCH', '/api/settings', { locale: before })
  }
})
