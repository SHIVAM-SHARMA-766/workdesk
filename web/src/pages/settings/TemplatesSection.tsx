import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Folder, FolderInput, MessageSquareText, Pencil, Plus, Search, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Empty } from '../../components/Empty'
import { ConfirmButton } from '../../components/ConfirmButton'
import { FormError } from '../../auth/AuthLayout'
import { get, post } from '../../lib/api'
import { useAccess } from '../../lib/access'
import type { ReplyTemplate } from '../../lib/types'

// Starting points offered while the list is empty; each opens the editor
// pre-filled, so nothing is saved until the person says so.
export const STARTERS: { name: string; body: string }[] = [
  { name: 'Thanks, we are on it', body: 'Hi {{requester.first_name}},\n\nThanks for getting in touch. We are looking into this now and will update you as soon as we know more.\n\nBest regards,' },
  { name: 'Need more details', body: 'Hi {{requester.first_name}},\n\nTo help with this, could you send us:\n\n- what you were trying to do\n- what happened instead\n- a screenshot, if you have one\n\nThanks,' },
  { name: 'Fixed: please confirm', body: 'Hi {{requester.first_name}},\n\nThis should now be fixed. Could you check and let us know if everything works on your side?\n\nBest regards,' },
  { name: 'Closing the loop', body: 'Hi {{requester.first_name}},\n\nWe haven’t heard back, so we’ll close this request for now. Just reply to this email if you still need help and it will open again.\n\nBest regards,' },
]

// Templates in folder order (the server sends folders A–Z, no folder last).
export function byFolder(items: ReplyTemplate[]) {
  const groups: { folder: string; items: ReplyTemplate[] }[] = []
  for (const t of items) {
    const last = groups[groups.length - 1]
    if (last && last.folder === t.folder) last.items.push(t)
    else groups.push({ folder: t.folder, items: [t] })
  }
  return groups
}

export const matches = (t: ReplyTemplate, term: string) => !term || `${t.name} ${t.folder} ${t.body}`.toLowerCase().includes(term.toLowerCase())

export function TemplatesSection() {
  const list = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: ReplyTemplate[] }>('/api/reply-templates') })
  const canEdit = useAccess().allows('manage_templates')
  const [q, setQ] = useState('')
  const items = list.data?.items ?? []
  const term = q.trim()
  const groups = byFolder(items.filter((t) => matches(t, term)))
  const folders = groups.filter((g) => g.folder).length
  return (
    <div className="space-y-4">
      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full min-w-0 sm:w-auto sm:max-w-xs sm:flex-1">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input className="input py-1.5 pl-8 pr-8 text-sm" placeholder="Search templates" aria-label="Search templates" value={q} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setQ('') }} />
            {q && <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700" aria-label="Clear search" onClick={() => setQ('')}><X size={14} /></button>}
          </div>
          <span className="text-xs text-zinc-500">{items.length} template{items.length === 1 ? '' : 's'}{folders ? ` · ${folders} folder${folders === 1 ? '' : 's'}` : ''}</span>
          {canEdit && <Link to="/settings/templates/new" className="btn-primary ml-auto"><Plus size={15} />New template</Link>}
        </div>
      )}
      {list.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      <FormError error={list.error} />
      {list.data && items.length === 0 && (
        <Empty icon={MessageSquareText} title="No templates yet" action={canEdit ? <Link to="/settings/templates/new" className="btn-primary"><Plus size={15} />Write your own</Link> : undefined}
          extra={canEdit ? STARTERS.map((s) => (
            <Link key={s.name} to="/settings/templates/new" state={{ starter: s }} className="rounded-lg border border-zinc-200 p-3 hover:border-brand-400">
              <span className="block text-sm font-medium">{s.name}</span>
              <span className="mt-1 line-clamp-3 whitespace-pre-line text-xs text-zinc-500">{s.body.replace('{{requester.first_name}}', 'Priya')}</span>
            </Link>
          )) : undefined}>
          {canEdit ? 'Start from one of these and make it yours, or write your own.' : 'An admin adds templates here; you insert them from the reply box.'}
        </Empty>
      )}
      {items.length > 0 && groups.length === 0 && <p className="card px-4 py-6 text-center text-sm text-zinc-500">No template matches “{term}”.</p>}
      {groups.map((g) => (
        <section key={g.folder || '-'} className="card overflow-hidden" aria-label={g.folder ? `Folder ${g.folder}` : 'No folder'} data-folder={g.folder}>
          <FolderHead folder={g.folder} count={g.items.length} others={groups.length > 1 || !!g.folder} canEdit={canEdit && !term} />
          <ul className="divide-y divide-zinc-100">
            {g.items.map((t) => (
              <li key={t.id}>
                <Link to={`/settings/templates/${t.id}`} className="flex items-start gap-3 px-4 py-3 hover:bg-zinc-50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{t.name}</span>
                    <span className="line-clamp-2 whitespace-pre-line text-xs text-zinc-500">{t.body}</span>
                  </span>
                  <ChevronRight size={15} className="mt-0.5 shrink-0 text-zinc-300" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

// A folder's heading, renamed in place. Removing a folder keeps its
// templates; they move to "No folder".
function FolderHead({ folder, count, others, canEdit }: { folder: string; count: number; others: boolean; canEdit: boolean }) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(folder)
  const rename = useMutation({
    mutationFn: (to: string) => post<{ moved: number }>('/api/reply-templates/folders/rename', { from: folder, to }),
    onSuccess: () => { setEditing(false); qc.invalidateQueries({ queryKey: ['reply-templates'] }) },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim() && name.trim() !== folder) rename.mutate(name); else setEditing(false) }
  if (!folder && !others) return null
  return (
    <div className="border-b border-zinc-100 bg-zinc-50/70 px-4 py-2">
      {editing ? (
        <form className="flex flex-wrap items-center gap-2" onSubmit={submit}>
          <Folder size={15} className="shrink-0 text-zinc-400" />
          <input autoFocus className="input h-8 min-w-0 flex-1 py-0 text-sm sm:max-w-xs" maxLength={60} aria-label="Folder name" value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { setEditing(false); setName(folder) } }} />
          <button className="btn-primary h-8 py-0 text-sm" disabled={rename.isPending || !name.trim()}>{rename.isPending ? 'Saving…' : 'Rename'}</button>
          <button type="button" className="btn-ghost h-8 py-0 text-sm" onClick={() => { setEditing(false); setName(folder) }}>Cancel</button>
          <span className="w-full text-xs text-zinc-500">Typing another folder’s name merges the two.</span>
          <div className="w-full"><FormError error={rename.error} /></div>
        </form>
      ) : (
        <div className="flex min-h-8 items-center gap-2">
          {folder ? <Folder size={15} className="shrink-0 text-zinc-400" /> : <FolderInput size={15} className="shrink-0 text-zinc-300" />}
          <h3 className={`min-w-0 truncate text-sm font-semibold ${folder ? '' : 'text-zinc-500'}`}>{folder || 'No folder'}</h3>
          <span className="text-xs text-zinc-400">{count}</span>
          {folder && canEdit && (
            <span className="ml-auto flex items-center gap-1">
              <Link to="/settings/templates/new" state={{ folder }} className="btn-ghost h-8 px-2 py-0 text-xs" aria-label={`New template in ${folder}`}><Plus size={13} /><span className="hidden sm:inline">Add</span></Link>
              <button type="button" className="btn-ghost h-8 px-2 py-0 text-xs" onClick={() => { setName(folder); setEditing(true) }} aria-label={`Rename folder ${folder}`}><Pencil size={13} /><span className="hidden sm:inline">Rename</span></button>
              <ConfirmButton className="btn-ghost h-8 px-2 py-0 text-xs text-zinc-600" confirmLabel="Click again: templates stay" ariaLabel={`Remove folder ${folder}`}
                title="Remove the folder; its templates move to No folder" onConfirm={() => rename.mutate('')}>Remove folder</ConfirmButton>
            </span>
          )}
        </div>
      )}
      {!editing && <FormError error={rename.error} />}
    </div>
  )
}
