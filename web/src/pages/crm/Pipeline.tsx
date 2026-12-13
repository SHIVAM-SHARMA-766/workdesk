import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ConfirmButton } from '../../components/ConfirmButton'
import { Briefcase, CalendarClock, Download, Gift, Plus, Search, Trash2, Upload } from 'lucide-react'
import { useRef, useState, type DragEvent, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { LinkedItems } from '../../components/LinkedItems'
import { del, get, patch, post, put } from '../../lib/api'
import { fullTime, relTime } from '../../lib/format'
import type { AppCard, AppDetail, AppStatus, Company, Contact, Offer, Round } from '../../lib/types'
import { Drawer, Field, Section, STATUS_LABEL, StatusBadge, Timeline, money, toLocalInput } from './shared'

const COLUMNS: { key: string; statuses: AppStatus[] }[] = [
  { key: 'wishlist', statuses: ['wishlist'] }, { key: 'applied', statuses: ['applied'] }, { key: 'screening', statuses: ['screening'] },
  { key: 'interviewing', statuses: ['interviewing'] }, { key: 'offer', statuses: ['offer'] },
  { key: 'closed', statuses: ['accepted', 'rejected', 'withdrawn'] },
]

export function Pipeline() {
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const appId = Number(params.get('app')) || null
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const key = ['applications', q]
  const apps = useQuery({ queryKey: key, queryFn: () => get<{ items: AppCard[] }>(`/api/applications?q=${encodeURIComponent(q)}`) })
  const [dragId, setDragId] = useState<number | null>(null)
  const [over, setOver] = useState<string | null>(null)
  // Dropping on Closed asks how it ended, in the column itself.
  const [closing, setClosing] = useState<{ id: number; name: string; after: number; before: number } | null>(null)
  const open = (id: number | null) => { const n = new URLSearchParams(params); id ? n.set('app', String(id)) : n.delete('app'); setParams(n, { replace: true }) }

  const move = useMutation({
    mutationFn: ({ id, ...body }: { id: number; status: string; after_id: number; before_id: number }) => post(`/api/applications/${id}/move`, body),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['applications'] }); qc.invalidateQueries({ queryKey: ['crm-upcoming'] }) },
  })

  const indexAt = (e: DragEvent) => {
    const cards = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[data-app]')]
    for (let i = 0; i < cards.length; i++) { const r = cards[i].getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) return i }
    return cards.length
  }
  const onDrop = (e: DragEvent, col: typeof COLUMNS[number], cards: AppCard[]) => {
    e.preventDefault()
    setOver(null)
    const id = dragId ?? Number(e.dataTransfer.getData('text/plain'))
    setDragId(null)
    if (!id) return
    const dragged = apps.data?.items.find((a) => a.id === id)
    if (!dragged) return
    // Dropping on "Closed" keeps a closed status or asks which one.
    let status: string = col.statuses[0]
    if (col.key === 'closed') {
      if (col.statuses.includes(dragged.status)) status = dragged.status
      else {
        const closed = cards.filter((c) => c.id !== id)
        const idx = Math.min(indexAt(e), closed.length)
        setClosing({ id, name: `${dragged.company_name}: ${dragged.role}`, after: closed[idx - 1]?.id ?? 0, before: closed[idx]?.id ?? 0 })
        return
      }
    }
    const without = cards.filter((c) => c.id !== id && c.status === status)
    const idx = Math.min(indexAt(e), without.length)
    move.mutate({ id, status, after_id: without[idx - 1]?.id ?? 0, before_id: without[idx]?.id ?? 0 })
  }

  const all = apps.data?.items ?? []
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 md:px-6 md:py-3">
        <div className="relative w-full sm:w-72">
          <Search size={14} className="absolute left-2.5 top-2.5 text-zinc-400" />
          <input className="input py-1.5 pl-8" placeholder="Filter by company or role" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <span className="text-xs text-zinc-500">{all.filter((a) => !['accepted', 'rejected', 'withdrawn', 'wishlist'].includes(a.status)).length} active</span>
        <button className="btn-primary ml-auto" onClick={() => setAdding(true)}><Plus size={14} />New application</button>
      </div>
      <div className="flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto px-3 pb-4 md:snap-none md:px-6 md:pb-6">
        {COLUMNS.map((col) => {
          const cards = all.filter((a) => col.statuses.includes(a.status))
          return (
            <div key={col.key} className={`flex w-[80vw] shrink-0 snap-start flex-col rounded-xl md:w-64 ${over === col.key ? 'bg-brand-50' : 'bg-zinc-100/80'}`}
              onDragOver={(e) => { e.preventDefault(); if (over !== col.key) setOver(col.key) }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null) }}
              onDrop={(e) => onDrop(e, col, cards)}>
              <div className="flex items-center gap-2 px-3 py-2.5 text-sm">
                <span className="font-medium">{col.key === 'closed' ? 'Closed' : STATUS_LABEL[col.key as AppStatus]}</span>
                <span className="text-xs text-zinc-500">{cards.length}</span>
              </div>
              <div className="flex flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
                {col.key === 'closed' && closing && (
                  <div className="rounded-lg border border-brand-300 bg-white p-2.5 text-sm shadow-sm" role="group" aria-label="How did it end?">
                    <p className="font-medium">How did it end?</p>
                    <p className="truncate text-xs text-zinc-500">{closing.name}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {(['accepted', 'rejected', 'withdrawn'] as const).map((st) => (
                        <button key={st} className="btn-ghost border border-zinc-200 py-1 text-xs" autoFocus={st === 'rejected'}
                          onClick={() => { move.mutate({ id: closing.id, status: st, after_id: closing.after, before_id: closing.before }); setClosing(null) }}>{STATUS_LABEL[st]}</button>
                      ))}
                      <button className="btn-ghost py-1 text-xs text-zinc-500" onClick={() => setClosing(null)}>Cancel</button>
                    </div>
                  </div>
                )}
                {cards.map((a) => (
                  <div key={a.id} data-app draggable role="button" tabIndex={0} onClick={() => open(a.id)} onKeyDown={(e) => { if (e.key === 'Enter') open(a.id) }}
                    onDragStart={(e) => { e.dataTransfer.setData('text/plain', String(a.id)); setDragId(a.id) }} onDragEnd={() => { setDragId(null); setOver(null) }}
                    className={`cursor-pointer rounded-lg border border-zinc-200 bg-white p-2.5 text-sm shadow-sm hover:border-brand-400 ${dragId === a.id ? 'opacity-40' : ''}`}>
                    <p className="font-medium">{a.company_name}</p>
                    <p className="text-zinc-600">{a.role}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                      {col.key === 'closed' && <StatusBadge s={a.status} />}
                      {a.next_round_at && <span className="flex items-center gap-1 rounded bg-violet-100 px-1.5 text-violet-800"><CalendarClock size={11} />{new Date(a.next_round_at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>}
                      {a.follow_up_at && new Date(a.follow_up_at) < new Date() && col.key !== 'closed' && <span className="rounded bg-amber-100 px-1.5 text-amber-800">follow up</span>}
                      {a.has_offer && <span className="flex items-center gap-1 rounded bg-emerald-100 px-1.5 text-emerald-800"><Gift size={11} />offer</span>}
                      <span className="ml-auto text-zinc-400">{relTime(a.updated_at)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>
      {adding && <NewApplication onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); open(id) }} />}
      {appId && <AppDrawer key={appId} id={appId} onClose={() => open(null)} />}
      <FormError error={move.error} />
    </div>
  )
}

function useCompanies() {
  return useQuery({ queryKey: ['companies', ''], queryFn: () => get<{ items: Company[] }>('/api/companies') })
}

function NewApplication({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const qc = useQueryClient()
  const companies = useCompanies()
  const [f, setF] = useState({ company_name: '', role: '', status: 'applied', url: '', source: '', location: '', jd_text: '' })
  const create = useMutation({
    mutationFn: () => post<AppCard>('/api/applications', f),
    onSuccess: (a) => { qc.invalidateQueries({ queryKey: ['applications'] }); qc.invalidateQueries({ queryKey: ['companies'] }); onCreated(a.id) },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate() }
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <form onSubmit={submit} className="card w-full max-w-xl space-y-3 p-5 shadow-2xl">
        <h2 className="flex items-center gap-2 font-semibold"><Briefcase size={16} />New application</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label><span className="label">Company</span><input className="input" list="company-list" required autoFocus value={f.company_name} onChange={set('company_name')} placeholder="Acme" /></label>
          <label><span className="label">Role</span><input className="input" required value={f.role} onChange={set('role')} placeholder="DevOps Engineer" /></label>
          <label><span className="label">Stage</span><select className="input" value={f.status} onChange={set('status')}>{(['wishlist', 'applied', 'screening', 'interviewing'] as AppStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></label>
          <label><span className="label">Source</span><input className="input" value={f.source} onChange={set('source')} placeholder="LinkedIn, referral, careers page…" /></label>
          <label className="sm:col-span-2"><span className="label">Job posting URL</span><input className="input" type="url" value={f.url} onChange={set('url')} placeholder="https://…" /></label>
          <label className="sm:col-span-2"><span className="label">Job description (paste it: postings disappear)</span><textarea className="input min-h-28" value={f.jd_text} onChange={set('jd_text')} /></label>
        </div>
        <datalist id="company-list">{companies.data?.items.map((c) => <option key={c.id} value={c.name} />)}</datalist>
        <div className="flex items-center gap-2">
          <button className="btn-primary" disabled={create.isPending}>Create</button>
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <FormError error={create.error} />
        </div>
      </form>
    </div>
  )
}

const ROUND_KINDS = ['phone', 'technical', 'coding', 'system_design', 'hr', 'managerial', 'assignment', 'other']

export function AppDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient()
  const key = ['application', id]
  const d = useQuery({ queryKey: key, queryFn: () => get<AppDetail>(`/api/applications/${id}`) })
  const contacts = useQuery({ queryKey: ['contacts', ''], queryFn: () => get<{ items: Contact[] }>('/api/contacts') })
  const companies = useCompanies()
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key })
    qc.invalidateQueries({ queryKey: ['applications'] })
    qc.invalidateQueries({ queryKey: ['offers'] })
    qc.invalidateQueries({ queryKey: ['crm-upcoming'] })
    qc.invalidateQueries({ queryKey: ['cal-events'] })
  }
  const update = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/applications/${id}`, b), onSuccess: refresh })
  const remove = useMutation({ mutationFn: () => del(`/api/applications/${id}`), onSuccess: () => { refresh(); onClose() } })
  const fileRef = useRef<HTMLInputElement>(null)
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const r = await fetch(`/api/applications/${id}/resume`, {
        method: 'PUT', body: file, credentials: 'same-origin',
        headers: { 'Content-Type': file.type || 'application/pdf', 'X-Workdesk': '1', 'X-Filename': encodeURIComponent(file.name) },
      })
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error?.message ?? 'Upload failed')
    },
    onSuccess: refresh,
  })

  if (!d.data) return <Drawer title="…" onClose={onClose}>{d.isError ? <FormError error={d.error} /> : <p className="text-sm text-zinc-500">Loading…</p>}</Drawer>
  const { application: a, rounds, offer, questions, timeline } = d.data

  return (
    <Drawer onClose={onClose} title={
      <div>
        <p className="text-xs text-zinc-500">{a.company_name}</p>
        <h2 className="font-semibold">{a.role}</h2>
      </div>
    } actions={
      <select className={`input w-auto py-1 text-sm`} value={a.status} onChange={(e) => update.mutate({ status: e.target.value })} aria-label="Stage">
        {(Object.keys(STATUS_LABEL) as AppStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
      </select>
    }>
      <FormError error={update.error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Role" value={a.role} onSave={(v) => update.mutate({ role: v })} />
        <Field label="Company" value={a.company_name} list="company-list-drawer" onSave={(v) => v.trim() && update.mutate({ company_name: v })} />
        <Field label="Location" value={a.location} onSave={(v) => update.mutate({ location: v })} />
        <Field label="Salary range" value={a.salary_range} onSave={(v) => update.mutate({ salary_range: v })} placeholder="₹22–28 LPA" />
        <Field label="Source" value={a.source} onSave={(v) => update.mutate({ source: v })} />
        <Field label="Applied on" type="date" value={a.applied_at ?? ''} onSave={(v) => update.mutate({ applied_at: v })} />
        <label className="block">
          <span className="label">Recruiter</span>
          <select className="input py-1.5" value={a.recruiter_contact_id ?? 0} onChange={(e) => update.mutate({ recruiter_contact_id: Number(e.target.value) })}>
            <option value={0}>None</option>
            {contacts.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}{c.company_name ? ` (${c.company_name})` : ''}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="label">Follow up</span>
          <div className="flex gap-1">
            <input className="input py-1.5" type="datetime-local" key={a.follow_up_at ?? 'none'} defaultValue={toLocalInput(a.follow_up_at)}
              onBlur={(e) => e.target.value ? update.mutate({ follow_up_at: new Date(e.target.value).toISOString() }) : a.follow_up_at && update.mutate({ clear_follow_up: true })} />
            {a.follow_up_at && <button className="btn-ghost px-2 text-xs" onClick={() => update.mutate({ clear_follow_up: true })}>clear</button>}
          </div>
        </label>
        <div className="sm:col-span-2"><Field label="Posting URL" type="url" value={a.url} onSave={(v) => update.mutate({ url: v })} /></div>
      </div>
      {a.url && <a href={a.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-xs text-brand-600 hover:underline">Open posting ↗</a>}
      <datalist id="company-list-drawer">{companies.data?.items.map((c) => <option key={c.id} value={c.name} />)}</datalist>

      <Section title="Resume sent">
        <div className="flex items-center gap-2 text-sm">
          {a.resume_name ? <a href={`/api/applications/${id}/resume`} className="flex items-center gap-1.5 text-brand-600 hover:underline"><Download size={14} />{a.resume_name}</a> : <span className="text-zinc-400">None attached</span>}
          <input ref={fileRef} type="file" accept=".pdf,.doc,.docx" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = '' }} />
          <button className="btn-ghost py-1" onClick={() => fileRef.current?.click()} disabled={upload.isPending}><Upload size={13} />{a.resume_name ? 'Replace' : 'Attach'}</button>
        </div>
        <FormError error={upload.error} />
      </Section>

      <Section title={`Interview rounds (${rounds.length})`}>
        <Rounds appId={id} rounds={rounds} onChange={refresh} />
      </Section>

      <Section title="Offer"><OfferForm appId={id} offer={offer} onChange={refresh} /></Section>

      <Section title={`Questions asked (${questions.length})`}>
        {questions.map((q) => (
          <details key={q.id} className="mb-1 rounded border border-zinc-200 px-2 py-1 text-sm">
            <summary className="cursor-pointer">{q.question} {q.topic && <span className="text-xs text-zinc-400">· {q.topic}</span>}</summary>
            {q.my_answer && <p className="mt-1 whitespace-pre-wrap text-zinc-600"><b>Me:</b> {q.my_answer}</p>}
            {q.better_answer && <p className="mt-1 whitespace-pre-wrap text-emerald-700"><b>Better:</b> {q.better_answer}</p>}
          </details>
        ))}
        <QuickQuestion appId={id} rounds={rounds} onDone={refresh} />
      </Section>

      <Section title="Job description">
        <Field label="" value={a.jd_text} multiline onSave={(v) => update.mutate({ jd_text: v })} placeholder="Paste the posting here so it survives when the link dies." />
      </Section>

      <Section title="Notes & timeline"><Timeline items={timeline} target={{ application_id: id }} onChange={refresh} /></Section>
      <Section title="Linked"><LinkedItems type="application" id={id} /></Section>

      <div className="mt-8 border-t border-zinc-200 pt-3 text-right">
        <ConfirmButton className="inline-flex items-center gap-1 text-xs text-red-600 hover:underline" onConfirm={() => remove.mutate()} confirmLabel="Delete it with its rounds, offer and notes?">
          <Trash2 size={12} />Delete application
        </ConfirmButton>
      </div>
    </Drawer>
  )
}

function Rounds({ appId, rounds, onChange }: { appId: number; rounds: Round[]; onChange: () => void }) {
  const add = useMutation({ mutationFn: (b: Record<string, unknown>) => post(`/api/applications/${appId}/rounds`, b), onSuccess: onChange })
  const upd = useMutation({ mutationFn: ({ id, ...b }: { id: number } & Record<string, unknown>) => patch(`/api/rounds/${id}`, b), onSuccess: onChange })
  const rm = useMutation({ mutationFn: (rid: number) => del(`/api/rounds/${rid}`), onSuccess: onChange })
  const [f, setF] = useState({ name: '', kind: 'technical', when: '', duration_min: 60, location: '', interviewers: '' })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    add.mutate({ name: f.name || undefined, kind: f.kind, scheduled_at: f.when ? new Date(f.when).toISOString() : undefined, duration_min: f.duration_min, location: f.location, interviewers: f.interviewers },
      { onSuccess: () => setF({ ...f, name: '', when: '', location: '', interviewers: '' }) })
  }
  const OUT = { pending: 'text-zinc-500', passed: 'text-emerald-600', failed: 'text-red-600', cancelled: 'text-zinc-400 line-through' }
  return (
    <div className="space-y-2">
      {rounds.map((r) => (
        <div key={r.id} className="rounded-lg border border-zinc-200 p-2.5 text-sm">
          <div className="flex items-center gap-2">
            <span className="font-medium">{r.name}</span>
            <span className="text-xs capitalize text-zinc-500">{r.kind.replace('_', ' ')}</span>
            <select className={`ml-auto rounded border-0 bg-transparent text-xs ${OUT[r.outcome]}`} value={r.outcome} onChange={(e) => upd.mutate({ id: r.id, outcome: e.target.value })} aria-label="Outcome">
              <option value="pending">pending</option><option value="passed">passed</option><option value="failed">failed</option><option value="cancelled">cancelled</option>
            </select>
            <ConfirmButton className="text-zinc-400 hover:text-red-600" ariaLabel={`Delete round ${r.name}`} onConfirm={() => rm.mutate(r.id)} confirmLabel="Delete round?"><Trash2 size={12} /></ConfirmButton>
          </div>
          <p className="text-xs text-zinc-500">
            {r.scheduled_at ? fullTime(r.scheduled_at) : 'not scheduled'} · {r.duration_min} min{r.interviewers && ` · ${r.interviewers}`}
            {r.location && (/^https?:/.test(r.location) ? <> · <a href={r.location} target="_blank" rel="noopener noreferrer" className="text-brand-600 hover:underline">join link</a></> : ` · ${r.location}`)}
          </p>
          <textarea className="input mt-1.5 min-h-12 text-xs" placeholder="Feedback / how it went" defaultValue={r.feedback}
            onBlur={(e) => e.target.value !== r.feedback && upd.mutate({ id: r.id, feedback: e.target.value })} />
        </div>
      ))}
      <form onSubmit={submit} className="grid gap-2 rounded-lg border border-dashed border-zinc-300 p-2.5 sm:grid-cols-3">
        <input className="input py-1 text-sm" placeholder="Name (Round N)" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <select className="input py-1 text-sm" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} aria-label="Round type">{ROUND_KINDS.map((k) => <option key={k} value={k}>{k.replace('_', ' ')}</option>)}</select>
        <input className="input py-1 text-sm" type="datetime-local" value={f.when} onChange={(e) => setF({ ...f, when: e.target.value })} aria-label="When" />
        <input className="input py-1 text-sm" placeholder="Interviewers" value={f.interviewers} onChange={(e) => setF({ ...f, interviewers: e.target.value })} />
        <input className="input py-1 text-sm" placeholder="Meet link or place" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} />
        <button className="btn-primary py-1 text-sm" disabled={add.isPending}><Plus size={13} />Add round</button>
      </form>
      <FormError error={add.error || upd.error} />
    </div>
  )
}

function OfferForm({ appId, offer, onChange }: { appId: number; offer: Offer | null; onChange: () => void }) {
  const [open, setOpen] = useState(!!offer)
  const [f, setF] = useState({
    currency: offer?.currency ?? 'INR', base: offer?.base ?? 0, variable: offer?.variable ?? 0, joining_bonus: offer?.joining_bonus ?? 0,
    equity: offer?.equity ?? '', work_mode: offer?.work_mode ?? 'hybrid', location: offer?.location ?? '', notice_period: offer?.notice_period ?? '',
    joining_date: offer?.joining_date ?? '', deadline: offer?.deadline ?? '', notes: offer?.notes ?? '',
  })
  const save = useMutation({ mutationFn: () => put(`/api/applications/${appId}/offer`, f), onSuccess: onChange })
  const rm = useMutation({ mutationFn: () => del(`/api/applications/${appId}/offer`), onSuccess: () => { setOpen(false); onChange() } })
  if (!open) return <button className="btn-ghost py-1 text-sm" onClick={() => setOpen(true)}><Gift size={13} />Record an offer</button>
  const num = (k: 'base' | 'variable' | 'joining_bonus', label: string) => (
    <label><span className="label">{label}</span><input className="input py-1.5" type="number" min={0} step={1000} value={f[k]} onChange={(e) => setF({ ...f, [k]: Number(e.target.value) })} /></label>
  )
  const total = f.base + f.variable + f.joining_bonus
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="grid gap-2 sm:grid-cols-3">
      {num('base', 'Base (yearly)')}{num('variable', 'Variable / bonus')}{num('joining_bonus', 'Joining bonus')}
      <label><span className="label">Work mode</span><select className="input py-1.5" value={f.work_mode} onChange={(e) => setF({ ...f, work_mode: e.target.value as Offer['work_mode'] })}><option value="onsite">Onsite</option><option value="hybrid">Hybrid</option><option value="remote">Remote</option></select></label>
      <label><span className="label">Location</span><input className="input py-1.5" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></label>
      <label><span className="label">Notice period</span><input className="input py-1.5" value={f.notice_period} onChange={(e) => setF({ ...f, notice_period: e.target.value })} placeholder="30 days" /></label>
      <label><span className="label">Joining date</span><input className="input py-1.5" type="date" value={f.joining_date} onChange={(e) => setF({ ...f, joining_date: e.target.value })} /></label>
      <label><span className="label">Decide by</span><input className="input py-1.5" type="date" value={f.deadline} onChange={(e) => setF({ ...f, deadline: e.target.value })} /></label>
      <label><span className="label">Equity / ESOPs</span><input className="input py-1.5" value={f.equity} onChange={(e) => setF({ ...f, equity: e.target.value })} /></label>
      <label className="sm:col-span-3"><span className="label">Notes</span><input className="input py-1.5" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      <div className="flex items-center gap-2 sm:col-span-3">
        <button className="btn-primary py-1.5">Save offer</button>
        <span className="text-sm">First year: <b>{money(total, f.currency)}</b></span>
        {offer && <button type="button" className="ml-auto text-xs text-red-600 hover:underline" onClick={() => rm.mutate()}>Remove offer</button>}
        <FormError error={save.error} />
      </div>
    </form>
  )
}

function QuickQuestion({ appId, rounds, onDone }: { appId: number; rounds: Round[]; onDone: () => void }) {
  const [q, setQ] = useState('')
  const [topic, setTopic] = useState('')
  const [round, setRound] = useState(0)
  const add = useMutation({
    mutationFn: () => post('/api/questions', { application_id: appId, round_id: round || undefined, question: q, topic }),
    onSuccess: () => { setQ(''); onDone() },
  })
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) add.mutate() }} className="mt-1 flex gap-2">
      <input className="input py-1 text-sm" placeholder="Add a question they asked" value={q} onChange={(e) => setQ(e.target.value)} />
      <input className="input w-32 py-1 text-sm" placeholder="Topic" value={topic} onChange={(e) => setTopic(e.target.value)} />
      {rounds.length > 0 && <select className="input w-32 py-1 text-sm" value={round} onChange={(e) => setRound(Number(e.target.value))} aria-label="Round"><option value={0}>Any round</option>{rounds.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
      <button className="btn-ghost py-1" disabled={!q.trim()}>Add</button>
    </form>
  )
}
