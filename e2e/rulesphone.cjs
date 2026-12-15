// The rules list on a phone: the trigger is one list, a rule's name and text
// have the card's width, and its actions open as a labelled row in the card.
// Uses its own switched-off "time" rules (they never run) and deletes them.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('rulesphone', async ({ browser, errs, step }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const stamp = Date.now().toString(36)
  const list = async () => (await api(page, 'GET', '/api/automation-rules')).body.items
  const mine = async () => (await list()).filter((r) => r.name.includes(stamp))
  const before = (await list()).filter((r) => !r.name.includes(stamp)).map((r) => [r.id, r.position])
  const names = [`E2E close resolved tickets nobody has answered ${stamp}`, `E2E second rule ${stamp}`]
  try {
    for (const [i, name] of names.entries()) {
      const r = await api(page, 'POST', '/api/automation-rules', { name, enabled: false, position: 1000 + i, mailbox_id: null, match_any: false, trigger: 'time', events: [], performer: 'any',
        conditions: [{ field: 'status', op: 'is', value: 'resolved' }, { field: 'status_hours', op: 'gt', value: '8760' }], actions: [{ type: 'set_status', value: 'closed' }], stop: false })
      if (r.status !== 201) throw new Error('make rule: ' + r.status + JSON.stringify(r.body))
    }
    const ids = (await mine()).map((r) => r.id)

    await page.goto(`${BASE}/settings/rules?trigger=time`)
    await page.waitForSelector(`button[aria-label="Duplicate ${names[0]}"]`)
    if (await page.locator('select[aria-label="Rule trigger"]').isVisible()) throw new Error('phone list shown on a desktop')
    step('desktop keeps its tabs and icon buttons')

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await ctx.storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    await phone.goto(`${BASE}/settings/rules`)
    await phone.selectOption('select[aria-label="Rule trigger"]', 'time')
    await phone.waitForURL(/trigger=time/)
    const card = (id) => phone.locator(`[data-rule="${id}"]`)
    await card(ids[0]).waitFor()
    if (await phone.locator('[role=tablist][aria-label="Rule triggers"]').isVisible()) throw new Error('tabs still shown')
    if (await phone.locator(`button[aria-label="Duplicate ${names[0]}"]`).isVisible()) throw new Error('icon buttons still shown')
    const w = await card(ids[0]).evaluate((el) => [...el.querySelectorAll('p')].find((p) => p.textContent.startsWith('Then')).getBoundingClientRect().width / el.clientWidth)
    if (w < 0.85) throw new Error(`rule text uses only ${Math.round(w * 100)}% of the card`)
    const apart = await card(ids[0]).evaluate((el) => el.querySelector('a').getBoundingClientRect().right <= el.querySelector('label').getBoundingClientRect().left)
    if (!apart) throw new Error('the name runs under the switch')
    step('phone: one trigger list, full-width text, the name clear of the switch')

    await phone.click(`button[aria-label="More for ${names[0]}"]`)
    const acts = phone.locator(`[role=group][aria-label="Actions for ${names[0]}"]`)
    for (const t of ['Edit', 'Run earlier', 'Run later', 'Duplicate', 'Delete']) await acts.locator(`text="${t}"`).waitFor()
    const over = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    if (over > 1) throw new Error(`page scrolls sideways by ${over}px`)
    await phone.screenshot({ path: path.join(STATE, 'rules-phone.png') })
    await acts.locator('button:has-text("Run later")').click()
    await phone.waitForFunction(([a, b]) => {
      const o = [...document.querySelectorAll('[data-rule]')].map((e) => Number(e.dataset.rule))
      return o.indexOf(a) > o.indexOf(b)
    }, ids)
    step('phone: More shows labelled actions in the card; Run later moves the rule')

    await acts.locator('button:has-text("Delete")').click()
    await acts.locator('button:has-text("Delete this rule?")').click()
    await card(ids[0]).waitFor({ state: 'detached' })
    if ((await mine()).length !== 1) throw new Error('rule not deleted')
    step('phone: delete asks in place')
  } finally {
    for (const r of await mine()) await api(page, 'DELETE', `/api/automation-rules/${r.id}`)
    // Moving renumbers the list: put the others back where they were.
    for (const [id, position] of before) {
      const r = (await list()).find((x) => x.id === id)
      if (r && r.position !== position) await api(page, 'PATCH', `/api/automation-rules/${id}`, { ...r, position })
    }
  }
})
