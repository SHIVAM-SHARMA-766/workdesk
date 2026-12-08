import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, CheckCircle2, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { del, get, patch, post } from '../../lib/api'
import { relTime } from '../../lib/format'
import type { Mailbox } from '../../lib/types'
import { useProjectCounts } from '../tickets/shared'

const COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6']

export function MailboxesSection() {
  const qc = useQueryClient()
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes'), refetchInterval: 15_000 })
  const [adding, setAdding] = useState(false)
  const refresh = () => qc.invalidateQueries({ queryKey: ['mailboxes'] })

  return (
    <section className="card p-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-zinc-500">Each mailbox has its own colour, SLA, signature and AI switch.</p>
        {!adding && <button className="btn-primary shrink-0" onClick={() => setAdding(true)}><Plus size={14} />Add mailbox</button>}
      </div>
      {adding && <AddMailbox nextColor={COLORS[(mbs.data?.items.length ?? 0) % COLORS.length]} onDone={() => { setAdding(false); refresh() }} />}
      <div className="mt-4 divide-y divide-zinc-100 dark:divide-zinc-800">
        {mbs.data?.items.map((m) => <MailboxRow key={m.id} m={m} onChange={refresh} />)}
        {mbs.data?.items.length === 0 && !adding && <p className="py-3 text-sm text-zinc-500">No mailboxes connected yet.</p>}
      </div>
    </section>
  )
}

function AddMailbox({ nextColor, onDone }: { nextColor: string; onDone: () => void }) {
  const [f, setF] = useState({ email: '', display_name: '', password: '', signature: '', import_days: 14, ai_enabled: false, project_id: 0 })
  const projects = useProjectCounts()
  const qc = useQueryClient()
  const create = useMutation({
    mutationFn: () => post<Mailbox>('/api/mailboxes', { ...f, color: nextColor, project_id: f.project_id || null }),
    onSuccess: () => { ['project-counts', 'projects'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); onDone() },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate() }
  return (
    <form onSubmit={submit} className="mt-4 grid gap-3 rounded-lg border border-zinc-200 p-4 sm:grid-cols-2 dark:border-zinc-700">
      <div>
        <label className="label">Gmail address</label>
        <input className="input" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      </div>
      <div>
        <label className="label">Display name (From)</label>
        <input className="input" placeholder="Shivam Sharma" value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} />
      </div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor="mb-project">Default project</label>
        <select id="mb-project" className="input" value={f.project_id} onChange={(e) => setF({ ...f, project_id: Number(e.target.value) })}>
          <option value={0}>New project named after this mailbox</option>
          {projects.data?.items.map((p) => <option key={p.project_id} value={p.project_id}>{p.name} ({p.key})</option>)}
        </select>
        <p className="mt-1 text-xs text-zinc-500">Every mail from this inbox becomes a ticket in this project. Rules can move tickets into groups or other projects.</p>
      </div>
      <div>
        <label className="label">App password</label>
        <input className="input font-mono" type="password" required autoComplete="off" placeholder="abcd efgh ijkl mnop"
          value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
      </div>
      <div>
        <label className="label">Import history (days, first sync only)</label>
        <input className="input" type="number" min={1} max={365} value={f.import_days} onChange={(e) => setF({ ...f, import_days: Number(e.target.value) })} />
      </div>
      <div className="sm:col-span-2">
        <label className="label">Signature</label>
        <textarea className="input min-h-16" value={f.signature} onChange={(e) => setF({ ...f, signature: e.target.value })} />
      </div>
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" checked={f.ai_enabled} onChange={(e) => setF({ ...f, ai_enabled: e.target.checked })} />
        Allow AI features for this mailbox (Gemini free tier may use content to improve Google's products)
      </label>
      <div className="flex items-center gap-2 sm:col-span-2">
        <button className="btn-primary" disabled={create.isPending}>Connect</button>
        <button type="button" className="btn-ghost" onClick={onDone}>Cancel</button>
        <FormError error={create.error} />
      </div>
    </form>
  )
}

function MailboxRow({ m, onChange }: { m: Mailbox; onChange: () => void }) {
  const projects = useProjectCounts()
  const qc = useQueryClient()
  const [test, setTest] = useState<{ ok: boolean; error?: string; inbox_messages?: number } | null>(null)
  const [newPw, setNewPw] = useState('')
  const doTest = useMutation({ mutationFn: () => post<typeof test>(`/api/mailboxes/${m.id}/test`), onSuccess: setTest })
  const sync = useMutation({ mutationFn: () => post(`/api/mailboxes/${m.id}/sync`), onSuccess: () => setTimeout(onChange, 3000) })
  const upd = useMutation({
    mutationFn: (b: Record<string, unknown>) => patch(`/api/mailboxes/${m.id}`, b),
    onSuccess: () => { setNewPw(''); onChange(); ['project-counts', 'tickets'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })) },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/mailboxes/${m.id}`), onSuccess: onChange })

  return (
    <div className="py-4">
      <div className="flex flex-col gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="mt-1.5 h-3 w-3 shrink-0 rounded-full" style={{ background: m.color }} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 break-words font-medium">
            {m.email} {m.display_name && <span className="font-normal text-zinc-500">· {m.display_name}</span>}
            {m.last_error
              ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-medium text-red-700 dark:bg-red-950 dark:text-red-300">Sync error</span>
              : !m.enabled
                ? <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">Paused</span>
                : <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">Connected</span>}
          </p>
          <p className="text-xs text-zinc-500">
            {m.last_sync_at ? (relTime(m.last_sync_at) === 'now' ? 'Synced just now' : `Synced ${relTime(m.last_sync_at)} ago`) : 'Not synced yet'}
            {!m.enabled && ' · paused'}{m.ai_enabled && ' · AI on'}
          </p>
          <label className="mt-1.5 flex items-center gap-2 text-xs text-zinc-500">
            Default project
            <select className="input w-auto py-0.5 text-xs" value={m.project_id ?? ''} aria-label={`Default project for ${m.email}`}
              onChange={(e) => { const name = e.target.selectedOptions[0]?.text; if (confirm(`Send new mail from ${m.email} to ${name}? Its tickets still in the old project move too.`)) upd.mutate({ project_id: Number(e.target.value) }) }}>
              {m.project_id == null && <option value="">None</option>}
              {projects.data?.items.map((p) => <option key={p.project_id} value={p.project_id}>{p.name}</option>)}
            </select>
          </label>
        </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pl-6">
        <button className="btn-ghost py-1" onClick={() => doTest.mutate()} disabled={doTest.isPending}>Test</button>
        <button className="btn-ghost py-1" onClick={() => sync.mutate()} disabled={sync.isPending || !m.enabled}><RefreshCw size={13} />Sync</button>
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={m.enabled} onChange={(e) => upd.mutate({ enabled: e.target.checked })} />Enabled
        </label>
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={m.ai_enabled} onChange={(e) => upd.mutate({ ai_enabled: e.target.checked })} />AI
        </label>
        <button className="btn-ghost p-1.5 text-red-600" aria-label={`Remove ${m.email}`}
          onClick={() => confirm(`Disconnect ${m.email}? Its tickets and messages are deleted from workdesk (Gmail is untouched).`) && remove.mutate()}>
          <Trash2 size={14} />
        </button>
        </div>
      </div>
      {test && (
        <p className={`mt-2 flex items-center gap-1.5 text-xs ${test.ok ? 'text-emerald-600' : 'text-red-600'}`}>
          {test.ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
          {test.ok ? `Connected. ${test.inbox_messages} messages in INBOX.` : test.error}
        </p>
      )}
      {m.last_error && (
        <div className="mt-2 rounded-md bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
          <p>Last sync failed: {m.last_error}</p>
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); upd.mutate({ password: newPw }) }}>
            <input className="input py-1 font-mono" type="password" placeholder="New app password" required value={newPw} onChange={(e) => setNewPw(e.target.value)} />
            <button className="btn-primary py-1">Update</button>
          </form>
        </div>
      )}
      <FormError error={upd.error || remove.error} />
    </div>
  )
}
