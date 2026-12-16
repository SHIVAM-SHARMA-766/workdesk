// One word for each thing: a ticket belongs to a client, a board holds tasks.
// Reads the text people can see straight from the source (web app and server
// messages) and fails when “project”, “issue” or “card” is used for them.
// Then checks that a task link in an article works in both spellings.
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const { BASE, signIn, api, run } = require('./lib.cjs')
const ROOT = path.join(__dirname, '..')
const OLD = /\b(projects?|issues?|cards?)\b/i

const files = (dir, re) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(dir, e.name), re) : re.test(e.name) ? [path.join(dir, e.name)] : [])

// Code, not text: class names, routes, selectors, single lowercase keys.
const HIDDEN_ATTRS = ['className', 'to', 'href', 'path', 'key', 'id', 'htmlFor', 'name', 'type', 'value']
const isCode = (t) => /^[a-z0-9_:-]*$/.test(t) || /[/?&]|\[data-|class=/.test(t) || /(^|\s)(card|flex|block|w-full)(\s|$).*\b(p-\d|flex|overflow|block|rounded|w-full|hidden|divide|group|space-y|text-|h-fit|table)/.test(t)

async function webText() {
  const { parseAst } = await import(pathToFileURL(path.join(ROOT, 'web/node_modules/vite/dist/node/index.js')).href)
  const out = []
  let seen = 0
  for (const f of files(path.join(ROOT, 'web/src'), /\.tsx?$/)) {
    const src = fs.readFileSync(f, 'utf8')
    const add = (n, t) => { seen++; if (OLD.test(t) && !isCode(t.trim())) out.push(`${path.relative(ROOT, f)}:${src.slice(0, n.start).split('\n').length} “${t.trim().replace(/\s+/g, ' ').slice(0, 80)}”`) }
    const walk = (n) => {
      if (!n || typeof n !== 'object') return
      if (Array.isArray(n)) return n.forEach(walk)
      if (n.type === 'ImportDeclaration' || /^TS(Type|Interface|Literal|Union)/.test(n.type ?? '')) return
      if (n.type === 'JSXAttribute' && HIDDEN_ATTRS.includes(n.name.name)) return
      // Search words are for finding a setting by its old name.
      if (n.type === 'Property' && n.key?.name === 'keywords') return
      if (n.type === 'JSXText') add(n, n.value)
      else if (n.type === 'Literal' && typeof n.value === 'string') add(n, n.value)
      else if (n.type === 'TemplateElement') add(n, n.value.cooked ?? '')
      for (const k in n) if (k !== 'type') walk(n[k])
    }
    walk(parseAst(src, { lang: f.endsWith('x') ? 'tsx' : 'ts' }))
  }
  if (seen < 3000) throw new Error(`only ${seen} texts read: the check itself is broken`)
  return out
}

// Server messages: the string of every error a person can get.
function serverText() {
  const out = []
  let seen = 0
  for (const f of files(path.join(ROOT, 'internal'), /^(?!.*_test\.go$).*\.go$/)) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (!/ErrInvalid|ErrConflict|NewError\(|[a-z]+Err\("|invalidf?\("/.test(line)) return
      for (const [, t] of line.matchAll(/"((?:[^"\\]|\\.)*)"/g)) { seen++; if (OLD.test(t) && / /.test(t)) out.push(`${path.relative(ROOT, f)}:${i + 1} “${t}”`) }
    })
  }
  if (seen < 100) throw new Error(`only ${seen} server messages read: the check itself is broken`)
  return out
}

run('wording', async ({ browser, errs, step }) => {
  const bad = [...await webText(), ...serverText()]
  if (bad.length) throw new Error(`old words: ${bad.join('; ')}`)
  step('no “project”, “issue” or “card” in the app’s own text')

  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  page.on('pageerror', (e) => errs.push(e.message))
  await signIn(page)
  const task = (await api(page, 'GET', '/api/issues?open=1&limit=1')).body.items[0]
  const space = (await api(page, 'GET', '/api/kb/spaces')).body.items.find((s) => s.kind === 'normal')
  const art = (await api(page, 'POST', '/api/kb/pages', { space_id: space.id, title: `E2E wording ${Date.now()}`, body: `New [[task:${task.key}]] and old [[issue:${task.key}|older]]` })).body
  try {
    for (const text of [task.key, 'older']) {
      await page.goto(`${BASE}/kb/${art.id}`)
      await page.locator(`a.mention:text-is("${text}")`).click()
      await page.waitForURL(new RegExp(`/tasks/${task.key}`))
    }
  } finally {
    await api(page, 'DELETE', `/api/kb/pages/${art.id}`)
  }
  step('a task link in an article works as [[task:…]] and as [[issue:…]]')

  await page.goto(BASE + '/reports?tab=volume')
  await page.getByText('By client', { exact: true }).waitFor()
  const csv = await page.evaluate(async () => (await (await fetch('/api/tickets/export?view=all')).text()).split('\n')[0]).catch(() => '')
  if (csv.includes('Subject') && !csv.includes(',Client,')) throw new Error(`ticket CSV columns: ${csv}`)
  step(`reports say client${csv.includes('Subject') ? ', and so does the ticket CSV' : ''}`)
})
