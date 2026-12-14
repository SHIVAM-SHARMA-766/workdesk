import { useEffect, useState } from 'react'

const UNITS = [{ key: 'm', label: 'min', mult: 1 }, { key: 'h', label: 'hours', mult: 60 }, { key: 'd', label: 'days', mult: 1440 }] as const
type Unit = (typeof UNITS)[number]['key']

const bestUnit = (m: number): Unit => (m > 0 && m % 1440 === 0 ? 'd' : m > 0 && m % 60 === 0 ? 'h' : 'm')

// Minutes edited as a number and a unit. Empty means 0 ("no target").
export function DurationInput({ value, onChange, label, allowNone = true, invalid }: {
  value: number; onChange: (minutes: number) => void; label: string; allowNone?: boolean; invalid?: boolean
}) {
  const [unit, setUnit] = useState<Unit>(() => bestUnit(value))
  const [text, setText] = useState(() => (value ? String(value / UNITS.find((u) => u.key === bestUnit(value))!.mult) : ''))
  // Follow outside changes (loading a policy) without fighting typing.
  useEffect(() => {
    const mult = UNITS.find((u) => u.key === unit)!.mult
    if (Math.round(Number(text || 0) * mult) !== value) {
      const u = bestUnit(value)
      setUnit(u)
      setText(value ? String(value / UNITS.find((x) => x.key === u)!.mult) : '')
    }
  }, [value]) // eslint-disable-line react-hooks/exhaustive-deps
  const push = (t: string, u: Unit) => {
    const n = Number(t)
    onChange(t === '' || !Number.isFinite(n) || n < 0 ? 0 : Math.round(n * UNITS.find((x) => x.key === u)!.mult))
  }
  return (
    <div className={`flex overflow-hidden rounded-md border bg-white focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/20 ${invalid ? 'border-red-400' : 'border-zinc-300'}`}>
      <input type="number" min={0} step="any" inputMode="decimal" className="w-full min-w-0 px-2 py-1.5 text-sm outline-none" aria-label={label}
        placeholder={allowNone ? 'None' : '0'} value={text} onChange={(e) => { setText(e.target.value); push(e.target.value, unit) }} />
      <select className="select-bare border-l border-zinc-200 bg-zinc-50 pl-2 text-xs text-zinc-600 outline-none" aria-label={`${label} unit`} value={unit}
        onChange={(e) => { const u = e.target.value as Unit; setUnit(u); push(text, u) }}>
        {UNITS.map((u) => <option key={u.key} value={u.key}>{u.label}</option>)}
      </select>
    </div>
  )
}

// "2 h", "1 d 4 h", "45 min", or "—".
export function minutesText(m: number) {
  if (!m) return '—'
  if (m < 60) return `${m} min`
  if (m < 1440) return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`
  const d = Math.floor(m / 1440), h = Math.round((m % 1440) / 60)
  return h ? `${d} d ${h} h` : `${d} d`
}
