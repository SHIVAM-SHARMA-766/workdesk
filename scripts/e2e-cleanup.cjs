#!/usr/bin/env node
// Removes the tickets that e2e mail leaves behind. Two suites (collision,
// forward) send real mail to the support mailbox; Gmail sync later brings it
// back as "Re: E2E collision" / "Fwd: E2E forward me" tickets, after the
// suite has cleaned up. Every workspace that syncs that mailbox gets them,
// production included.
//
//   node scripts/e2e-cleanup.cjs local   deletes them from the local database
//                                        (scripts/e2e.sh runs this after every run)
//   node scripts/e2e-cleanup.cjs prod    deletes them for good on desk.dev2ops.in,
//                                        signed in as the Claude account
//                                        (run after every deploy)
//   node scripts/e2e-cleanup.cjs prod --dry   only lists what it would delete
//
// Only tickets whose subject is exactly one of the e2e subjects (with any
// Re:/Fwd: prefixes) AND whose requester is a support mailbox or an
// @example.invalid address are touched. Prints ids and counts, never secrets.
const { execFileSync } = require('child_process')

const SUBJECT = /^(\s*(re|fwd?|aw)\s*:\s*)*E2E (collision|forward me)\s*$/i
const SQL_SUBJECT = String.raw`^(\s*(re|fwd?|aw)\s*:\s*)*E2E (collision|forward me)\s*$`

function local() {
  const db = process.env.WORKDESK_DATABASE_URL || 'postgres://workdesk:workdesk@127.0.0.1:55432/workdesk?sslmode=disable'
  const out = execFileSync('psql', [db, '-Atqc', `
    DELETE FROM tickets t
    WHERE t.subject ~* '${SQL_SUBJECT}'
      AND (lower(t.requester_email) IN (SELECT lower(email) FROM mailboxes) OR t.requester_email ILIKE '%@example.invalid')
    RETURNING t.id`], { encoding: 'utf8' }).trim()
  const ids = out ? out.split('\n') : []
  console.log(`e2e cleanup (local): ${ids.length} ticket${ids.length === 1 ? '' : 's'} deleted${ids.length ? ` (${ids.join(', ')})` : ''}`)
}

async function prod() {
  const { totp } = require('../e2e/lib.cjs')
  const base = process.env.WORKDESK_PROD_URL || 'https://desk.dev2ops.in'
  const email = process.env.WORKDESK_CLAUDE_EMAIL, password = process.env.WORKDESK_CLAUDE_PASSWORD, secret = process.env.WORKDESK_CLAUDE_TOTP_SECRET
  if (!email || !password || !secret) throw new Error('WORKDESK_CLAUDE_EMAIL, _PASSWORD and _TOTP_SECRET must be set (source the creds file)')
  let cookie = ''
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-workdesk': '1', cookie }, body: body && JSON.stringify(body) })
    const set = r.headers.getSetCookie?.() ?? []
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ')
    const data = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${data.error?.message ?? ''}`)
    return data
  }
  const login = await call('POST', '/api/auth/login', { email, password })
  if (login.state === 'mfa_required') {
    // A code is good once: if a sign-in a moment ago used it, wait for the next one.
    try { await call('POST', '/api/auth/mfa', { code: totp(secret) }) } catch {
      await new Promise((r) => setTimeout(r, (30 - (Math.floor(Date.now() / 1000) % 30) + 1) * 1000))
      await call('POST', '/api/auth/mfa', { code: totp(secret) })
    }
  }
  const boxes = new Set(((await call('GET', '/api/mailboxes')).items ?? []).map((m) => m.email.toLowerCase()))
  const ours = (t) => SUBJECT.test(t.subject) && (boxes.has(t.requester_email.toLowerCase()) || /@example\.invalid$/i.test(t.requester_email))
  const found = new Map() // id -> in trash already
  for (const q of ['E2E collision', 'E2E forward me']) {
    for (const view of ['all', 'archive', 'spam', 'trash']) {
      let cursor = ''
      do {
        const r = await call('GET', `/api/tickets?view=${view}&q=${encodeURIComponent(q)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
        for (const t of r.items ?? []) if (ours(t)) found.set(t.id, view === 'trash')
        cursor = r.next_cursor ?? ''
      } while (cursor)
    }
  }
  const ids = [...found.keys()].sort((a, b) => a - b)
  if (process.argv.includes('--dry')) {
    console.log(`e2e cleanup (prod, dry run): would delete ${ids.length}${ids.length ? ` (${ids.join(', ')})` : ''}`)
    return
  }
  const live = ids.filter((id) => !found.get(id))
  if (live.length) await call('POST', '/api/tickets/trash', { ids: live })
  if (ids.length) await call('POST', '/api/tickets/purge', { ids })
  await call('POST', '/api/auth/logout').catch(() => {})
  console.log(`e2e cleanup (prod): ${ids.length} ticket${ids.length === 1 ? '' : 's'} deleted for good${ids.length ? ` (${ids.join(', ')})` : ''}`)
}

const mode = process.argv[2]
if (mode === 'local') local()
else if (mode === 'prod') prod().catch((e) => { console.error('e2e cleanup (prod) failed:', e.message); process.exit(1) })
else { console.error('usage: node scripts/e2e-cleanup.cjs local|prod'); process.exit(2) }
