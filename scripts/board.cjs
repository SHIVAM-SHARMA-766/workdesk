#!/usr/bin/env node
// A small command-line client for a workdesk board, used by the Claude agent
// account to track its own work. Signs in with password + TOTP from
// ~/shivam/creds/.env (WORKDESK_CLAUDE_*), keeps the session cookie in
// e2e/.state/ (gitignored) and talks to the normal JSON API.
//
//   node scripts/board.cjs accept <invite-link>          one-time account setup
//   node scripts/board.cjs list
//   node scripts/board.cjs create "Title" [--type story] [--priority high] [--desc "…"] [--column "To do"] [--parent KEY]
//   node scripts/board.cjs move KEY "In progress"
//   node scripts/board.cjs comment KEY "text"
//   node scripts/board.cjs update KEY --title … --desc … --priority … --due YYYY-MM-DD
//   node scripts/board.cjs check KEY "checklist item"     add a checklist item
//   node scripts/board.cjs done-item KEY <n>               tick checklist item n (1-based)
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const BASE = process.env.WORKDESK_URL || 'https://desk.dev2ops.in'
const BOARD = Number(process.env.WORKDESK_BOARD || 4)
const CREDS = path.join(os.homedir(), 'shivam/creds/.env')
const STATE = path.join(__dirname, '..', 'e2e', '.state')
const COOKIE = path.join(STATE, 'board-cookie.txt')

function env() {
  const out = {}
  for (const line of fs.readFileSync(CREDS, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1')
  }
  return out
}
function b32(s) {
  const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  const out = []
  for (const c of s.toUpperCase().replace(/[^A-Z2-7]/g, '')) bits += a.indexOf(c).toString(2).padStart(5, '0')
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(out)
}
function totp(secret, at = Date.now()) {
  const ctr = Buffer.alloc(8)
  ctr.writeBigUInt64BE(BigInt(Math.floor(at / 30000)))
  const h = crypto.createHmac('sha1', b32(secret)).update(ctr).digest()
  const o = h[h.length - 1] & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0')
}
const freshWindow = () => new Promise((r) => setTimeout(r, (30 - (Date.now() / 1000) % 30) * 1000 + 300))

let cookie = fs.existsSync(COOKIE) ? fs.readFileSync(COOKIE, 'utf8').trim() : ''
async function call(method, p, body) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'X-Workdesk': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const set = r.headers.get('set-cookie')
  if (set) {
    const m = set.match(/wd_session=([^;]*)/)
    if (m) {
      cookie = m[1] ? `wd_session=${m[1]}` : ''
      fs.mkdirSync(STATE, { recursive: true })
      fs.writeFileSync(COOKIE, cookie, { mode: 0o600 })
    }
  }
  const text = await r.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!r.ok) {
    const e = new Error(`${method} ${p}: ${r.status} ${data?.error?.message ?? text}`)
    e.status = r.status
    throw e
  }
  return data
}

async function signIn() {
  const e = env()
  await call('POST', '/api/auth/login', { email: e.WORKDESK_CLAUDE_EMAIL, password: e.WORKDESK_CLAUDE_PASSWORD })
  await freshWindow()
  await call('POST', '/api/auth/mfa', { code: totp(e.WORKDESK_CLAUDE_TOTP_SECRET) })
}
async function api(method, p, body) {
  try {
    return await call(method, p, body)
  } catch (err) {
    if (err.status !== 401) throw err
    await signIn()
    return call(method, p, body)
  }
}

function args(list) {
  const pos = []
  const opt = {}
  for (let i = 0; i < list.length; i++) {
    if (list[i].startsWith('--')) opt[list[i].slice(2)] = list[++i]
    else pos.push(list[i])
  }
  return { pos, opt }
}

async function board() { return api('GET', `/api/projects/${BOARD}/board?sprint=all`) }
async function byKey(key) {
  const r = await api('GET', `/api/issues/by-key/${encodeURIComponent(key)}`)
  return r.issue ?? r
}
async function columnID(name) {
  const b = await board()
  const c = b.columns.find((x) => x.name.toLowerCase() === name.toLowerCase())
  if (!c) throw new Error(`no column "${name}"; have: ${b.columns.map((x) => x.name).join(', ')}`)
  return c.id
}

async function accept(link) {
  const token = link.split('#')[1]
  if (!token) throw new Error('give the full invite link')
  const password = crypto.randomBytes(24).toString('base64url')
  await call('POST', '/api/auth/invite/accept', { token, name: 'Claude', password })
  const setup = await call('POST', '/api/auth/totp/setup')
  await freshWindow()
  const conf = await call('POST', '/api/auth/totp/confirm', { code: totp(setup.secret) })
  // Secrets go to the creds file only; nothing is printed.
  const lines = ['', '# workdesk: Claude agent account (scripts/board.cjs)', 'WORKDESK_CLAUDE_EMAIL="claude@dev2ops.in"',
    `WORKDESK_CLAUDE_PASSWORD="${password}"`, `WORKDESK_CLAUDE_TOTP_SECRET="${setup.secret}"`, `WORKDESK_CLAUDE_RECOVERY_CODES="${conf.recovery_codes.join(' ')}"`, '']
  fs.appendFileSync(CREDS, lines.join('\n'), { mode: 0o600 })
  const me = await call('GET', '/api/auth/me')
  console.log(`joined as ${me.user.name} (${me.user.role}), modules: ${me.user.modules.join(', ')}; secrets saved to ${CREDS}`)
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  const { pos, opt } = args(rest)
  switch (cmd) {
    case 'accept': return accept(pos[0])
    case 'list': {
      const b = await board()
      for (const col of b.columns) {
        const items = b.issues.filter((i) => i.column_id === col.id)
        console.log(`\n## ${col.name} (${items.length})`)
        for (const i of items) console.log(`  ${i.key}  [${i.type}/${i.priority}]  ${i.title}${i.subtask_count ? `  (${i.subtasks_done}/${i.subtask_count} subtasks)` : ''}`)
      }
      return
    }
    case 'create': {
      const body = { title: pos[0], type: opt.type ?? 'task', priority: opt.priority ?? 'normal' }
      if (opt.desc) body.description = opt.desc
      if (opt.column) body.column_id = await columnID(opt.column)
      if (opt.parent) body.parent_id = (await byKey(opt.parent)).id
      const i = await api('POST', `/api/projects/${BOARD}/issues`, body)
      console.log(`${i.key}  ${i.title}`)
      return
    }
    case 'move': {
      const i = await byKey(pos[0])
      await api('PATCH', `/api/issues/${i.id}`, { column_id: await columnID(pos[1]) })
      console.log(`${pos[0]} → ${pos[1]}`)
      return
    }
    case 'comment': {
      const i = await byKey(pos[0])
      await api('POST', `/api/issues/${i.id}/comments`, { body: pos[1] })
      console.log(`commented on ${pos[0]}`)
      return
    }
    case 'update': {
      const i = await byKey(pos[0])
      const body = {}
      if (opt.title) body.title = opt.title
      if (opt.desc) body.description = opt.desc
      if (opt.priority) body.priority = opt.priority
      if (opt.due) body.due_date = opt.due
      await api('PATCH', `/api/issues/${i.id}`, body)
      console.log(`updated ${pos[0]}`)
      return
    }
    case 'check': {
      const i = await byKey(pos[0])
      await api('POST', `/api/issues/${i.id}/checklist`, { text: pos[1] })
      console.log(`checklist item added to ${pos[0]}`)
      return
    }
    case 'done-item': {
      const i = await byKey(pos[0])
      const d = await api('GET', `/api/issues/${i.id}`)
      const item = d.checklist[Number(pos[1]) - 1]
      await api('PATCH', `/api/checklist/${item.id}`, { done: true })
      console.log(`ticked "${item.text}" on ${pos[0]}`)
      return
    }
    default:
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 16).join('\n'))
  }
}
main().catch((e) => { console.error(e.message); process.exit(1) })
