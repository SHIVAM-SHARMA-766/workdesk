// The reply editor: formatting from the toolbar and keys, lists that continue
// on Enter, a preview rendered by the server (signature included), and the
// Insert menu with reply templates and knowledge articles. Nothing is sent:
// the draft is discarded at the end.
const { execFileSync } = require('child_process')
const { BASE, signIn, api, run, until } = require('./lib.cjs')

const DB = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
const sql = (q) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim()

run('composer', async ({ browser, errs, step }) => {
  const stamp = Date.now().toString(36)
  const [mb, proj] = sql(`SELECT id, coalesce(project_id, 0) FROM mailboxes WHERE enabled ORDER BY id LIMIT 1`).split('|')
  const tid = Number(sql(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, project_id, message_count, last_message_at)
    VALUES (${mb}, 'E2E composer ${stamp} printer jams', 'cust-cmp@example.invalid', 'Asha Rao', 'open', nullif(${proj}, 0), 1, now()) RETURNING id`).split('\n')[0])
  sql(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, subject, text_body, sent_at)
    VALUES (${tid}, ${mb}, 'in', 'cust-cmp@example.invalid', 'Asha Rao', 'E2E composer', 'The printer jams.', now())`)
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const tpl = await api(page, 'POST', '/api/reply-templates', { name: `E2E greet ${stamp}`, body: 'Hello {{requester.first_name}}, thanks for writing.' })
  try {
    await page.goto(`${BASE}/tickets/${tid}`)
    await page.click('[role=toolbar][aria-label="Ticket actions"] button:has-text("Reply")')
    const box = 'textarea[aria-label="Reply"]'
    await page.waitForSelector(box)
    await page.evaluate((id) => localStorage.removeItem(`wd.draft.ticket.${id}`), tid)

    // Ctrl+B wraps the selection; the toolbar does lists; Enter continues them.
    await page.fill(box, 'Please restart it')
    await page.focus(box)
    await page.evaluate((s) => { const t = document.querySelector(s); t.setSelectionRange(7, 14) }, box)
    await page.keyboard.press('Control+b')
    if ((await page.inputValue(box)) !== 'Please **restart** it') throw new Error('bold: ' + await page.inputValue(box))
    if (page.url().includes('/search')) throw new Error('Ctrl+K/B leaked to the page')
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.click('button[aria-label="Bulleted list"]')
    await page.keyboard.type('unplug')
    await page.keyboard.press('Enter')
    await page.keyboard.type('wait')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter') // an empty item ends the list
    await page.keyboard.type('Thanks')
    const v = await page.inputValue(box)
    if (v !== 'Please **restart** it\n- unplug\n- wait\nThanks') throw new Error('lists: ' + JSON.stringify(v))
    step('formatting keys, toolbar lists and list continuation')

    // Link row: selected words become a link.
    await page.evaluate((s) => { const t = document.querySelector(s); t.setSelectionRange(t.value.length - 6, t.value.length) }, box)
    await page.click('button[aria-label="Link"]')
    await page.fill('input[aria-label="Link address"]', 'acme.io/help')
    await page.keyboard.press('Enter')
    if (!(await page.inputValue(box)).endsWith('[Thanks](https://acme.io/help)')) throw new Error('link: ' + await page.inputValue(box))
    step('link added from the link row')

    // Preview: the server's rendering.
    await page.click('button[role=tab][aria-label=Preview]')
    const frame = page.frameLocator('[aria-label="Email preview"] iframe')
    await frame.locator('strong:text-is("restart")').waitFor()
    await frame.locator('li:text-is("unplug")').waitFor()
    await frame.locator('a[href="https://acme.io/help"]').waitFor()
    if (await page.isVisible(box)) throw new Error('textarea shown in preview')
    step('preview renders bold, list and link as the customer sees them')

    // Insert menu: the template, filled for this customer.
    await page.click('button[role=tab][aria-label=Write]')
    await page.click('button[title="Insert a reply template or a knowledge article"]')
    await page.fill('input[aria-label="Search templates and articles"]', `greet ${stamp}`)
    await page.click(`[role=menu] button:has-text("E2E greet ${stamp}")`)
    await until(page, (s) => document.querySelector(s)?.value.includes('Hello Asha, thanks for writing.'), box, 5000)
    step('template inserted from the Insert menu, filled for the customer')

    // Note mode keeps the plain note box with @mentions.
    await page.click('button[role=tab]:has-text("Note")')
    await page.waitForSelector('textarea[aria-label="Note"]')
    if (await page.isVisible('[role=toolbar][aria-label=Formatting]')) throw new Error('formatting bar on a note')
    step('notes stay plain')

    // Phone: the toolbar fits.
    await page.click('button[role=tab]:has-text("Reply")')
    await page.setViewportSize({ width: 390, height: 844 })
    const over = await page.evaluate(() => { const t = document.querySelector('[role=toolbar][aria-label=Formatting]'); return t.scrollWidth - t.clientWidth })
    if (over > 2) throw new Error('formatting toolbar overflows on phone by ' + over)
    step('toolbar fits a phone')
    await page.setViewportSize({ width: 1500, height: 950 })
    await page.click('button[aria-label="Discard draft"]')
    await page.click('button[aria-label="Discard draft"]')
  } finally {
    await api(page, 'DELETE', `/api/reply-templates/${tpl.body.id}`).catch(() => {})
    sql(`DELETE FROM tickets WHERE id = ${tid}`)
  }
})
