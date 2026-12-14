// Organisation basics: a logo (saved as soon as it is picked) shows in the
// sidebar and on the sign-in page; the workspace time zone decides where
// report days start; the sender name for workspace mail is previewed. Every
// setting is put back at the end. No mail is sent.
const zlib = require('zlib')
const { BASE, signIn, api, run } = require('./lib.cjs')

// A small valid PNG (16x16, one colour), made here so no file is needed.
function png() {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) } return ~c >>> 0 }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8; ihdr[9] = 2
  const rows = Buffer.concat(Array.from({ length: 16 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(48, 0x4f)])))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

run('org', async ({ browser, errs, step }) => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const before = (await api(page, 'GET', '/api/settings')).body
  // Keep the current logo's bytes so it can be put back.
  const oldLogo = before.logo ? await page.evaluate(async () => Array.from(new Uint8Array(await (await fetch('/api/branding/logo')).arrayBuffer()))) : null
  try {
    await page.goto(BASE + '/settings/organisation')
    await page.setInputFiles('input[aria-label="Logo file"]', { name: 'logo.png', mimeType: 'image/png', buffer: png() })
    await page.waitForSelector('img[alt="Current logo"]')
    await page.waitForSelector('aside img[src^="/api/branding/logo"]')
    await page.setInputFiles('input[aria-label="Logo file"]', { name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') })
    await page.waitForSelector('[role=alert] >> text=Use a PNG, JPEG or WebP image.')
    step('logo saved on pick, shown in the sidebar at once; an SVG is refused')

    const guest = await (await browser.newContext({ viewport: { width: 1000, height: 800 } })).newPage()
    await guest.goto(BASE + '/login')
    await guest.waitForSelector(`img[src^="/api/branding/logo"]`)
    await guest.waitForSelector(`text=${before.org_name || 'workdesk'}`)
    await guest.context().close()
    step('the sign-in page shows the logo and company name')

    // Sender name: preview, and characters that could break the header are dropped.
    await page.fill('#org-from', 'E2E "Desk" <Team>')
    if ((await page.inputValue('#org-from')) !== 'E2E Desk Team') throw new Error('sender not cleaned: ' + await page.inputValue('#org-from'))
    await page.waitForSelector('text=arrive as E2E Desk Team <')
    // Time zone.
    await page.selectOption('#org-zone', 'Pacific/Auckland')
    await page.click('button:has-text("Save changes")')
    await page.waitForSelector('[role=status] >> text=Saved')
    const now = (await api(page, 'GET', '/api/settings')).body
    if (now.timezone !== 'Pacific/Auckland' || now.system_from_name !== 'E2E Desk Team') throw new Error('saved ' + JSON.stringify(now))
    step('sender name previewed and saved; time zone saved')

    const asked = page.waitForRequest((r) => r.url().includes('/api/reports/'))
    await page.goto(BASE + '/reports')
    await page.waitForSelector('text=in Pacific/Auckland (the workspace time zone)')
    const tz = (await asked).url()
    if (!tz.includes('tz=Pacific%2FAuckland')) throw new Error('reports not asked in the workspace zone: ' + tz)
    step('reports count days in the workspace time zone')

    if ((await api(page, 'PATCH', '/api/settings', { timezone: 'Mars/Base' })).status !== 400) throw new Error('bad zone accepted')
    if ((await api(page, 'PATCH', '/api/settings', { system_from_name: 'x\r\nBcc: a@b.c' })).status !== 400) throw new Error('header injection accepted')
    step('unknown zones and header tricks refused')

    await page.goto(BASE + '/settings/organisation')
    await page.click('button:has-text("Remove")')
    await page.click('button:has-text("Remove the logo?")')
    await page.waitForSelector('img[alt="No logo yet"]')
    await page.waitForSelector('aside img[src="/favicon.svg"]')
    step('removing the logo brings the default mark back')

    await page.setViewportSize({ width: 390, height: 844 })
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (over > 1) throw new Error('phone overflow ' + over)
    step('phone layout')
  } finally {
    await api(page, 'PATCH', '/api/settings', { timezone: before.timezone ?? '', system_from_name: before.system_from_name ?? '' })
    if (oldLogo) {
      await page.evaluate(async (bytes) => fetch('/api/settings/logo', { method: 'PUT', body: new Uint8Array(bytes), credentials: 'same-origin', headers: { 'Content-Type': 'image/png', 'X-Workdesk': '1' } }), oldLogo)
    } else {
      await api(page, 'DELETE', '/api/settings/logo')
    }
  }
})
