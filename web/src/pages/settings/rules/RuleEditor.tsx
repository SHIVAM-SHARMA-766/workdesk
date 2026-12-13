import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CalendarClock, ChevronLeft, ChevronRight, Eye, Mail, Plus, RefreshCw, RefreshCcwDot, Trash2, X, Zap } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del, get, patch, post } from '../../../lib/api'
import type { Mailbox, Rule, RuleCondition, RuleTrigger } from '../../../lib/types'
import {
  blankRule, describeAction, describeCondition, describeEvent, FIELDS, PERFORMERS, ruleProblems, TAB_OPS, TABS, TEMPLATES, TEXT_OPS, TRIGGERS, triggerOf,
} from './ruleMeta'
import { ActionRow, EventRow, TicketConditionRow, useRuleNames } from './RuleParts'

interface Preview { matched: number; already: number; sample: { id: number; subject: string; requester: string }[] }

const TRIGGER_ICON: Record<RuleTrigger, typeof Mail> = { email: Mail, update: RefreshCcwDot, time: CalendarClock }
const isTrigger = (v: string | null): v is RuleTrigger => v === 'email' || v === 'update' || v === 'time'

// Create or edit one automation rule on its own page.
export function RuleEditor() {
  const { ruleId } = useParams()
  const isNew = !ruleId || ruleId === 'new'
  const [params] = useSearchParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => get<{ items: Rule[] }>('/api/automation-rules') })
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const { names, people } = useRuleNames()

  const existing = isNew ? undefined : rules.data?.items.find((r) => String(r.id) === ruleId)
  const [rule, setRule] = useState<Partial<Rule> | null>(null)
  const [original, setOriginal] = useState('')
  const [runAfter, setRunAfter] = useState(isNew)
  const [showErrors, setShowErrors] = useState(false)
  useEffect(() => {
    if (rule) return
    if (isNew) {
      const t = params.get('template')
      const tpl = t !== null && /^\d+$/.test(t) ? TEMPLATES[Number(t)] : undefined
      const trig = params.get('trigger')
      const base = blankRule(tpl?.rule.trigger ?? (isTrigger(trig) ? trig : 'email'))
      const r = tpl ? { ...base, ...structuredClone(tpl.rule) } : base
      setRule(r); setOriginal(JSON.stringify(r))
    } else if (existing) {
      setRule(structuredClone(existing)); setOriginal(JSON.stringify(existing))
    }
  }, [isNew, existing, rule, params])

  const trigger = rule ? triggerOf(rule) : 'email'
  const problems = rule ? ruleProblems(rule) : []
  const dirty = rule ? JSON.stringify(rule) !== original : false
  const backTo = `/settings/rules?trigger=${trigger}`

  const save = useMutation({
    mutationFn: async () => {
      const r = rule!
      const same = (rules.data?.items ?? []).filter((x) => x.trigger === trigger)
      const body = { name: r.name!.trim(), enabled: r.enabled ?? true, position: r.position ?? same.length, mailbox_id: r.mailbox_id ?? null,
        match_any: !!r.match_any, conditions: r.conditions ?? [], actions: r.actions, stop: !!r.stop, trigger, events: r.events ?? [], performer: r.performer ?? 'any' }
      const saved = isNew ? await post<Rule>('/api/automation-rules', body) : await patch<Rule>(`/api/automation-rules/${ruleId}`, { ...existing, ...body })
      if (runAfter && trigger === 'email') await post(`/api/automation-rules/${saved.id}/run`, { open_only: false })
      return saved
    },
    onSuccess: () => {
      ['rules', 'tickets', 'project-counts', 'ticket-groups'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      nav(backTo)
    },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/automation-rules/${ruleId}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['rules'] }); nav(backTo) } })

  // Live preview: re-run (debounced) whenever the conditions are complete.
  const preview = useMutation({
    mutationFn: (r: Partial<Rule>) => post<Preview>('/api/automation-rules/preview', {
      id: isNew ? 0 : Number(ruleId), name: 'preview', mailbox_id: r.mailbox_id ?? null, match_any: !!r.match_any, conditions: r.conditions ?? [],
      trigger: triggerOf(r), events: r.events ?? [], actions: [{ type: 'add_tag', value: '0' }],
    }),
  })
  const previewKey = rule ? JSON.stringify([rule.conditions, rule.mailbox_id, rule.match_any, trigger]) : ''
  const conds = rule?.conditions ?? []
  const conditionsReady = conds.length > 0 && conds.every((c) => c.value.trim() && !(c.field === 'field' && !/=.+/.test(c.value))) &&
    (trigger !== 'time' || conds.some((c) => c.field.endsWith('_hours')))
  useEffect(() => {
    if (!rule || !conditionsReady) return
    const t = setTimeout(() => preview.mutate(rule), 600)
    return () => clearTimeout(t)
  }, [previewKey, conditionsReady]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!isNew && rules.isSuccess && !existing) {
    return <div className="mx-auto max-w-3xl px-4 py-10 text-center"><p className="font-medium">This rule no longer exists.</p><Link to="/settings/rules" className="mt-3 inline-block text-sm text-brand-600 hover:underline">Back to rules</Link></div>
  }
  if (!rule) return <p className="p-8 text-sm text-zinc-500">Loading…</p>

  const set = (p: Partial<Rule>) => setRule({ ...rule, ...p })
  const acts = rule.actions ?? []
  const evs = rule.events ?? []
  const setCond = (i: number, c: Partial<RuleCondition>) => set({ conditions: conds.map((x, j) => (j === i ? { ...x, ...c } : x)) })
  const trySave = () => { setShowErrors(true); if (problems.length === 0) save.mutate() }
  const meta = TRIGGERS.find((t) => t.key === trigger)!
  const templates = TEMPLATES.map((t, i) => ({ ...t, i })).filter((t) => (t.rule.trigger ?? 'email') === trigger)
  const emails = acts.some((a) => a.type === 'email_requester')
  const pickTrigger = (t: RuleTrigger) => { const r = blankRule(t); setRule(r); setOriginal(JSON.stringify(r)); setShowErrors(false) }

  const matchToggle = (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
      <span className="text-zinc-600">Match</span>
      <div className="inline-flex rounded-md border border-zinc-200 p-0.5" role="radiogroup" aria-label="Match">
        {[[false, 'all conditions'], [true, 'any condition']].map(([v, l]) => (
          <button key={String(v)} type="button" role="radio" aria-checked={!!rule.match_any === v} onClick={() => set({ match_any: v as boolean })}
            className={`rounded px-2.5 py-1 text-xs ${!!rule.match_any === v ? 'bg-brand-600 font-medium text-white' : 'text-zinc-600 hover:bg-zinc-100'}`}>{l as string}</button>
        ))}
      </div>
    </div>
  )
  const ticketConds = (timed: boolean) => (
    <>
      {conds.length > 1 && matchToggle}
      <div className="space-y-3">
        {conds.map((c, i) => (
          <div key={i} className="rounded-lg border border-zinc-200 p-3">
            {i > 0 && <p className="-mt-1 mb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">{rule.match_any ? 'or' : 'and'}</p>}
            <TicketConditionRow c={c} i={i} timed={timed} names={names} people={people} showErrors={showErrors}
              onChange={(x) => set({ conditions: conds.map((y, j) => (j === i ? x : y)) })} onRemove={() => set({ conditions: conds.filter((_, j) => j !== i) })} />
          </div>
        ))}
      </div>
      {conds.length === 0 && <p className="text-sm text-zinc-500">No conditions: every ticket counts.</p>}
      <button type="button" className="btn-ghost mt-3 py-1.5 text-sm text-brand-600" disabled={conds.length >= 10}
        onClick={() => set({ conditions: [...conds, timed ? { field: 'status_hours', op: 'gt', value: '24' } : { field: 'priority', op: 'is', value: '' }] })}><Plus size={14} />Add condition</button>
    </>
  )

  return (
    <div className="mx-auto max-w-6xl px-4 pt-5 md:px-8 md:pt-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to={backTo} className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />Automation rules</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{isNew ? 'New rule' : existing?.name}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600"><Zap size={22} /></span>
        <div>
          <h1 className="text-xl font-semibold tracking-tight md:text-2xl">{isNew ? 'New rule' : 'Edit rule'}</h1>
          <p className="mt-1 text-sm text-zinc-500">{meta.label}. {meta.about}</p>
        </div>
      </header>

      {isNew && !params.get('template') && (
        <div className="mb-6 space-y-5">
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Runs</p>
            <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="When the rule runs">
              {TRIGGERS.map((t) => {
                const Icon = TRIGGER_ICON[t.key]
                const on = t.key === trigger
                return (
                  <button key={t.key} type="button" role="radio" aria-checked={on} onClick={() => !on && pickTrigger(t.key)}
                    className={`flex gap-3 rounded-lg border bg-white p-3 text-left ${on ? 'border-brand-500 ring-1 ring-brand-500' : 'border-zinc-200 hover:border-brand-300'}`}>
                    <Icon size={18} className={on ? 'mt-0.5 text-brand-600' : 'mt-0.5 text-zinc-400'} />
                    <span><span className="block text-sm font-medium">{t.label}</span><span className="block text-xs text-zinc-500">{t.about}</span></span>
                  </button>
                )
              })}
            </div>
          </div>
          {templates.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Start from a template</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" role="group" aria-label="Rule templates">
                {templates.map((t) => (
                  <button key={t.name} type="button" onClick={() => setRule({ ...blankRule(trigger), ...structuredClone(t.rule) })}
                    className="rounded-lg border border-zinc-200 bg-white p-3 text-left hover:border-brand-400">
                    <span className="block text-sm font-medium">{t.name}</span><span className="block text-xs text-zinc-500">{t.about}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <form className="min-w-0 space-y-5" onSubmit={(e) => { e.preventDefault(); trySave() }}>
          <Card title="Basics">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Rule name" htmlFor="r-name" error={showErrors && !rule.name?.trim() ? 'Give the rule a name.' : ''}>
                <input id="r-name" className="input" maxLength={100} placeholder={trigger === 'email' ? 'e.g. GitHub to its group' : trigger === 'update' ? 'e.g. Tell the owner about replies' : 'e.g. Chase after 3 days'}
                  value={rule.name ?? ''} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label={trigger === 'email' ? 'Applies to' : 'Tickets from'} htmlFor="r-mb" hint={trigger === 'email' ? 'Rules for one mailbox can move tickets into that mailbox\'s groups.' : 'Limit the rule to one mailbox\'s tickets.'}>
                <select id="r-mb" className="input" value={rule.mailbox_id ?? ''} onChange={(e) => set({ mailbox_id: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">All mailboxes</option>
                  {mbs.data?.items.map((m) => <option key={m.id} value={m.id}>{m.display_name ? `${m.display_name} (${m.email})` : m.email}</option>)}
                </select>
              </Field>
            </div>
          </Card>

          {trigger === 'email' && (
            <Card title="When an email arrives">
              {matchToggle}
              <div className="space-y-3">
                {conds.map((c, i) => {
                  const tab = c.field === 'category'
                  const empty = showErrors && !c.value.trim()
                  return (
                    <div key={i} className="rounded-lg border border-zinc-200 p-3">
                      {i > 0 && <p className="-mt-1 mb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">{rule.match_any ? 'or' : 'and'}</p>}
                      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-[10rem_11rem_minmax(0,1fr)_auto]">
                        <select className="input py-1.5" aria-label={`Condition ${i + 1} field`} value={c.field}
                          onChange={(e) => { const f = e.target.value as RuleCondition['field']; setCond(i, f === 'category' ? { field: f, op: 'equals', value: 'promotions' } : { field: f, op: c.field === 'category' ? 'contains' : c.op, value: c.field === 'category' ? '' : c.value }) }}>
                          {FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                        </select>
                        <select className="input py-1.5" aria-label={`Condition ${i + 1} operator`} value={c.op} onChange={(e) => setCond(i, { op: e.target.value as RuleCondition['op'] })}>
                          {(tab ? TAB_OPS : TEXT_OPS).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                        </select>
                        {tab ? (
                          <select className="input py-1.5" aria-label={`Condition ${i + 1} value`} value={c.value} onChange={(e) => setCond(i, { value: e.target.value })}>
                            {TABS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                          </select>
                        ) : (
                          <input className={`input py-1.5 ${empty ? 'border-red-400 focus:border-red-500' : ''}`} aria-label={`Condition ${i + 1} value`} aria-invalid={empty}
                            placeholder={c.op === 'contains_any' ? 'github.com, gitlab.com' : c.field === 'from' ? '@linkedin.com' : 'text to look for'}
                            value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} />
                        )}
                        <button type="button" className="btn-ghost justify-self-end p-2 disabled:opacity-30" disabled={conds.length === 1}
                          onClick={() => set({ conditions: conds.filter((_, j) => j !== i) })} aria-label={`Remove condition ${i + 1}`}><X size={15} /></button>
                      </div>
                      <p className="mt-1.5 text-xs text-zinc-500">{FIELDS.find((f) => f.key === c.field)?.hint}{c.op === 'contains_any' && ' · separate values with commas'}</p>
                      {c.op === 'contains_any' && c.value.includes(',') && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {c.value.split(',').map((v) => v.trim()).filter(Boolean).map((v) => <span key={v} className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px]">{v}</span>)}
                        </div>
                      )}
                      {empty && <p className="mt-1 text-xs text-red-600">Enter a value.</p>}
                    </div>
                  )
                })}
              </div>
              <button type="button" className="btn-ghost mt-3 py-1.5 text-sm text-brand-600" disabled={conds.length >= 10}
                onClick={() => set({ conditions: [...conds, { field: 'subject', op: 'contains', value: '' }] })}><Plus size={14} />Add condition</button>
            </Card>
          )}

          {trigger === 'update' && (
            <>
              <Card title="When any of these happen">
                <div className="space-y-2">
                  {evs.map((e, i) => (
                    <div key={i} className="rounded-lg border border-zinc-200 p-3">
                      {i > 0 && <p className="-mt-1 mb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">or</p>}
                      <EventRow e={e} i={i} names={names} people={people} canRemove={evs.length > 1}
                        onChange={(x) => set({ events: evs.map((y, j) => (j === i ? x : y)) })} onRemove={() => set({ events: evs.filter((_, j) => j !== i) })} />
                    </div>
                  ))}
                </div>
                <button type="button" className="btn-ghost mt-3 py-1.5 text-sm text-brand-600" disabled={evs.length >= 10}
                  onClick={() => set({ events: [...evs, { type: 'customer_replied' }] })}><Plus size={14} />Add event</button>
                <div className="mt-4 max-w-sm">
                  <label className="label" htmlFor="r-perf">Done by</label>
                  <select id="r-perf" className="input" value={rule.performer ?? 'any'} onChange={(e) => set({ performer: e.target.value as Rule['performer'] })}>
                    {PERFORMERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                  <p className="mt-1 text-xs text-zinc-500">Changes made by update rules themselves never set off other update rules, so rules cannot loop.</p>
                </div>
              </Card>
              <Card title="And the ticket" hint="Optional. Judged after the change.">{ticketConds(false)}</Card>
            </>
          )}

          {trigger === 'time' && (
            <Card title="Every 5 minutes, find open tickets where" hint="Acts once per ticket. If the ticket stops matching (the customer replies, say) and later matches again, the rule acts again.">
              {ticketConds(true)}
            </Card>
          )}

          <Card title="Then">
            <div className="space-y-3">
              {acts.map((a, i) => (
                <ActionRow key={i} a={a} i={i} where={trigger} names={names} people={people} showErrors={showErrors} canRemove={acts.length > 1}
                  onChange={(x) => set({ actions: acts.map((y, j) => (j === i ? x : y)) })} onRemove={() => set({ actions: acts.filter((_, j) => j !== i) })} />
              ))}
            </div>
            <button type="button" className="btn-ghost mt-3 py-1.5 text-sm text-brand-600" disabled={acts.length >= 10}
              onClick={() => set({ actions: [...acts, { type: 'set_priority', value: '' }] })}><Plus size={14} />Add action</button>
          </Card>

          <Card title="Options">
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5" checked={!!rule.stop} onChange={(e) => set({ stop: e.target.checked })} />
              <span><span className="font-medium">Stop here when this rule matches</span><span className="block text-xs text-zinc-500">Later {trigger === 'email' ? 'email' : trigger === 'update' ? 'update' : 'scheduled'} rules are skipped, so a broader rule further down cannot override this one.</span></span>
            </label>
            <label className="mt-4 flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5" checked={rule.enabled ?? true} onChange={(e) => set({ enabled: e.target.checked })} />
              <span><span className="font-medium">Rule is on</span><span className="block text-xs text-zinc-500">Turn off to keep the rule without running it.</span></span>
            </label>
            {trigger === 'email' && (
              <label className="mt-4 flex items-start gap-3 text-sm">
                <input type="checkbox" className="mt-0.5" checked={runAfter} onChange={(e) => setRunAfter(e.target.checked)} />
                <span><span className="font-medium">Also apply to tickets already here</span><span className="block text-xs text-zinc-500">Runs once after saving, on the tickets the preview shows.</span></span>
              </label>
            )}
          </Card>
        </form>

        <aside className="h-fit space-y-4 lg:sticky lg:top-6" aria-label="Preview">
          {trigger !== 'update' || conds.length > 0 ? (
            <section className="card p-4">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-sm font-semibold"><Eye size={15} />Preview</h2>
                <button type="button" className="btn-ghost p-1.5" disabled={!conditionsReady || preview.isPending} onClick={() => preview.mutate(rule)} aria-label="Refresh preview"><RefreshCw size={13} className={preview.isPending ? 'animate-spin' : ''} /></button>
              </div>
              {!conditionsReady ? <p className="mt-2 text-sm text-zinc-500">{trigger === 'time' ? 'Fill in the conditions, including a time one, to see which open tickets match.' : 'Fill in the conditions to see which tickets match.'}</p>
                : preview.data ? (() => {
                  const fresh = Math.max(0, preview.data.matched - preview.data.already)
                  return (
                    <>
                      <p className="mt-2 text-sm"><span className="text-2xl font-semibold">{preview.data.matched}</span> {trigger === 'email' ? 'existing' : 'open'} ticket{preview.data.matched === 1 ? '' : 's'} match{trigger !== 'email' ? ' now' : ''}</p>
                      {trigger === 'time' && preview.data.matched > 0 && (
                        <p className={`mt-1.5 flex gap-1.5 rounded-md px-2 py-1.5 text-xs ${emails && fresh > 0 ? 'bg-amber-50 text-amber-900' : 'bg-zinc-50 text-zinc-600'}`} role="status">
                          {emails && fresh > 0 && <AlertTriangle size={13} className="mt-0.5 shrink-0" />}
                          <span>{isNew ? `Once saved, it acts on ${fresh === 1 ? 'this ticket' : `these ${fresh} tickets`} within 5 minutes${emails ? ', emailing each customer' : ''}.`
                            : fresh > 0 ? `${fresh} not acted on yet: within 5 minutes${emails ? ', emailing each customer' : ''}. ${preview.data.already ? `${preview.data.already} already done.` : ''}` : 'It already acted on all of them.'}</span>
                        </p>
                      )}
                      {trigger === 'update' && <p className="mt-1 text-xs text-zinc-500">The rule acts on a ticket only when one of its events happens.</p>}
                      <ul className="mt-2 space-y-1">
                        {preview.data.sample.map((t) => (
                          <li key={t.id} className="truncate text-xs"><Link to={`/tickets/${t.id}`} className="hover:underline"><span className="font-mono text-zinc-400">#{t.id}</span> {t.subject || '(no subject)'}</Link><span className="block truncate text-zinc-400">{t.requester}</span></li>
                        ))}
                      </ul>
                      {preview.data.matched > preview.data.sample.length && <p className="mt-1 text-xs text-zinc-400">and {preview.data.matched - preview.data.sample.length} more</p>}
                    </>
                  )
                })() : <p className="mt-2 text-sm text-zinc-500">{preview.isPending ? 'Checking…' : ' '}</p>}
              <FormError error={preview.error} />
            </section>
          ) : null}
          <section className="card p-4 text-sm">
            <h2 className="font-semibold">In plain words</h2>
            {trigger === 'update' && <p className="mt-2 text-zinc-600"><b className="font-medium text-zinc-800">When</b> {evs.length ? evs.map((e) => describeEvent(e, names)).join(' or ') : '…'}{rule.performer && rule.performer !== 'any' ? `, by ${PERFORMERS.find((p) => p[0] === rule.performer)?.[1].toLowerCase()}` : ''}</p>}
            {trigger === 'time' && <p className="mt-2 text-zinc-600"><b className="font-medium text-zinc-800">Every 5 minutes</b>, for open tickets</p>}
            {(trigger !== 'update' || conds.length > 0) && (
              <p className="mt-1 text-zinc-600"><b className="font-medium text-zinc-800">{trigger === 'email' ? 'When' : trigger === 'update' ? 'If' : 'where'}</b> {conds.length ? conds.map((c) => describeCondition(c, names)).join(rule.match_any ? ' or ' : ' and ') : '…'}</p>
            )}
            <p className="mt-1 text-zinc-600"><b className="font-medium text-zinc-800">Then</b> {acts.length ? acts.map((a) => describeAction(a, names)).join(', ') : '…'}{rule.stop ? ', and stop.' : '.'}</p>
          </section>
        </aside>
      </div>

      {/* Sticky action bar */}
      <div className="sticky bottom-0 z-30 -mx-4 mt-6 border-t border-zinc-200 bg-white/95 backdrop-blur md:-mx-8">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 md:px-8">
          {showErrors && problems.length > 0 && <p className="mr-auto text-sm text-red-600" role="alert">{problems[0]}{problems.length > 1 ? ` (+${problems.length - 1} more)` : ''}</p>}
          {!(showErrors && problems.length > 0) && <p className="mr-auto text-xs text-zinc-500">{dirty ? 'Unsaved changes' : isNew ? '' : 'No changes'}</p>}
          {!isNew && <ConfirmButton className="btn-ghost text-red-600" onConfirm={() => remove.mutate()} confirmLabel="Delete this rule?"><Trash2 size={14} />Delete</ConfirmButton>}
          {dirty ? <ConfirmButton className="btn-ghost" onConfirm={() => nav(backTo)} confirmLabel="Discard changes?">Cancel</ConfirmButton>
            : <Link to={backTo} className="btn-ghost">Cancel</Link>}
          <button type="button" className="btn-primary" onClick={trySave} disabled={save.isPending}>{save.isPending ? 'Saving…' : isNew ? 'Create rule' : 'Save changes'}</button>
        </div>
        <div className="px-4 pb-2 md:px-8"><FormError error={save.error || remove.error} /></div>
      </div>
    </div>
  )
}

function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="card p-5">
      <h2 className="text-sm font-semibold">{title}</h2>
      {hint ? <p className="mb-4 mt-0.5 text-xs text-zinc-500">{hint}</p> : <div className="mb-4" />}
      {children}
    </section>
  )
}

function Field({ label, htmlFor, hint, error, children }: { label: string; htmlFor: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : hint ? <p className="mt-1 text-xs text-zinc-500">{hint}</p> : null}
    </div>
  )
}
