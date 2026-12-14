import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronLeft, ChevronRight, Gauge, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del, patch, post } from '../../../lib/api'
import { useFields } from '../../../lib/fields'
import { personName, useTeam } from '../../../lib/team'
import type { SlaEscalation, SlaPolicy, SlaTarget } from '../../../lib/types'
import { useGroups, useProjectCounts } from '../../tickets/shared'
import { DurationInput, minutesText } from './DurationInput'
import { PRIORITY_NAME, PRIORITY_ORDER, useCalendars, usePolicies } from './PoliciesList'

type Targets = SlaPolicy['targets']
interface Draft {
  name: string; description: string; active: boolean; calendarId: number
  projects: number[]; groups: number[]; types: string[]
  targets: Targets; pause: boolean; remind: number
  escResponse: SlaEscalation[]; escResolution: SlaEscalation[]
}
const t = (first: number, next: number, resolve: number): SlaTarget => ({ first, next, resolve, business: true })
const blank: Draft = {
  name: '', description: '', active: true, calendarId: 0, projects: [], groups: [], types: [],
  targets: { urgent: t(60, 60, 240), high: t(240, 240, 1440), normal: t(1440, 1440, 4320), low: t(4320, 4320, 10080) },
  pause: true, remind: 30, escResponse: [], escResolution: [],
}
const REMIND = [0, 15, 30, 60, 120, 240, 1440]

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div><h2 className="text-sm font-semibold">{title}</h2>{hint && <p className="mt-0.5 text-xs text-zinc-500">{hint}</p>}</div>
      {children}
    </section>
  )
}

function Checks<T extends string | number>({ items, picked, onChange, label }: { items: { id: T; label: string; color?: string; section?: string }[]; picked: T[]; onChange: (v: T[]) => void; label: string }) {
  if (items.length === 0) return <p className="text-xs text-zinc-500">None yet.</p>
  return (
    <div className="grid max-h-56 gap-0.5 overflow-y-auto rounded-lg border border-zinc-200 p-2 sm:grid-cols-2" role="group" aria-label={label}>
      {items.map((it) => (
        <label key={String(it.id)} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-zinc-50">
          <input type="checkbox" checked={picked.includes(it.id)} aria-label={`${label}: ${it.label}`}
            onChange={() => onChange(picked.includes(it.id) ? picked.filter((x) => x !== it.id) : [...picked, it.id])} />
          {it.color && <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: it.color }} />}
          <span className="truncate">{it.label}</span>
          {it.section && <span className="ml-auto shrink-0 text-[10px] text-zinc-400">{it.section}</span>}
        </label>
      ))}
    </div>
  )
}

function EscalationLevels({ title, levels, onChange, people }: { title: string; levels: SlaEscalation[]; onChange: (v: SlaEscalation[]) => void; people: { id: number; name: string; email: string }[] }) {
  const set = (i: number, p: Partial<SlaEscalation>) => onChange(levels.map((l, j) => (j === i ? { ...l, ...p } : l)))
  return (
    <div className="rounded-lg border border-zinc-200 p-3">
      <p className="text-xs font-semibold text-zinc-700">{title}</p>
      {levels.length === 0 && <p className="mt-1 text-xs text-zinc-500">No escalation. The assignee still sees the overdue mark.</p>}
      <ol className="mt-2 space-y-2">
        {levels.map((l, i) => {
          const bad = l.users.length === 0 || (i > 0 && l.after <= levels[i - 1].after)
          return (
            <li key={i} className={`rounded-md border p-2.5 ${bad ? 'border-red-200 bg-red-50/40' : 'border-zinc-100 bg-zinc-50'}`}>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">Level {i + 1}</span>
                <span className="text-zinc-500">when overdue by</span>
                <div className="w-36"><DurationInput label={`${title} level ${i + 1} delay`} value={l.after} onChange={(v) => set(i, { after: v })} allowNone={false} /></div>
                <button type="button" className="ml-auto rounded p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600" onClick={() => onChange(levels.filter((_, j) => j !== i))} aria-label={`Remove ${title} level ${i + 1}`}><X size={14} /></button>
              </div>
              <p className="mb-1 mt-2 text-xs text-zinc-500">Tell{i === 0 ? ' (the assignee is told too)' : ''}:</p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={`${title} level ${i + 1} people`}>
                {people.map((p) => {
                  const on = l.users.includes(p.id)
                  return (
                    <button type="button" key={p.id} aria-pressed={on} onClick={() => set(i, { users: on ? l.users.filter((x) => x !== p.id) : [...l.users, p.id] })}
                      className={`rounded-full border px-2.5 py-0.5 text-xs ${on ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300'}`}>
                      {on && <Check size={11} className="mr-0.5 inline" />}{personName(p)}
                    </button>
                  )
                })}
              </div>
              {bad && <p className="mt-1.5 text-xs text-red-600">{l.users.length === 0 ? 'Pick at least one person.' : 'Each level must come after the previous one.'}</p>}
            </li>
          )
        })}
      </ol>
      {levels.length < 4 && (
        <button type="button" className="mt-2 flex items-center gap-1 text-xs text-brand-600 hover:underline"
          onClick={() => onChange([...levels, { after: levels.length ? levels[levels.length - 1].after + 60 : 0, users: [] }])}><Plus size={13} />Add level</button>
      )}
    </div>
  )
}

// Create or change an SLA policy on its own page.
export function PolicyEditor() {
  const { policyId } = useParams()
  const isNew = !policyId || policyId === 'new'
  const nav = useNavigate()
  const qc = useQueryClient()
  const policies = usePolicies()
  const calendars = useCalendars()
  const projects = useProjectCounts()
  const groups = useGroups()
  const typeField = (useFields().data ?? []).find((f) => f.system_key === 'type')
  const { people } = useTeam()
  const existing = isNew ? undefined : policies.data?.find((p) => String(p.id) === policyId)
  const [d, setD] = useState<Draft>(blank)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!existing) return
    setD({
      name: existing.name, description: existing.description, active: existing.active, calendarId: existing.calendar_id,
      projects: existing.project_ids ?? [], groups: existing.group_ids ?? [], types: existing.type_ids ?? [],
      targets: existing.targets, pause: existing.pause_on_waiting, remind: existing.remind_before,
      escResponse: existing.escalations.response, escResolution: existing.escalations.resolution,
    })
  }, [existing?.id, existing?.updated_at]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (isNew && !d.calendarId && calendars.data?.length) setD((x) => ({ ...x, calendarId: calendars.data!.find((c) => c.is_default)?.id ?? calendars.data![0].id })) }, [calendars.data]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }))
  const setTarget = (pr: keyof Targets, p: Partial<SlaTarget>) => set({ targets: { ...d.targets, [pr]: { ...d.targets[pr], ...p } } })
  const isDefault = !!existing?.is_default
  const cal = calendars.data?.find((c) => c.id === d.calendarId)
  // Length of a typical working day in the chosen hours (the longest open day).
  const workday = cal && !cal.all_day ? Math.max(0, ...cal.week.filter((x) => x.open).map((x) => x.end - x.start)) : 0
  const badEsc = (ls: SlaEscalation[]) => ls.some((l, i) => l.users.length === 0 || (i > 0 && l.after <= ls[i - 1].after))
  const problems: string[] = []
  if (!d.name.trim()) problems.push('Give the policy a name.')
  if (!isDefault && !d.projects.length && !d.groups.length && !d.types.length) problems.push('Pick at least one condition: clients, groups or types.')
  if (badEsc(d.escResponse) || badEsc(d.escResolution)) problems.push('Fix the escalation levels marked in red.')

  const body = () => ({
    name: d.name.trim(), description: d.description.trim(), calendar_id: d.calendarId, targets: d.targets,
    pause_on_waiting: d.pause, remind_before: d.remind, escalations: { response: d.escResponse, resolution: d.escResolution },
    ...(isDefault ? {} : { active: d.active, project_ids: d.projects, group_ids: d.groups, type_ids: d.types }),
  })
  const refresh = () => { qc.invalidateQueries({ queryKey: ['sla-policies'] }); qc.invalidateQueries({ queryKey: ['tickets'] }) }
  const save = useMutation({
    mutationFn: () => isNew ? post<SlaPolicy>('/api/sla-policies', body()) : patch<SlaPolicy>(`/api/sla-policies/${policyId}`, body()),
    onSuccess: (p) => { refresh(); if (isNew) nav(`/settings/sla-policies/${p.id}`, { replace: true }); setSaved(true); setTimeout(() => setSaved(false), 2500) },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/sla-policies/${policyId}`), onSuccess: () => { refresh(); nav('/settings/sla-policies') } })
  const submit = (e: FormEvent) => { e.preventDefault(); if (!problems.length) save.mutate() }

  if (!isNew && policies.data && !existing) return <div className="p-8 text-sm">This policy no longer exists. <Link to="/settings/sla-policies" className="text-brand-600">Back to SLA policies</Link></div>

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 md:px-8 md:py-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to="/settings/sla-policies" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />SLA policies</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{isNew ? 'New policy' : existing?.name}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><Gauge size={22} /></span>
        <div>
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight">{isNew ? 'New SLA policy' : existing?.name ?? '…'}
            {isDefault && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-500">Default</span>}</h1>
          <p className="mt-1 text-sm text-zinc-500">{isDefault ? 'Covers every ticket no other policy matches. It is always on.' : 'Targets for the tickets this policy matches. Saving re-times their open tickets right away.'}</p>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <form onSubmit={submit} className="card space-y-8 p-5 md:p-6" aria-label="Policy">
          <div className="grid gap-4 sm:grid-cols-2">
            <div><label className="label" htmlFor="sp-name">Name</label><input id="sp-name" className="input" maxLength={80} value={d.name} onChange={(e) => set({ name: e.target.value })} autoFocus={isNew} placeholder="e.g. Acme — business hours" /></div>
            <div><label className="label" htmlFor="sp-desc">Description <span className="font-normal text-zinc-400">(optional)</span></label><input id="sp-desc" className="input" maxLength={300} value={d.description} onChange={(e) => set({ description: e.target.value })} /></div>
          </div>

          {!isDefault && (
            <Section title="Applies to" hint="A ticket matches when it fits every filled-in condition (any of the picks within one).">
              <div className="space-y-3">
                <div><p className="label">Clients</p><Checks label="Clients" items={(projects.data?.items ?? []).map((p) => ({ id: p.project_id, label: p.name, color: p.color }))} picked={d.projects} onChange={(v) => set({ projects: v })} /></div>
                <div><p className="label">Groups</p><Checks label="Groups" items={(groups.data?.items ?? []).map((g) => ({ id: g.id, label: g.name, color: g.color, section: projects.data?.items.find((p) => p.project_id === g.project_id)?.key }))} picked={d.groups} onChange={(v) => set({ groups: v })} /></div>
                {typeField && <div><p className="label">Ticket type</p><Checks label="Types" items={typeField.choices.map((c) => ({ id: c.id, label: c.label }))} picked={d.types} onChange={(v) => set({ types: v })} /></div>}
              </div>
            </Section>
          )}

          <Section title="Targets" hint="Leave a box empty for no target. Next response is the time to answer each later message from the customer.">
            <div className="scroll-fade overflow-x-auto sm:[mask-image:none] sm:pr-0">
              <table className="w-full min-w-[34rem] text-sm">
                <thead><tr className="text-left text-[11px] uppercase tracking-wide text-zinc-500"><th className="pb-2 font-semibold">Priority</th><th className="pb-2 font-semibold">First response</th><th className="pb-2 font-semibold">Next response</th><th className="pb-2 font-semibold">Resolution</th><th className="pb-2 font-semibold">Hours</th></tr></thead>
                <tbody>
                  {PRIORITY_ORDER.map((k) => (
                    <tr key={k} className="border-t border-zinc-100" data-priority={k}>
                      <td className="py-2 pr-2 font-medium">{PRIORITY_NAME[k]}</td>
                      <td className="py-2 pr-2"><DurationInput label={`${PRIORITY_NAME[k]} first response`} value={d.targets[k].first} onChange={(v) => setTarget(k, { first: v })} /></td>
                      <td className="py-2 pr-2"><DurationInput label={`${PRIORITY_NAME[k]} next response`} value={d.targets[k].next} onChange={(v) => setTarget(k, { next: v })} /></td>
                      <td className="py-2 pr-2"><DurationInput label={`${PRIORITY_NAME[k]} resolution`} value={d.targets[k].resolve} onChange={(v) => setTarget(k, { resolve: v })} /></td>
                      <td className="py-2">
                        <select className="input w-32 py-1.5 text-sm" aria-label={`${PRIORITY_NAME[k]} hours`} value={d.targets[k].business ? 'b' : 'c'} onChange={(e) => setTarget(k, { business: e.target.value === 'b' })}
                          title={d.targets[k].business ? 'Counts only business hours' : 'Counts every hour (24×7)'}>
                          <option value="b">Business</option><option value="c">Calendar</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!cal?.all_day && PRIORITY_ORDER.some((k) => d.targets[k].business) && (
              <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900">
                With business hours, time counts only while you are open: <b>1 day = 24 working hours</b>{workday ? <>, about {(1440 / workday).toFixed(1)} working days of {minutesText(workday)}</> : null}. For working days, enter hours instead{workday ? <> (e.g. 3 working days = {minutesText(workday * 3)})</> : null}.
              </p>
            )}
          </Section>

          <Section title="Business hours" hint={<>Clocks set to Business hours run only during these. <Link to="/settings/business-hours" className="text-brand-600 hover:underline">Manage business hours</Link></>}>
            <select className="input max-w-sm" aria-label="Business hours" value={d.calendarId} onChange={(e) => set({ calendarId: Number(e.target.value) })}>
              {calendars.data?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.all_day ? ' (24×7)' : ` · ${c.time_zone}`}</option>)}
            </select>
            {cal?.all_day && <p className="text-xs text-zinc-500">These hours run around the clock, so Business and Calendar hours are the same.</p>}
          </Section>

          <Section title="While waiting and before due">
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-200 p-3">
              <input type="checkbox" className="mt-0.5" checked={d.pause} onChange={(e) => set({ pause: e.target.checked })} />
              <span><span className="block text-sm font-medium">Pause while Waiting on them or Snoozed</span><span className="block text-xs text-zinc-500">The time spent waiting for the customer is added back to the due times. Resolved and closed tickets always pause.</span></span>
            </label>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Remind the assignee</span>
              <select className="input w-auto py-1.5 text-sm" aria-label="Reminder" value={d.remind} onChange={(e) => set({ remind: Number(e.target.value) })}>
                {[...new Set([...REMIND, d.remind])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m ? minutesText(m) : 'never'}</option>)}
              </select>
              <span>{d.remind ? 'before a response or resolution is due' : ''}</span>
            </div>
          </Section>

          <Section title="Escalation" hint="When a due time passes, tell these people (in-app and by email, if they keep email notifications on).">
            <div className="grid gap-3 md:grid-cols-2">
              <EscalationLevels title="Response missed" levels={d.escResponse} onChange={(v) => set({ escResponse: v })} people={people} />
              <EscalationLevels title="Resolution missed" levels={d.escResolution} onChange={(v) => set({ escResolution: v })} people={people} />
            </div>
          </Section>

          {problems.length > 0 && (save.isError || d.name) && <ul className="space-y-0.5 text-xs text-red-600">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <FormError error={save.error} />
          <div className="flex items-center gap-3 border-t border-zinc-100 pt-4">
            <button className="btn-primary" disabled={problems.length > 0 || save.isPending}>{save.isPending ? 'Saving…' : isNew ? 'Create policy' : 'Save changes'}</button>
            <Link to="/settings/sla-policies" className="btn-ghost">Cancel</Link>
            {saved && <span className="flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />Saved — open tickets re-timed</span>}
          </div>
        </form>

        <aside className="space-y-4">
          {!isDefault && (
            <section className="card p-4">
              <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
                <span><span className="block font-medium">Policy is on</span><span className="block text-xs text-zinc-500">Off: its tickets fall to the next matching policy.</span></span>
                <input type="checkbox" checked={d.active} onChange={(e) => set({ active: e.target.checked })} aria-label="Policy is on" />
              </label>
            </section>
          )}
          {existing && (
            <section className="card space-y-2 p-4 text-sm">
              <p className="text-xs text-zinc-500">{existing.open_tickets} open ticket{existing.open_tickets === 1 ? '' : 's'} use this policy.</p>
              {!isDefault && (
                <ConfirmButton className="btn-ghost w-full justify-start text-red-600" onConfirm={() => remove.mutate()} confirmLabel="Click again: tickets move to the next policy">
                  <Trash2 size={14} />Delete policy
                </ConfirmButton>
              )}
              <FormError error={remove.error} />
            </section>
          )}
          <section className="rounded-xl bg-zinc-50 p-4 text-xs leading-relaxed text-zinc-600">
            <h2 className="mb-1.5 text-sm font-semibold text-zinc-800">How the clocks run</h2>
            <ul className="list-disc space-y-1 pl-4">
              <li>First response starts with a new ticket and stops at your first reply.</li>
              <li>Next response starts each time the customer writes again.</li>
              <li>Resolution starts with the ticket and stops when it is resolved.</li>
              <li>Changing priority, client, group or type re-times a ticket from the same start.</li>
            </ul>
          </section>
        </aside>
      </div>
    </div>
  )
}
