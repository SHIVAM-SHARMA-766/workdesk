// Watchers: a viewer follows a ticket from the toolbar (viewers may watch,
// nothing else); the owner adds and removes a teammate in the properties;
// a note and a status change reach the watchers in their bell, and the
// "Watching" view lists the ticket. Nothing is emailed (notify_email off,
// requester @example.invalid, no replies sent).
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run, totp, freshWindow, until } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('watchers', async ({ browser, errs, step }) => {
  const email = 'watch-viewer@example.invalid'
  const mate = 'watch-agent@example.invalid'
  const token = 'e2e' + crypto.randomBytes(18).toString('base64url')
  sql(`DELETE FROM users WHERE email IN ('${email}', '${mate}')`)
  const vid = Number(sql(`INSERT INTO users (email, password_hash, name, role, modules, status, invited_by, notify_email)
    VALUES ('${email}', '', 'Vera Viewer', 'viewer', '{tickets}', 'invited', 1, false) RETURNING id`).split('\n')[0])
  const aid = Number(sql(`INSERT INTO users (email, password_hash, name, role, modules, status, notify_email)
    VALUES ('${mate}', '', 'Arun Agent', 'agent', '{tickets}', 'active', false) RETURNING id`).split('\n')[0])
  sql(`INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (${vid}, 'invite', sha256('${token}'::bytea), now() + interval '1 day')`)
  const [mb, proj] = sql('SELECT id, coalesce(project_id, 0) FROM mailboxes ORDER BY id LIMIT 1').split('|').map(Number)
  const tid = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, message_count, last_message_at)
    VALUES (${mb}, 'E2E watched ticket', 'cust-watch@example.invalid', 'Cust', 'open', nullif(${proj}, 0), 1, now()) RETURNING id`).split('\n')[0])
  sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, text_body, sent_at) VALUES (${tid}, ${mb}, 'in', 'cust-watch@example.invalid', 'Please help', now())`)
  try {
    // The viewer joins and watches from the toolbar.
    const viewer = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    viewer.on('pageerror', (e) => errs.push('viewer: ' + e.message))
    await viewer.goto(`${BASE}/invite#${token}`)
    await viewer.fill('#inv-pw', 'watch-viewer-password')
    await viewer.click('button:has-text("Join and set up two-factor")')
    await viewer.waitForSelector('#code')
    const secret = (await viewer.locator('code').first().textContent()).trim()
    await freshWindow()
    await viewer.fill('#code', totp(secret))
    await viewer.click('button:has-text("Enable 2FA")')
    await viewer.click('label:has-text("I have saved") input')
    await viewer.click('button:has-text("Continue to workdesk")')
    await viewer.waitForSelector('nav[aria-label=Main]')
    await viewer.goto(`${BASE}/tickets/${tid}`)
    await viewer.click('button[aria-pressed=false]:has-text("Watch")')
    await viewer.waitForSelector('button[aria-pressed=true]:has-text("Watching")')
    // Everything else stays read-only for a viewer.
    const denied = await api(viewer, 'PUT', `/api/tickets/${tid}/watchers/${aid}`)
    if (denied.status !== 403) throw new Error('viewer added someone else: ' + denied.status)
    step('viewer watches from the toolbar; adding others is refused')

    // The owner adds Arun in the properties, sees both, then takes Arun off.
    const owner = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage()
    owner.on('pageerror', (e) => errs.push('owner: ' + e.message))
    await signIn(owner)
    await owner.evaluate(() => localStorage.setItem('wd.ticket.activity', '1')) // these checks read the change lines
    await owner.goto(`${BASE}/tickets/${tid}`)
    await owner.waitForSelector('div[aria-label=Watchers] >> text=Vera Viewer')
    await owner.selectOption('#prop-watcher', String(aid))
    await owner.waitForSelector('div[aria-label=Watchers] >> text=Arun Agent')
    // Runs of changes fold into one line in the conversation: open them.
    await owner.waitForSelector('button:has-text("changes ·"), p:has-text("Arun Agent added as a watcher")')
    for (const b of await owner.locator('button:has-text("changes ·")').all()) await b.click()
    await owner.waitForSelector('text=Arun Agent added as a watcher')
    const arunNote = sql(`SELECT body FROM notifications WHERE user_id=${aid} AND kind='ticket_watch' ORDER BY id DESC LIMIT 1`)
    if (arunNote !== 'Added you as a watcher.') throw new Error('arun not told: ' + arunNote)
    await owner.click('button[aria-label="Remove Arun Agent from the watchers"]')
    await owner.waitForSelector('text=Arun Agent removed from the watchers')
    step('owner adds a teammate as watcher (they are told), then removes them')

    // A note and a status change reach the viewer.
    await owner.click('button[title="Add an internal note (n)"]')
    await owner.fill('textarea', 'Escalated to the network team')
    await owner.click('button:has-text("Add note")')
    await owner.waitForSelector('text=Escalated to the network team')
    await owner.selectOption('#prop-status', 'pending')
    await until(owner, async (id) => (await (await fetch(`/api/tickets/${id}?peek=1`)).json()).ticket.status === 'pending', tid)
    await owner.screenshot({ path: path.join(STATE, 'watchers-owner.png') })
    await viewer.goto(`${BASE}/notifications`)
    await viewer.waitForSelector('text=Added a note: “Escalated to the network team”')
    await viewer.waitForSelector('text=Status: Open → Waiting on them.')
    await viewer.screenshot({ path: path.join(STATE, 'watchers-notifications.png') })
    step('viewer is told about the note and the status change')

    // The Watching view lists it (status filter or not) and counts it.
    await viewer.goto(`${BASE}/tickets?view=watching`)
    await viewer.waitForSelector(`li[data-ticket="${tid}"]`)
    const counts = (await api(viewer, 'GET', '/api/tickets/counts')).body
    if (counts.watching < 1) throw new Error('watching count ' + JSON.stringify(counts))
    await viewer.screenshot({ path: path.join(STATE, 'watchers-view.png') })
    // Unwatch with the keyboard shortcut.
    await viewer.goto(`${BASE}/tickets/${tid}`)
    await viewer.waitForSelector('button[aria-pressed=true]:has-text("Watching")')
    await viewer.keyboard.press('w')
    await viewer.waitForSelector('button[aria-pressed=false]:has-text("Watch")')
    step('Watching view lists the ticket; w stops watching')
  } finally {
    sql(`DELETE FROM activity WHERE entity_type='ticket' AND entity_id=${tid}; DELETE FROM tickets WHERE id=${tid}; DELETE FROM users WHERE email IN ('${email}', '${mate}')`)
  }
})
