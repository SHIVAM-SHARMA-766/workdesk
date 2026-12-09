import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { useState } from 'react'
import { get } from '../../../lib/api'
import type { KBSpace, Project, ProjectCount } from '../../../lib/types'

export type ScopeModule = 'tickets' | 'boards' | 'kb'
export interface ScopeItem { id: number; label: string; key: string; color: string; note?: string }

export const SCOPE_WORDS: Record<ScopeModule, { all: string; some: string; item: string; items: string; empty: string }> = {
  tickets: { all: 'All ticket projects', some: 'Only these projects (clients)', item: 'project', items: 'projects', empty: 'No ticket projects yet.' },
  boards: { all: 'All boards', some: 'Only these boards', item: 'board', items: 'boards', empty: 'No boards yet.' },
  kb: { all: 'All knowledge spaces', some: 'Only these spaces', item: 'space', items: 'spaces', empty: 'No spaces yet.' },
}

// The items each narrowable module can be limited to.
export function useScopeItems(): Record<ScopeModule, ScopeItem[] | undefined> {
  const tp = useQuery({ queryKey: ['project-counts'], queryFn: () => get<{ items: ProjectCount[] }>('/api/tickets/project-counts') })
  const bp = useQuery({ queryKey: ['projects'], queryFn: () => get<{ items: Project[] }>('/api/projects') })
  const sp = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces') })
  return {
    tickets: tp.data?.items.map((p) => ({ id: p.project_id, label: p.name, key: p.key, color: p.color, note: `${p.open} open` })),
    boards: bp.data?.items.filter((p) => !p.archived).map((p) => ({ id: p.id, label: p.name, key: p.key, color: p.color })),
    // The journal follows its own module, so it is not offered here.
    kb: sp.data?.items.filter((s) => s.kind !== 'journal').map((s) => ({ id: s.id, label: s.name, key: s.key, color: s.color, note: `${s.pages} pages` })),
  }
}

// "All" (including ones made later) or "only these", inside a module card.
export function ScopePicker({ module, items, value, onChange, disabled }: {
  module: ScopeModule; items: ScopeItem[] | undefined; value: number[] | undefined; onChange: (v: number[] | undefined) => void; disabled?: boolean
}) {
  const w = SCOPE_WORDS[module]
  const limited = value !== undefined
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  const shown = (items ?? []).filter((i) => !needle || `${i.label} ${i.key}`.toLowerCase().includes(needle))
  const flip = (id: number) => onChange(value?.includes(id) ? value.filter((x) => x !== id) : [...(value ?? []), id])
  const name = `scope-${module}`
  return (
    <div className="mt-3 border-t border-zinc-200 pt-3" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm" role="radiogroup" aria-label={`${w.items} access`}>
        <label className="flex cursor-pointer items-center gap-1.5"><input type="radio" name={name} checked={!limited} disabled={disabled} onChange={() => onChange(undefined)} />{w.all}</label>
        <label className="flex cursor-pointer items-center gap-1.5"><input type="radio" name={name} checked={limited} disabled={disabled} onChange={() => onChange(value ?? [])} />{w.some}</label>
      </div>
      {!limited && <p className="mt-1 text-xs text-zinc-500">Includes {w.items} created later.</p>}
      {limited && (
        <div className="mt-2">
          {(items?.length ?? 0) > 6 && (
            <div className="relative mb-1.5">
              <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-zinc-400" />
              <input className="input py-1 pl-7 text-sm" placeholder={`Search ${w.items}`} aria-label={`Search ${w.items}`} value={q} onChange={(e) => setQ(e.target.value)} disabled={disabled} />
            </div>
          )}
          {items && items.length === 0 && <p className="text-xs text-zinc-500">{w.empty}</p>}
          <div className="max-h-52 space-y-0.5 overflow-y-auto">
            {shown.map((i) => (
              <label key={i.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-white">
                <input type="checkbox" checked={!!value?.includes(i.id)} onChange={() => flip(i.id)} disabled={disabled} aria-label={`${w.item} ${i.label}`} />
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: i.color }} />
                <span className="min-w-0 flex-1 truncate">{i.label}</span>
                <span className="shrink-0 font-mono text-[10px] text-zinc-400">{i.key}</span>
                {i.note && <span className="shrink-0 text-[11px] text-zinc-400">{i.note}</span>}
              </label>
            ))}
          </div>
          <p className={`mt-1 text-xs ${value?.length ? 'text-zinc-500' : 'text-red-600'}`}>
            {value?.length ? `${value.length} ${value.length === 1 ? w.item : w.items} picked` : `Pick at least one ${w.item}.`}
          </p>
        </div>
      )}
    </div>
  )
}
