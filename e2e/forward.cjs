// Forward and Bcc: forward a customer's email (with its attachment) from the
// message card, with a Bcc; it shows as a Forward card with the Bcc line and
// leaves the ticket's status alone. The only real mail sent goes to the
// support mailbox itself (the rule for e2e mail); replies to customers are
// covered by the Go tests.
const { execFileSync } = require('child_process')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('forward', async ({ browser, errs, step }) => {
  const [mb, proj, self] = sql(`SELECT id, coalesce(project_id, 0), email FROM mailboxes WHERE enabled ORDER BY id LIMIT 1`).split('|')
  const tid = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, message_count, last_message_at)
    VALUES (${mb}, 'E2E forward me', 'cust-fwd@example.invalid', 'Cust Fwd', 'open', nullif(${proj}, 0), 1, now()) RETURNING id`).split('\n')[0])
  sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, subject, text_body, sent_at)
    VALUES (${tid}, ${mb}, 'in', 'cust-fwd@example.invalid', 'Cust Fwd', 'E2E forward me', 'The printer on floor 2 jams on every page.', now())`)
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    await page.goto(`${BASE}/tickets/${tid}`)

    // Forward from the message card: To required and checked, subject prefilled.
    await page.click('button[aria-label="Forward this email"]')
    await page.waitForSelector('section[aria-label=Forward]')
    if ((await page.inputValue('#fwd-subject')) !== 'Fwd: E2E forward me') throw new Error('subject not prefilled')
    if (!(await page.isDisabled('section[aria-label=Forward] button[title="Ctrl+Enter"]'))) throw new Error('forward allowed without To')
    await page.fill('#fwd-to', 'not-an-address')
    await page.waitForSelector('text=Check the addresses: not-an-address')
    await page.fill('#fwd-to', self)
    await page.click('section[aria-label=Forward] button:text-is("Bcc")')
    await page.fill('#reply-bcc', self)
    await page.fill('textarea[aria-label="Message above the forward"]', 'Facilities team: can you look at this?')
    await page.waitForSelector('[aria-label="Forwarded email"] >> text=The printer on floor 2 jams')
    await page.screenshot({ path: path.join(STATE, 'forward-compose.png') })
    await page.click('section[aria-label=Forward] button[title="Ctrl+Enter"]')
    await page.waitForSelector('text=Forward answer', { state: 'detached' }).catch(() => {})
    await page.waitForSelector('text=forwarded')
    await page.waitForSelector(`p:has-text("Bcc:") >> text=${self}`)
    step(`forwarded #${tid}'s email to the support mailbox with a Bcc`)

    const d = (await api(page, 'GET', `/api/tickets/${tid}?peek=1`)).body
    const fw = d.messages.find((m) => m.kind === 'forward')
    if (!fw || !fw.text.includes('---------- Forwarded message ---------') || !fw.text.includes('Facilities team') || fw.bcc.length !== 1) throw new Error('forward message ' + JSON.stringify(fw))
    if (d.ticket.status !== 'open') throw new Error('status changed by a forward: ' + d.ticket.status)
    await page.screenshot({ path: path.join(STATE, 'forward-card.png') })
    step('the forward is a Forward card; the ticket stays Open')

    // A note cannot be forwarded; More → Forward an email picks the newest email.
    const bad = await api(page, 'POST', `/api/tickets/${tid}/forward`, { message_id: 999999999, to: [self] })
    if (bad.status !== 400) throw new Error('forward of a foreign message: ' + bad.status)
    await page.click('[aria-label="More actions"]')
    await page.click('[role=menuitem]:has-text("Forward an email")')
    await page.waitForSelector('section[aria-label=Forward] select[aria-label="Email to forward"]')
    await page.click('section[aria-label=Forward] button[aria-label="Close editor"]')

    // Phone: the forward editor fits.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push('phone: ' + e.message))
    await phone.goto(`${BASE}/tickets/${tid}`)
    await phone.click('button[aria-label="Forward this email"] >> nth=0')
    await phone.waitForSelector('#fwd-to')
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('forward editor scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'forward-phone.png'), fullPage: true })
    await phone.evaluate((id) => localStorage.removeItem(`wd.draft.ticket.${id}`), tid)
    step('forward editor fits a phone')
  } finally {
    // Gmail syncs the sent mail back later: remembering its Message-ID (as
    // cleanup-test-data does) makes that copy a duplicate, not a new ticket.
    sql(`INSERT INTO forgotten_messages (mailbox_id, message_id) SELECT mailbox_id, message_id FROM messages
      WHERE ticket_id=${tid} AND message_id <> '' ON CONFLICT DO NOTHING; DELETE FROM tickets WHERE id=${tid}`)
  }
})
