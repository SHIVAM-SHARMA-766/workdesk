// Audit log: a tag is created, renamed and deleted; the admin finds all
// three on Settings → Audit log by searching, narrows to deletions in
// Ticket setup, opens the details, and downloads the same rows as CSV.
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('audit', async ({ browser, errs, step }) => {
  const tag = 'e2e-audit-' + crypto.randomBytes(3).toString('hex')
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)

  const made = await api(page, 'POST', '/api/tags', { name: tag, color: '#0ea5e9' })
  if (made.status !== 201 && made.status !== 200) throw new Error('tag ' + JSON.stringify(made))
  const id = made.body.id
  if ((await api(page, 'PATCH', `/api/tags/${id}`, { name: tag + '-x', color: '#f97316' })).status !== 200) throw new Error('rename')
  if ((await api(page, 'DELETE', `/api/tags/${id}`)).status !== 204) throw new Error('delete')
  step(`tag ${tag} created, renamed and deleted`)

  await page.goto(`${BASE}/settings`)
  await page.click('a:has-text("Audit log")')
  await page.waitForURL(/\/settings\/audit-log/)
  await page.fill('input[placeholder^="Search items"]', tag)
  await page.waitForURL(new RegExp(`q=${tag}`))
  const rows = page.locator('ol[aria-label="Audit log"] li[data-audit]')
  await page.waitForFunction(() => document.querySelectorAll('ol[aria-label="Audit log"] li[data-audit]').length === 3)
  const texts = await rows.allTextContents()
  if (!/deleted tag\s*e2e-audit-\w+-x/.test(texts[0]) || !/changed tag\s*e2e-audit-\w+-x/.test(texts[1]) || !/created tag\s*e2e-audit-[0-9a-f]+Ticket/.test(texts[2])) throw new Error('rows ' + JSON.stringify(texts))
  step('search finds the three events, newest first, each with the name the tag had then')

  await page.selectOption('select[aria-label=Area]', { label: 'Ticket setup' })
  await page.selectOption('select[aria-label=Action]', 'deleted')
  await page.waitForFunction(() => document.querySelectorAll('ol[aria-label="Audit log"] li[data-audit]').length === 1)
  await rows.first().locator('button').first().click()
  await page.waitForSelector('[aria-label="Event details"] >> text=show only their events')
  await page.screenshot({ path: path.join(STATE, 'audit.png'), fullPage: true })
  step('Ticket setup + Deleted leaves the deletion; its details open in place')

  const csv = await page.evaluate(async () => {
    const href = document.querySelector('a[href^="/api/audit/export"]').getAttribute('href')
    const r = await fetch(href, { credentials: 'same-origin' })
    return { status: r.status, type: r.headers.get('content-type'), body: await r.text() }
  })
  const lines = csv.body.trim().split('\n')
  if (csv.status !== 200 || !csv.type.startsWith('text/csv') || lines.length !== 2 || !lines[0].startsWith('Time (UTC),Person,IP,Area') || !lines[1].includes(',tag,') || !lines[1].includes(',deleted,')) throw new Error('csv ' + JSON.stringify(csv))
  const recorded = (await api(page, 'GET', '/api/audit?action=audit_exported&limit=1')).body.items[0]
  if (!recorded || !String(recorded.data.filters).includes(tag)) throw new Error('export not recorded ' + JSON.stringify(recorded))
  step('Export CSV gives the same row, and the download is itself in the log')

  // Phone: filters stack, rows stay readable.
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
  phone.on('pageerror', (e) => errs.push('phone: ' + e.message))
  await phone.goto(`${BASE}/settings/audit-log?q=${tag}`)
  await phone.waitForSelector('ol[aria-label="Audit log"] li[data-audit]')
  await phone.screenshot({ path: path.join(STATE, 'audit-phone.png'), fullPage: true })
  step('phone layout')
})
