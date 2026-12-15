// Data export: the owner opens Settings → Team → Data export, sees what an
// export holds and leaves out, starts one with files, watches it finish,
// downloads the zip (README, manifest, tickets.csv, data/*.jsonl, no
// secrets), finds the download in the audit log, and deletes the export.
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('export', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)

  await page.goto(`${BASE}/settings`)
  await page.click('a:has-text("Data export")')
  await page.waitForURL(/\/settings\/data-export$/)
  await page.waitForSelector('text=What an export holds')
  await page.waitForSelector('text=Never in an export')
  await page.waitForSelector('text=Other people\'s private journal pages')
  const box = page.locator('label:has-text("Include files") input[type=checkbox]')
  if (!(await box.isChecked())) throw new Error('files not on by default')
  await page.screenshot({ path: path.join(STATE, 'export-page.png'), fullPage: true })
  const top = async (sel) => (await page.locator(sel).boundingBox()).y
  if ((await top('button:has-text("Start export")')) > (await top('#ex-holds'))) throw new Error('Start export is below the explainer')
  step('the page says what an export holds and what it never does')

  await page.click('button:has-text("Start export")')
  await page.waitForSelector('[role=progressbar][aria-label="Export progress"]', { timeout: 5000 }).catch(() => {}) // may finish first
  const row = page.locator('ul[aria-label="Data exports"] li[data-export]').first()
  await row.locator('text=Ready').waitFor({ timeout: 120000 })
  const id = Number(await row.getAttribute('data-export'))
  await page.waitForSelector('button:has-text("Start export")')
  const text = await row.textContent()
  if (!/with files/.test(text) || !/Expires in 7 days/.test(text) || !/not downloaded yet/.test(text)) throw new Error('row ' + text)
  await page.screenshot({ path: path.join(STATE, 'export-ready.png'), fullPage: true })
  step(`export #${id} made in the background and ready`)

  const [dl] = await Promise.all([page.waitForEvent('download'), row.locator('a:has-text("Download")').click()])
  const file = path.join(STATE, 'export.zip')
  await dl.saveAs(file)
  if (!/^workdesk-export-\d{4}-\d\d-\d\d-\d+\.zip$/.test(dl.suggestedFilename())) throw new Error('name ' + dl.suggestedFilename())
  const list = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).split('\n')
  for (const want of ['README.txt', 'manifest.json', 'tickets.csv', 'data/tickets.jsonl', 'data/messages.jsonl', 'data/users.jsonl']) {
    if (!list.some((l) => l.endsWith('/' + want))) throw new Error('missing ' + want)
  }
  if (list.some((l) => /data\/(sessions|user_tokens|recovery_codes)\.jsonl$/.test(l))) throw new Error('secret table in the zip')
  const users = execFileSync('unzip', ['-p', file, list.find((l) => l.endsWith('/data/users.jsonl'))], { encoding: 'utf8' })
  if (/password_hash|totp_secret/.test(users)) throw new Error('secrets in users.jsonl')
  const man = JSON.parse(execFileSync('unzip', ['-p', file, list.find((l) => l.endsWith('/manifest.json'))], { encoding: 'utf8' }))
  if (man.format !== 'workdesk-export' || !man.tables.tickets || !man.files_included) throw new Error('manifest ' + JSON.stringify(man).slice(0, 200))
  await page.waitForSelector(`li[data-export="${id}"] >> text=downloaded once`)
  step(`downloaded (${(fs.statSync(file).size / 1024).toFixed(0)} KB): README, manifest, tickets.csv, every table, no secrets`)

  await page.goto(`${BASE}/settings/audit-log?area=export`)
  await page.waitForSelector(`ol[aria-label="Audit log"] li[data-audit] >> text=downloaded data export`)
  await page.waitForSelector(`ol[aria-label="Audit log"] li[data-audit] >> text=started data export`)
  step('the audit log shows it was started and downloaded')

  await page.goto(`${BASE}/settings/data-export`)
  const del = page.locator(`li[data-export="${id}"] [aria-label="Delete export ${id}"]`)
  await del.click()
  await page.click(`li[data-export="${id}"] button:has-text("Delete for good?")`)
  await page.waitForSelector(`li[data-export="${id}"]`, { state: 'detached' })
  if ((await api(page, 'GET', `/api/data-exports/${id}`)).status !== 404) throw new Error('still there')
  fs.rmSync(file, { force: true })
  step('deleted in two steps')

  const phone = page
  await phone.setViewportSize({ width: 390, height: 844 })
  await phone.goto(`${BASE}/settings/data-export`)
  await phone.waitForSelector('text=What an export holds')
  const start = await phone.locator('button:has-text("Start export")').boundingBox()
  if (start.y + start.height > 780) throw new Error('phone: Start export is off the first screen at ' + start.y)
  const over = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  if (over > 1) throw new Error('phone overflow ' + over)
  await phone.screenshot({ path: path.join(STATE, 'export-phone.png'), fullPage: true })
  step('phone layout')
})
