// Customer notifications and bounces end to end: the settings pages (a
// mailbox with its own wording, a bad placeholder, the master switch with
// every mailbox off), then a ticket whose address bounced: the conversation
// cards, the contact flag, the reply warning with its two-step Send anyway,
// and Mark as fixed.
//
// No email leaves this machine: the switch is only on while every mailbox is
// off, the bounced ticket is seeded in the database for an @example.invalid
// address, and Send anyway is never pressed. Everything is restored after.
const { execFileSync } = require('child_process')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('notices', async ({ browser, errs, step }) => {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const tag = Date.now().toString(36).slice(-4)
  const addr = `e2e-bounce-${tag}@example.invalid`
  let ticketId
  const getAck = async () => (await api(page, 'GET', '/api/customer-notifications')).body.items.find((n) => n.event === 'ack')
  // Saves are checked against the server, not the passing "Saved" badge.
  const until = async (what, ok) => {
    for (let i = 0; i < 50; i++) { if (ok(await getAck())) return; await page.waitForTimeout(100) }
    throw new Error(what)
  }
  const before = await getAck()
  const mbs = before.mailboxes
  const [mb1, mb2] = mbs
  try {
    // Hub card and list.
    await page.goto(`${BASE}/settings`)
    await page.waitForSelector('text=Customer notifications')
    await page.goto(`${BASE}/settings/customer-notifications`)
    await page.waitForSelector('[data-notice=ack] >> text=Off')
    if (await page.locator('[data-notice]').count() !== 3) throw new Error('expected three events')
    step('list shows three events, all off')

    // A mailbox with its own wording, while the switch stays off.
    await page.click('[data-notice=ack] button:has-text("New ticket acknowledgement")')
    await page.waitForURL(/customer-notifications\/ack$/)
    await page.waitForSelector('#nt-subject')
    const row1 = `[data-mailbox="${mb1.email}"]`
    await page.click(`${row1} [role=radio]:has-text("Its own")`)
    const s1 = `#nt-s-${mb1.mailbox_id}`, b1 = `#nt-b-${mb1.mailbox_id}`
    if (!(await page.inputValue(s1)).includes('{{ticket.id}}')) throw new Error('custom wording not prefilled from the default')
    await page.fill(s1, `E2E ${tag} got #{{ticket.id}}`)
    await page.fill(b1, 'Hello ')
    await page.click(b1)
    await page.press(b1, 'End')
    await page.click('[aria-label=Placeholders] button:has-text("Customer\'s first name")')
    if (await page.inputValue(b1) !== 'Hello {{requester.first_name}}') throw new Error('chip did not insert at the cursor: ' + await page.inputValue(b1))
    await page.selectOption('select[aria-label="Preview for mailbox"]', String(mb1.mailbox_id))
    await page.waitForSelector(`[data-testid=preview-subject]:has-text("E2E ${tag} got #1042")`)
    await page.waitForSelector('[data-testid=preview-body]:has-text("Hello Ravi")')
    await page.waitForSelector('text=Not sent while the switch is off')
    step('own wording for one mailbox, placeholder chip, live preview')

    // A bad placeholder blocks saving.
    const subj = await page.inputValue('#nt-subject')
    await page.fill('#nt-subject', subj + ' {{oops}}')
    await page.waitForSelector('[aria-label=Save] [role=alert] >> text=Unknown placeholder {{oops}}')
    if (!(await page.locator('button:has-text("Save changes")').isDisabled())) throw new Error('save enabled with a bad placeholder')
    await page.fill('#nt-subject', subj)
    await page.screenshot({ path: path.join(STATE, 'notices-editor.png'), fullPage: true })
    await page.click('button:has-text("Save changes")')
    await until('custom wording not saved', (a) => {
      const m1 = a.mailboxes.find((m) => m.mailbox_id === mb1.mailbox_id)
      return !a.enabled && m1.mode === 'custom' && m1.subject === `E2E ${tag} got #{{ticket.id}}` && m1.body === 'Hello {{requester.first_name}}'
    })
    await page.waitForSelector('[role=status]:has-text("Saved")')
    step('saved; a bad placeholder is refused first')

    // The master switch, with every mailbox off (nothing can be sent).
    for (const m of mbs) await page.click(`[data-mailbox="${m.email}"] [role=radio]:has-text("Off")`)
    await page.click('label:has-text("Send this email")')
    await page.waitForSelector('text=Save to turn it on')
    await page.click('button:has-text("Save changes")')
    await until('switch or modes not saved', (a) => a.enabled && a.mailboxes.every((m) => m.mode === 'off'))
    await page.goto(`${BASE}/settings/customer-notifications`)
    await page.waitForSelector(`[data-notice=ack] >> text=${mbs.length} off`)
    await page.screenshot({ path: path.join(STATE, 'notices-list.png'), fullPage: true })
    // The quick switch on the list turns it off again.
    await page.click('[data-notice=ack] label[title="Turn off"]')
    await page.waitForSelector('[data-notice=ack] >> text=Off')
    step('master switch saved with every mailbox off; list switch turns it off')

    // A ticket whose address bounced (seeded: no mail is sent).
    const projectId = sql(`SELECT coalesce(project_id::text, 'NULL') FROM mailboxes WHERE id=${mb1.mailbox_id}`)
    ticketId = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, message_count, last_message_at)
      VALUES (${mb1.mailbox_id}, 'E2E bounce ${tag}', '${addr}', 'Bounce Test', 'open', ${projectId}, 3, now()) RETURNING id`))
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, message_id, from_email, from_name, to_addrs, subject, text_body, sent_at)
      VALUES (${ticketId}, ${mb1.mailbox_id}, 'in', 'e2e-in-${tag}@example.invalid', '${addr}', 'Bounce Test', '[{"name":"","email":"${mb1.email}"}]', 'E2E bounce ${tag}', 'My login fails.', now() - interval '3 minutes')`)
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, message_id, from_email, to_addrs, subject, text_body, kind, sent_at)
      VALUES (${ticketId}, ${mb1.mailbox_id}, 'out', 'e2e-ack-${tag}@workdesk', '${mb1.email}', '[{"name":"Bounce Test","email":"${addr}"}]', 'We received your request [#${ticketId}]', 'Hi Bounce, thank you for writing to us.', 'notice', now() - interval '2 minutes')`)
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, message_id, from_email, from_name, to_addrs, subject, text_body, kind, bounce, auto_submitted, sent_at)
      VALUES (${ticketId}, ${mb1.mailbox_id}, 'in', 'e2e-dsn-${tag}@mx.example', 'mailer-daemon@googlemail.com', 'Mail Delivery Subsystem', '[{"name":"","email":"${mb1.email}"}]',
      'Delivery Status Notification (Failure)', 'Address not found. Final-Recipient: rfc822; ${addr}', 'bounce',
      '{"recipients":["${addr}"],"status":"5.1.1","reason":"The email account that you tried to reach does not exist.","permanent":true,"original":[]}', true, now() - interval '1 minute')`)
    sql(`INSERT INTO bounced_addresses (email, reason, status, ticket_id) VALUES ('${addr}', 'The email account that you tried to reach does not exist.', '5.1.1', ${ticketId})`)

    await page.goto(`${BASE}/tickets/${ticketId}`)
    await page.waitForSelector('[data-kind=notice] >> text=Automatic email sent')
    await page.click('[data-kind=notice] button')
    await page.waitForSelector('[data-kind=notice] >> text=thank you for writing to us')
    await page.waitForSelector(`[data-kind=bounce] >> text=Delivery failed`)
    await page.waitForSelector('[data-kind=bounce] >> text=does not exist')
    await page.waitForSelector('[data-testid=contact-bounced]')
    step('conversation shows the automatic email and the delivery failure; contact is flagged')

    // Reply: the warning, then a two-step Send anyway (never pressed).
    const outBefore = sql(`SELECT count(*) FROM messages WHERE ticket_id=${ticketId} AND direction='out'`)
    await page.click('[aria-label="Start a reply"] button:has-text("Reply")')
    await page.fill('textarea[aria-label=Reply]', 'Could you confirm your address?')
    await page.waitForSelector('[data-testid=bounce-warning] >> text=could not be delivered')
    await page.click('button:has-text("Send"):not(:has-text("resolve"))')
    await page.waitForSelector('button:has-text("Send anyway")')
    await page.waitForSelector('text=Click Send anyway to send it regardless')
    if (sql(`SELECT count(*) FROM messages WHERE ticket_id=${ticketId} AND direction='out'`) !== outBefore) throw new Error('the first Send sent mail')
    await page.screenshot({ path: path.join(STATE, 'notices-bounce.png'), fullPage: true })
    step('reply warns; first Send only arms "Send anyway"')

    // The server refuses an unconfirmed reply too.
    const r = await api(page, 'POST', `/api/tickets/${ticketId}/reply`, { body: 'x' })
    if (r.status !== 409 || r.body?.error?.code !== 'bounced_recipient') throw new Error('server let an unconfirmed reply through: ' + r.status)

    // Mark as fixed lifts the warning everywhere.
    await page.click('[data-testid=bounce-warning] button:has-text("Mark as fixed")')
    await page.waitForSelector('[data-testid=bounce-warning]', { state: 'detached' })
    await page.waitForSelector('[data-testid=contact-bounced]', { state: 'detached' })
    await page.waitForSelector('button:has-text("Send"):not(:has-text("anyway")):not(:has-text("resolve"))')
    if (sql(`SELECT cleared_at IS NOT NULL FROM bounced_addresses WHERE email='${addr}'`) !== 't') throw new Error('not cleared')
    await page.fill('textarea[aria-label=Reply]', '')
    step('mark as fixed clears the warning and the contact flag')
  } finally {
    await api(page, 'PATCH', '/api/customer-notifications/ack', {
      enabled: before.enabled, subject: before.subject, body: before.body,
      mailboxes: mbs.map((m) => ({ mailbox_id: m.mailbox_id, mode: m.mode, subject: m.subject, body: m.body })),
    })
    if (ticketId) sql(`DELETE FROM tickets WHERE id=${ticketId}`)
    sql(`DELETE FROM bounced_addresses WHERE email='${addr}'`)
    if (!mb2) console.log('note: only one mailbox; mailbox-specific checks used it alone')
  }
})
