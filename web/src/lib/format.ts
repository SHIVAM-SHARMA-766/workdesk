// Every date, time and number shown in the app goes through these helpers, in
// the workspace's locale (Settings › Organisation › Date format; "" follows
// each person's browser). The choice is cached so the first paint already uses it.
let LOCALE: string | undefined = (() => { try { return localStorage.getItem('wd.locale') || undefined } catch { return undefined } })()

export const LOCALES: [string, string][] = [
  ['', 'Browser default'], ['en-IN', 'English (India)'], ['en-GB', 'English (UK)'], ['en-US', 'English (US)'],
  ['en-AU', 'English (Australia)'], ['de-DE', 'Deutsch'], ['fr-FR', 'Français'], ['es-ES', 'Español'], ['pt-BR', 'Português (Brasil)'], ['ja-JP', '日本語'],
]

export function getLocale(): string { return LOCALE ?? '' }

// setLocale returns true when it changed (the caller re-renders the app).
export function setLocale(l: string): boolean {
  const next = l || undefined
  if (next === LOCALE) return false
  LOCALE = next
  try { if (l) localStorage.setItem('wd.locale', l); else localStorage.removeItem('wd.locale') } catch { /* private mode */ }
  return true
}

// The workspace's time zone (Settings › Organisation), for counting days the
// same way for everyone: reports, created-date filters, the audit log. Times
// themselves still show in each person's own zone. "" means not set.
// Cached like the locale, so the first page already counts days right.
let ZONE = (() => { try { return localStorage.getItem('wd.zone') || '' } catch { return '' } })()
export const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
export function cachedZone(): string { return ZONE }
export function setTimeZone(z: string) {
  ZONE = z
  try { if (z) localStorage.setItem('wd.zone', z); else localStorage.removeItem('wd.zone') } catch { /* private mode */ }
}
// The zone days are counted in: the workspace's, else this browser's.
export function dayZone(): string { return ZONE || browserZone() }
export function workspaceZoneSet(): boolean { return !!ZONE }

// A Date from an ISO timestamp, a Date, or a plain YYYY-MM-DD (read as local, never UTC).
export function toDate(v: string | Date): Date {
  if (v instanceof Date) return v
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`) : new Date(v)
}

export function fmtDate(v: string | Date, o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }): string {
  return toDate(v).toLocaleDateString(LOCALE, o)
}
export function fmtTime(v: string | Date, o: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }): string {
  return toDate(v).toLocaleTimeString(LOCALE, o)
}
export function fmtDateTime(v: string | Date, o: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }): string {
  return toDate(v).toLocaleString(LOCALE, o)
}
// "14 Dec", with the year only when it is not this year.
export function shortDate(v: string | Date): string {
  const d = toDate(v)
  return fmtDate(d, { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) })
}
export function fmtNum(n: number): string { return n.toLocaleString(LOCALE) }

export function relTime(iso: string): string {
  const d = new Date(iso)
  const diff = (Date.now() - d.getTime()) / 1000
  if (diff < 60) return 'now'
  if (diff < 3600) return `${Math.floor(diff / 60)}m`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`
  if (diff < 7 * 86400) return `${Math.floor(diff / 86400)}d`
  return shortDate(d)
}

// "5m ago", "3d ago", or "on 1 Dec" once it is older than a week.
export function ago(iso: string): string {
  const r = relTime(iso)
  if (r === 'now') return 'just now'
  return /^\d+[mhd]$/.test(r) ? `${r} ago` : `on ${r}`
}

// "in 12 days", "in 1 day", "within a day": time left until a deadline.
export function daysLeft(iso: string): string {
  const d = Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000)
  return d >= 2 ? `in ${d} days` : d === 1 ? 'in 1 day' : 'within a day'
}

export function fullTime(iso: string): string {
  return fmtDateTime(iso)
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function initials(name: string, email: string): string {
  const src = name.trim() || email
  const parts = src.split(/[\s@._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase()
}

// SLA label: "Overdue 3h", "Due in 45m", "Due in 5h".
export function slaLabel(iso: string): { text: string; level: 'overdue' | 'soon' | 'ok' } {
  const ms = new Date(iso).getTime() - Date.now()
  const abs = Math.abs(ms)
  const span = abs < 3600_000 ? `${Math.max(1, Math.round(abs / 60_000))}m` : abs < 86400_000 ? `${Math.round(abs / 3600_000)}h` : `${Math.round(abs / 86400_000)}d`
  if (ms < 0) return { text: `Overdue ${span}`, level: 'overdue' }
  return { text: `Due in ${span}`, level: ms < 2 * 3600_000 ? 'soon' : 'ok' }
}

export const slaClass = {
  overdue: 'bg-red-100 text-red-700',
  soon: 'bg-amber-100 text-amber-800',
  ok: 'bg-zinc-100 text-zinc-600',
}

export function minutes(m: number): string {
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  const r = m % 60
  return r ? `${h}h ${r}m` : `${h}h`
}

// Local YYYY-MM-DD (not UTC) for date inputs and due-date comparisons.
export function ymd(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function dueLabel(due: string, done: boolean): { text: string; cls: string; hint: string } {
  const today = ymd()
  const d = new Date(due + 'T00:00:00')
  const text = shortDate(d)
  if (done) return { text, cls: 'text-zinc-400', hint: `Was due ${text}` }
  const days = Math.round((d.getTime() - new Date(today + 'T00:00:00').getTime()) / 86_400_000)
  const n = `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`
  if (days < 0) return { text, cls: 'bg-red-100 text-red-700', hint: `${n} overdue` }
  if (days === 0) return { text: 'Today', cls: 'bg-amber-100 text-amber-800', hint: 'Due today' }
  if (days <= 2) return { text, cls: 'bg-yellow-100 text-yellow-800', hint: `Due in ${n}` }
  return { text, cls: 'bg-zinc-100 text-zinc-600', hint: `Due in ${n}` }
}

// Decode a data: URL without fetch() (the CSP's connect-src does not allow data:).
export function dataURLToBlob(url: string): Blob {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url)
  if (!m) throw new Error('not a data URL')
  const mime = m[1] || 'application/octet-stream'
  if (!m[2]) return new Blob([decodeURIComponent(m[3])], { type: mime })
  const bin = atob(m[3])
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}
