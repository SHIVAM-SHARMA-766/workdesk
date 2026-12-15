import { ArrowDownRight, ArrowUpRight, Download, Info, Minus, Table2 } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { downloadCSV, num } from './format'
import { fmtNum, fmtTime } from '../../lib/format'

export const C = {
  brand: '#4f46e5', resolved: '#10b981', amber: '#f59e0b', red: '#dc2626', sky: '#0ea5e9', zinc: '#a1a1aa', violet: '#8b5cf6',
}
export const PRIORITY_COLOR: Record<string, string> = { urgent: '#dc2626', high: '#f59e0b', normal: '#0ea5e9', low: '#a1a1aa' }

// ---- Card ----

// A report section. `table` is the same data as rows, shown in place of the
// chart on request and used for the CSV download.
export function Card({ title, hint, children, table, csvName, actions, className = '' }: {
  title: string; hint?: string; children: ReactNode; className?: string; actions?: ReactNode
  table?: { head: string[]; rows: (string | number)[][] }; csvName?: string
}) {
  const [asTable, setAsTable] = useState(false)
  const id = useId()
  return (
    <section className={`card flex min-w-0 flex-col p-4 ${className}`} aria-labelledby={id}>
      <div className="mb-3 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 id={id} className="text-sm font-semibold text-zinc-900">{title}</h2>
          {hint && <p className="mt-0.5 text-xs text-zinc-500">{hint}</p>}
        </div>
        {actions}
        {table && (
          <>
            <button className={`btn-ghost p-1.5 ${asTable ? 'bg-zinc-100 text-brand-700' : 'text-zinc-500'}`} onClick={() => setAsTable((v) => !v)}
              aria-pressed={asTable} title={asTable ? 'Show chart' : 'Show as table'} aria-label={`${title}: show as table`}><Table2 size={14} /></button>
            {csvName && <CsvButton name={csvName} head={table.head} rows={table.rows} label={title} />}
          </>
        )}
      </div>
      <div className="min-w-0 flex-1">{asTable && table ? <DataTable head={table.head} rows={table.rows} /> : children}</div>
    </section>
  )
}

export function CsvButton({ name, head, rows, label }: { name: string; head: string[]; rows: (string | number)[][]; label: string }) {
  return (
    <button className="btn-ghost p-1.5 text-zinc-500" title="Download CSV" aria-label={`${label}: download CSV`}
      onClick={() => downloadCSV(name, [head, ...rows])}><Download size={14} /></button>
  )
}

export function DataTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="max-h-80 overflow-auto rounded-md border border-zinc-200">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-zinc-50 text-zinc-500">
          <tr>{head.map((h, i) => <th key={i} className={`px-2.5 py-1.5 font-medium ${i ? 'text-right' : ''}`}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 tabular-nums">
          {rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={`px-2.5 py-1.5 ${j ? 'text-right' : ''}`}>{typeof c === 'number' ? fmtNum(c) : c}</td>)}</tr>)}
          {rows.length === 0 && <tr><td className="px-2.5 py-3 text-zinc-500" colSpan={head.length}>No data</td></tr>}
        </tbody>
      </table>
    </div>
  )
}

export function Info2({ text }: { text: string }) {
  return <span title={text} aria-label={text} className="inline-flex cursor-help text-zinc-400"><Info size={12} /></span>
}

// ---- KPI tile ----

// better: which way is good news. Times are better down, volumes are neutral.
export function Kpi({ label, value, sub, delta, better = 'none', prevLabel, to, hint }: {
  label: string; value: ReactNode; sub?: ReactNode; delta?: number | null; better?: 'up' | 'down' | 'none'; prevLabel?: string; to?: string; hint?: string
}) {
  const body = (
    <>
      <p className="flex items-center gap-1 text-xs font-medium text-zinc-500">{label}{hint && <Info2 text={hint} />}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums tracking-tight text-zinc-900 sm:mt-1.5 sm:text-2xl">{value}</p>
      <div className="mt-1 flex min-h-4 flex-wrap items-center gap-x-2 text-xs text-zinc-500">
        {delta !== undefined && <Delta d={delta} better={better} prevLabel={prevLabel} />}
        {sub}
      </div>
    </>
  )
  return to
    ? <Link to={to} className="card block min-w-0 p-3 transition-colors hover:border-brand-500 sm:p-4">{body}</Link>
    : <div className="card min-w-0 p-3 sm:p-4">{body}</div>
}

export function Delta({ d, better, prevLabel }: { d: number | null; better: 'up' | 'down' | 'none'; prevLabel?: string }) {
  const vs = prevLabel ? ` vs ${prevLabel}` : ''
  if (d == null) return null // nothing to compare with: the period line says so once
  const p = Math.round(d * 100)
  if (p === 0) return <span className="inline-flex items-center gap-0.5 text-zinc-500" title={`No change${vs}`}><Minus size={12} />0%</span>
  const up = p > 0
  const good = better === 'none' ? null : (better === 'up') === up
  const cls = good == null ? 'text-zinc-600' : good ? 'text-emerald-700' : 'text-red-600'
  return (
    <span className={`inline-flex items-center gap-0.5 font-medium ${cls}`} title={`${up ? 'Up' : 'Down'} ${Math.abs(p)}%${vs}`}>
      {up ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}{Math.abs(p)}%<span className="sr-only">{vs}</span>
    </span>
  )
}

// ---- Chart (time or category on x) ----

export type SeriesDef = { key: string; label: string; color: string; kind?: 'bar' | 'line' }

// Tick step on round values: whole counts (1, 2, 5, 10…) or tidy
// durations in minutes (15m, 1h, 4h, 1d…). At most five steps.
const DURATION_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720, 1440, 2880, 4320, 7200, 10080, 20160, 43200, 86400, 129600, 259200]
function niceStep(max: number, unit: 'count' | 'minutes'): number {
  if (max <= 0) return 1
  if (unit === 'minutes') return DURATION_STEPS.find((s) => max / s <= 5) ?? Math.ceil(max / 5)
  const k = Math.pow(10, Math.floor(Math.log10(max / 5)))
  for (const m of [1, 2, 2.5, 5, 10]) {
    const step = m * k
    if (step >= 1 && Number.isInteger(step) && max / step <= 5) return step
  }
  return Math.max(1, Math.ceil(max / 5))
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setW(el.clientWidth)
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

// Chart draws bars (grouped, or stacked) and lines over shared x points.
// Hover or arrow keys show the values at a point.
export function Chart({ points, series, xLabel, xLong, format = num, height = 220, stacked = false, empty = 'Nothing in this period', label, unit = 'count' }: {
  points: { key: string; values: Record<string, number | null> }[]
  series: SeriesDef[]; xLabel: (k: string) => string; xLong?: (k: string) => string; format?: (v: number) => string
  height?: number; stacked?: boolean; empty?: string; label: string; unit?: 'count' | 'minutes'
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  // The legend has its own line above the plot, so tall bars never run under it.
  const padL = 44, padR = 8, padT = series.length > 1 ? 28 : 10, padB = 26
  const iw = Math.max(0, width - padL - padR), ih = height - padT - padB
  const bars = series.filter((s) => (s.kind ?? 'bar') === 'bar')
  const lines = series.filter((s) => s.kind === 'line')
  const allEmpty = points.every((p) => series.every((s) => !p.values[s.key]))
  const [max, step] = useMemo(() => {
    let m = 0
    for (const p of points) {
      const barVals = bars.map((s) => p.values[s.key] ?? 0)
      m = Math.max(m, stacked ? barVals.reduce((a, b) => a + b, 0) : Math.max(0, ...barVals), ...lines.map((s) => p.values[s.key] ?? 0))
    }
    const st = niceStep(m, unit)
    return [Math.max(st, Math.ceil(m / st) * st), st]
  }, [points, series, stacked, unit]) // eslint-disable-line react-hooks/exhaustive-deps
  const n = points.length
  const band = n ? iw / n : 0
  const y = (v: number) => padT + ih - (v / max) * ih
  const ticks = allEmpty ? [0] : Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step)
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(iw / 64))))
  const groupW = Math.min(band * 0.84, stacked ? 56 : 28 * bars.length + 4)
  const barW = stacked ? groupW : bars.length ? groupW / bars.length : 0
  const gap = stacked ? 0 : barW < 10 ? 0.5 : 1 // each side of a grouped bar

  const onKey = (e: React.KeyboardEvent) => {
    if (!n) return
    if (e.key === 'ArrowRight') { e.preventDefault(); setActive((a) => (a == null ? 0 : Math.min(n - 1, a + 1))) }
    if (e.key === 'ArrowLeft') { e.preventDefault(); setActive((a) => (a == null ? n - 1 : Math.max(0, a - 1))) }
    if (e.key === 'Home') { e.preventDefault(); setActive(0) }
    if (e.key === 'End') { e.preventDefault(); setActive(n - 1) }
    if (e.key === 'Escape') setActive(null)
  }
  const tip = active != null ? points[active] : null
  const tipX = active != null ? padL + band * active + band / 2 : 0

  return (
    <div ref={ref} className="relative w-full select-none" style={{ height }}>
      <Legend series={series} />
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={`${label}. Use the arrow keys to read each point.`} tabIndex={0} onKeyDown={onKey}
          onBlur={() => setActive(null)} className="block overflow-visible rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40"
          onMouseLeave={() => setActive(null)}>
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} stroke={i ? '#f4f4f5' : '#e4e4e7'} />
              <text x={padL - 6} y={y(t)} dy="0.32em" textAnchor="end" className="fill-zinc-400 text-[10px] tabular-nums">{i === 0 && allEmpty ? '' : format(t)}</text>
            </g>
          ))}
          {active != null && <rect x={padL + band * active} y={padT} width={band} height={ih} fill="#f4f4f5" />}
          {points.map((p, i) => {
            const x0 = padL + band * i + (band - groupW) / 2
            let acc = 0
            return (
              <g key={p.key}>
                {bars.map((s, j) => {
                  const v = p.values[s.key] ?? 0
                  if (!v) return null
                  const top = stacked ? y(acc + v) : y(v)
                  const h = stacked ? y(acc) - y(acc + v) : padT + ih - y(v)
                  acc += v
                  return <rect key={s.key} data-bar={s.key} x={x0 + (stacked ? 0 : j * barW + gap)} y={top} width={Math.max(1, barW - 2 * gap)} height={Math.max(0.5, h)} rx={stacked ? 0 : 2} fill={s.color} opacity={active == null || active === i ? 1 : 0.55} />
                })}
              </g>
            )
          })}
          {lines.map((s) => {
            let d = '', open = false
            points.forEach((p, i) => {
              const v = p.values[s.key]
              if (v == null) { open = false; return }
              d += `${open ? 'L' : 'M'}${padL + band * i + band / 2},${y(v)}`
              open = true
            })
            return (
              <g key={s.key}>
                <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {points.map((p, i) => p.values[s.key] != null && (n <= 40 || active === i) && (
                  <circle key={i} cx={padL + band * i + band / 2} cy={y(p.values[s.key]!)} r={active === i ? 4 : 2.5} fill="#fff" stroke={s.color} strokeWidth={2} />
                ))}
              </g>
            )
          })}
          {points.map((p, i) => i % labelEvery === 0 && (
            <text key={p.key} x={padL + band * i + band / 2} y={height - 8} textAnchor="middle" className="fill-zinc-500 text-[10px]">{xLabel(p.key)}</text>
          ))}
          {points.map((p, i) => (
            <rect key={p.key} x={padL + band * i} y={padT} width={band} height={ih} fill="transparent" onMouseEnter={() => setActive(i)} />
          ))}
          {allEmpty && <text x={padL + iw / 2} y={padT + ih / 2} textAnchor="middle" className="fill-zinc-400 text-xs">{empty}</text>}
        </svg>
      )}
      {tip && (
        <div role="status" className="pointer-events-none absolute z-10 min-w-36 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs shadow-lg"
          style={{ left: Math.min(Math.max(tipX - 72, 0), Math.max(0, width - 170)), top: 24 }}>
          <p className="mb-1 font-medium text-zinc-900">{(xLong ?? xLabel)(tip.key)}</p>
          {series.map((s) => (
            <p key={s.key} className="flex items-center gap-2 text-zinc-600">
              <span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: s.color }} />
              <span className="flex-1">{s.label}</span>
              <span className="font-medium tabular-nums text-zinc-900">{tip.values[s.key] == null ? '—' : format(tip.values[s.key]!)}</span>
            </p>
          ))}
        </div>
      )}
    </div>
  )
}

function Legend({ series }: { series: SeriesDef[] }) {
  if (series.length < 2) return null
  return (
    <div className="absolute right-0 top-0 flex flex-wrap justify-end gap-3 text-[11px] text-zinc-600" aria-hidden>
      {series.map((s) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <span className={s.kind === 'line' ? 'h-0.5 w-3 rounded' : 'h-2 w-2 rounded-sm'} style={{ background: s.color }} />{s.label}
        </span>
      ))}
    </div>
  )
}

// ---- Bar list (breakdowns) ----

export type BarItem = { key: string; label: string; count: number; color?: string; sub?: string; to?: string; italic?: boolean }

export function BarList({ items, total, empty = 'Nothing in this period', limit = 8, unit = 'tickets' }: {
  items: BarItem[]; total?: number; empty?: string; limit?: number; unit?: string
}) {
  const [all, setAll] = useState(false)
  if (!items.length) return <p className="py-6 text-center text-xs text-zinc-400">{empty}</p>
  const max = Math.max(...items.map((i) => i.count), 1)
  const sum = total ?? items.reduce((a, b) => a + b.count, 0)
  const shown = all ? items : items.slice(0, limit)
  return (
    <div>
      <ul className="space-y-1">
        {shown.map((it) => {
          const inner = (
            <>
              <div className="absolute inset-y-0 left-0 rounded" style={{ width: `${(it.count / max) * 100}%`, background: (it.color ?? C.brand) + '1f' }} />
              <span className="relative flex min-w-0 flex-1 items-center gap-2">
                {it.color && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: it.color }} />}
                <span className={`truncate ${it.italic ? 'italic text-zinc-500' : 'text-zinc-800'}`}>{it.label}</span>
                {it.sub && <span className="shrink-0 text-[11px] text-zinc-400">{it.sub}</span>}
              </span>
              <span className="relative shrink-0 tabular-nums font-medium text-zinc-900">{fmtNum(it.count)}</span>
              <span className="relative w-10 shrink-0 text-right tabular-nums text-[11px] text-zinc-400">{sum ? `${Math.round((it.count / sum) * 100)}%` : ''}</span>
            </>
          )
          const cls = 'relative flex items-center gap-2 rounded px-2 py-1.5 text-sm'
          return (
            <li key={it.key}>
              {it.to
                ? <Link to={it.to} className={`${cls} hover:bg-zinc-50 hover:ring-1 hover:ring-zinc-200`} title={`Open these ${unit}`}>{inner}</Link>
                : <div className={cls}>{inner}</div>}
            </li>
          )
        })}
      </ul>
      {items.length > limit && (
        <button className="mt-1 px-2 text-xs text-brand-600 hover:underline" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </div>
  )
}

// ---- Heatmap (weekday × hour) ----

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export function Heatmap({ data, unit = 'tickets' }: { data: number[][]; unit?: string }) {
  const max = Math.max(1, ...data.flat())
  const hour = (h: number) => fmtTime(new Date(2000, 0, 1, h), { hour: 'numeric' })
  const shade = (v: number) => (v === 0 ? '#f4f4f5' : `color-mix(in srgb, ${C.brand} ${Math.round(15 + (v / max) * 85)}%, white)`)
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] table-fixed border-separate" style={{ borderSpacing: 2 }} aria-label={`${unit} by weekday and hour`}>
        <thead>
          <tr>
            <th className="w-9" />
            {Array.from({ length: 24 }, (_, h) => <th key={h} scope="col" className="whitespace-nowrap text-left text-[9px] font-normal text-zinc-400">{h % 3 === 0 ? hour(h) : <span className="sr-only">{hour(h)}</span>}</th>)}
          </tr>
        </thead>
        <tbody>
          {data.map((row, d) => (
            <tr key={d}>
              <th scope="row" className="pr-1 text-left text-[11px] font-normal text-zinc-500">{DAYS[d]}</th>
              {row.map((v, h) => (
                <td key={h} className="h-5 rounded-[3px] p-0" style={{ background: shade(v) }} title={`${DAYS[d]} ${hour(h)}: ${v} ${unit}`}>
                  <span className="sr-only">{v}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex items-center justify-end gap-1.5 text-[10px] text-zinc-400" aria-hidden>
        Fewer{[0, 0.25, 0.5, 0.75, 1].map((t) => <span key={t} className="h-2.5 w-4 rounded-sm" style={{ background: t ? shade(t * max) : '#f4f4f5' }} />)}More
      </div>
    </div>
  )
}

// ---- Meter (met / missed / pending) ----

export function Meter({ parts, total }: { parts: { label: string; value: number; color: string; to?: string }[]; total: number }) {
  return (
    <div>
      <div className="flex h-2.5 overflow-hidden rounded-full bg-zinc-100" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(', ')}>
        {total > 0 && parts.map((p) => p.value > 0 && <span key={p.label} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} />)}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-600">
        {parts.map((p) => {
          const inner = <><span className="h-2 w-2 rounded-sm" style={{ background: p.color }} />{p.label} <b className="font-medium tabular-nums text-zinc-900">{fmtNum(p.value)}</b></>
          return <li key={p.label}>{p.to ? <Link to={p.to} className="inline-flex items-center gap-1.5 hover:underline">{inner}</Link> : <span className="inline-flex items-center gap-1.5">{inner}</span>}</li>
        })}
      </ul>
    </div>
  )
}

// Sorted table with clickable headers.
export type Col<T> = { key: string; label: string; hint?: string; value: (r: T) => number | string | null; render?: (r: T) => ReactNode; align?: 'left' | 'right'; desc?: boolean }

export function SortTable<T>({ rows, cols, rowKey, initial, pin, label }: {
  rows: T[]; cols: Col<T>[]; rowKey: (r: T) => string | number; initial: string; pin?: (r: T) => boolean; label: string
}) {
  const [sort, setSort] = useState<{ key: string; desc: boolean }>({ key: initial, desc: true })
  useEffect(() => setSort({ key: initial, desc: true }), [initial])
  const col = cols.find((c) => c.key === sort.key) ?? cols[0]
  const sorted = [...rows].sort((a, b) => {
    const pa = pin?.(a) ? 1 : 0, pb = pin?.(b) ? 1 : 0
    if (pa !== pb) return pa - pb
    const x = col.value(a), y = col.value(b)
    if (x == null && y == null) return 0
    if (x == null) return 1
    if (y == null) return -1
    const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
    return sort.desc ? -r : r
  })
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" aria-label={label}>
        <thead>
          <tr className="border-b border-zinc-200 text-xs text-zinc-500">
            {cols.map((c) => {
              const on = c.key === sort.key
              return (
                <th key={c.key} scope="col" aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : 'none'} className={`whitespace-nowrap px-2 py-2 font-medium ${c === cols[0] ? 'sticky left-0 z-10 bg-white' : ''} ${c.align === 'left' ? 'text-left' : 'text-right'}`}>
                  <button className={`inline-flex items-center gap-1 hover:text-zinc-900 ${on ? 'text-zinc-900' : ''}`} title={c.hint}
                    onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : c.desc ?? c.align !== 'left' }))}>
                    {c.label}{on && <span aria-hidden>{sort.desc ? '↓' : '↑'}</span>}
                  </button>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 tabular-nums">
          {sorted.map((r) => (
            <tr key={rowKey(r)} className="hover:bg-zinc-50/70">
              {cols.map((c) => <td key={c.key} className={`whitespace-nowrap px-2 py-2 ${c === cols[0] ? 'sticky left-0 z-10 max-w-40 truncate bg-white sm:max-w-none' : ''} ${c.align === 'left' ? 'text-left' : 'text-right'}`}>{c.render ? c.render(r) : c.value(r) ?? '—'}</td>)}
            </tr>
          ))}
          {sorted.length === 0 && <tr><td colSpan={cols.length} className="px-2 py-6 text-center text-xs text-zinc-400">Nothing in this period</td></tr>}
        </tbody>
      </table>
    </div>
  )
}
