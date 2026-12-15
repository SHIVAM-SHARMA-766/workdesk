// Task forms: the type icon sits inside its box, people's names fit theirs,
// and on a phone a task shows status, assignee and its description on the
// first screen with the other details folded. Makes one task and deletes it.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

// The icon must lie within the select, and the chosen name must fit in it.
const iconInside = (page, id) => page.evaluate((id) => {
  const sel = document.querySelector(id), s = sel.getBoundingClientRect(), i = sel.parentElement.querySelector('svg').getBoundingClientRect()
  return i.left >= s.left && i.right <= s.left + parseFloat(getComputedStyle(sel).paddingLeft) && i.top >= s.top && i.bottom <= s.bottom
}, id)
const textFits = (page, id, nameOnly) => page.evaluate(([id, nameOnly]) => {
  const sel = document.querySelector(id), cs = getComputedStyle(sel), c = document.createElement('canvas').getContext('2d')
  c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
  return c.measureText(sel.selectedOptions[0].text.replace(nameOnly ? ' (me)' : '', '')).width <= sel.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
}, [id, nameOnly])

run('taskforms', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const board = (await api(page, 'GET', '/api/projects')).body.items.find((b) => !b.archived)
  const title = `E2E form ${Date.now().toString(36)}`
  let id = 0
  try {
    await page.goto(`${BASE}/boards/${board.id}/new`)
    await page.waitForFunction(() => Number(document.querySelector('#nt-reporter')?.value) > 0 && Number(document.querySelector('#nt-status')?.value) > 0)
    if (!(await iconInside(page, '#nt-type'))) throw new Error('new task: type icon outside its box')
    if (!(await textFits(page, '#nt-reporter'))) throw new Error('new task: reporter is cut')
    const plain = await page.locator('#nt-priority').getAttribute('class')
    await page.selectOption('#nt-priority', 'urgent')
    if ((await page.locator('#nt-priority').getAttribute('class')) === plain) throw new Error('urgent looks like normal')
    await page.selectOption('#nt-type', 'bug')
    await page.waitForSelector('svg[aria-label=bug]')
    await page.fill('#nt-title', title)
    await page.fill('textarea[aria-label=Description]', 'What happens, and what should happen.')
    await page.fill('#nt-points', '3')
    await page.screenshot({ path: path.join(STATE, 'taskform-new.png') })
    await page.click('button:has-text("Create bug"), button:has-text("Create task")')
    await page.waitForURL(/\/tasks\/[A-Z0-9]+-\d+$/)
    const key = page.url().split('/').pop()
    id = (await api(page, 'GET', `/api/issues/by-key/${key}`)).body.id
    step('new task: icon inside the box, reporter fits, priority takes its colour')

    await page.waitForSelector('#f-reporter')
    if (!(await iconInside(page, '#f-type'))) throw new Error('task page: type icon outside its box')
    if (!(await textFits(page, '#f-reporter'))) throw new Error('task page: reporter is cut')
    await page.screenshot({ path: path.join(STATE, 'taskform-page.png') })
    await page.goto(`${BASE}/boards/${board.id}?sprint=all&task=${key}`)
    await page.waitForSelector('section[data-drawer] #f-reporter')
    if (!(await iconInside(page, '#f-type'))) throw new Error('panel: type icon outside its box')
    // The panel is narrow: the name fits, and pointing at it gives the rest.
    if (!(await textFits(page, '#f-reporter', true))) throw new Error('panel: reporter is cut')
    if (!(await page.getAttribute('#f-reporter', 'title')).includes('@')) throw new Error('panel: reporter has no full address on hover')
    await page.screenshot({ path: path.join(STATE, 'taskform-panel.png') })
    step('task page and side panel: the same')

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    for (const [name, url] of [['page', `/tasks/${key}`], ['panel', `/boards/${board.id}?sprint=all&task=${key}`]]) {
      await phone.goto(BASE + url)
      const text = phone.locator('.prose-wd:has-text("what should happen")').first()
      await text.waitFor()
      const box = await text.boundingBox()
      if (box.y + box.height > 780) throw new Error(`phone ${name}: description starts at ${box.y}px, below the first screen`)
      if (await phone.locator('#f-reporter').count()) throw new Error(`phone ${name}: details are not folded`)
      await phone.screenshot({ path: path.join(STATE, `taskform-phone-${name}.png`) })
      await phone.click('button:has-text("All details")')
      await phone.waitForSelector('#f-reporter')
      if (!(await textFits(phone, '#f-reporter'))) throw new Error(`phone ${name}: reporter is cut`)
      const over = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      if (over > 1) throw new Error(`phone ${name} scrolls sideways by ${over}px`)
      await phone.click('button:has-text("Fewer details")')
      await phone.waitForSelector('#f-reporter', { state: 'detached' })
    }
    // Status changes without opening the details.
    const other = await phone.evaluate(() => { const s = document.querySelector('#f-status'); return [...s.options].find((o) => o.value !== s.value).value })
    await phone.selectOption('#f-status', other)
    await phone.waitForSelector('[role=status]:has-text("Saved")')
    if (String((await api(page, 'GET', `/api/issues/${id}`)).body.issue.column_id) !== other) throw new Error('status not saved from the phone')
    step('phone: description on the first screen, details fold and open, status saves')
  } finally {
    if (id) await api(page, 'DELETE', `/api/issues/${id}`)
  }
})
