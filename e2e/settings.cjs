// Settings pages say each thing once: the line under the title, the tips and
// the page itself never repeat each other's words. Runs on every page in the
// settings list, and on the list pages again with nothing in them and with
// something in them. Also: deleting a tag asks first.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const N = 4 // this many words in a row, in two places, is a repeat
const words = (t) => t.toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9{}.]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter(Boolean)
const grams = (lines) => new Set(lines.flatMap((l) => { const w = words(l); return w.slice(0, Math.max(0, w.length - N + 1)).map((_, i) => w.slice(i, i + N).join(' ')) }))

run('settings', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage()
  phone.on('pageerror', (e) => errs.push('phone: ' + e.message))

  const repeats = []
  const none = () => { if (repeats.length) throw new Error(repeats.join('; ')) }
  const check = async (key, name) => {
    await page.goto(`${BASE}/settings/${key}`)
    await page.waitForSelector('h1')
    // Loaded means: no “Loading…”, and the text stopped changing.
    await page.waitForFunction(() => {
      const t = document.querySelector('main').innerText, w = window
      if (t !== w.__last) { w.__last = t; w.__since = Date.now() }
      return !t.includes('Loading…') && Date.now() - w.__since > 700
    }, null, { polling: 100 })
    const t = await page.evaluate(() => {
      const head = document.querySelector('main header:has(h1)') ?? document.querySelector('h1').closest('header')
      const root = head.parentElement, help = root.querySelector('details')
      if (help) help.open = true
      const lines = (el) => (el ? el.innerText.split('\n').map((s) => s.trim()).filter(Boolean) : [])
      const body = [...root.children].filter((c) => c !== head && c !== help && c.tagName !== 'NAV').flatMap(lines)
      return { head: lines(head), help: lines(help), body, over: document.documentElement.scrollWidth - document.documentElement.clientWidth }
    })
    if (t.head.length > 2) throw new Error(`${name}: more than a title and one line at the top: ${t.head.join(' | ')}`)
    const parts = [['top', grams(t.head)], ['tips', grams(t.help)], ['page', grams(t.body)]]
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
      const same = [...parts[i][1]].filter((g) => parts[j][1].has(g))
      if (same.length) repeats.push(`${name}: ${parts[i][0]} and ${parts[j][0]} both say “${same[0]}”`)
    }
    await page.screenshot({ path: path.join(STATE, `settings-${name.replace(/\W+/g, '_')}.png`) })
  }

  await page.goto(BASE + '/settings/tags')
  await page.waitForSelector('nav[aria-label="Settings areas"] a[href="/settings/tags"]')
  const keys = await page.$$eval('nav[aria-label="Settings areas"] a[href^="/settings/"]', (as) => [...new Set(as.map((a) => a.getAttribute('href').split('/')[2]))])
  if (keys.length < 15) throw new Error(`only ${keys.length} settings pages found`)
  for (const k of [...keys, 'profile', 'security', 'shortcuts']) await check(k, k)
  none()
  step(`${keys.length + 3} pages: nothing said twice`)

  // The list pages again, empty and filled, whatever this workspace has.
  const now = '2026-01-05T10:00:00Z'
  const stub = {
    teams: ['**/api/teams', [], [{ id: 1, name: 'L1 support', color: '#6366f1', description: 'First line', members: [], lead_id: null, project_ids: [], group_ids: [], available: 0, open_tickets: 3, unassigned: 1 }]],
    templates: ['**/api/reply-templates', [], [{ id: 1, name: 'Hello', body: 'Hi there', created_at: now }]],
    tags: ['**/api/tags', [], [{ id: 1, name: 'invoice', color: '#6366f1', created_at: now }]],
  }
  for (const [key, [url, ...states]] of Object.entries(stub)) for (const items of states) {
    await page.route(url, (r) => r.fulfill({ json: { items } }))
    await check(key, `${key} ${items.length ? 'filled' : 'empty'}`)
    await page.unroute(url)
  }
  for (const active of [false, true]) {
    await page.route('**/api/calendar/feed', (r) => r.fulfill({ json: { active, created_at: active ? now : null, last_used_at: null } }))
    await check('calendar-feed', `calendar feed ${active ? 'on' : 'off'}`)
    await page.unroute('**/api/calendar/feed')
  }
  none()
  step('teams, templates, tags and the calendar feed: same when empty and when filled')

  for (const k of ['teams', 'customer-notifications', 'calendar-feed', 'tags', 'templates']) {
    await phone.goto(`${BASE}/settings/${k}`)
    await phone.waitForSelector('h1')
    await phone.waitForTimeout(500)
    const over = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (over > 1) throw new Error(`phone ${k} scrolls sideways by ${over}px`)
    await phone.screenshot({ path: path.join(STATE, `settings-phone-${k}.png`) })
  }
  step('phone: no sideways scroll')

  const name = `e2e-tag-${Date.now()}`
  const tag = (await api(page, 'POST', '/api/tags', { name, color: '#6366f1' })).body
  const has = async () => (await api(page, 'GET', '/api/tags')).body.items.some((t) => t.id === tag.id)
  try {
    await phone.goto(BASE + '/settings/tags')
    await phone.getByRole('button', { name: `Delete ${name}` }).click()
    const sure = phone.getByRole('button', { name: 'Delete and take it off everything?' })
    await sure.waitFor()
    const b = await sure.boundingBox()
    if (b.x + b.width > 390) throw new Error('the confirm button runs off the phone screen')
    if (!(await has())) throw new Error('one click deleted the tag')
    await sure.click()
    await phone.getByText(name).waitFor({ state: 'detached' })
    if (await has()) throw new Error('the tag is still there after confirming')
  } finally {
    if (await has()) await api(page, 'DELETE', `/api/tags/${tag.id}`)
  }
  step('deleting a tag asks first')
})
