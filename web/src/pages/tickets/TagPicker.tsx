import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Plus, Tag as TagIcon } from 'lucide-react'
import { useState } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { post } from '../../lib/api'
import type { Tag } from '../../lib/types'
import { Popover } from './shared'

const COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b']

// Add tags to a ticket, Freshdesk style: type to search, and if the tag
// does not exist yet, Enter (or "Create") makes it and adds it.
export function TagPicker({ all, picked, onChange }: { all: Tag[]; picked: number[]; onChange: (ids: number[]) => void }) {
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const name = q.trim()
  const needle = name.toLowerCase()
  const shown = all.filter((g) => !needle || g.name.toLowerCase().includes(needle))
  const exact = all.find((g) => g.name.toLowerCase() === needle)
  const toggle = (id: number) => onChange((picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]).sort((a, b) => a - b))
  const create = useMutation({
    mutationFn: () => post<Tag>('/api/tags', { name, color: COLORS[all.length % COLORS.length] }),
    onSuccess: (t) => { qc.setQueryData<{ items: Tag[] }>(['tags'], (d) => ({ items: [...(d?.items ?? []), t] })); qc.invalidateQueries({ queryKey: ['tags'] }); onChange([...picked, t.id].sort((a, b) => a - b)); setQ('') },
  })
  const enter = () => {
    if (exact) { if (!picked.includes(exact.id)) toggle(exact.id); setQ('') } else if (name) create.mutate()
  }

  return (
    <Popover width="w-60" button={(open, t) => (
      <button type="button" className={`btn-ghost border border-dashed border-zinc-300 px-2 py-0.5 text-xs ${open ? 'bg-zinc-200' : ''}`} onClick={() => { setQ(''); t() }} aria-label="Add tags"><TagIcon size={12} />Add tag</button>
    )}>
      {() => (
        <div>
          <div className="sticky top-0 z-10 -m-1 mb-1 border-b border-zinc-100 bg-white p-1.5">
            <input autoFocus className="input py-1 text-sm" placeholder="Search or create a tag" value={q} maxLength={64} aria-label="Search or create a tag"
              onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); enter() } }} />
          </div>
          <div className="max-h-56 overflow-y-auto">
            {shown.map((g) => {
              const on = picked.includes(g.id)
              return (
                <button type="button" key={g.id} role="menuitemcheckbox" aria-checked={on} onClick={() => toggle(g.id)}
                  className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm ${on ? 'bg-brand-50/70' : 'hover:bg-zinc-100'}`}>
                  <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${on ? 'border-brand-600 bg-brand-600 text-white' : 'border-zinc-300'}`}>{on && <Check size={10} strokeWidth={3} />}</span>
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: g.color }} />
                  <span className="truncate">{g.name}</span>
                </button>
              )
            })}
            {all.length === 0 && !name && <p className="px-2 py-2 text-xs text-zinc-500">No tags yet. Type a name to make the first one.</p>}
          </div>
          {name && !exact && (
            <button type="button" className="mt-1 flex w-full items-center gap-2 rounded border-t border-zinc-100 px-2 py-1.5 text-left text-sm text-brand-700 hover:bg-brand-50" onClick={() => create.mutate()} disabled={create.isPending}>
              <Plus size={13} />{create.isPending ? 'Creating…' : <>Create tag “<span className="truncate font-medium">{name}</span>”</>}
            </button>
          )}
          <div className="px-1"><FormError error={create.error} /></div>
        </div>
      )}
    </Popover>
  )
}
