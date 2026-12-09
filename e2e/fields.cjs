// Ticket fields end to end: create a required dropdown in Settings, see it
// on a ticket, be stopped when resolving without it, fill it in, filter the
// list by it, and set Type in bulk.
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

run('fields', async ({ browser, errs, step }) => {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const name = 'E2E Environment ' + Date.now().toString(36).slice(-4)
  let fieldId, ticketId, typeField
  try {
    // Settings: list, then a new field on its own page.
    await page.goto(`${BASE}/settings/ticket-fields`)
    await page.waitForSelector('text=Built in')
    await page.waitForSelector('[data-field] >> text=Type')
    await page.click('a:has-text("New field")')
    await page.waitForURL(/ticket-fields\/new/)
    await page.fill('#fd-label', name)
    await page.fill('#fd-help', 'Where the problem happens')
    await page.click('button:has-text("Paste a list")')
    await page.fill('textarea[aria-label="Choices, one per line"]', 'Production\nStaging\nDev\nstaging')
    await page.click('button:has-text("Add these")')
    const choices = await page.locator('input[aria-label^="Choice "]').evaluateAll((els) => els.map((e) => e.value))
    if (choices.join('|') !== 'Production|Staging|Dev') throw new Error('pasted choices: ' + choices.join('|'))
    await page.click('label:has-text("Required when resolving") input')
    await page.selectOption('aside select#field-0', { label: 'Staging' }) // live preview works
    await page.screenshot({ path: path.join(STATE, 'fields-editor.png'), fullPage: true })
    await page.click('button:has-text("Create field")')
    await page.waitForURL(/ticket-fields\/\d+$/)
    fieldId = Number(page.url().split('/').pop())
    await page.goto(`${BASE}/settings/ticket-fields`)
    await page.waitForSelector(`[data-field="${fieldId}"] >> text=${name}`)
    await page.screenshot({ path: path.join(STATE, 'fields-list.png') })
    step('field created on its own page; shows in the list')

    const fields = (await api(page, 'GET', '/api/ticket-fields')).body.items
    const fd = fields.find((x) => x.id === fieldId)
    typeField = fields.find((x) => x.system_key === 'type')
    const staging = fd.choices.find((c) => c.label === 'Staging').id

    // Ticket page: the field is there; resolving without it is refused.
    const t = (await api(page, 'GET', '/api/tickets?view=inbox&limit=1')).body.items[0]
    ticketId = t.id
    await page.goto(`${BASE}/tickets/${t.id}`)
    await page.waitForSelector(`[data-ticket-field="${fieldId}"]`)
    await page.waitForSelector(`[data-ticket-field="${typeField.id}"]`)
    await page.selectOption('#prop-status', 'resolved')
    await page.waitForSelector('text=Required to resolve this ticket.')
    await page.waitForSelector(`[role=alert] >> text=Fill in ${name}`)
    await page.click('section[aria-label=Properties] button:has-text("Update")')
    await page.waitForSelector(`text=/Fill in ${name} before resolving/`)
    step('resolving without the required field is refused and explained')
    await page.selectOption(`#field-${fieldId}`, staging)
    await page.selectOption(`#field-${typeField.id}`, 'incident')
    await page.click('section[aria-label=Properties] button:has-text("Update")')
    await page.waitForFunction(async ([id, fid]) => {
      const r = await (await fetch(`/api/tickets/${id}?peek=1`)).json()
      return r.ticket.status === 'resolved' && r.ticket.fields[String(fid)]
    }, [t.id, fieldId])
    await page.screenshot({ path: path.join(STATE, 'fields-ticket.png') })
    step('filled in and resolved; Type set')

    // Filters: the field is in the panel; filtering finds the ticket.
    await page.goto(`${BASE}/tickets?view=all`)
    if (!(await page.locator('aside[aria-label=Filters]').count())) await page.click('button:has-text("Filters")')
    await page.click(`aside[aria-label=Filters] button[aria-label="${name}"]`)
    await page.click(`[role=listbox] button[role=option]:has-text("Staging")`)
    await page.click('aside[aria-label=Filters] button:has-text("Apply")')
    await page.waitForURL(new RegExp(`f${fieldId}=`))
    await page.waitForSelector(`li[data-ticket="${t.id}"]`)
    await page.waitForSelector(`text=${name}: Staging`)
    await page.screenshot({ path: path.join(STATE, 'fields-filter.png') })
    step('list filtered by the field, with a chip')

    // Bulk: set Type, badge shows on the card.
    await page.goto(`${BASE}/tickets?view=all&f${fieldId}=${staging}`)
    await page.locator(`input[aria-label="Select ticket ${t.id}"]`).check()
    await page.selectOption('select[aria-label="Set type"]', 'question')
    await page.waitForSelector(`li[data-ticket="${t.id}"] >> text=Question`)
    step('bulk Type set; badge on the card')
  } finally {
    if (ticketId) await api(page, 'PATCH', `/api/tickets/${ticketId}`, { status: 'open', fields: typeField ? { [String(typeField.id)]: null } : {} })
    if (fieldId) await api(page, 'DELETE', `/api/ticket-fields/${fieldId}`)
  }
})
