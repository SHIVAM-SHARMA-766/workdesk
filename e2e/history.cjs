// Communication history on a contact: the email summary, every email with
// them across tickets (received and sent), logged calls and notes, tabs,
// search, reading a whole email in place, "Show older", and the company
// page showing its people's history. Throwaway tickets, messages, contact
// and company are made here and deleted; nothing is emailed.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('history', async ({ browser, errs, step }) => {
  const tok = crypto.randomBytes(4).toString('hex')
  const email = `hist-${tok}@example.invalid`
  const [mb, proj, mbEmail] = sql('SELECT id, coalesce(project_id, 0), email FROM mailboxes ORDER BY id LIMIT 1').split('|')
  const made = { tickets: [], contact: 0, company: 0 }
  const ticket = (subject, daysAgo) => {
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, message_count)
      VALUES (${mb}, '${subject} ${tok}', '${email}', 'Hira Test', 'open', nullif(${proj}, 0), now() - interval '${daysAgo} days', now() - interval '${daysAgo} days', 2) RETURNING id`).split('\n')[0])
    made.tickets.push(id)
    return id
  }
  const msg = (tk, dir, hoursAgo, body) => sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, to_addrs, subject, text_body, sent_at)
    VALUES (${tk}, ${mb}, '${dir}', '${dir === 'in' ? email : mbEmail}', '${dir === 'in' ? 'Hira Test' : 'Support'}',
    '[{"name":"","email":"${dir === 'in' ? mbEmail : email}"}]'::jsonb, 'Re: ${tok}', '${body}', now() - interval '${hoursAgo} hours')`)
  const printer = ticket('Printer jams', 40)
  msg(printer, 'in', 40 * 24, 'The printer jams on page two. Model X200, bought last year.')
  msg(printer, 'out', 40 * 24 - 2, 'Please try the rear tray and tell us how it goes.')
  const invoice = ticket('Invoice wrong', 3)
  msg(invoice, 'in', 72, 'The invoice shows the wrong amount.')
  msg(invoice, 'out', 70, 'We fixed the invoice; a new copy is attached.')
  // Enough older mail to need "Show older" (pages hold 30).
  const bulk = ticket('Weekly report', 60)
  for (let i = 0; i < 30; i++) msg(bulk, 'in', 60 * 24 + i, `Weekly report number ${i}`)
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    const co = await api(page, 'POST', '/api/companies', { name: `E2E Hist Co ${tok}` })
    made.company = co.body.id
    const c = await api(page, 'POST', '/api/contacts', { name: `E2E Hira ${tok}`, emails: [email], company_id: made.company })
    if (c.status !== 201) throw new Error('contact ' + c.status + JSON.stringify(c.body))
    made.contact = c.body.id

    await page.goto(`${BASE}/contacts/people/${made.contact}`)
    const card = page.locator('section[aria-label="Communication history"]')
    await card.locator('[aria-label="Email summary"] >> text=32 in · 2 out').waitFor()
    await card.locator('[aria-label="Email summary"] >> text=3').first().waitFor()
    const first = card.locator('ol[aria-label="Communication history"] > li').first()
    await first.locator(`text=Re: ${tok}`).waitFor()
    if ((await first.getAttribute('data-history')) !== 'out') throw new Error('newest entry should be the sent invoice reply')
    step('summary and newest-first emails across tickets')

    // Log a call: it slots in by time, and can be deleted in two clicks.
    await card.locator('select[aria-label="Entry type"]').selectOption('call')
    await card.locator('input[aria-label="What happened"]').fill(`Called Hira about the invoice ${tok}`)
    await card.locator('button:has-text("Add")').click()
    await first.locator(`text=Called Hira about the invoice ${tok}`).waitFor()
    step('a logged call appears at the top')

    // Tabs and search.
    await card.locator('button[role=tab]:has-text("Notes & calls")').click()
    await card.locator('ol > li[data-history="log"]').first().waitFor()
    if (await card.locator('ol > li[data-history="in"]').count()) throw new Error('emails under Notes & calls')
    await card.locator('button[role=tab]:has-text("Sent")').click()
    await card.locator('ol > li[data-history="out"]').nth(1).waitFor()
    if (await card.locator('ol > li[data-history="in"], ol > li[data-history="log"]').count()) throw new Error('Sent shows other entries')
    await card.locator('button[role=tab]:text-is("All")').click()
    await card.locator('input[aria-label="Search history"]').fill('rear tray')
    await card.locator('ol > li >> text=Please try the rear tray').waitFor()
    for (let i = 0; i < 30 && (await card.locator('ol > li').count()) !== 1; i++) await page.waitForTimeout(100)
    if ((await card.locator('ol > li').count()) !== 1) throw new Error('search should leave one entry')
    step('tabs and search narrow the history')

    // Read the whole email in place.
    await card.locator('ol > li button:has-text("Read email")').click()
    await card.locator('[aria-label="Email"] >> text=Please try the rear tray and tell us how it goes.').waitFor()
    await card.locator('ol > li button:has-text("Hide email")').click()
    await card.locator('input[aria-label="Search history"]').fill('')
    step('a whole email opens in place')

    // Show older pages in the rest.
    await card.locator('ol > li').nth(29).waitFor()
    await card.locator('button:has-text("Show older")').click()
    await card.locator('ol > li >> text=Weekly report number 29').waitFor()
    if (await card.locator('button:has-text("Show older")').count()) throw new Error('Show older stays after the last page')
    if ((await card.locator('ol > li').count()) !== 35) throw new Error('expected 35 entries, got ' + await card.locator('ol > li').count())
    await page.screenshot({ path: path.join(STATE, 'history.png'), fullPage: true })
    step('Show older loads the rest, each entry once')

    // Delete the logged call.
    await card.locator('button[role=tab]:has-text("Notes & calls")').click()
    const del = card.locator('ol > li[data-history="log"] button[aria-label="Delete entry"]').first()
    await del.click()
    await card.locator('button:has-text("Delete entry?")').click()
    await card.locator('text=Nothing logged yet').waitFor()
    step('a logged entry deletes in two clicks')

    // Company page: its people's history.
    await page.goto(`${BASE}/contacts/companies/${made.company}`)
    await page.locator('section[aria-label="Communication history"] [aria-label="Email summary"] >> text=32 in · 2 out').waitFor()
    step('company page shows its people’s history')

    // Phone.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    await phone.goto(`${BASE}/contacts/people/${made.contact}`)
    await phone.locator('section[aria-label="Communication history"] ol > li').first().scrollIntoViewIfNeeded()
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('history scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'history-phone.png') })
    step('fits a phone')
  } finally {
    if (made.tickets.length) sql(`DELETE FROM activity WHERE entity_type='ticket' AND entity_id IN (${made.tickets.join(',')}); DELETE FROM tickets WHERE id IN (${made.tickets.join(',')})`)
    if (made.contact) sql(`DELETE FROM interactions WHERE contact_id=${made.contact}; DELETE FROM contacts WHERE id=${made.contact}`)
    if (made.company) sql(`DELETE FROM interactions WHERE company_id=${made.company}; DELETE FROM companies WHERE id=${made.company}`)
  }
})
