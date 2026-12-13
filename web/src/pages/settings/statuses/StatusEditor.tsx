import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronLeft, ChevronRight, Pause, Play, Tags, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del, get, patch, post } from '../../../lib/api'
import type { CustomStatus } from '../../../lib/types'
import { STATUS_LABEL } from '../../tickets/shared'

const COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#64748b']
const BUILT_IN = ['new', 'open', 'pending', 'waiting on them', 'snoozed', 'resolved', 'closed', 'spam']

interface Draft { name: string; base: 'open' | 'pending' | ''; color: string; sla: CustomStatus['sla'] }

// Create or change one custom status on its own page.
export function StatusEditor() {
  const { statusId } = useParams()
  const isNew = !statusId || statusId === 'new'
  const nav = useNavigate()
  const qc = useQueryClient()
  const existing = useQuery({ queryKey: ['ticket-status', statusId], queryFn: () => get<CustomStatus>(`/api/ticket-statuses/${statusId}`), enabled: !isNew })
  const cur = existing.data
  const [d, setD] = useState<Draft>({ name: '', base: '', color: COLORS[0], sla: 'base' })
  const [saved, setSaved] = useState(false)
  useEffect(() => { if (cur) setD({ name: cur.name, base: cur.base, color: cur.color, sla: cur.sla }) }, [cur?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }))

  const name = d.name.trim().replace(/\s+/g, ' ')
  const problems: string[] = []
  if (!name) problems.push('Give the status a name.')
  else if (BUILT_IN.includes(name.toLowerCase())) problems.push(`“${name}” is a built-in status. Pick another name.`)
  if (!d.base) problems.push('Pick how it behaves.')
  const moving = !!cur && d.base !== '' && d.base !== cur.base && cur.tickets > 0

  const refresh = () => { qc.invalidateQueries({ queryKey: ['ticket-statuses'] }); qc.invalidateQueries({ queryKey: ['ticket-status'] }); qc.invalidateQueries({ queryKey: ['tickets'] }) }
  const save = useMutation({
    mutationFn: () => {
      const body = { name, base: d.base, color: d.color, sla: d.sla }
      return isNew ? post<CustomStatus>('/api/ticket-statuses', body) : patch<CustomStatus>(`/api/ticket-statuses/${statusId}`, body)
    },
    onSuccess: (s) => { refresh(); if (isNew) nav(`/settings/ticket-statuses/${s.id}`, { replace: true }); setSaved(true); setTimeout(() => setSaved(false), 2500) },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/ticket-statuses/${statusId}`), onSuccess: () => { refresh(); nav('/settings/ticket-statuses') } })
  const submit = (e: FormEvent) => { e.preventDefault(); if (problems.length === 0) save.mutate() }

  if (!isNew && existing.isError) return <div className="p-8"><FormError error={existing.error} /><Link to="/settings/ticket-statuses" className="text-sm text-brand-600">Back to statuses</Link></div>
  const like = d.base ? STATUS_LABEL[d.base] : 'its type'

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 md:px-8 md:py-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to="/settings/ticket-statuses" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />Statuses</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{isNew ? 'New status' : cur?.name}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><Tags size={22} /></span>
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{isNew ? 'New status' : cur?.name ?? '…'}</h1>
          <p className="mt-1 text-sm text-zinc-500">{isNew ? 'Name a step of your work that the built-in statuses do not cover.' : `On ${cur?.tickets ?? 0} ticket${cur?.tickets === 1 ? '' : 's'} now`}</p>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <form onSubmit={submit} className="card space-y-6 p-5 md:p-6" aria-label="Status details">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div>
              <label className="label" htmlFor="st-name">Name</label>
              <input id="st-name" className="input" maxLength={40} value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="In progress, Waiting on vendor…" autoFocus={isNew} />
            </div>
            <div>
              <p className="label">Colour</p>
              <div className="flex gap-1.5 pt-1" role="radiogroup" aria-label="Colour">
                {COLORS.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={d.color === c} aria-label={c} onClick={() => set({ color: c })}
                    className={`flex h-7 w-7 items-center justify-center rounded-full ${d.color === c ? 'ring-2 ring-zinc-900 ring-offset-2' : ''}`} style={{ background: c }}>
                    {d.color === c && <Check size={13} className="text-white" />}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <fieldset>
            <legend className="label">Behaves like</legend>
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Behaves like">
              {([['open', 'We are working on it', 'In views with open tickets. A customer reply keeps it here.'], ['pending', 'We are waiting on someone', 'In “Waiting on them”. A customer reply reopens the ticket as Open.']] as const).map(([k, title, text]) => (
                <button key={k} type="button" role="radio" aria-checked={d.base === k} onClick={() => set({ base: k })}
                  className={`rounded-xl border p-3 text-left ${d.base === k ? 'border-brand-500 bg-brand-50/60 ring-1 ring-brand-500' : 'border-zinc-200 hover:border-zinc-300'}`}>
                  <span className="block text-sm font-medium">{STATUS_LABEL[k]} <span className="font-normal text-zinc-500">· {title}</span></span>
                  <span className="mt-0.5 block text-xs text-zinc-500">{text}</span>
                </button>
              ))}
            </div>
            {moving && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">Its {cur?.tickets} ticket{cur?.tickets === 1 ? '' : 's'} move to {STATUS_LABEL[d.base as 'open' | 'pending']} and keep this status; their SLA is re-timed.</p>}
          </fieldset>

          <fieldset>
            <legend className="label">SLA timer</legend>
            <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="SLA timer">
              {([['base', null, `Like ${like}`, d.base === 'pending' ? 'Paused if the SLA policy pauses while waiting.' : 'Response and resolution clocks run.'],
                ['pause', <Pause size={13} key="p" />, 'Paused', 'Clocks stop while a ticket is here, e.g. on hold for a change window.'],
                ['run', <Play size={13} key="r" />, 'Keeps running', 'Clocks run even while waiting, e.g. waiting on your own vendor.']] as const).map(([k, icon, title, text]) => (
                <button key={k} type="button" role="radio" aria-checked={d.sla === k} onClick={() => set({ sla: k })}
                  className={`rounded-xl border p-3 text-left ${d.sla === k ? 'border-brand-500 bg-brand-50/60 ring-1 ring-brand-500' : 'border-zinc-200 hover:border-zinc-300'}`}>
                  <span className="flex items-center gap-1.5 text-sm font-medium">{icon}{title}</span>
                  <span className="mt-0.5 block text-xs text-zinc-500">{text}</span>
                </button>
              ))}
            </div>
          </fieldset>

          {problems.length > 0 && (save.isError || d.name) && <ul className="space-y-0.5 text-xs text-red-600">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <FormError error={save.error} />
          <div className="flex items-center gap-3 border-t border-zinc-100 pt-4">
            <button className="btn-primary" disabled={problems.length > 0 || save.isPending}>{save.isPending ? 'Saving…' : isNew ? 'Create status' : 'Save changes'}</button>
            <Link to="/settings/ticket-statuses" className="btn-ghost">Cancel</Link>
            {saved && <span className="flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />Saved</span>}
          </div>
        </form>

        <aside className="space-y-4">
          <section className="card p-4" aria-label="Preview">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">On a ticket</h2>
            <p className="mt-3 flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-800">
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: d.color }} />{name || 'Status name'}
              </span>
              {d.base && <span className="text-xs text-zinc-500">counts as {STATUS_LABEL[d.base]}</span>}
            </p>
          </section>
          {cur && (
            <section className="card space-y-2 p-4 text-sm" aria-label="Status actions">
              <ConfirmButton className="btn-ghost w-full justify-start text-red-600" onConfirm={() => remove.mutate()} ariaLabel="Delete status"
                confirmLabel={cur.tickets ? `Delete? ${cur.tickets} ticket${cur.tickets === 1 ? '' : 's'} go back to ${STATUS_LABEL[cur.base]}` : 'Delete this status?'}>
                <Trash2 size={14} />Delete status
              </ConfirmButton>
              <p className="text-[11px] leading-snug text-zinc-500">Its tickets keep the built-in status it behaved like. Rules that set it skip that step; rules that test for it stop matching.</p>
              <FormError error={remove.error} />
            </section>
          )}
        </aside>
      </div>
    </div>
  )
}
