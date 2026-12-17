// Page headers: every section's own page has the same title row, and every
// page reached from inside a section has the breadcrumb, icon and title. On
// the create and merge pages the main button stays in sight at the bottom.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('headers', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 800 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const look = (p) => p.evaluate(() => {
    const h = document.querySelector('main h1') ?? document.querySelector('h1'), cs = getComputedStyle(h)
    return { text: h.textContent, size: cs.fontSize, weight: cs.fontWeight, top: Math.round(h.getBoundingClientRect().top), crumbs: !!document.querySelector('nav[aria-label=Breadcrumb]'),
      over: document.documentElement.scrollWidth - document.documentElement.clientWidth }
  })
  // Real tickets, not another check's throwaway ones (they may be deleted while this runs).
  const tickets = (await api(page, 'GET', '/api/tickets?view=all&limit=100')).body.items.filter((t) => !t.requester_email.endsWith('@example.invalid')).slice(0, 2).map((t) => t.id)
  const tree = (await api(page, 'GET', '/api/kb/overview')).body
  const own = ['/', '/reports', '/boards', '/canvas', '/notifications', '/search', '/kb', '/settings']
  const inner = ['/tickets/new', `/tickets/merge?ids=${tickets.join(',')}`, '/contacts/people/new', '/kb/new', ...(tree.categories?.[0] ? [`/kb/c/${tree.categories[0].id}`] : [])]
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage()
  phone.on('pageerror', (e) => errs.push('phone: ' + e.message))
  for (const [p, name, size] of [[page, 'desktop', '24px'], [phone, 'phone', '20px']]) {
    const tops = []
    for (const url of [...own, ...inner]) {
      await p.goto(BASE + url)
      await p.waitForSelector('h1')
      await p.waitForTimeout(400)
      const h = await look(p)
      if (h.size !== size || h.weight !== '600') throw new Error(`${name} ${url}: title is ${h.size}/${h.weight}, not ${size}/600`)
      if (h.crumbs !== inner.includes(url)) throw new Error(`${name} ${url}: breadcrumb ${h.crumbs ? 'not expected' : 'missing'}`)
      if (h.over > 1) throw new Error(`${name} ${url} scrolls sideways by ${h.over}px`)
      // On a phone the knowledge base has its own bar above the title.
      if (own.includes(url) && !(p === phone && url === '/kb')) tops.push([url, h.top])
      await p.screenshot({ path: path.join(STATE, `header-${name}-${url.replace(/\?.*/, '').replace(/\W+/g, '_')}.png`) })
    }
    const ys = tops.map((t) => t[1])
    if (Math.max(...ys) - Math.min(...ys) > 10) throw new Error(`${name}: titles at different heights ${JSON.stringify(tops)}`)
    for (const [url, btn] of [['/tickets/new', 'button:text-is("Send")'], [inner[1], 'button:has-text("Merge 2 tickets")']]) {
      await p.goto(BASE + url)
      const b = p.locator(btn)
      await b.waitFor()
      const box = await b.boundingBox(), h = p.viewportSize().height
      if (box.y + box.height > h) throw new Error(`${name} ${url}: the main button is off the screen`)
    }
    step(`${name}: one title style, breadcrumbs only inside a section, main button in sight`)
  }
})
