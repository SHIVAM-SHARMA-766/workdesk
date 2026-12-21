// Customer notes: a ticket's sidebar shows the requester's and their
// company's notes, edited in place, with who changed them last; a first
// note saves the requester as a contact; a dot on the rail says notes
// exist. Logged timeline entries show who logged them and can be edited.
// Throwaway company on <tok>.example.invalid, ticket in SQL; all removed in
// `finally`.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('customernotes', async ({ browser, errs, step }) => {
  const tok = 'zqcn' + crypto.randomBytes(4).toString('hex')
  const dom = `${tok}.example.invalid`
  const email = `ana@${dom}`
  const name = `Notes Co ${tok}`
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const contactId = () => Number(sql(`SELECT contact_id FROM contact_emails WHERE email='${email}'`) || 0)
  let cid = 0, tid = 0
  try {
    const made = await api(page, 'POST', '/api/companies', { name, domains: [dom] })
    if (made.status !== 201) throw new Error('company ' + JSON.stringify(made))
    cid = made.body.id
    const mb = sql('SELECT id FROM mailboxes ORDER BY id LIMIT 1')
    tid = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, message_count, last_message_at)
      VALUES (${mb}, 'Invoice question ${tok}', '${email}', 'Ana Ruiz', 'open', 1, now()) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${tid}, ${mb}, 'in', '${email}', 'Where is my invoice?', now())`)
    await page.goto(`${BASE}/tickets/${tid}`)
    const rail = page.locator('nav[aria-label="Ticket sidebar"] button[aria-label="Customer notes"]')
    await rail.waitFor()
    if ((await rail.getAttribute('aria-pressed')) !== 'true') await rail.click()
    const fold = page.locator('section[aria-label="Customer notes"]')
    const mine = fold.locator('[data-testid=ticket-contact-notes]')
    const theirs = fold.locator('[data-testid=ticket-company-notes]')
    await mine.locator('text=Adding a note saves them as a contact').waitFor()
    await theirs.locator('text=Nothing noted yet.').waitFor()
    if (await rail.locator('[data-testid=notes-dot]').count()) throw new Error('dot without notes')
    if (contactId()) throw new Error('already a contact')

    // First note on the requester: saved as a contact, stamped.
    await mine.locator('button:has-text("Add")').click()
    await mine.locator('textarea').fill('Prefers phone calls after 3pm.\nAsk for the PO number.')
    await mine.locator('button:has-text("Save")').click()
    await mine.locator('text=Ask for the PO number.').waitFor()
    await mine.locator('text=/Updated just now by .+/').waitFor()
    if (!contactId()) throw new Error('not saved as a contact')
    if (sql(`SELECT notes FROM contacts WHERE id=${contactId()}`) !== 'Prefers phone calls after 3pm.\nAsk for the PO number.') throw new Error('contact notes')
    step('a first note saves the requester as a contact, stamped with who and when')

    // Company note with Ctrl+Enter; the rail dot and summary.
    await theirs.locator('button:has-text("Add")').click()
    await theirs.locator('textarea').fill('Annual plan, renews in March.')
    await theirs.locator('textarea').press('Control+Enter')
    await theirs.locator('p:has-text("Annual plan, renews in March.")').waitFor()
    if (sql(`SELECT notes FROM companies WHERE id=${cid}`) !== 'Annual plan, renews in March.') throw new Error('company notes')
    await rail.locator('[data-testid=notes-dot]').waitFor()
    await page.screenshot({ path: path.join(STATE, 'customernotes-ticket.png') })
    step('company notes save in place (Ctrl+Enter); the rail shows a dot')

    // Escape drops an edit; the note stays.
    await mine.locator('button:has-text("Edit")').click()
    await mine.locator('textarea').fill('Wrong text')
    await mine.locator('textarea').press('Escape')
    await mine.locator('text=Ask for the PO number.').waitFor()
    if (await mine.locator('textarea').count()) throw new Error('still editing')
    step('Escape cancels an edit')

    // The contact page shows the same note; log an entry, then edit it.
    await page.goto(`${BASE}/contacts/people/${contactId()}`)
    await page.locator('[data-testid=contact-notes] >> text=Ask for the PO number.').waitFor()
    const form = page.locator('form[aria-label="Log an entry"]')
    await form.locator('select').selectOption('call')
    await form.locator('input[aria-label="What happened"]').fill(`Called about invoice ${tok}`)
    await form.locator('button:has-text("Add")').click()
    const entry = page.locator(`li[data-history=log]:has-text("Called about invoice ${tok}")`)
    await entry.waitFor()
    const by = await entry.locator('p').first().innerText()
    if (!/Call · .+ · .+/.test(by)) throw new Error('no author: ' + by)
    await entry.hover()
    await entry.locator('button[aria-label="Edit entry"]').click()
    const edit = page.locator('form[aria-label="Edit entry"]')
    await edit.locator('select').selectOption('meeting')
    await edit.locator('textarea').fill(`Met about invoice ${tok}`)
    await edit.locator('button:has-text("Save")').click()
    const edited = page.locator(`li[data-history=log]:has-text("Met about invoice ${tok}")`)
    await edited.locator('text=edited').waitFor()
    await edited.locator('text=Meeting').waitFor()
    if (sql(`SELECT kind || '|' || (updated_at IS NOT NULL) FROM interactions WHERE contact_id=${contactId()}`) !== 'meeting|true') throw new Error('entry not edited')
    step('the contact page shows the note; logged entries show who logged them and edit in place')
  } finally {
    const c = contactId()
    if (c) sql(`DELETE FROM contacts WHERE id=${c}`)
    if (tid) sql(`DELETE FROM tickets WHERE id=${tid}`)
    if (cid) sql(`DELETE FROM companies WHERE id=${cid}`)
  }
})
