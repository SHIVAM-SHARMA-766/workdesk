import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { FormError } from '../auth/AuthLayout'
import { del, get, patch, post } from '../lib/api'
import { TEMPLATE_VARS } from '../lib/templateVars'
import type { ReplyTemplate } from '../lib/types'

export function TemplatesSection() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: ReplyTemplate[] }>('/api/reply-templates') })
  const [editing, setEditing] = useState<Partial<ReplyTemplate> | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['reply-templates'] })
  const save = useMutation({
    mutationFn: (t: Partial<ReplyTemplate>) => t.id
      ? patch(`/api/reply-templates/${t.id}`, { name: t.name, body: t.body })
      : post('/api/reply-templates', { name: t.name, body: t.body }),
    onSuccess: () => { setEditing(null); refresh() },
  })
  const remove = useMutation({ mutationFn: (id: number) => del(`/api/reply-templates/${id}`), onSuccess: refresh })
  const submit = (e: FormEvent) => { e.preventDefault(); if (editing) save.mutate(editing) }

  return (
    <section className="card p-6">
      <div className="flex items-start justify-between">
        <div>
          <h2 className="font-semibold">Reply templates</h2>
          <p className="mt-1 text-sm text-zinc-500">Insert from the reply box. Variables: {TEMPLATE_VARS.map((v) => <code key={v} className="mr-1 text-xs">{v}</code>)}</p>
        </div>
        {!editing && <button className="btn-primary shrink-0" onClick={() => setEditing({ name: '', body: '' })}><Plus size={14} />New</button>}
      </div>
      {editing && (
        <form onSubmit={submit} className="mt-4 space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-700">
          <input className="input" placeholder="Name, e.g. Interview: confirm slot" required maxLength={100}
            value={editing.name ?? ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          <textarea className="input min-h-32" required placeholder={'Hi {{requester.first_name}},\n\n…'}
            value={editing.body ?? ''} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
          <div className="flex items-center gap-2">
            <button className="btn-primary" disabled={save.isPending}>Save</button>
            <button type="button" className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
            <FormError error={save.error} />
          </div>
        </form>
      )}
      <div className="mt-4 divide-y divide-zinc-100 dark:divide-zinc-800">
        {list.data?.items.map((t) => (
          <div key={t.id} className="flex items-start gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{t.name}</p>
              <p className="line-clamp-2 whitespace-pre-wrap text-xs text-zinc-500">{t.body}</p>
            </div>
            <button className="btn-ghost p-1.5" aria-label={`Edit ${t.name}`} onClick={() => setEditing(t)}><Pencil size={14} /></button>
            <button className="btn-ghost p-1.5 text-red-600" aria-label={`Delete ${t.name}`} onClick={() => confirm(`Delete "${t.name}"?`) && remove.mutate(t.id)}>
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        {list.data?.items.length === 0 && !editing && <p className="py-3 text-sm text-zinc-500">No templates yet.</p>}
      </div>
    </section>
  )
}
