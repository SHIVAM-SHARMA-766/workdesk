// Contacts and companies have pages of their own (they used to open in a
// drawer over the list): new contact on its own page, fields save on leaving
// them, the company page lists its people and adds one with the company
// filled in, old ?contact= / ?company= links still land, delete goes back to
// the list. Everything made here is deleted at the end.
const crypto = require('crypto')
const { BASE, signIn, api, run } = require('./lib.cjs')

run('contacts', async ({ browser, errs, step }) => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const tag = crypto.randomBytes(3).toString('hex')
  const coName = `E2E Co ${tag}`
  const person = `E2E Person ${tag}`
  const made = { contacts: [], company: 0 }

  try {
    const co = await api(page, 'POST', '/api/companies', { name: coName })
    made.company = co.body.id

    await page.goto(`${BASE}/contacts/people`)
    await page.click('a:has-text("New contact")')
    await page.waitForURL(/\/contacts\/people\/new$/)
    await page.fill('label:has-text("Name") input', person)
    await page.fill('label:has-text("Email") input', `person-${tag}@example.invalid`)
    await page.fill('label:has-text("Company") input', coName)
    await page.fill('label:has-text("Title") input', 'IT manager')
    await page.click('button:has-text("Add contact")')
    await page.waitForURL(/\/contacts\/people\/\d+$/)
    const cid = Number(page.url().split('/').pop())
    made.contacts.push(cid)
    await page.waitForSelector(`h1:has-text("${person}")`)
    await page.waitForSelector(`header a:has-text("${coName}")`)
    if (await page.locator('.fixed.inset-0').count()) throw new Error('contact opened over the list')
    for (const s of ['Details', 'Communication history', 'Tickets', 'Linked']) await page.waitForSelector(`section[aria-label="${s}"]`)
    step('new contact on its own page opens the contact page, company linked')

    const phone = page.locator('section[aria-label="Details"] label:has-text("Phone") input')
    await phone.fill('+91 98100 00000')
    await phone.blur()
    await page.waitForFunction(async (id) => (await (await fetch(`/api/contacts/${id}`)).json()).contact.phone === '+91 98100 00000', cid)
    step('a field saves when you leave it')

    await page.goto(`${BASE}/contacts/people?contact=${cid}`)
    await page.waitForURL(new RegExp(`/contacts/people/${cid}$`))
    await page.goto(`${BASE}/contacts/companies?company=${made.company}`)
    await page.waitForURL(new RegExp(`/contacts/companies/${made.company}$`))
    step('old ?contact= and ?company= links land on the pages')

    await page.waitForSelector(`section[aria-label="People (1)"] a:has-text("${person}")`)
    for (const s of ['Details', 'Communication history', 'At a glance', 'Email domains']) await page.waitForSelector(`section[aria-label="${s}"]`)
    await page.click('section[aria-label="People (1)"] a:has-text("Add")')
    await page.waitForURL(/\/contacts\/people\/new\?company_name=/)
    if ((await page.inputValue('label:has-text("Company") input')) !== coName) throw new Error('company not filled in')
    await page.goBack()
    step('company page lists its people; Add starts a contact at that company')

    await page.goto(`${BASE}/contacts/people`)
    await page.fill('input[placeholder="Name, email, company, title"]', person)
    await page.click(`tr:has-text("${person}")`)
    await page.waitForURL(new RegExp(`/contacts/people/${cid}$`))
    await page.click(`button:has-text("Delete contact")`)
    await page.click(`button:has-text("Delete ${person}?")`)
    await page.waitForURL(/\/contacts\/people$/)
    made.contacts = []
    step('list row opens the page; delete returns to the list')

    const mobile = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await page.context().storageState() })).newPage()
    mobile.on('pageerror', (e) => errs.push(e.message))
    await mobile.goto(`${BASE}/contacts/companies/${made.company}`)
    await mobile.waitForSelector('section[aria-label="Email domains"]')
    const over = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (over > 1) throw new Error('phone page scrolls sideways by ' + over + 'px')
    await mobile.screenshot({ path: require('path').join(require('./lib.cjs').STATE, 'contacts-company-phone.png'), fullPage: true })
    step('phone: company page fits the screen')
  } finally {
    for (const id of made.contacts) await api(page, 'DELETE', `/api/contacts/${id}`)
    if (made.company) await api(page, 'DELETE', `/api/companies/${made.company}`)
  }
})
