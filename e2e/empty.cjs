// Empty states: every list that has nothing uses the same block, tells
// "nothing yet" from "nothing matches", never shows two buttons for the same
// thing, and its clear button really brings the list back.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('empty', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage()
  phone.on('pageerror', (e) => errs.push('phone: ' + e.message))
  const boards = (await api(page, 'GET', '/api/projects')).body.items
  const board = (await api(page, 'GET', `/api/projects/${boards[0].id}/board?sprint=all`)).body
  const cat = (await api(page, 'GET', '/api/kb/overview')).body.categories?.[0]
  const none = { items: [] }

  // [name, page, [api pattern, reply][], title]
  const cases = [
    ['tickets-inbox', '/tickets?view=inbox', [[/\/api\/tickets\?/, { items: [], next_cursor: null }]], 'All caught up'],
    ['tickets-spam', '/tickets?view=spam', [[/\/api\/tickets\?/, { items: [], next_cursor: null }]], 'Nothing in Spam'],
    ['notifications', '/notifications', [[/\/api\/notifications(\?|$)/, { items: [], unread: 0 }]], 'No notifications yet'],
    ['people', '/contacts/people', [[/\/api\/contacts\?/, none]], 'No contacts yet'],
    ['companies', '/contacts/companies', [[/\/api\/companies(\?|$)/, none]], 'No companies yet'],
    ['boards', '/boards', [[/\/api\/projects$/, none]], 'No boards yet'],
    ['board-list', `/boards/${boards[0].id}?view=list&sprint=all`, [[/\/board\?/, { ...board, sprint: '', issues: [] }]], 'No tasks yet'],
    ['board-epics', `/boards/${boards[0].id}?view=epics`, [[/\/api\/issues\?.*type=epic/, none]], 'No epics yet'],
    ['canvas', '/canvas', [[/\/api\/(canvas|drawings)[^/]*$/, none]], 'No drawings yet'],
    ['templates', '/settings/templates', [[/\/api\/reply-templates$/, none]], 'No templates yet'],
    ['teams', '/settings/teams', [[/\/api\/teams$/, none]], 'No teams yet'],
    ['tags', '/settings/tags', [[/\/api\/tags$/, none]], 'No tags yet'],
    ['clients', '/settings/projects', [[/\/api\/tickets\/project-counts/, none]], 'No clients yet'],
    ['mailboxes', '/settings/mailboxes', [[/\/api\/mailboxes$/, none]], 'No mailboxes yet'],
    ['rules', '/settings/rules', [[/\/api\/automation-rules$/, none]], 'No rules yet'],
    ['scenarios', '/settings/scenarios', [[/\/api\/scenarios(\?|$)/, none]], 'No scenarios yet'],
    ['fields', '/settings/ticket-fields', [[/\/api\/ticket-fields(\?|$)/, none]], 'No fields yet'],
    ...(cat ? [['kb-category', `/kb/c/${cat.id}`, [[/\/api\/kb\/spaces\/\d+\/tree|\/api\/kb\/tree/, none]], 'No articles yet']] : []),
  ]
  for (const [name, url, stubs, title] of cases) for (const [kind, p] of [['desktop', page], ['phone', phone]]) {
    for (const [re, body] of stubs) await p.route((u) => re.test(u.pathname + u.search), (r) => (r.request().method() === 'GET' ? r.fulfill({ json: body }) : r.continue()))
    await p.goto(BASE + url)
    const box = p.locator('[data-empty]')
    await box.filter({ hasText: title }).waitFor({ timeout: 10000 }).catch(() => { throw new Error(`${kind} ${name}: no “${title}”`) })
    await p.waitForTimeout(250)
    if (await box.count() !== 1) throw new Error(`${kind} ${name}: ${await box.count()} empty blocks`)
    if (await box.locator('svg').count() < 1) throw new Error(`${kind} ${name}: no icon`)
    // One way to make the first one: the block has a button, or the page does (side columns have their own, always there).
    const make = await p.evaluate(() => [...document.querySelectorAll('main a.btn-primary, main button.btn-primary')].filter((b) => b.offsetParent && !b.closest('aside')).map((b) => b.innerText.trim()))
    if (new Set(make).size !== make.length) throw new Error(`${kind} ${name}: two “${make[0]}” buttons`)
    if (['boards', 'board-list', 'board-epics', 'people', 'companies', 'canvas', 'templates', 'teams', 'tags', 'clients', 'mailboxes', 'rules', 'scenarios', 'fields', 'kb-category'].includes(name) && !make.length) throw new Error(`${kind} ${name}: no way to add the first one`)
    const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (over > 1) throw new Error(`${kind} ${name} scrolls sideways by ${over}px`)
    await p.screenshot({ path: path.join(STATE, `empty-${kind}-${name}.png`) })
    await p.unrouteAll({ behavior: 'ignoreErrors' })
  }
  step(`${cases.length} lists with nothing in them, desktop and phone`)

  // Nothing matches: says what was searched, and clearing brings the list back.
  const word = 'zqxjv'
  const search = async (name, url, input, clear, gone) => {
    await page.goto(BASE + url)
    const f = page.locator(input).first()
    await f.waitFor()
    await f.fill(word)
    await f.press('Enter').catch(() => {})
    const box = page.locator('[data-empty]')
    await box.waitFor({ timeout: 10000 }).catch(() => { throw new Error(`${name}: no block for a search without results`) })
    const text = await box.innerText()
    if (/\byet\b/.test(text.split('\n')[0])) throw new Error(`${name}: a search without results says “${text.split('\n')[0]}”`)
    await page.screenshot({ path: path.join(STATE, `empty-search-${name}.png`) })
    await box.getByRole('button', { name: clear }).click()
    if (gone) await box.waitFor({ state: 'detached', timeout: 10000 }).catch(() => { throw new Error(`${name}: still empty after ${clear}`) })
    if (gone && await f.isVisible() && await f.inputValue()) throw new Error(`${name}: the search box kept its text`)
  }
  const has = async (url) => ((await api(page, 'GET', url)).body.items ?? []).length > 0
  await search('people', '/contacts/people', 'input[placeholder^="Name, email"]', 'Clear search', await has('/api/contacts?q='))
  await search('companies', '/contacts/companies', 'input[placeholder="Search companies"]', 'Clear search', await has('/api/companies?q='))
  await search('canvas', '/canvas', 'input[placeholder^="Search titles"]', 'Clear search', false)
  await search('agents', '/settings/agents', 'input[aria-label="Search agents"]', 'Clear search', true)
  await search('audit', '/settings/audit-log', 'main input[placeholder*="earch"]', 'Clear filters', true)
  await search('board', `/boards/${boards[0].id}?view=list&sprint=all`, 'input[aria-label="Filter tasks"]', 'Clear filters', board.issues.length > 0)
  step('a search without results says so, and clearing it brings the list back')

  await page.goto(`${BASE}/tickets?view=all&q=${word}&priority=urgent`)
  await page.locator('[data-empty]').getByRole('button', { name: 'Clear filters' }).click()
  await page.waitForFunction(() => !location.search.includes('priority') && !location.search.includes('q='))
  if (!page.url().includes('view=all')) throw new Error('clearing the filters left the view')
  await page.locator('[data-empty]').waitFor({ state: 'detached' })
  step('tickets: clearing the filters keeps the view')
})
