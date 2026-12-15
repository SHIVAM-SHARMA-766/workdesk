// The notifications page: the bell in the top bar shows you are there, the
// All / Unread filter uses the brand colour and lives in the URL, and the
// empty state's "your profile" is a link that lands on the notification
// preferences. Read-only: the empty list is a mocked response.
const { BASE, signIn, run } = require('./lib.cjs')

run('notifications', async ({ browser, errs, step }) => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)

  await page.goto(`${BASE}/notifications`)
  await page.waitForSelector('h1:has-text("Notifications")')
  const bell = page.locator('header a[href="/notifications"]')
  if ((await bell.getAttribute('aria-current')) !== 'page') throw new Error('bell not marked as the current page')
  await page.goto(`${BASE}/`)
  if (await page.locator('header a[href="/notifications"][aria-current]').count()) throw new Error('bell marked current away from the page')
  step('the top-bar bell shows when you are on Notifications')

  await page.goto(`${BASE}/notifications`)
  await page.click('[role="tablist"][aria-label="Show"] [role="tab"]:has-text("Unread")')
  await page.waitForURL(/show=unread/)
  // The address changes a moment before the page redraws: wait for the tab.
  const sel = page.locator('[aria-label="Show"] [role="tab"][aria-selected="true"]:has-text("Unread")')
  await sel.waitFor()
  const cls = await sel.getAttribute('class')
  if (cls.includes('bg-zinc-900') || !cls.includes('brand')) throw new Error(`selected filter colour: ${cls}`)
  await page.reload()
  await page.waitForSelector('[aria-label="Show"] [role="tab"][aria-selected="true"]:has-text("Unread")')
  step('All / Unread in the brand colour, kept in the URL')

  await page.route('**/api/notifications?unread=1', (r) => r.fulfill({ json: { items: [] } }))
  await page.reload()
  await page.click('a:has-text("your profile")')
  await page.waitForURL(/\/settings\/profile#notifications$/)
  const prefs = page.locator('section#notifications')
  await prefs.waitFor()
  await page.waitForTimeout(400)
  const box = await prefs.boundingBox()
  if (!box || box.y > 900 || box.y + box.height < 0) throw new Error('preferences not scrolled into view')
  step('"your profile" links to the notification preferences')
})
