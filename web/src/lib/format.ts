export function relTime(iso: string): string {
  const d = new Date(iso)
  const diff = (Date.now() - d.getTime()) / 1000
  if (diff < 60) return 'now'
  if (diff < 3600) return `${Math.floor(diff / 60)}m`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`
  if (diff < 7 * 86400) return `${Math.floor(diff / 86400)}d`
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

// "5m ago", "3d ago", or "on 1 Dec" once it is older than a week.
export function ago(iso: string): string {
  const r = relTime(iso)
  if (r === 'now') return 'just now'
  return /^\d+[mhd]$/.test(r) ? `${r} ago` : `on ${r}`
}

export function fullTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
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
  overdue: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300',
  soon: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  ok: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300',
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

export function dueLabel(due: string, done: boolean): { text: string; cls: string } {
  const today = ymd()
  const d = new Date(due + 'T00:00:00')
  const text = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  if (done) return { text, cls: 'text-zinc-400' }
  if (due < today) return { text, cls: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' }
  if (due === today) return { text: 'Today', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200' }
  return { text, cls: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300' }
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
