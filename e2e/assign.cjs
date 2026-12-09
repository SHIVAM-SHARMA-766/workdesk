// Assigning a ticket and a task: the owner picks an agent on the ticket page
// and in the task drawer; the agent gets notifications, finds the work under
// "Assigned to me", on My Day and with the board's "My tasks" filter.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run, totp, freshWindow } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('assign', async ({ browser, errs, step }) => {
  const email = 'assign-agent@example.invalid'
  const token = 'e2e' + crypto.randomBytes(18).toString('base64url')
  sql(`DELETE FROM users WHERE email='${email}'`)
  const id = Number(sql(`INSERT INTO users (email, password_hash, name, role, modules, status, invited_by, notify_email)
    VALUES ('${email}', '', 'Asha Agent', 'agent', '{tickets,boards}', 'invited', 1, false) RETURNING id`).split('\n')[0])
  sql(`INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at) VALUES (${id}, 'invite', sha256('${token}'::bytea), now() + interval '1 day')`)
  try {
    // The agent joins first so they can be assigned.
    const agent = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
    agent.on('pageerror', (e) => errs.push('agent: ' + e.message))
    await agent.goto(`${BASE}/invite#${token}`)
    await agent.fill('#inv-pw', 'assign-agent-password')
    await agent.click('button:has-text("Join and set up two-factor")')
    await agent.waitForSelector('#code')
    const secret = (await agent.locator('code').first().textContent()).trim()
    await freshWindow()
    await agent.fill('#code', totp(secret))
    await agent.click('button:has-text("Enable 2FA")')
    await agent.click('label:has-text("I have saved") input')
    await agent.click('button:has-text("Continue to workdesk")')
    await agent.waitForSelector('nav[aria-label=Main]')

    const owner = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage()
    owner.on('pageerror', (e) => errs.push('owner: ' + e.message))
    await signIn(owner)

    // Ticket page: pick the agent in the Agent field, then Update.
    const t = (await api(owner, 'GET', '/api/tickets?view=inbox&limit=1')).body.items[0]
    if (!t) throw new Error('no open ticket in the local DB')
    await owner.goto(`${BASE}/tickets/${t.id}`)
    await owner.waitForSelector('#prop-agent')
    await owner.selectOption('#prop-agent', String(id))
    await owner.waitForSelector('text=1 unsaved change')
    await owner.click('section[aria-label=Properties] button:has-text("Update")')
    // Wait for the server, not for text on the page.
    await owner.waitForFunction(async ([tid, uid]) => (await (await fetch(`/api/tickets/${tid}?peek=1`)).json()).ticket.assignee_id === uid, [t.id, id])
    await owner.waitForSelector('section[aria-label=Properties] [role=status]:has-text("Updated")')
    await owner.screenshot({ path: path.join(STATE, 'assign-ticket.png') })
    step(`owner assigned ticket #${t.id} from the Agent field`)

    // Task drawer: assign a task on the first board.
    const board = (await api(owner, 'GET', '/api/projects')).body.items.find((b) => !b.archived)
    const created = await api(owner, 'POST', `/api/projects/${board.id}/issues`, { title: 'E2E assign task' })
    const issue = created.body
    await owner.goto(`${BASE}/boards/${board.id}?issue=${issue.id}`)
    await owner.waitForSelector('select[aria-label=Assignee]')
    await owner.selectOption('aside select[aria-label=Assignee], select[aria-label=Assignee] >> nth=-1', String(id))
    await owner.waitForFunction(async ([iid, uid]) => (await (await fetch('/api/issues/' + iid)).json()).issue?.assignee_id === uid
      || (await (await fetch('/api/issues/' + iid)).json()).assignee_id === uid, [issue.id, id])
    step(`owner assigned task ${issue.key} in the drawer`)

    // Agent: bell badge, notifications page, views, My Day, board filter.
    await agent.goto(BASE + '/')
    const unread = (await api(agent, 'GET', '/api/notifications/unread')).body.count
    if (unread !== 2) throw new Error('unread count ' + unread + ': ' + JSON.stringify((await api(agent, 'GET', '/api/notifications')).body.items.map((n) => n.title)))
    await agent.waitForSelector('a[aria-label="Notifications, 2 unread"] >> visible=true')
    await agent.waitForSelector(`section[aria-label="Assigned to me"] a[href="/tickets/${t.id}"]`)
    await agent.waitForSelector('section[aria-label="Assigned to me"] >> text=E2E assign task')
    await agent.screenshot({ path: path.join(STATE, 'assign-myday.png') })
    await agent.click('a[aria-label="Notifications, 2 unread"] >> visible=true')
    await agent.waitForSelector(`text=#${t.id}`)
    await agent.screenshot({ path: path.join(STATE, 'assign-notifications.png') })
    await agent.click(`[data-notification] >> text=#${t.id}`)
    await agent.waitForURL(new RegExp(`/tickets/${t.id}$`))
    await agent.waitForSelector('a[aria-label="Notifications, 1 unread"] >> visible=true')
    step('agent: bell shows 2, opening one marks it read and goes to the ticket')
    await agent.goto(`${BASE}/tickets?view=mine`)
    await agent.waitForSelector(`li[data-ticket="${t.id}"]`)
    await agent.goto(`${BASE}/boards/${board.id}?assignee=me&sprint=all`)
    await agent.waitForSelector('text=E2E assign task')
    step('agent finds the work in "Assigned to me" and the board\'s My tasks')
    await api(owner, 'DELETE', `/api/issues/${issue.id}`)
  } finally {
    sql(`DELETE FROM users WHERE email='${email}'`)
  }
})
