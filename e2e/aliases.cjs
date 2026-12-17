// Mailbox aliases: added on the mailbox's page with a name and a client;
// a bad address is refused; a ticket's "Reply from" picks an alias and saves
// by itself; a new email can be sent from an alias (the send is answered by
// the check itself, so nothing is emailed); removing the alias leaves its
// tickets marked as sending from the mailbox again. Phone layout.
// The aliases are @example.invalid addresses removed in `finally`; tickets are
// throwaway rows made in SQL.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('aliases', async ({ browser, errs, step }) => {
  const tok = 'zqal' + crypto.randomBytes(4).toString('hex')
  const alias = `${tok}@example.invalid`
  const [mb, proj, mbEmail] = sql('SELECT id, coalesce(project_id, 0), email FROM mailboxes ORDER BY id LIMIT 1').split('|')
  const other = sql(`SELECT id || '|' || name FROM ticket_projects WHERE id <> ${Number(proj)} AND NOT archived ORDER BY id LIMIT 1`)
  const [otherId, otherName] = other ? other.split('|') : [0, '']
  const made = []
  const ticket = (subject) => {
    const id = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, created_at, last_message_at, message_count)
      VALUES (${mb}, '${subject} ${tok}', 'al@example.invalid', 'E2E Alias', 'open', nullif(${proj}, 0), now(), now(), 1) RETURNING id`).split('\n')[0])
    sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${id}, ${mb}, 'in', 'al@example.invalid', 'Message for ${subject}', now())`)
    made.push(id)
    return id
  }
  const t1 = ticket('Billing question')
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    const aliasesOf = async () => (await api(page, 'GET', '/api/mailboxes')).body.items.find((m) => m.id === Number(mb)).aliases
    const save = async () => {
      await page.click('button:has-text("Save changes")')
      await page.waitForSelector('[role=status]:has-text("Saved")')
    }

    // The mailbox's own address is refused as an alias.
    await page.goto(`${BASE}/settings/mailboxes/${mb}`)
    await page.click('button:has-text("Add an alias")')
    const first = page.locator('[aria-label=Aliases] li').last()
    await first.locator('input[type=email]').fill(mbEmail)
    await page.click('button:has-text("Save changes")')
    await page.waitForSelector("text=is the mailbox's own address, not an alias")
    step('the mailbox address is refused as an alias')

    // Add one: address, name, client.
    await first.locator('input[type=email]').fill(alias.toUpperCase())
    await first.locator('input:not([type=email])').fill('E2E Billing')
    if (otherId) await first.locator('select').selectOption(String(otherId))
    await page.waitForSelector('text=Send mail as')
    await save()
    let list = await aliasesOf()
    const got = list.find((a) => a.email === alias)
    if (!got || got.display_name !== 'E2E Billing' || (otherId && got.project_id !== Number(otherId))) throw new Error('alias not saved: ' + JSON.stringify(list))
    await page.reload()
    if ((await page.inputValue('[aria-label=Aliases] li:last-child input[type=email]')) !== alias) throw new Error('alias not shown after reload')
    await page.goto(`${BASE}/settings/mailboxes`)
    await page.waitForSelector(`text=/Alias ${alias}|\\d+ aliases/`)
    await page.goto(`${BASE}/settings/mailboxes/${mb}`)
    await page.waitForSelector('[aria-label=Aliases]')
    await page.screenshot({ path: path.join(STATE, 'aliases-editor.png'), fullPage: true })
    step('alias saved with its name and client, listed on Mailboxes')

    // A ticket answers from the alias once picked.
    await page.goto(`${BASE}/tickets/${t1}`)
    await page.waitForSelector('#prop-from')
    await page.selectOption('#prop-from', alias)
    for (let i = 0; i < 40 && sql(`SELECT reply_from FROM tickets WHERE id=${t1}`) !== alias; i++) await page.waitForTimeout(150)
    if (sql(`SELECT reply_from FROM tickets WHERE id=${t1}`) !== alias) throw new Error('reply from not saved')
    if (!sql(`SELECT data->>'reply_from' FROM activity WHERE entity_type='ticket' AND entity_id=${t1} AND action='updated' ORDER BY id DESC LIMIT 1`).includes(alias)) throw new Error('no history entry')
    await page.screenshot({ path: path.join(STATE, 'aliases-ticket.png') })
    const bad = await api(page, 'PATCH', `/api/tickets/${t1}`, { reply_from: 'nobody@example.invalid' })
    if (bad.status !== 400) throw new Error('unknown address accepted: ' + bad.status)
    step('Reply from picks the alias and saves by itself; unknown addresses refused')

    // A new email from the alias: the form sends `from`; the send is answered here.
    let sent = null
    await page.route('**/api/tickets', (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      sent = route.request().postDataJSON()
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ticket_id: t1, properties_saved: true }) })
    })
    await page.goto(`${BASE}/tickets/new`)
    const from = page.locator('label:has-text("From") select').first()
    await from.selectOption(`${mb}|${alias}`)
    if (otherName) await page.waitForSelector(`#nt-where >> text=${otherName} (the alias’s client)`, { state: 'attached' })
    await page.fill('input[placeholder^="name@company.com"]', 'lead@example.invalid')
    await page.fill('label:has-text("Subject") input', `Hello ${tok}`)
    await page.fill('textarea[aria-label="Message"]', 'Welcome aboard.')
    await page.click('button:text-is("Send")')
    await page.waitForURL(new RegExp(`/tickets/${t1}$`))
    await page.unroute('**/api/tickets')
    if (!sent || sent.from !== alias || sent.mailbox_id !== Number(mb)) throw new Error('new email not from the alias: ' + JSON.stringify(sent))
    step('a new email can go out from the alias')

    // Removing the alias: the ticket says it now sends from the mailbox.
    await page.goto(`${BASE}/settings/mailboxes/${mb}`)
    await page.click(`button[aria-label="Remove alias ${alias}"]`)
    await save()
    list = await aliasesOf()
    if (list.some((a) => a.email === alias)) throw new Error('alias not removed')
    await page.goto(`${BASE}/tickets/${t1}`)
    await page.waitForSelector(`#prop-from >> text=${alias} (removed, sends from ${mbEmail})`, { state: 'attached' })
    step('removed alias: the ticket shows it sends from the mailbox')

    // Phone: the alias rows stack and fit.
    sql(`INSERT INTO mailbox_aliases (mailbox_id, email, display_name) VALUES (${mb}, '${alias}', 'E2E Billing') ON CONFLICT DO NOTHING`)
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() })).newPage()
    phone.on('pageerror', (er) => errs.push('phone: ' + er.message))
    await phone.goto(`${BASE}/settings/mailboxes/${mb}`)
    await phone.locator('[aria-label=Aliases]').scrollIntoViewIfNeeded()
    if (await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('mailbox page scrolls sideways on a phone')
    await phone.screenshot({ path: path.join(STATE, 'aliases-phone.png') })
    step('fits a phone')
  } finally {
    sql(`DELETE FROM mailbox_aliases WHERE email LIKE '${tok}%'`)
    if (made.length) sql(`DELETE FROM tickets WHERE id IN (${made.join(',')})`)
  }
})
