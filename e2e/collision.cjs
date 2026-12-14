// Collision detection: the owner and an agent open the same ticket and see
// each other (viewing, then replying) on the page and in the list. The agent
// adds a note while the owner writes a reply: the owner's editor shows it,
// Send turns into "Send anyway", and the server refuses a reply that missed
// it. The one real mail goes to the support mailbox itself (the e2e rule).
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run, totp, freshWindow } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()
const BEAT = 25000 // one presence beat (15s) plus slack

run('collision', async ({ browser, errs, step }) => {
  const email = 'collision-agent@example.invalid'
  const token = 'e2e' + crypto.randomBytes(18).toString('base64url')
  sql(`DELETE FROM users WHERE email='${email}'`)
  const aid = Number(sql(`INSERT INTO users (email, password_hash, name, role, modules, status, invited_by, notify_email)
    VALUES ('${email}', '', 'Kabir Agent', 'agent', '{tickets}', 'invited', 1, false) RETURNING id`).split('\n')[0])
  sql(`INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (${aid}, 'invite', sha256('${token}'::bytea), now() + interval '1 day')`)
  const [mb, proj, self] = sql(`SELECT id, coalesce(project_id, 0), email FROM mailboxes WHERE enabled ORDER BY id LIMIT 1`).split('|')
  const tid = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, message_count, last_message_at)
    VALUES (${mb}, 'E2E collision', '${self}', 'Support Self', 'open', nullif(${proj}, 0), 1, now()) RETURNING id`).split('\n')[0])
  sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, subject, text_body, sent_at)
    VALUES (${tid}, ${mb}, 'in', '${self}', 'Support Self', 'E2E collision', 'Our invoices page shows last month.', now())`)
  try {
    const owner = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    owner.on('pageerror', (e) => errs.push('owner: ' + e.message))
    await signIn(owner)
    await owner.goto(`${BASE}/tickets/${tid}`)
    await owner.waitForSelector('text=Our invoices page shows last month.')

    const agent = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    agent.on('pageerror', (e) => errs.push('agent: ' + e.message))
    await agent.goto(`${BASE}/invite#${token}`)
    await agent.fill('#inv-pw', 'collision-agent-password')
    await agent.click('button:has-text("Join and set up two-factor")')
    await agent.waitForSelector('#code')
    const secret = (await agent.locator('code').first().textContent()).trim()
    await freshWindow()
    await agent.fill('#code', totp(secret))
    await agent.click('button:has-text("Enable 2FA")')
    await agent.click('label:has-text("I have saved") input')
    await agent.click('button:has-text("Continue to workdesk")')
    await agent.waitForSelector('nav[aria-label=Main]')
    await agent.goto(`${BASE}/tickets/${tid}`)
    await agent.waitForSelector('[aria-label="Others on this ticket"] >> text=is viewing')
    step('the agent opens the ticket and sees the owner viewing it')

    // The owner starts a reply: the agent sees it on the page and the list.
    await owner.click('button[title="Reply (r)"]')
    await owner.waitForSelector('[aria-label="Others on this ticket"] >> text=Kabir Agent is viewing')
    await owner.fill('textarea[aria-label=Reply]', 'Thanks, we are looking at the invoices page now.')
    await agent.waitForSelector('[aria-label="Others on this ticket"] >> text=is replying', { timeout: BEAT })
    await agent.screenshot({ path: path.join(STATE, 'collision-bar.png') })
    const row = (await api(agent, 'GET', '/api/tickets?view=all&q=E2E%20collision')).body.items.find((t) => t.id === tid)
    if (!row?.present?.length || row.present[0].state !== 'replying') throw new Error('list presence ' + JSON.stringify(row?.present))
    const list = await agent.context().newPage()
    await list.goto(`${BASE}/tickets?view=all&q=E2E%20collision`)
    await list.waitForSelector(`li[data-ticket="${tid}"] [aria-label*="is replying"]`)
    await list.screenshot({ path: path.join(STATE, 'collision-list.png') })
    await list.close()
    step('the agent sees the owner replying, on the page and in the list')

    // The agent's note lands while the owner writes: the editor warns and
    // the first press only arms "Send anyway".
    await agent.click('button[title="Add an internal note (n)"]')
    await agent.waitForSelector('[aria-label="Others on this ticket"] >> text=is replying')
    await agent.fill('textarea[aria-label=Note]', 'Heads up: finance already answered this on the phone.')
    await agent.click('section[aria-label="Add a note"] button:text-is("Add note")')
    await agent.waitForSelector('text=Heads up: finance already answered')
    await owner.waitForSelector('[aria-label="New since you started"] >> text=Kabir Agent', { timeout: BEAT })
    await owner.waitForSelector('text=Heads up: finance already answered')
    await owner.click('section[aria-label=Reply] button[title="Ctrl+Enter"]')
    await owner.waitForSelector('section[aria-label=Reply] button:text-is("Send anyway")')
    // Red once its colour transition settles (the danger style, as for bounces).
    await owner.waitForFunction(() => {
      const b = [...document.querySelectorAll('section[aria-label=Reply] button')].find((x) => x.textContent === 'Send anyway')
      const m = b && getComputedStyle(b).backgroundColor.match(/^oklab\(([\d.]+) ([\d.-]+) ([\d.-]+)/)
      return m ? Number(m[2]) > 0.15 : /^rgb\(2\d\d, \d{1,2}, \d{1,2}\)/.test(b ? getComputedStyle(b).backgroundColor : '')
    }, null, { timeout: 3000 })
    await owner.screenshot({ path: path.join(STATE, 'collision-reply.png') })
    if (sql(`SELECT count(*) FROM messages WHERE ticket_id=${tid} AND direction='out'`) !== '0') throw new Error('sent on the first press')
    step("the owner's editor shows the agent's note; Send becomes Send anyway")

    // The server refuses a reply that did not see the note (an older page).
    const first = Number(sql(`SELECT min(id) FROM messages WHERE ticket_id=${tid}`))
    const stale = await api(owner, 'POST', `/api/tickets/${tid}/reply`, { body: 'stale', seen_message_id: first })
    if (stale.status !== 409 || stale.body.error?.code !== 'ticket_changed' || !/Kabir Agent added a note/.test(stale.body.error?.message ?? '')) throw new Error('stale reply ' + JSON.stringify(stale))
    step('a reply that missed the note is refused with ticket_changed')

    await owner.click('section[aria-label=Reply] button:text-is("Send anyway")')
    await owner.waitForSelector('section[aria-label=Reply]', { state: 'detached' })
    if (sql(`SELECT count(*) FROM messages WHERE ticket_id=${tid} AND direction='out' AND text_body LIKE 'Thanks, we are looking%'`) !== '1') throw new Error('reply not sent')
    step('Send anyway sends it (to the support mailbox itself)')

    // The agent moves on: the owner's strip empties. (A closed tab sends the
    // same leave on pagehide; a lost one drops out after 40 seconds.)
    await agent.click('button[aria-label="Back to tickets"]')
    await agent.waitForURL(/\/tickets(\?|$)/)
    await owner.waitForSelector('[aria-label="Others on this ticket"]', { state: 'detached', timeout: BEAT })
    step('the agent goes back to the list; the owner no longer sees them')
  } finally {
    // Gmail syncs the sent mail back later: remembering its Message-ID (as
    // cleanup-test-data does) makes that copy a duplicate, not a new ticket.
    sql(`INSERT INTO forgotten_messages (mailbox_id, message_id) SELECT mailbox_id, message_id FROM messages
      WHERE ticket_id=${tid} AND message_id <> '' ON CONFLICT DO NOTHING; DELETE FROM tickets WHERE id=${tid}; DELETE FROM users WHERE email='${email}'`)
  }
})
