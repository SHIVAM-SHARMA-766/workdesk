import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Asterisk, ChevronRight, ClipboardList, Filter, Lock, Plus, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Empty } from '../../../components/Empty'
import { FormError } from '../../../auth/AuthLayout'
import { patch, post } from '../../../lib/api'
import { KIND_ICON, KIND_LABEL, useFields } from '../../../lib/fields'
import type { TicketField } from '../../../lib/types'
import { useProjectCounts } from '../../tickets/shared'

// Fields every ticket has; shown so the list reads like the ticket panel.
const BUILT_IN = ['Requester', 'Subject', 'Status', 'Priority', 'Client', 'Group', 'Agent', 'Tags']

export function FieldsList() {
  const qc = useQueryClient()
  const nav = useNavigate()
  const all = useFields(true)
  const projects = useProjectCounts()
  const [showArchived, setShowArchived] = useState(false)
  const refresh = () => qc.invalidateQueries({ queryKey: ['ticket-fields'] })
  const move = useMutation({ mutationFn: ({ id, dir }: { id: number; dir: -1 | 1 }) => post(`/api/ticket-fields/${id}/move`, { dir }), onSuccess: refresh })
  const restore = useMutation({ mutationFn: (id: number) => patch(`/api/ticket-fields/${id}`, { archived: false }), onSuccess: refresh })
  const active = (all.data ?? []).filter((f) => !f.archived)
  const archived = (all.data ?? []).filter((f) => f.archived)
  const projectNames = (f: TicketField) => f.project_ids === null ? 'All clients'
    : f.project_ids.map((id) => projects.data?.items.find((p) => p.project_id === id)?.name ?? '…').join(', ')

  return (
    <div className="space-y-5">
      <section className="card p-4">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-zinc-500"><Lock size={12} />Built in</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {BUILT_IN.map((b) => <span key={b} className="rounded-md bg-zinc-100 px-2 py-1 text-xs text-zinc-600">{b}</span>)}
        </div>
        <p className="mt-2 text-xs text-zinc-500">Every ticket has these and they can’t be changed. The fields below come after them in the ticket’s fields panel, in this order; built-in ones such as Type let you edit their choices.</p>
      </section>

      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">Editable fields <span className="font-normal text-zinc-500">· {active.length}</span></h3>
        <Link to="/settings/ticket-fields/new" className="btn-primary"><Plus size={15} />New field</Link>
      </div>

      <div className="card overflow-hidden">
        <div className={`hidden grid-cols-[3.5rem_minmax(0,2fr)_8rem_minmax(0,1.4fr)_7rem_1.5rem] gap-3 border-b border-zinc-200 bg-zinc-50 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 ${all.data && active.length === 0 ? '' : 'md:grid'}`}>
          <span>Order</span><span>Field</span><span>Kind</span><span>Clients</span><span>Used on</span><span />
        </div>
        {all.isPending && <p className="px-4 py-6 text-sm text-zinc-500">Loading…</p>}
        {all.data && active.length === 0 && <Empty card={false} icon={ClipboardList} title="No fields yet">Add one for what your team needs to record: environment, account ID, region…</Empty>}
        <ul>
          {active.map((f, i) => {
            const Icon = KIND_ICON[f.kind]
            return (
              <li key={f.id} className="grid grid-cols-[3.5rem_minmax(0,1fr)_1.5rem] items-center gap-3 border-b border-zinc-100 px-3 py-2.5 last:border-0 hover:bg-zinc-50 md:grid-cols-[3.5rem_minmax(0,2fr)_8rem_minmax(0,1.4fr)_7rem_1.5rem]" data-field={f.id}>
                <span className="flex gap-0.5">
                  <button className="rounded p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-800 disabled:opacity-30" disabled={i === 0 || move.isPending}
                    onClick={() => move.mutate({ id: f.id, dir: -1 })} aria-label={`Move ${f.label} up`}><ArrowUp size={14} /></button>
                  <button className="rounded p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-800 disabled:opacity-30" disabled={i === active.length - 1 || move.isPending}
                    onClick={() => move.mutate({ id: f.id, dir: 1 })} aria-label={`Move ${f.label} down`}><ArrowDown size={14} /></button>
                </span>
                <button className="min-w-0 text-left" onClick={() => nav(`/settings/ticket-fields/${f.id}`)}>
                  <span className="flex items-center gap-1.5 text-sm font-medium text-zinc-900">
                    <span className="truncate" title={f.label}>{f.label}</span>
                    {f.system_key && <span className="rounded bg-zinc-100 px-1.5 text-[10px] font-medium text-zinc-500">Built in</span>}
                    {f.required_on_resolve && <span title="Required when resolving" aria-label="Required when resolving"><Asterisk size={13} className="text-red-500" /></span>}
                    {f.in_filters && (f.kind === 'dropdown' || f.kind === 'multi' || f.kind === 'checkbox') && <span title="Shown in filters" aria-label="Shown in filters"><Filter size={12} className="text-zinc-400" /></span>}
                  </span>
                  <span className="block truncate text-xs text-zinc-500">
                    {f.help || ((f.kind === 'dropdown' || f.kind === 'multi') ? f.choices.map((c) => c.label).join(' · ') : '')}
                  </span>
                  <span className="mt-0.5 block text-xs text-zinc-500 md:hidden">{KIND_LABEL[f.kind]} · {projectNames(f)}</span>
                </button>
                <span className="hidden items-center gap-1.5 text-xs text-zinc-600 md:flex"><Icon size={13} className="text-zinc-400" />{KIND_LABEL[f.kind]}</span>
                <span className="hidden truncate text-xs text-zinc-600 md:block" title={projectNames(f)}>{projectNames(f)}</span>
                <span className="hidden text-xs text-zinc-500 md:block">{f.used} ticket{f.used === 1 ? '' : 's'}</span>
                <Link to={`/settings/ticket-fields/${f.id}`} aria-label={`Edit ${f.label}`} className="text-zinc-300 hover:text-zinc-600"><ChevronRight size={15} /></Link>
              </li>
            )
          })}
        </ul>
      </div>
      <FormError error={move.error ?? restore.error} />

      {archived.length > 0 && (
        <section>
          <button className="text-sm text-zinc-500 hover:text-zinc-800" onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}>
            {showArchived ? 'Hide' : 'Show'} archived fields ({archived.length})
          </button>
          {showArchived && (
            <ul className="card mt-2 divide-y divide-zinc-100">
              {archived.map((f) => (
                <li key={f.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="min-w-0 flex-1 truncate text-zinc-600">{f.label} <span className="text-xs text-zinc-400">· {KIND_LABEL[f.kind]} · kept on {f.used} ticket{f.used === 1 ? '' : 's'}</span></span>
                  <Link to={`/settings/ticket-fields/${f.id}`} className="text-xs text-zinc-500 hover:underline">Open</Link>
                  <button className="btn-ghost py-1 text-xs" onClick={() => restore.mutate(f.id)} disabled={restore.isPending}><RotateCcw size={13} />Restore</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
