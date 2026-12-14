// Knowledge base as a help centre: the front page lists categories, drafts and
// recent articles; a category is added and edited inline; a new article has its
// own page and starts as a draft, which is never offered in replies until it is
// published; history, share link and move are pages, not popups.
const { BASE, signIn, api, run } = require('./lib.cjs')

run('kb', async ({ browser, errs, step }) => {
  const stamp = Date.now().toString(36)
  const cat = `E2E Billing ${stamp}`
  const title = `E2E refund steps ${stamp}`
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  let spaceId = 0
  let articleId = 0
  const noPopup = async (where) => {
    if (await page.locator('.fixed.inset-0').filter({ visible: true }).count()) throw new Error('popup overlay on ' + where)
  }
  try {
    await page.goto(BASE + '/kb')
    await page.waitForSelector('h1:has-text("Knowledge base")')
    await page.waitForSelector('h2:has-text("Categories")')

    // New category, inline on the front page.
    await page.click('main button:has-text("New category"), button:has-text("New category") >> nth=-1')
    await page.fill('form input[aria-label="Category name"] >> nth=-1', cat)
    await page.fill('form textarea[aria-label="Description"]', 'Invoices, refunds and plans')
    await page.click('button:has-text("Add category")')
    const card = page.locator('div.group', { has: page.locator(`h3:has(a:text-is("${cat}"))`) })
    await card.waitFor()
    if (!(await card.textContent()).includes('Invoices, refunds and plans')) throw new Error('description not shown')
    spaceId = (await api(page, 'GET', '/api/kb/spaces')).body.items.find((s) => s.name === cat).id
    step('category added inline with a description')

    // Edit it inline.
    await card.hover()
    await card.locator(`button[aria-label="Edit ${cat}"]`).click()
    await page.fill('textarea[aria-label="Description"]', 'Invoices, refunds, plans and tax')
    await page.click('button:has-text("Save")')
    await page.waitForSelector('text=Invoices, refunds, plans and tax')
    step('category edited inline')

    // New article: its own page, starts as a draft.
    await page.locator('div.group', { has: page.locator(`h3:has(a:text-is("${cat}"))`) }).locator('a:has-text("+ Article")').click()
    await page.waitForURL(/\/kb\/new\?space=\d+/)
    await page.waitForSelector('h1:has-text("New article")')
    await noPopup('new article')
    await page.fill('input[placeholder^="e.g. How to"]', title)
    await page.click('button:has-text("Create draft")')
    await page.waitForURL(/\/kb\/\d+\?edit=1/)
    articleId = Number(page.url().match(/\/kb\/(\d+)/)[1])
    await page.click('.cm-content')
    await page.keyboard.type('Open the invoice and press Refund. Refunds take five days.')
    await page.click('button:has-text("Done")')
    await page.waitForSelector('text=Draft. Your team can read it here')
    const draftArt = (await api(page, 'GET', `/api/kb/pages/${articleId}`)).body.page
    if (draftArt.published_at !== null || !draftArt.body.includes('Refunds take five days')) throw new Error('not a saved draft: ' + JSON.stringify(draftArt))
    let offered = (await api(page, 'GET', `/api/kb/articles?q=${encodeURIComponent('refunds five days')}`)).body.items
    if (offered.some((a) => a.id === articleId)) throw new Error('draft offered in replies')
    if (!(await page.locator(`aside a[href="/kb/${articleId}"]:has-text("Draft")`).count())) throw new Error('sidebar does not mark the draft')
    step('new article page creates a draft; drafts are not offered in replies')

    // Publish.
    await page.click('button:has-text("Publish")')
    await page.waitForSelector('span:text-is("Published")')
    offered = (await api(page, 'GET', `/api/kb/articles?q=${encodeURIComponent('refunds five days')}`)).body.items
    if (!offered.some((a) => a.id === articleId)) throw new Error('published article not offered')
    step('Publish makes it available to the reply editor')

    // Front page: listed under its category; search finds it.
    await page.click('aside a:has-text("All categories")')
    await page.locator('div.group', { has: page.locator(`h3:has(a:text-is("${cat}"))`) }).locator(`a:has-text("${title}")`).waitFor()
    await page.fill('input[aria-label="Search published articles"]', 'refunds five')
    await page.locator(`section a[href="/kb/${articleId}"]`).waitFor()
    step('front page lists it under its category and search finds it')
    await page.fill('input[aria-label="Search published articles"]', '')
    await page.click(`h3 a:text-is("${cat}")`)
    await page.waitForURL(new RegExp(`/kb/c/${spaceId}$`))
    await page.locator(`main a[href="/kb/${articleId}"], a[href="/kb/${articleId}"]:has-text("${title}")`).first().waitFor()
    step('category page lists its articles')

    // History, share link and move are pages.
    for (const [item, path, heading] of [['History', 'history', 'History'], ['Share link', 'share', 'Share link'], ['Move', 'move', 'Move']]) {
      await page.goto(`${BASE}/kb/${articleId}`)
      await page.click('button[aria-label="More"]')
      await page.click(`.card button:has-text("${item}")`)
      await page.waitForURL(new RegExp(`/kb/${articleId}/${path}$`))
      await page.waitForSelector(`h1:has-text("${heading}")`)
      await noPopup(item)
      await page.click(`a:has-text("${title}") >> nth=0`)
      await page.waitForURL(new RegExp(`/kb/${articleId}$`))
    }
    step('history, share link and move open as pages with a way back')

    // Unpublish from the menu.
    await page.click('button[aria-label="More"]')
    await page.click('.card button:has-text("Unpublish")')
    await page.waitForSelector('span:text-is("Draft")')
    step('Unpublish returns it to draft')

    // Phone: the front page fits.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(BASE + '/kb')
    await page.waitForSelector('h1:has-text("Knowledge base")')
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (over > 1) throw new Error('KB front page overflows on phone by ' + over)
    step('front page fits a phone')
  } finally {
    if (articleId) await api(page, 'DELETE', `/api/kb/pages/${articleId}`).catch(() => {})
    if (spaceId) await api(page, 'DELETE', `/api/kb/spaces/${spaceId}`).catch(() => {})
  }
})
