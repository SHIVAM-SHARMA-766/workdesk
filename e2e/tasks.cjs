// Task page, epics and story points (WD-7): makes an epic and tasks through
// the UI on the first board, works a task on its own page (fields, history,
// Markdown description, comments, attachments), checks the board cards,
// epic filter, Epics view, old ?issue= links and a phone-width layout, then
// deletes what it made.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360f8cfc0f01f0005000201' + 'a5f6b5ab0000000049454e44ae426082', 'hex')

run('tasks', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const me = (await api(page, 'GET', '/api/auth/me')).body.user
  const myName = me.name || me.email
  const board = (await api(page, 'GET', '/api/projects')).body.items.find((b) => !b.archived)
  const stamp = Date.now().toString(36)
  const made = []
  const keyOf = async () => { const m = /\/tasks\/([A-Z0-9]+-\d+)$/.exec(page.url()); if (!m) throw new Error('not on a task page: ' + page.url()); return m[1] }
  const idOf = async (key) => (await api(page, 'GET', `/api/issues/by-key/${key}`)).body.id

  try {
    // An epic, from the Epics view.
    await page.goto(`${BASE}/boards/${board.id}?view=epics`)
    await page.click('a:has-text("New epic")')
    await page.waitForURL(/\/new\?type=epic/)
    await page.fill('#nt-title', `E2E epic ${stamp}`)
    await page.click('button:has-text("Create epic")')
    await page.waitForURL(/\/tasks\//)
    const epicKey = await keyOf()
    made.push(await idOf(epicKey))
    await page.waitForSelector('h2:has-text("Issues in this epic")')
    step(`epic ${epicKey} created from the Epics view and opens on its own page`)

    // An issue added inline on the epic page.
    await page.click('button:has-text("New task")')
    await page.fill('input[aria-label="Title of the new issue"]', `E2E inline ${stamp}`)
    await page.keyboard.press('Enter')
    await page.waitForSelector(`a:has-text("E2E inline ${stamp}")`)
    made.push((await api(page, 'GET', `/api/issues?project=${board.id}&q=${encodeURIComponent('inline ' + stamp)}`)).body.items[0].id)
    step('an issue is added to the epic from its page')

    // A full task from the board's New task button, inside the epic, with a file.
    await page.goto(`${BASE}/boards/${board.id}?sprint=all&epic=${made[0]}`)
    await page.click('a:has-text("New task")')
    await page.waitForURL(/\/new\?.*epic=/)
    if (Number(await page.inputValue('#nt-epic')) !== made[0]) throw new Error('epic not preselected')
    await page.fill('#nt-title', `E2E task ${stamp}`)
    await page.fill('textarea[aria-label=Description]', 'Steps:\n\n- [ ] write the **migration**\n- [ ] ship it')
    await page.fill('#nt-points', '3')
    await page.selectOption('#nt-priority', 'normal')
    await page.setInputFiles('input[type=file]', { name: 'shot.png', mimeType: 'image/png', buffer: PNG })
    await page.waitForSelector('text=shot.png')
    await page.screenshot({ path: path.join(STATE, 'task-new.png'), fullPage: true })
    await page.click('button:has-text("Create task")')
    await page.waitForURL(/\/tasks\//)
    const key = await keyOf()
    const id = await idOf(key)
    made.push(id)
    await page.waitForSelector('.prose-wd strong:has-text("migration")')
    await page.waitForSelector('img[alt="shot.png"]')
    await page.waitForSelector(`nav[aria-label=Breadcrumb] a[href="/tasks/${epicKey}"]`)
    if (await page.inputValue('#f-points') !== '3') throw new Error('points not saved')
    if ((await page.locator('#f-reporter option:checked').textContent()).trim() === 'Nobody') throw new Error('reporter not set to the creator')
    await page.screenshot({ path: path.join(STATE, 'task-page.png'), fullPage: true })
    step(`task ${key} made on its own page: Markdown, 3 points, reporter, file, in the epic`)

    // Fields save in place, and the history says who changed what.
    await page.selectOption('#f-priority', 'high')
    await page.waitForSelector('[role=status]:has-text("Saved")')
    await page.click('button[role=tab]:has-text("History")')
    await page.waitForSelector(`li:has-text("${myName}") >> text=changed the priority from normal to high`)
    step('priority saves in place; history shows who changed it from what to what')

    // Tick a checklist box inside the description; edit it with Ctrl+Enter.
    await page.locator('.prose-wd input[type=checkbox]').first().click()
    await page.waitForFunction(() => document.querySelector('.prose-wd input[type=checkbox]')?.checked === true)
    await page.click('button:has-text("Edit")')
    await page.locator('textarea[aria-label=Description]').press('Control+End')
    await page.locator('textarea[aria-label=Description]').type('\n\nDone when CI is green.')
    await page.locator('textarea[aria-label=Description]').press('Control+Enter')
    await page.waitForSelector('.prose-wd:has-text("Done when CI is green.")')
    const desc = (await api(page, 'GET', `/api/issues/${id}`)).body.issue.description
    if (!desc.includes('- [x] write the **migration**')) throw new Error('description checkbox not saved: ' + desc)
    step('description checkbox ticks from the page; Edit + Ctrl+Enter saves')

    // Comments: post, edit (marked edited), delete with a second click.
    await page.click('button[role=tab]:has-text("Comments")')
    await page.fill('textarea[aria-label="Write a comment"]', 'Looks **good**')
    await page.click('button:text-is("Comment")')
    await page.waitForSelector('ol li .prose-wd strong:has-text("good")')
    await page.click('ol li button:has-text("Edit")')
    await page.fill('textarea[aria-label="Edit comment"]', 'Looks great')
    await page.click('ol li button:has-text("Save")')
    await page.waitForSelector('ol li:has-text("Looks great") >> text=edited')
    await page.click('ol li button:has-text("Delete")')
    await page.click('ol li button:has-text("Delete comment?")')
    await page.waitForSelector('text=No comments yet.')
    step('comment posted as Markdown, edited (marked), deleted with a two-step button')

    // Attachments: add another, remove one with a second click.
    await page.setInputFiles('section[aria-labelledby=sec-attachments] input[type=file]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
    await page.waitForSelector('a:has-text("notes.txt")')
    await page.click('button[aria-label="Remove notes.txt"]')
    await page.click('button:has-text("Remove?")')
    await page.waitForSelector('a:has-text("notes.txt")', { state: 'detached' })
    const dl = await page.getAttribute('a[aria-label="Download shot.png"]', 'href')
    const res = await page.request.get(BASE + dl)
    if (res.status() !== 200 || !(res.headers()['content-disposition'] || '').startsWith('attachment')) throw new Error('download: ' + res.status())
    step('files: add, download, remove')

    // Board: the card shows the epic and points; the epic filter narrows; the card opens the task beside the board.
    await page.goto(`${BASE}/boards/${board.id}?sprint=all`)
    const card = page.locator(`[data-card]:has-text("E2E task ${stamp}")`)
    await card.waitFor()
    if (!(await card.textContent()).includes(`E2E epic ${stamp}`)) throw new Error('card has no epic')
    await card.locator('[aria-label="3 story points"]').waitFor()
    if (await page.locator(`[data-card][aria-label="${epicKey} E2E epic ${stamp}"]`).count()) throw new Error('epic shown as a card')
    await page.selectOption('select[aria-label=Epic]', String(made[0]))
    await page.waitForURL(/epic=/)
    await page.waitForFunction(() => document.querySelectorAll('[data-card]').length === 2)
    await page.screenshot({ path: path.join(STATE, 'task-board.png') })
    await page.locator(`[data-card]:has-text("E2E task ${stamp}")`).click()
    await page.waitForURL((u) => u.searchParams.get('task') === key)
    await page.waitForSelector('section[data-drawer] textarea[aria-label=Title]')
    step('board card shows epic and points; epic filter leaves its 2 issues; the card opens the task beside the board')

    // Epics view progress; old drawer links land on the page.
    await page.goto(`${BASE}/boards/${board.id}?view=epics`)
    await page.waitForSelector(`li:has-text("E2E epic ${stamp}") >> text=0 of 2 tasks done`)
    await page.waitForSelector(`li:has-text("E2E epic ${stamp}") >> text=0 / 3 pts`)
    await page.screenshot({ path: path.join(STATE, 'task-epics.png') })
    await page.goto(`${BASE}/boards/${board.id}?issue=${id}`)
    await page.waitForURL(new RegExp(`/tasks/${key}$`))
    await page.goto(`${BASE}/go/issue/${key}`)
    await page.waitForURL(new RegExp(`/tasks/${key}$`))
    await page.goto(`${BASE}/tasks/${board.key}-999999`)
    await page.waitForSelector('text=not found')
    await page.goto(`${BASE}/tasks/${epicKey}`)
    await page.waitForSelector('text=0 of 2 done')
    await page.screenshot({ path: path.join(STATE, 'task-epic.png'), fullPage: true })
    step('Epics view shows 0 of 2 done, 0 / 3 pts; old links redirect; unknown keys say so')

    // Phone width: no sideways scrolling.
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })
    const pp = await phone.newPage()
    pp.on('pageerror', (e) => errs.push(e.message))
    await pp.goto(`${BASE}/tasks/${key}`)
    await pp.waitForSelector('textarea[aria-label=Title]')
    const over = await pp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    const order = await pp.evaluate(() => {
      const top = (sel) => document.querySelector(sel).getBoundingClientRect().top
      return top('aside[aria-label=Details]') < top('#sec-description')
    })
    if (!order) throw new Error('on a phone the details should come before the description')
    await pp.screenshot({ path: path.join(STATE, 'task-phone.png'), fullPage: true })
    await phone.close()
    if (over > 1) throw new Error(`page scrolls sideways by ${over}px on a phone`)
    step('task page fits a phone screen')
  } finally {
    for (const iid of made.reverse()) await api(page, 'DELETE', `/api/issues/${iid}`)
  }
})
