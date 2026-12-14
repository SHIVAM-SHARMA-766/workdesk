import { Check, ChevronDown, X } from 'lucide-react'
import type { TicketField } from '../../lib/types'
import { Popover } from './shared'
import { DateInput } from '../../components/DateInput'

// The control for one ticket field, by kind. `invalid` paints it red (a
// required field before resolving); `changed` amber (an unsaved edit).
export function FieldInput({ f, value, onChange, disabled, invalid, changed, id }: {
  f: TicketField; value: unknown; onChange: (v: unknown) => void; disabled?: boolean; invalid?: boolean; changed?: boolean; id?: string
}) {
  const border = invalid ? 'border-red-400 ring-1 ring-red-200' : changed ? 'border-amber-400' : ''
  const inputId = id ?? `field-${f.id}`
  switch (f.kind) {
    case 'text':
      return <input id={inputId} className={`input py-1.5 ${border}`} maxLength={255} value={(value as string) ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    case 'paragraph':
      return <textarea id={inputId} className={`input min-h-20 py-1.5 ${border}`} maxLength={10000} value={(value as string) ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    case 'number':
      return <input id={inputId} type="number" step="any" className={`input py-1.5 ${border}`} value={value === undefined || value === null ? '' : String(value)} disabled={disabled}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />
    case 'date':
      return <DateInput id={inputId} className={`py-1.5 ${border}`} value={(value as string) ?? ''} disabled={disabled} onChange={(v) => onChange(v || null)} placeholder="Not set" />
    case 'checkbox':
      return (
        <label className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm ${border || 'border-zinc-300'} ${disabled ? 'opacity-60' : ''}`}>
          <input id={inputId} type="checkbox" checked={value === true} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
          {value === true ? 'Yes' : 'No'}
        </label>
      )
    case 'dropdown':
      return (
        <select id={inputId} className={`input py-1.5 ${border}`} value={(value as string) ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">—</option>
          {f.choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      )
    case 'multi': {
      const picked = Array.isArray(value) ? (value as string[]) : []
      const flip = (cid: string) => onChange(picked.includes(cid) ? picked.filter((x) => x !== cid) : [...picked, cid])
      return (
        <Popover fit button={(open, toggle) => (
          <button id={inputId} type="button" disabled={disabled} onClick={toggle} aria-haspopup="listbox" aria-expanded={open} aria-label={f.label}
            className={`flex min-h-[34px] w-full items-center gap-1 rounded-md border bg-white px-2 py-1 text-left text-sm ${border || 'border-zinc-300'} ${disabled ? 'opacity-60' : ''}`}>
            <span className="flex min-w-0 flex-1 flex-wrap gap-1">
              {picked.length === 0 && <span className="text-zinc-400">—</span>}
              {picked.map((cid) => {
                const c = f.choices.find((x) => x.id === cid)
                return c ? (
                  <span key={cid} className="inline-flex items-center gap-0.5 rounded bg-zinc-100 py-0.5 pl-1.5 pr-0.5 text-xs">
                    {c.label}
                    <span role="button" tabIndex={-1} aria-label={`Remove ${c.label}`} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200"
                      onClick={(e) => { e.stopPropagation(); if (!disabled) flip(cid) }}><X size={10} /></span>
                  </span>
                ) : null
              })}
            </span>
            <ChevronDown size={14} className="shrink-0 text-zinc-400" />
          </button>
        )}>
          {() => (
            <div role="listbox" aria-multiselectable aria-label={f.label}>
              {f.choices.map((c) => {
                const on = picked.includes(c.id)
                return (
                  <button key={c.id} type="button" role="option" aria-selected={on} onClick={() => flip(c.id)}
                    className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm ${on ? 'bg-brand-50/70' : 'hover:bg-zinc-100'}`}>
                    <span className={`flex h-3.5 w-3.5 items-center justify-center rounded border ${on ? 'border-brand-600 bg-brand-600 text-white' : 'border-zinc-300'}`}>{on && <Check size={10} strokeWidth={3} />}</span>
                    {c.label}
                  </button>
                )
              })}
            </div>
          )}
        </Popover>
      )
    }
  }
}
