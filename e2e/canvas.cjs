// Canvas thumbnails: a drawing saved without one (as import and the API do)
// gets its picture drawn by the list and stored with the page version it
// shows; a later change marks it stale and the list (or the editor, on open)
// draws it again. An empty drawing says so instead of a blank card.
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

// Partial elements on purpose: thumbnails restore them like the editor does.
const box = (id, x, y, label) => [
  { id, type: 'rectangle', x, y, width: 160, height: 70, strokeColor: '#1e1e1e', backgroundColor: '#a5d8ff', fillStyle: 'solid', roughness: 0, version: 1 },
  { id: id + 't', type: 'text', x: x + 20, y: y + 22, width: 120, height: 25, text: label, originalText: label, fontSize: 20, fontFamily: 2, version: 1 },
]

run('canvas', async ({ browser, errs, step }) => {
  const tag = crypto.randomBytes(3).toString('hex')
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const made = []
  const draw = async (title, elements) => {
    const r = await api(page, 'POST', '/api/drawings', { title, mode: 'clean', scene: { elements, appState: {} } })
    if (r.status !== 201 && r.status !== 200) throw new Error('create ' + JSON.stringify(r))
    made.push(r.body.id)
    return r.body
  }
  const meta = async (id) => (await api(page, 'GET', `/api/drawings/${id}`)).body
  const settled = async (id) => {
    for (let i = 0; i < 40; i++) {
      const d = await meta(id)
      if (d.has_thumb && !d.thumb_stale) return d
      await page.waitForTimeout(250)
    }
    throw new Error(`thumbnail of ${id} still stale`)
  }
  try {
    const full = await draw(`E2E thumbs ${tag}`, [...box('a', 0, 0, 'Web tier'), ...box('b', 260, 0, 'Database')])
    const empty = await draw(`E2E empty ${tag}`, [])
    let d = await meta(full.id)
    if (d.has_thumb || !d.thumb_stale || d.empty) throw new Error('new drawing ' + JSON.stringify(d))
    if (!(await meta(empty.id)).empty || (await meta(empty.id)).thumb_stale) throw new Error('empty drawing flags')
    step('a drawing saved without a picture is stale; an empty one needs none')

    await page.goto(`${BASE}/canvas`)
    await page.fill('input[placeholder="Search titles and text in drawings"]', tag)
    const card = (title) => page.locator(`.card:has(p:text-is("${title}"))`)
    const img = card(full.title).locator('img[data-thumb=fresh]')
    await img.waitFor()
    await page.waitForFunction((el) => el.complete && el.naturalWidth > 100, await img.elementHandle())
    await card(empty.title).locator('text=Empty drawing').waitFor()
    d = await settled(full.id)
    await page.screenshot({ path: path.join(STATE, 'canvas-thumbs.png') })
    step('the list draws the missing picture, shows it at once and stores it with the page version')

    await page.reload()
    await page.fill('input[placeholder="Search titles and text in drawings"]', tag)
    await card(full.title).locator('img[data-thumb=saved]').waitFor()
    step('next visit shows the stored picture without redrawing')

    // A change elsewhere (another tab, the API) makes the picture stale.
    const pg = d.pages[0]
    const up = await api(page, 'PATCH', `/api/drawing-pages/${pg.id}`, { version: pg.version, scene: { elements: [...box('a', 0, 0, 'Web tier'), ...box('c', 0, 140, 'Queue')], appState: {} } })
    if (up.status !== 200) throw new Error('patch ' + JSON.stringify(up))
    if (!(await meta(full.id)).thumb_stale) throw new Error('not stale after change')
    await page.reload()
    await page.fill('input[placeholder="Search titles and text in drawings"]', tag)
    await card(full.title).locator('img[data-thumb=fresh]').waitFor()
    d = await settled(full.id)
    step('a changed first page marks the picture stale and the list redraws it')

    // The editor redraws a stale picture on open too.
    const up2 = await api(page, 'PATCH', `/api/drawing-pages/${pg.id}`, { version: d.pages[0].version, scene: { elements: box('a', 0, 0, 'Only one'), appState: {} } })
    if (up2.status !== 200) throw new Error('patch 2')
    await page.goto(`${BASE}/canvas/${full.id}`)
    await page.waitForSelector('.excalidraw')
    d = await settled(full.id)
    if (d.pages[0].version !== up2.body.version) throw new Error('editor picture version')
    step('opening the editor redraws a stale picture')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${BASE}/canvas`)
    await page.fill('input[placeholder="Search titles and text in drawings"]', tag)
    await card(full.title).locator('img').waitFor()
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (over > 1) throw new Error('phone overflow ' + over)
    step('phone layout')
  } finally {
    for (const id of made) await api(page, 'DELETE', `/api/drawings/${id}`)
  }
})
