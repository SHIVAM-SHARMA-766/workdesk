// Personal email signatures: set in Settings → Profile with a live preview,
// shown in the reply preview above the mailbox signature, and left out when
// the mailbox turns personal signatures off. Nothing is emailed: the reply
// is only previewed. The signed-in person's signature and the mailbox
// setting are put back afterwards; the throwaway ticket is made in SQL.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('signature', async ({ browser, errs, step }) => {
  const tok = 'zqsig' + crypto.randomBytes(4).toString('hex')
  const [mb, proj, agentSigs] = sql('SELECT id, coalesce(project_id, 0), agent_signatures FROM mailboxes ORDER BY id LIMIT 1').split('|')
  const made = []
  let me = 0
  let oldSig = null
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    const who = (await api(page, 'GET', '/api/auth/me')).body.user
    me = who.id
    oldSig = sql(`SELECT encode(convert_to(signature, 'UTF8'), 'hex') FROM users WHERE id=${me}`)
    sql(`UPDATE mailboxes SET agent_signatures=true WHERE id=${mb}`)

    // Profile: type it, the preview follows, Save stores it.
    const mine = `E2E Agent ${tok}\nCustomer success`
    await page.goto(`${BASE}/settings/profile`)
    await page.fill('#pf-sig', mine)
    const pv = page.frameLocator('[data-testid=signature-preview] iframe')
    await pv.locator(`text=E2E Agent ${tok}`).waitFor()
    await page.click('button:has-text("Save signature")')
    await page.waitForSelector('form[aria-label="Email signature"] >> text=Saved')
    if ((await api(page, 'GET', '/api/auth/me')).body.user.signature !== mine) throw new Error('signature not saved')
    if (!(await page.isDisabled('button:has-text("Save signature")'))) throw new Error('save still enabled with nothing changed')
    await page.screenshot({ path: path.join(STATE, 'signature-profile.png') })
    step('saved in Profile, live preview shows it')

    // Reply preview on a ticket: own signature, then the mailbox one. Not sent.
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, last_inbound_at, message_count)
      VALUES (${mb}, 'Signature check ${tok}', 'sig@example.invalid', '', 'open', nullif(${proj}, 0), now(), now(), now(), 1) RETURNING id`).split('\n')[0])
    made.push(id)
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${id}, ${mb}, 'in', 'sig@example.invalid', 'Hello', now())`)
    await page.goto(`${BASE}/tickets/${id}`)
    await page.click('[role=toolbar][aria-label="Ticket actions"] button:has-text("Reply")')
    await page.waitForSelector('textarea[aria-label="Reply"]')
    await page.fill('textarea[aria-label="Reply"]', 'Thanks for writing in')
    await page.click('button[role=tab][aria-label=Preview]')
    const rp = page.frameLocator('[aria-label="Email preview"] iframe')
    await rp.locator(`text=E2E Agent ${tok}`).waitFor()
    const text = await rp.locator('body').innerText()
    const mbSig = sql(`SELECT signature FROM mailboxes WHERE id=${mb}`).trim()
    const firstLine = mbSig.split('\n')[0].trim()
    if (firstLine && !firstLine.includes('{{') && text.indexOf(firstLine) < text.indexOf(`E2E Agent ${tok}`)) throw new Error('mailbox signature above the personal one: ' + text)
    step('reply preview carries the personal signature above the mailbox one')

    // Mailbox setting off: the checkbox saves, Profile says so, the preview drops it.
    await page.goto(`${BASE}/settings/mailboxes/${mb}`)
    const box = page.locator('label:has-text("Add the sender’s own signature") input[type=checkbox]')
    if (!(await box.isChecked())) throw new Error('setting should start on')
    await box.uncheck()
    await page.click('button:has-text("Save changes")')
    for (let i = 0; i < 30 && sql(`SELECT agent_signatures FROM mailboxes WHERE id=${mb}`) !== 'f'; i++) await page.waitForTimeout(200)
    if (sql(`SELECT agent_signatures FROM mailboxes WHERE id=${mb}`) !== 'f') throw new Error('mailbox setting not saved')
    await page.goto(`${BASE}/settings/profile`)
    await page.waitForSelector('text=an admin turned personal signatures off there')
    const r = await api(page, 'POST', '/api/tickets/mail-preview', { body: 'x', mailbox_id: Number(mb) })
    if (r.body.text.includes(tok)) throw new Error('personal signature still added: ' + r.body.text)
    step('mailbox can turn personal signatures off')

    // Phone: the card fits.
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    sql(`UPDATE mailboxes SET agent_signatures=true WHERE id=${mb}`)
    await phone.goto(`${BASE}/settings/profile`)
    await phone.locator('#pf-sig').scrollIntoViewIfNeeded()
    await phone.frameLocator('[data-testid=signature-preview] iframe').locator(`text=E2E Agent ${tok}`).waitFor()
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('signature card scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'signature-phone.png') })
    step('fits a phone')
  } finally {
    sql(`UPDATE mailboxes SET agent_signatures=${agentSigs === 'f' ? 'false' : 'true'} WHERE id=${mb}`)
    if (me && oldSig !== null) sql(`UPDATE users SET signature=convert_from(decode('${oldSig}', 'hex'), 'UTF8') WHERE id=${me}`)
    if (made.length) sql(`DELETE FROM activity WHERE entity_type='ticket' AND entity_id IN (${made.join(',')}); DELETE FROM tickets WHERE id IN (${made.join(',')})`)
  }
})
