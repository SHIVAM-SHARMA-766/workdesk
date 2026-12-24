// Long task titles keep a board short: a card shows at most three lines (one
// once done), the list table two, and phones get stacked rows instead of a
// table that scrolls sideways. The full title stays in the tooltip.
// Uses its own throwaway board and deletes it.
const { execFileSync } = require('child_process')
const { BASE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('boardtitles', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const stamp = Date.now().toString(36)
  const key = 'EBT' + stamp.slice(-3).toUpperCase().replace(/[^A-Z]/g, 'X')
  const made = await api(page, 'POST', '/api/projects', { key, name: `E2E board titles ${stamp}` })
  if (made.status !== 201) throw new Error('make board: ' + made.status)
  const pid = made.body.id
  try {
    const cols = (await api(page, 'GET', `/api/projects/${pid}/board`)).body.columns
    const long = 'Senior DevOps Engineer at a fintech company in Bengaluru, platform team, Kubernetes and Terraform heavy, remote friendly, referral from a friend ' + stamp
    const open = cols.find((c) => c.category !== 'done'), done = cols.find((c) => c.category === 'done')
    for (const c of [open, done]) {
      const r = await api(page, 'POST', `/api/projects/${pid}/issues`, { title: long, column_id: c.id })
      if (r.status !== 201) throw new Error('make task: ' + r.status)
    }
    await page.goto(`${BASE}/boards/${pid}?sprint=all`)
    await page.waitForSelector('[data-card]')
    const lines = await page.evaluate(() => [...document.querySelectorAll('[data-card] > p[title]')].map((p) => {
      const lh = parseFloat(getComputedStyle(p).lineHeight); return { lines: Math.round(p.getBoundingClientRect().height / lh), full: p.title.length }
    }))
    if (lines.length !== 2) throw new Error('expected 2 cards, got ' + lines.length)
    if (Math.max(...lines.map((l) => l.lines)) > 3) throw new Error('card title runs past 3 lines: ' + JSON.stringify(lines))
    if (lines.some((l) => l.full < long.length)) throw new Error('full title missing from the tooltip')
    const doneLines = await page.locator(`[data-column="${done.id}"] [data-card] > p[title]`).evaluate((p) => Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)))
    if (doneLines !== 1) throw new Error('done card title is ' + doneLines + ' lines')
    step(`cards: open title ${lines.map((l) => l.lines).join('/')} lines max 3, done 1, full title in the tooltip`)

    await page.goto(`${BASE}/boards/${pid}?sprint=all&view=list`)
    const cell = page.locator('table a[title]').first()
    await cell.waitFor()
    const cellLines = await cell.evaluate((a) => Math.round(a.getBoundingClientRect().height / parseFloat(getComputedStyle(a).lineHeight)))
    if (cellLines > 2) throw new Error('list title runs ' + cellLines + ' lines')
    step(`list table: title ${cellLines} line(s), max 2`)

    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForSelector('ul[aria-label=Tasks] li')
    const over = await page.evaluate(() => document.querySelector('ul[aria-label=Tasks]').closest('.overflow-auto, .overflow-y-auto')?.scrollWidth - innerWidth)
    if (over > 1) throw new Error('phone list scrolls sideways by ' + over)
    if (await page.locator('table').isVisible()) throw new Error('phone still shows the table')
    step('phone: stacked rows, no sideways scroll')
  } finally {
    sql(`DELETE FROM projects WHERE id = ${Number(pid)} AND name LIKE 'E2E board titles %'`)
  }
})
