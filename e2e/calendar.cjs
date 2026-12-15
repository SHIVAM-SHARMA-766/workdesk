// A board's calendar: days stay small however many tasks they hold, filters
// work, dragging moves a due date (and puts it back if saving fails), + on a
// day starts a task due then, the month is in the address, and a narrow space
// (phone, or beside an open task) shows dots and the chosen day's list.
// Uses its own tasks on the first board, in a far-off month, and deletes them.
const path = require('path')
const { BASE, STATE, signIn, api, run, until } = require('./lib.cjs')

run('calendar', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const board = (await api(page, 'GET', '/api/projects')).body.items.find((b) => !b.archived)
  const me = (await api(page, 'GET', '/api/auth/me')).body.user.id
  const stamp = 'zc' + Date.now().toString(36)
  const ids = []
  const add = async (b) => {
    const r = await api(page, 'POST', `/api/projects/${board.id}/issues`, b)
    if (r.status !== 201) throw new Error('make task: ' + r.status)
    ids.push(r.body.id)
    return r.body
  }
  const M = '2031-05' // starts on a Thursday
  const day = (n) => page.locator(`[data-day="${M}-${String(n).padStart(2, '0')}"]`)
  const home = `${BASE}/boards/${board.id}?view=calendar&month=${M}`
  const due = async (id) => (await api(page, 'GET', `/api/issues/${id}`)).body.issue.due_date
  try {
    for (let i = 0; i < 9; i++) await add({ title: `E2E busy ${i} ${stamp}`, due_date: `${M}-14`, priority: i ? 'normal' : 'urgent' })
    const mine = await add({ title: `E2E mine ${stamp}`, due_date: `${M}-20`, assignee_id: me })
    await page.goto(home)
    await day(14).locator('[data-card]').first().waitFor()
    if (await day(14).locator('[data-card]').count() !== 3) throw new Error('busy day not shortened')
    const [a, b] = [await day(14).boundingBox(), await day(21).boundingBox()]
    if (a.height > 190 || Math.abs(a.height - b.height) > 60) throw new Error(`busy day is ${a.height}px, a quiet one ${b.height}px`)
    if (!(await page.locator('[data-summary]').innerText()).includes('10 tasks due')) throw new Error('summary')
    await page.screenshot({ path: path.join(STATE, 'calendar.png') })
    await day(14).locator('button:has-text("+6 more")').click()
    if (await day(14).locator('[data-card]').count() !== 9) throw new Error('+6 more did not show all')
    await day(14).locator('button:has-text("Show less")').click()
    step('a day with nine tasks shows three and "+6 more", then all of them')

    await page.fill('input[aria-label="Filter tasks"]', 'mine')
    await page.keyboard.press('Enter')
    await day(14).locator('[data-card]').first().waitFor({ state: 'detached' })
    await day(20).locator('[data-card]').waitFor()
    await page.fill('input[aria-label="Filter tasks"]', '')
    await page.keyboard.press('Enter')
    await day(14).locator('[data-card]').first().waitFor()
    await page.selectOption('select[aria-label=Assignee]', 'me')
    await day(14).locator('[data-card]').first().waitFor({ state: 'detached' })
    await page.selectOption('select[aria-label=Assignee]', '')
    await day(14).locator('[data-card]').first().waitFor()
    step('search and assignee filter the calendar')

    const chip = page.locator(`[data-card][data-task="${mine.key}"]`)
    await chip.dragTo(day(22))
    await day(22).locator('[data-card]').waitFor()
    await until(page, async ([id, want]) => (await (await fetch(`/api/issues/${id}`)).json()).issue.due_date === want, [mine.id, `${M}-22`])
    await page.route(`**/api/issues/${mine.id}`, (r) => (r.request().method() === 'PATCH' ? r.fulfill({ status: 500, json: { error: { code: 'internal', message: 'Could not save that.' } } }) : r.continue()))
    await chip.dragTo(day(6))
    await page.waitForSelector('text=Could not save that.')
    await day(22).locator('[data-card]').waitFor()
    if (await due(mine.id) !== `${M}-22`) throw new Error('failed move was saved')
    await page.unroute(`**/api/issues/${mine.id}`)
    step('dragging moves the due date; a failed move goes back and says so')

    await day(8).hover()
    await day(8).locator('a[aria-label^="New task due"]').click()
    await page.waitForURL(/\/new\?due=2031-05-08/)
    const title = page.getByLabel('Title', { exact: true })
    await title.waitFor()
    if (await page.locator('text=Unsaved changes').count()) throw new Error('a fresh form says it has unsaved changes')
    await page.screenshot({ path: path.join(STATE, 'calendar-new.png') })
    await page.locator('button:text-is("Cancel"), a:text-is("Cancel")').first().click()
    await page.waitForURL((u) => u.searchParams.get('view') === 'calendar' && u.searchParams.get('month') === M)
    await day(8).hover()
    await day(8).locator('a[aria-label^="New task due"]').click()
    await title.fill(`E2E from day ${stamp}`)
    await page.click('button:text-is("Create task")')
    await page.waitForURL((u) => u.searchParams.get('month') === M && !!u.searchParams.get('task'))
    const made = (await api(page, 'GET', `/api/issues/by-key/${new URL(page.url()).searchParams.get('task')}`)).body
    ids.push(made.id)
    if (await due(made.id) !== `${M}-08`) throw new Error('due date not taken from the day')
    await page.click('button[aria-label="Close task"]')
    await day(8).locator('[data-card]').waitFor()
    step('+ on a day makes a task due then, opened beside the month; Cancel returns too')

    await page.click('button[aria-label="Next month"]')
    await page.waitForURL(/month=2031-06/)
    await page.reload()
    await page.waitForSelector('[data-day="2031-06-15"]')
    await page.click('button:text-is("Today")')
    await page.waitForURL((u) => !u.searchParams.get('month'))
    await page.waitForSelector('[data-day][aria-current=date]')
    step('the month is in the address and Today comes back')

    await page.goto(home)
    await chip.click()
    await page.waitForSelector(`section[data-drawer][aria-label="Task ${mine.key}"] textarea[aria-label=Title]`)
    await page.waitForSelector('[data-calendar=compact]')
    if (!(await page.locator('button[aria-label="Previous task"]').isEnabled())) throw new Error('no previous task')
    await page.waitForSelector(`[data-day-list="${M}-22"] [data-task="${mine.key}"][aria-current=true]`)
    await page.screenshot({ path: path.join(STATE, 'calendar-drawer.png') })
    step('a task opens beside the calendar, which folds to dots and a day list')

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    await phone.goto(home)
    await phone.click(`[data-day="${M}-14"]`)
    await phone.waitForSelector(`[data-day-list="${M}-14"] li:nth-child(9)`)
    const over = await phone.evaluate(() => Math.max(...[document.documentElement, ...document.querySelectorAll('.overflow-auto')].map((e) => e.scrollWidth - e.clientWidth)))
    if (over > 1) throw new Error(`phone scrolls sideways by ${over}px`)
    await phone.screenshot({ path: path.join(STATE, 'calendar-phone.png') })
    await phone.click(`[data-day-list] li >> nth=0`)
    await phone.waitForSelector('section[data-drawer=cover]')
    step('phone: no sideways scrolling, the day list opens tasks')
  } finally {
    for (const id of ids) await api(page, 'DELETE', `/api/issues/${id}`)
  }
})
