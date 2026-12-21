// Channel routing: a mailbox's new tickets get a group, priority, person or
// team and tags, set on its page; an alias follows the mailbox or has its
// own; another client clears the group; the list says it in words; a logged
// ticket lands in the mailbox's group. Desktop and phone. A throwaway paused
// mailbox, client, group, team and tag; nothing is emailed.
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const path = require('path')
const { BASE, STATE, signIn, api, run } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()
const num = (q) => Number(sql(q).split('\n')[0])

run('routing', async ({ browser, errs, step }) => {
  const tok = 'zqrt' + crypto.randomBytes(3).toString('hex')
  const ids = {}
  try {
    ids.proj = num(`INSERT INTO ticket_projects (key, name) VALUES (upper('${tok.slice(2)}'), 'Client ${tok}') RETURNING id`)
    ids.other = num(`INSERT INTO ticket_projects (key, name) VALUES (upper('X${tok.slice(4)}'), 'Other ${tok}') RETURNING id`)
    ids.group = num(`INSERT INTO ticket_groups (project_id, name) VALUES (${ids.proj}, 'Billing ${tok}') RETURNING id`)
    ids.team = num(`INSERT INTO teams (name) VALUES ('Team ${tok}') RETURNING id`)
    ids.tag = num(`INSERT INTO tags (name, color) VALUES ('tag-${tok}', '#0ea5e9') RETURNING id`)
    ids.mb = num(`INSERT INTO mailboxes (email, username, display_name, password_enc, enabled, project_id)
      VALUES ('${tok}@example.invalid', 'x', 'Route ${tok}', '\\x00', false, ${ids.proj}) RETURNING id`)

    const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } })
    const page = await ctx.newPage()
    page.on('pageerror', (e) => errs.push(e.message))
    await signIn(page)
    const save = async () => {
      await page.click('button:has-text("Save changes")')
      await page.waitForSelector('[role=status]:has-text("Saved")')
    }
    const routing = () => JSON.parse(sql(`SELECT routing FROM mailboxes WHERE id=${ids.mb}`))

    await page.goto(`${BASE}/settings/mailboxes/${ids.mb}`)
    await page.locator('#route-group option', { hasText: `Billing ${tok}` }).waitFor({ state: 'attached' })
    await page.selectOption('#route-group', String(ids.group))
    await page.selectOption('#route-priority', 'high')
    await page.selectOption('#route-assign', `t${ids.team}`)
    await page.locator('[data-testid=routing] button:has-text("Add tag")').click()
    await page.keyboard.type(`tag-${tok}`)
    await page.keyboard.press('Enter')
    await page.locator(`button[aria-label="Remove tag tag-${tok}"]`).waitFor()
    await page.keyboard.press('Escape')
    await save()
    const r = routing()
    if (r.group_id !== ids.group || r.priority !== 'high' || r.assign !== `t${ids.team}` || r.tag_ids.join() !== String(ids.tag)) throw new Error('saved: ' + JSON.stringify(r))
    await page.reload()
    await page.waitForFunction((g) => document.querySelector('#route-group')?.value === g, String(ids.group))
    step('group, priority, team and tag saved on the mailbox')

    await page.click('button:has-text("Add an alias")')
    const li = page.locator('ul[aria-label=Aliases] li').last()
    await li.locator('input[type=email]').fill(`bills-${tok}@example.invalid`)
    const fold = li.locator('button[aria-expanded]')
    if (!(await fold.innerText()).includes('same as the mailbox')) throw new Error('a new alias follows its mailbox')
    await fold.click()
    await li.locator('select[id$="-priority"]').selectOption('urgent')
    await li.locator('select[id$="-assign"]').selectOption('none')
    await page.screenshot({ path: path.join(STATE, 'routing-editor.png'), fullPage: true })
    await save()
    const a = JSON.parse(sql(`SELECT routing FROM mailbox_aliases WHERE mailbox_id=${ids.mb}`))
    if (a.priority !== 'urgent' || a.assign !== 'none' || a.group_id !== null) throw new Error('alias: ' + JSON.stringify(a))
    if (!(await page.locator('ul[aria-label=Aliases] li').last().locator('button[aria-expanded]').innerText()).includes('Urgent priority, nobody in particular')) throw new Error('alias summary')
    step('an alias follows its mailbox, or has its own routing')

    await page.goto(`${BASE}/settings/mailboxes`)
    await page.waitForSelector(`[data-mailbox="${ids.mb}"] >> text=Into Client ${tok}: Billing ${tok}, High priority, Team ${tok} in turn, 1 tag`)
    await page.screenshot({ path: path.join(STATE, 'routing-list.png') })
    step('the mailbox list says where its mail goes')

    const log = await api(page, 'POST', '/api/tickets/log', { mailbox_id: ids.mb, requester_email: `c-${tok}@example.invalid`, source: 'phone', subject: `Call ${tok}`, body: 'Asked about a bill' })
    if (log.status >= 300) throw new Error('log: ' + JSON.stringify(log))
    if (num(`SELECT coalesce(group_id, 0) FROM tickets WHERE id=${log.body.ticket_id}`) !== ids.group) throw new Error('logged ticket not in the group')
    step('a logged ticket lands in the mailbox’s group')

    // Another client has none of these groups: picking it clears the group.
    await page.goto(`${BASE}/settings/mailboxes/${ids.mb}`)
    await page.waitForFunction((g) => document.querySelector('#route-group')?.value === g, String(ids.group))
    await page.selectOption('#mb-project', String(ids.other))
    if (await page.inputValue('#route-group') !== '') throw new Error('group of the old client kept')
    await page.selectOption('#mb-project', String(ids.proj))
    if (await page.inputValue('#route-group') !== String(ids.group)) throw new Error('going back does not bring the group back')
    const bad = await api(page, 'PATCH', `/api/mailboxes/${ids.mb}`, { project_id: ids.other, routing: { ...r } })
    if (bad.status !== 400) throw new Error('another client’s group accepted: ' + bad.status)
    step('another client clears the group; the server refuses a mismatch')

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })).newPage()
    phone.on('pageerror', (e) => errs.push(e.message))
    await phone.goto(`${BASE}/settings/mailboxes/${ids.mb}`)
    await phone.locator('ul[aria-label=Aliases] button[aria-expanded]').click()
    const over = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (over > 1) throw new Error('phone overflows by ' + over)
    await phone.locator('[data-testid=routing]').scrollIntoViewIfNeeded()
    await phone.screenshot({ path: path.join(STATE, 'routing-phone.png') })
    step('phone: fits')
  } finally {
    if (ids.mb) {
      sql(`DELETE FROM activity WHERE (entity_type='ticket' AND entity_id IN (SELECT id FROM tickets WHERE mailbox_id=${ids.mb})) OR (entity_type='mailbox' AND entity_id=${ids.mb})`)
      sql(`DELETE FROM mailboxes WHERE id=${ids.mb}`)
    }
    if (ids.tag) sql(`DELETE FROM tags WHERE id=${ids.tag}`)
    if (ids.team) sql(`DELETE FROM teams WHERE id=${ids.team}`)
    if (ids.group) sql(`DELETE FROM ticket_groups WHERE id=${ids.group}`)
    sql(`DELETE FROM ticket_projects WHERE id IN (${ids.proj || 0}, ${ids.other || 0})`)
  }
})
