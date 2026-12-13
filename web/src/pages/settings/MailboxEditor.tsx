import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Check, CheckCircle2, ChevronLeft, ChevronRight, Mail, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { del, get, patch, post } from '../../lib/api'
import { ago, fullTime } from '../../lib/format'
import type { Mailbox } from '../../lib/types'
import { useProjectCounts } from '../tickets/shared'

export const MAILBOX_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#64748b']

interface Draft { email: string; display_name: string; color: string; signature: string; project_id: number; enabled: boolean; ai_enabled: boolean; import_days: number; password: string }

// Connect a Gmail mailbox, or change one, on its own page.
export function MailboxEditor() {
  const { mailboxId } = useParams()
  const isNew = !mailboxId || mailboxId === 'new'
  const nav = useNavigate()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const projects = useProjectCounts()
  const cur = list.data?.items.find((m) => String(m.id) === mailboxId)
  const blank: Draft = { email: '', display_name: '', color: MAILBOX_COLORS[(list.data?.items.length ?? 0) % MAILBOX_COLORS.length], signature: '', project_id: 0, enabled: true, ai_enabled: false, import_days: 14, password: '' }
  const [d, setD] = useState<Draft>(blank)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (cur) setD({ email: cur.email, display_name: cur.display_name, color: cur.color, signature: cur.signature, project_id: cur.project_id ?? 0, enabled: cur.enabled, ai_enabled: cur.ai_enabled, import_days: cur.import_days, password: '' })
    else if (isNew && list.data) setD((x) => ({ ...x, color: blank.color }))
  }, [cur?.id, list.data?.items.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<Draft>) => { setSaved(false); setD((x) => ({ ...x, ...p })) }
  const after = () => ['mailboxes', 'project-counts', 'projects', 'tickets'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))

  const save = useMutation({
    mutationFn: () => isNew
      ? post<Mailbox>('/api/mailboxes', { email: d.email, display_name: d.display_name, color: d.color, signature: d.signature, password: d.password, import_days: d.import_days, ai_enabled: d.ai_enabled, project_id: d.project_id || null })
      : patch<Mailbox>(`/api/mailboxes/${mailboxId}`, { display_name: d.display_name, color: d.color, signature: d.signature, enabled: d.enabled, ai_enabled: d.ai_enabled,
          ...(d.project_id && d.project_id !== cur?.project_id ? { project_id: d.project_id } : {}), ...(d.password ? { password: d.password } : {}) }),
    onSuccess: (m) => { after(); if (isNew) nav(`/settings/mailboxes/${m.id}`, { replace: true }); else { setSaved(true); setD((x) => ({ ...x, password: '' })) } },
  })
  const [test, setTest] = useState<{ ok: boolean; error?: string; inbox_messages?: number } | null>(null)
  const doTest = useMutation({ mutationFn: () => post<typeof test>(`/api/mailboxes/${mailboxId}/test`), onSuccess: setTest })
  const sync = useMutation({ mutationFn: () => post(`/api/mailboxes/${mailboxId}/sync`), onSuccess: () => setTimeout(after, 3000) })
  const remove = useMutation({ mutationFn: () => del(`/api/mailboxes/${mailboxId}`), onSuccess: () => { after(); nav('/settings/mailboxes') } })

  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate() }
  const moving = !isNew && cur && d.project_id && d.project_id !== (cur.project_id ?? 0)
  const moveName = projects.data?.items.find((p) => p.project_id === d.project_id)?.name
  const dirty = isNew || (cur && (d.display_name !== cur.display_name || d.color !== cur.color || d.signature !== cur.signature || d.enabled !== cur.enabled ||
    d.ai_enabled !== cur.ai_enabled || d.project_id !== (cur.project_id ?? 0) || d.password !== ''))

  if (!isNew && list.data && !cur) {
    return <div className="mx-auto max-w-5xl px-4 py-8 md:px-8"><p className="text-sm text-zinc-500">That mailbox does not exist. <Link className="text-brand-700 hover:underline" to="/settings/mailboxes">Back to mailboxes</Link></p></div>
  }
  return (
    <div className="mx-auto max-w-5xl px-4 py-5 md:px-8 md:py-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to="/settings/mailboxes" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />Mailboxes</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{isNew ? 'Connect mailbox' : cur?.email}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white" style={{ background: d.color }}><Mail size={22} /></span>
        <div className="min-w-0">
          <h1 className="break-words text-xl font-semibold tracking-tight">{isNew ? 'Connect a mailbox' : cur?.email ?? '…'}</h1>
          <p className="mt-1 text-sm text-zinc-500">
            {isNew ? 'Mail to this Gmail address becomes tickets; replies go out from it.'
              : cur?.last_error ? 'Sync is failing: see below.' : cur?.last_sync_at ? <>Synced <span title={fullTime(cur.last_sync_at)}>{ago(cur.last_sync_at)}</span>{cur.enabled ? '' : ' · paused'}</> : 'Not synced yet'}
          </p>
        </div>
      </header>

      {cur?.last_error && (
        <div className="mb-6 flex gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <div className="min-w-0"><p className="font-medium">The last sync failed</p><p className="mt-0.5 break-words text-red-700">{cur.last_error}</p><p className="mt-1 text-xs text-red-700">If Google revoked the app password, paste a new one below and save.</p></div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <form onSubmit={submit} className="card space-y-6 p-5 md:p-6" aria-label="Mailbox">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="label" htmlFor="mb-email">Gmail address</label>
              <input id="mb-email" className="input disabled:bg-zinc-50 disabled:text-zinc-500" type="email" required disabled={!isNew} autoFocus={isNew}
                value={d.email} onChange={(e) => set({ email: e.target.value })} placeholder="support@yourcompany.com" />
              {!isNew && <p className="mt-1 text-xs text-zinc-500">To use another address, connect it as a new mailbox.</p>}
            </div>
            <div>
              <label className="label" htmlFor="mb-name">Display name (From)</label>
              <input id="mb-name" className="input" maxLength={120} value={d.display_name} onChange={(e) => set({ display_name: e.target.value })} placeholder="Acme Support" />
            </div>
            <div>
              <span className="label" id="mb-color">Colour</span>
              <div className="flex flex-wrap gap-2 pt-1" role="radiogroup" aria-labelledby="mb-color">
                {MAILBOX_COLORS.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={d.color === c} aria-label={c} onClick={() => set({ color: c })}
                    className={`flex h-7 w-7 items-center justify-center rounded-full ring-offset-2 ${d.color === c ? 'ring-2 ring-zinc-900' : ''}`} style={{ background: c }}>
                    {d.color === c && <Check size={14} className="text-white" />}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <label className="label" htmlFor="mb-project">Default project</label>
            <select id="mb-project" className="input" value={d.project_id} onChange={(e) => set({ project_id: Number(e.target.value) })}>
              {isNew ? <option value={0}>New project named after this mailbox</option> : !cur?.project_id && <option value={0}>None</option>}
              {projects.data?.items.map((p) => <option key={p.project_id} value={p.project_id}>{p.name} ({p.key})</option>)}
            </select>
            {moving
              ? <p className="mt-1.5 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">On save, new mail goes to <b>{moveName}</b>, and this mailbox's tickets still in the old project move with it.</p>
              : <p className="mt-1 text-xs text-zinc-500">Every mail to this address becomes a ticket in this project. Rules can move tickets into groups or other projects.</p>}
          </div>

          <div>
            <label className="label" htmlFor="mb-sig">Signature</label>
            <textarea id="mb-sig" className="input min-h-24" value={d.signature} onChange={(e) => set({ signature: e.target.value })} placeholder={'Acme Support\nhttps://acme.com/help'} />
            <p className="mt-1 text-xs text-zinc-500">Added under every reply sent from this mailbox.</p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="mb-pw">{isNew ? 'App password' : 'New app password'}</label>
              <input id="mb-pw" className="input font-mono" type="password" required={isNew} autoComplete="new-password" placeholder={isNew ? 'abcd efgh ijkl mnop' : 'Leave empty to keep the current one'}
                value={d.password} onChange={(e) => set({ password: e.target.value })} />
              <p className="mt-1 text-xs text-zinc-500">Google Account → Security → App passwords. Stored encrypted.</p>
            </div>
            {isNew && (
              <div>
                <label className="label" htmlFor="mb-days">Import history</label>
                <select id="mb-days" className="input" value={d.import_days} onChange={(e) => set({ import_days: Number(e.target.value) })}>
                  {[1, 7, 14, 30, 90, 365].map((n) => <option key={n} value={n}>Last {n === 1 ? 'day' : `${n} days`}</option>)}
                </select>
                <p className="mt-1 text-xs text-zinc-500">How far back the first sync reads.</p>
              </div>
            )}
          </div>

          <fieldset className="space-y-3">
            <legend className="label">Switches</legend>
            {!isNew && (
              <Toggle checked={d.enabled} onChange={(v) => set({ enabled: v })} label="Syncing" hint="Off pauses fetching new mail and sending from this mailbox." />
            )}
            <Toggle checked={d.ai_enabled} onChange={(v) => set({ ai_enabled: v })} label="AI features"
              hint="Uses the Gemini free tier, which may use content to improve Google's products." />
          </fieldset>

          <div className="flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-5">
            <button className="btn-primary" disabled={!dirty || save.isPending}>{save.isPending ? (isNew ? 'Connecting…' : 'Saving…') : isNew ? 'Connect mailbox' : 'Save changes'}</button>
            <Link to="/settings/mailboxes" className="btn-ghost">{isNew ? 'Cancel' : 'Back'}</Link>
            {saved && !dirty && <span className="flex items-center gap-1 text-sm text-emerald-700" role="status"><CheckCircle2 size={15} />Saved</span>}
          </div>
          <FormError error={save.error} />
        </form>

        {!isNew && cur && (
          <aside className="space-y-4">
            <div className="card p-4">
              <h2 className="text-sm font-semibold">Connection</h2>
              <div className="mt-3 flex flex-wrap gap-2">
                <button className="btn-ghost border border-zinc-200" onClick={() => doTest.mutate()} disabled={doTest.isPending}>{doTest.isPending ? 'Testing…' : 'Test connection'}</button>
                <button className="btn-ghost border border-zinc-200" onClick={() => sync.mutate()} disabled={sync.isPending || !cur.enabled}><RefreshCw size={13} className={sync.isPending ? 'animate-spin' : ''} />Sync now</button>
              </div>
              {test && (
                <p className={`mt-2 flex items-start gap-1.5 text-xs ${test.ok ? 'text-emerald-700' : 'text-red-700'}`} role="status">
                  {test.ok ? <CheckCircle2 size={13} className="mt-px shrink-0" /> : <AlertCircle size={13} className="mt-px shrink-0" />}
                  <span className="break-words">{test.ok ? `Connected. ${test.inbox_messages} messages in the inbox.` : test.error}</span>
                </p>
              )}
              {sync.isSuccess && <p className="mt-2 text-xs text-zinc-500" role="status">Sync started.</p>}
              <FormError error={doTest.error || sync.error} />
            </div>
            <div className="card p-4">
              <h2 className="text-sm font-semibold text-red-700">Disconnect</h2>
              <p className="mt-1 text-xs text-zinc-500">Deletes this mailbox's tickets and messages from workdesk. Gmail is untouched.</p>
              <ConfirmButton className="btn-ghost mt-3 w-full justify-start border border-red-200 text-red-700 hover:bg-red-50" onConfirm={() => remove.mutate()}
                confirmLabel="Disconnect and delete its tickets?" ariaLabel="Disconnect mailbox">
                <Trash2 size={14} />Disconnect mailbox
              </ConfirmButton>
              <FormError error={remove.error} />
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
        className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${checked ? 'bg-brand-600' : 'bg-zinc-300'}`}>
        <span className={`h-4 w-4 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-4' : ''}`} />
      </button>
      <span className="min-w-0"><span className="block text-sm font-medium text-zinc-900">{label}</span><span className="block text-xs text-zinc-500">{hint}</span></span>
    </label>
  )
}
