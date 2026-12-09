import type { Grain } from './types'

// A duration in minutes, short: "45m", "3h 20m", "2d 4h".
export function dur(m: number | null | undefined): string {
  if (m == null || !isFinite(m)) return '—'
  if (m < 1) return '<1m'
  if (m < 60) return `${Math.round(m)}m`
  if (m < 1440) {
    const h = Math.floor(m / 60), r = Math.round(m % 60)
    return h >= 10 || r === 0 ? `${Math.round(m / 60)}h` : `${h}h ${r}m`
  }
  const d = Math.floor(m / 1440), h = Math.round((m % 1440) / 60)
  return d >= 10 || h === 0 ? `${Math.round(m / 1440)}d` : `${d}d ${h}h`
}

export const num = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString())
export const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—')
export const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : null)

const D = (s: string) => new Date(s + 'T00:00:00')
const short: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }

// Bucket labels: "Dec 2", "Dec 2 – 8", "Dec 2026".
export function bucketLabel(b: string, grain: Grain, long = false): string {
  const d = D(b)
  if (grain === 'month') return d.toLocaleDateString(undefined, { month: long ? 'long' : 'short', year: 'numeric' })
  if (grain === 'week') {
    const end = new Date(d); end.setDate(d.getDate() + 6)
    return long ? `Week of ${d.toLocaleDateString(undefined, { ...short, year: 'numeric' })}` : `${d.toLocaleDateString(undefined, short)} – ${end.getMonth() === d.getMonth() ? end.getDate() : end.toLocaleDateString(undefined, short)}`
  }
  return d.toLocaleDateString(undefined, long ? { weekday: 'short', ...short, year: 'numeric' } : short)
}

export function rangeLabel(from: string, to: string): string {
  const a = D(from), b = D(to)
  const sameYear = a.getFullYear() === b.getFullYear()
  if (from === to) return a.toLocaleDateString(undefined, { ...short, year: 'numeric' })
  return `${a.toLocaleDateString(undefined, sameYear ? short : { ...short, year: 'numeric' })} – ${b.toLocaleDateString(undefined, { ...short, year: 'numeric' })}`
}

// Change against the previous period, as a fraction (null when unknown).
export function change(cur: number | null | undefined, prev: number | null | undefined): number | null {
  if (cur == null || prev == null) return null
  if (prev === 0) return cur === 0 ? 0 : null
  return (cur - prev) / prev
}

// CSV in the browser: formulas defused, quotes doubled, BOM for Excel.
export function downloadCSV(name: string, rows: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => {
    let s = v == null ? '' : String(v)
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name.endsWith('.csv') ? name : name + '.csv'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

// Minutes as decimal hours for CSV (spreadsheets can sum them).
export const hours = (m: number | null | undefined) => (m == null ? '' : (m / 60).toFixed(2))
