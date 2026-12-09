// Reports (WD-6). Read-only: opens every tab, checks that a headline number
// and the tickets it links to agree, changes the period, filters, reads a
// chart with the keyboard, shows a chart as a table and downloads CSVs
// (report data, tickets of the period, the ticket list).
const fs = require('fs')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('reports', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const readDownload = async (click) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), click()])
    const file = path.join(STATE, 'dl-' + dl.suggestedFilename())
    await dl.saveAs(file)
    const text = fs.readFileSync(file, 'utf8')
    fs.unlinkSync(file)
    return { name: dl.suggestedFilename(), text }
  }

  // Overview from the sidebar; the headline matches the API and the tickets it opens.
  await page.click('nav[aria-label=Main] a[href="/reports"]')
  await page.waitForSelector('text=Created and resolved')
  const kpi = page.locator('a:has-text("Tickets created")').first()
  const shown = Number((await kpi.locator('p').nth(1).textContent()).replace(/[^\d]/g, ''))
  const href = await kpi.getAttribute('href')
  const listTotal = (await api(page, 'GET', `/api/tickets${href.slice('/tickets'.length)}&tz=${encodeURIComponent(tz)}&limit=1`)).body
  const total = listTotal.next_cursor ? listTotal.total : listTotal.items.length
  if (total !== shown) throw new Error(`created ${shown} but the linked list has ${total}`)
  await page.screenshot({ path: path.join(STATE, 'reports-overview.png'), fullPage: true })
  step(`overview: ${shown} created, and the linked ticket list agrees`)

  // Read the chart with the keyboard.
  await page.focus('svg[aria-label^="Tickets created and resolved"]')
  await page.keyboard.press('End')
  await page.waitForSelector('[role=status]:has-text("Created")')
  await page.keyboard.press('Escape')
  step('chart reads point by point with the arrow keys')

  // Period: last 90 days.
  await page.click('button[aria-label=Period]')
  await page.click('[role=option]:has-text("Last 90 days")')
  await page.waitForURL(/period=90/)
  await page.waitForSelector('text=/compared with/')
  step('period changes to the last 90 days and says what it compares with')

  // Every tab renders.
  const tabs = [
    ['Volume', 'When tickets arrive'], ['Response & resolution', 'How long the first reply took'],
    ['SLA', /First response target|No ticket in this period had an SLA policy/], ['Agents & groups', 'Groups'], ['Backlog', 'Unresolved over time'],
  ]
  for (const [label, heading] of tabs) {
    await page.click(`nav[aria-label=Reports] button:has-text("${label}")`)
    await page.locator(typeof heading === 'string' ? `h2:text-is("${heading}")` : 'h2', { hasText: heading }).first().waitFor()
    await page.waitForSelector('[role=status]:has-text("Updating")', { state: 'detached' }).catch(() => {})
    await page.screenshot({ path: path.join(STATE, `reports-${label.split(' ')[0].toLowerCase()}.png`), fullPage: true })
  }
  step('volume, response & resolution, SLA, agents & groups and backlog tabs render')

  // Volume: a chart as a table, and its CSV.
  await page.click('nav[aria-label=Reports] button:has-text("Volume")')
  await page.click('button[aria-label="Tickets created and resolved: show as table"]')
  await page.waitForSelector('table th:has-text("Created")')
  const csv = await readDownload(() => page.click('button[aria-label="Tickets created and resolved: download CSV"]'))
  if (!csv.text.startsWith('﻿Period,Created,Resolved') || !/^volume-/.test(csv.name)) throw new Error('report CSV: ' + csv.name + ' ' + csv.text.slice(0, 40))
  step('a chart shows as a table and downloads as CSV')

  // Filter by priority: the request carries it and a chip remains when folded.
  await page.click('button[aria-controls=report-filters]')
  const filtered = page.waitForResponse((r) => r.url().includes('/api/reports/volume') && r.url().includes('priority=high'))
  await page.click('#report-filters button[aria-label=Priority]')
  await page.click('[role=option]:has-text("High")')
  await filtered
  await page.keyboard.press('Escape')
  await page.click('button[aria-controls=report-filters]')
  await page.waitForSelector('button[aria-label="Remove Priority filter"]')
  await page.click('button[aria-label="Remove Priority filter"]')
  await page.waitForURL((u) => !u.searchParams.has('priority'))
  step('filters apply at once and show as removable chips')

  // Tickets of the period as CSV.
  const tickets = await readDownload(() => page.click('a:has-text("Export tickets")'))
  if (!tickets.text.startsWith('ID,Subject,Requester') || !/^tickets-\d{4}-\d\d-\d\d\.csv$/.test(tickets.name)) throw new Error('ticket CSV: ' + tickets.text.slice(0, 40))
  step(`tickets of the period download as CSV (${tickets.text.trim().split('\n').length - 1} rows)`)

  // The ticket list downloads what it shows.
  await page.goto(`${BASE}/tickets?view=all&priority=high`)
  await page.waitForSelector('a[aria-label="Download as CSV"]')
  const list = await readDownload(() => page.click('a[aria-label="Download as CSV"]'))
  const rows = list.text.trim().split('\n').slice(1)
  if (!list.text.startsWith('ID,') || rows.some((r) => !r.includes(',high,'))) throw new Error('list CSV not filtered')
  step(`ticket list downloads its filtered tickets (${rows.length} high priority)`)

  // Phone width: no sideways scrolling of the page itself.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${BASE}/reports?tab=agents`)
  await page.waitForSelector('h2:text-is("Agents")')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  await page.screenshot({ path: path.join(STATE, 'reports-phone.png'), fullPage: true })
  if (overflow > 1) throw new Error(`page scrolls sideways by ${overflow}px on a phone`)
  step('fits a phone screen (wide tables scroll inside their card)')
})
