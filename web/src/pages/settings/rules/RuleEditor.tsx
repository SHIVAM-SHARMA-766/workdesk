import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Eye, Plus, RefreshCw, Trash2, X, Zap } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del, get, patch, post } from '../../../lib/api'
import type { Mailbox, Rule, RuleAction, RuleCondition, Tag } from '../../../lib/types'
import { useGroups, useProjectCounts } from '../../tickets/shared'
import { useFields } from '../../../lib/fields'
import { personName, useTeam, useTeams } from '../../../lib/team'
import {
  ACTIONS, blankRule, describeAction, describeCondition, FIELDS, PRIORITY_VALUES, ruleProblems, STATUS_VALUES, TAB_OPS, TABS, TEMPLATES, TEXT_OPS,
} from './ruleMeta'

interface Preview { matched: number; sample: { id: number; subject: string; requester: string }[] }

// Create or edit one automation rule on its own page.
export function RuleEditor() {
  const { ruleId } = useParams()
  const isNew = !ruleId || ruleId === 'new'
  const [params] = useSearchParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => get<{ items: Rule[] }>('/api/automation-rules') })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const projects = useProjectCounts()
  const groups = useGroups()
  const { people } = useTeam()
  const fieldsQ = useFields()
  const allPeople = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: { id: number; name: string; email: string }[] }>('/api/agents') })
  const teamsQ = useTeams()
  const names = { tags: tags.data?.items ?? [], groups: groups.data?.items ?? [], projects: projects.data?.items ?? [], people: allPeople.data?.items ?? [], fields: fieldsQ.data ?? [], teams: teamsQ.data ?? [] }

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
      const r = tpl ? { ...blankRule(), ...structuredClone(tpl.rule) } : blankRule()
      setRule(r); setOriginal(JSON.stringify(r))
    } else if (existing) {
      setRule(structuredClone(existing)); setOriginal(JSON.stringify(existing))
    }
  }, [isNew, existing, rule, params])

  const problems = rule ? ruleProblems(rule) : []
  const dirty = rule ? JSON.stringify(rule) !== original : false

  const save = useMutation({
    mutationFn: async () => {
      const r = rule!
      const body = { name: r.name!.trim(), enabled: r.enabled ?? true, position: r.position ?? (rules.data?.items.length ?? 0), mailbox_id: r.mailbox_id ?? null,
        match_any: !!r.match_any, conditions: r.conditions, actions: r.actions, stop: !!r.stop }
      const saved = isNew ? await post<Rule>('/api/automation-rules', body) : await patch<Rule>(`/api/automation-rules/${ruleId}`, { ...existing, ...body })
      if (runAfter) await post(`/api/automation-rules/${saved.id}/run`, { open_only: false })
      return saved
    },
    onSuccess: () => {
      ['rules', 'tickets', 'project-counts', 'ticket-groups'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      nav('/settings/rules')
    },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/automation-rules/${ruleId}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['rules'] }); nav('/settings/rules') } })

  // Live preview: re-run (debounced) whenever the conditions are complete.
  const preview = useMutation({
    mutationFn: (r: Partial<Rule>) => post<Preview>('/api/automation-rules/preview', {
      name: 'preview', mailbox_id: r.mailbox_id ?? null, match_any: !!r.match_any, conditions: r.conditions, actions: [{ type: 'mark_read', value: '' }],
    }),
  })
  const previewKey = rule ? JSON.stringify([rule.conditions, rule.mailbox_id, rule.match_any]) : ''
  const conditionsReady = !!rule?.conditions?.length && rule.conditions.every((c) => c.value.trim())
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
  const conds = rule.conditions ?? []
  const acts = rule.actions ?? []
  const setCond = (i: number, c: Partial<RuleCondition>) => set({ conditions: conds.map((x, j) => (j === i ? { ...x, ...c } : x)) })
  const setAct = (i: number, a: Partial<RuleAction>) => set({ actions: acts.map((x, j) => (j === i ? { ...x, ...a } : x)) })
  const trySave = () => { setShowErrors(true); if (problems.length === 0) save.mutate() }

  return (
    <div className="mx-auto max-w-6xl px-4 pt-5 md:px-8 md:pt-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to="/settings/rules" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />Automation rules</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{isNew ? 'New rule' : existing?.name}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600"><Zap size={22} /></span>
        <div>
          <h1 className="text-xl font-semibold tracking-tight md:text-2xl">{isNew ? 'New rule' : 'Edit rule'}</h1>
          <p className="mt-1 text-sm text-zinc-500">Runs on every incoming email, in order. “Move to” acts when a mail opens a new ticket.</p>
        </div>
      </header>

      {isNew && !params.get('template') && (
        <div className="mb-6">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Start from a template</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {TEMPLATES.map((t) => (
              <button key={t.name} type="button" onClick={() => setRule({ ...blankRule(), ...structuredClone(t.rule) })}
                className="rounded-lg border border-zinc-200 bg-white p-3 text-left hover:border-brand-400">
                <span className="block text-sm font-medium">{t.name}</span><span className="block text-xs text-zinc-500">{t.about}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <form className="min-w-0 space-y-5" onSubmit={(e) => { e.preventDefault(); trySave() }}>
          <Card title="Basics">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Rule name" htmlFor="r-name" error={showErrors && !rule.name?.trim() ? 'Give the rule a name.' : ''}>
                <input id="r-name" className="input" maxLength={100} placeholder="e.g. GitHub to its group" value={rule.name ?? ''} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label="Applies to" htmlFor="r-mb" hint="Rules for one mailbox can move tickets into that mailbox's groups.">
                <select id="r-mb" className="input" value={rule.mailbox_id ?? ''} onChange={(e) => set({ mailbox_id: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">All mailboxes</option>
                  {mbs.data?.items.map((m) => <option key={m.id} value={m.id}>{m.display_name ? `${m.display_name} (${m.email})` : m.email}</option>)}
                </select>
              </Field>
            </div>
          </Card>

          <Card title="When an email arrives">
            <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-zinc-600">Match</span>
              <div className="inline-flex rounded-md border border-zinc-200 p-0.5" role="radiogroup" aria-label="Match">
                {[[false, 'all conditions'], [true, 'any condition']].map(([v, l]) => (
                  <button key={String(v)} type="button" role="radio" aria-checked={!!rule.match_any === v} onClick={() => set({ match_any: v as boolean })}
                    className={`rounded px-2.5 py-1 text-xs ${!!rule.match_any === v ? 'bg-brand-600 font-medium text-white' : 'text-zinc-600 hover:bg-zinc-100'}`}>{l as string}</button>
                ))}
              </div>
            </div>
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

          <Card title="Then">
            <div className="space-y-3">
              {acts.map((a, i) => {
                const empty = showErrors && a.type !== 'mark_read' && !a.value.trim()
                const groupNames = [...new Set((groups.data?.items ?? []).map((g) => g.name))]
                return (
                  <div key={i} className="rounded-lg border border-zinc-200 p-3">
                    <div className="grid gap-2 sm:grid-cols-[13rem_minmax(0,1fr)_auto]">
                      <select className="input py-1.5" aria-label={`Action ${i + 1}`} value={a.type} onChange={(e) => setAct(i, { type: e.target.value as RuleAction['type'], value: '' })}>
                        {ACTIONS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                      </select>
                      <div className="min-w-0">
                        {a.type === 'set_group' && (
                          <select className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} group`} value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                            <option value="">Choose a group…</option>
                            {projects.data?.items.map((p) => (
                              <optgroup key={p.project_id} label={p.name}>
                                {(groups.data?.items ?? []).filter((g) => g.project_id === p.project_id).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                              </optgroup>
                            ))}
                          </select>
                        )}
                        {a.type === 'set_group_by_name' && (
                          <>
                            <input className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} list={`gn-${i}`} aria-label={`Action ${i + 1} group name`} placeholder="Security & logins" maxLength={60}
                              value={a.value} onChange={(e) => setAct(i, { value: e.target.value })} />
                            <datalist id={`gn-${i}`}>{groupNames.map((n) => <option key={n} value={n} />)}</datalist>
                          </>
                        )}
                        {a.type === 'set_project' && (
                          <select className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} project`} value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                            <option value="">Choose a project…</option>
                            {projects.data?.items.map((p) => <option key={p.project_id} value={p.project_id}>{p.name}</option>)}
                          </select>
                        )}
                        {a.type === 'set_priority' && (
                          <select className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} priority`} value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                            <option value="">Choose…</option>{PRIORITY_VALUES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                          </select>
                        )}
                        {a.type === 'set_status' && (
                          <select className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} status`} value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                            <option value="">Choose…</option>{STATUS_VALUES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                          </select>
                        )}
                        {a.type === 'add_tag' && (
                          tags.data?.items.length === 0
                            ? <p className="py-2 text-sm text-zinc-500">No tags yet. <Link to="/settings/tags" className="text-brand-600 hover:underline">Create tags</Link> first.</p>
                            : <select className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} tag`} value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                                <option value="">Choose a tag…</option>{tags.data?.items.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                              </select>
                        )}
                        {a.type === 'mark_read' && <p className="py-2 text-sm text-zinc-500">The ticket starts as read.</p>}
                        {a.type === 'set_field' && (() => {
                          const [fid, val = ''] = a.value.split(/=(.*)/s)
                          const fd = (fieldsQ.data ?? []).find((x) => String(x.id) === fid)
                          const setVal = (v: string) => setAct(i, { value: `${fid}=${v}` })
                          return (
                            <div className="grid gap-2 sm:grid-cols-2">
                              <select className={`input py-1.5 ${!fd ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} field`} value={fid ?? ''}
                                onChange={(e) => setAct(i, { value: e.target.value ? `${e.target.value}=` : '' })}>
                                <option value="">Choose a field…</option>
                                {(fieldsQ.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                              </select>
                              {fd && (fd.kind === 'dropdown' || fd.kind === 'multi') && (
                                <select className={`input py-1.5 ${!val ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} value`} value={val} onChange={(e) => setVal(e.target.value)}>
                                  <option value="">{fd.kind === 'multi' ? 'Add which choice…' : 'Choose…'}</option>
                                  {fd.choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                                </select>
                              )}
                              {fd?.kind === 'checkbox' && (
                                <select className="input py-1.5" aria-label={`Action ${i + 1} value`} value={val || ''} onChange={(e) => setVal(e.target.value)}>
                                  <option value="">Choose…</option><option value="yes">Yes</option><option value="no">No</option>
                                </select>
                              )}
                              {fd && ['text', 'paragraph', 'number', 'date'].includes(fd.kind) && (
                                <input className={`input py-1.5 ${!val ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} value`} type={fd.kind === 'number' ? 'number' : fd.kind === 'date' ? 'date' : 'text'}
                                  value={val} onChange={(e) => setVal(e.target.value)} />
                              )}
                            </div>
                          )
                        })()}
                        {a.type === 'assign' && (
                          <select className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} person`} value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                            <option value="">Choose a person…</option>{people.map((p) => <option key={p.id} value={p.id}>{personName(p)}</option>)}
                          </select>
                        )}
                        {a.type === 'assign_team' && (
                          <div className="space-y-1">
                            <select className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} team`} value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                              <option value="">Choose a team…</option>{(teamsQ.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name} ({t.members.length})</option>)}
                            </select>
                            {teamsQ.data?.length === 0 && <p className="text-xs text-zinc-500">No teams yet. <Link to="/settings/teams/new" className="text-brand-600 hover:underline">Make one</Link> first.</p>}
                          </div>
                        )}
                        {a.type === 'assign_round_robin' && (() => {
                          const picked = a.value.split(',').filter(Boolean)
                          const flip = (id: string) => setAct(i, { value: (picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]).join(',') })
                          return (
                            <div className="rounded-md border border-zinc-200 p-2" role="group" aria-label={`Action ${i + 1} people`}>
                              {people.length === 0 && <p className="text-sm text-zinc-500">No agents yet. <Link to="/settings/agents/new" className="text-brand-600 hover:underline">Invite people</Link> first.</p>}
                              <div className="grid gap-1 sm:grid-cols-2">
                                {people.map((p) => (
                                  <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-zinc-50">
                                    <input type="checkbox" checked={picked.includes(String(p.id))} onChange={() => flip(String(p.id))} />{personName(p)}
                                  </label>
                                ))}
                              </div>
                              <p className="mt-1 text-xs text-zinc-500">{picked.length} picked · turns go in this order; people who cannot see the ticket are skipped.</p>
                            </div>
                          )
                        })()}
                      </div>
                      <button type="button" className="btn-ghost justify-self-end p-2 disabled:opacity-30" disabled={acts.length === 1}
                        onClick={() => set({ actions: acts.filter((_, j) => j !== i) })} aria-label={`Remove action ${i + 1}`}><X size={15} /></button>
                    </div>
                    {ACTIONS.find((x) => x.key === a.type)?.hint && <p className="mt-1.5 text-xs text-zinc-500">{ACTIONS.find((x) => x.key === a.type)?.hint}</p>}
                    {empty && <p className="mt-1 text-xs text-red-600">Make a choice.</p>}
                  </div>
                )
              })}
            </div>
            <button type="button" className="btn-ghost mt-3 py-1.5 text-sm text-brand-600" disabled={acts.length >= 10}
              onClick={() => set({ actions: [...acts, { type: 'set_priority', value: '' }] })}><Plus size={14} />Add action</button>
          </Card>

          <Card title="Options">
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5" checked={!!rule.stop} onChange={(e) => set({ stop: e.target.checked })} />
              <span><span className="font-medium">Stop here when this rule matches</span><span className="block text-xs text-zinc-500">Later rules are skipped, so a broader rule further down cannot override this one. Recommended for routing rules.</span></span>
            </label>
            <label className="mt-4 flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5" checked={rule.enabled ?? true} onChange={(e) => set({ enabled: e.target.checked })} />
              <span><span className="font-medium">Rule is on</span><span className="block text-xs text-zinc-500">Turn off to keep the rule without running it.</span></span>
            </label>
            <label className="mt-4 flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5" checked={runAfter} onChange={(e) => setRunAfter(e.target.checked)} />
              <span><span className="font-medium">Also apply to tickets already here</span><span className="block text-xs text-zinc-500">Runs once after saving, on the tickets the preview shows.</span></span>
            </label>
          </Card>
        </form>

        <aside className="h-fit space-y-4 lg:sticky lg:top-6" aria-label="Preview">
          <section className="card p-4">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold"><Eye size={15} />Preview</h2>
              <button type="button" className="btn-ghost p-1.5" disabled={!conditionsReady || preview.isPending} onClick={() => preview.mutate(rule)} aria-label="Refresh preview"><RefreshCw size={13} className={preview.isPending ? 'animate-spin' : ''} /></button>
            </div>
            {!conditionsReady ? <p className="mt-2 text-sm text-zinc-500">Fill in the conditions to see which existing tickets match.</p>
              : preview.data ? (
                <>
                  <p className="mt-2 text-sm"><span className="text-2xl font-semibold">{preview.data.matched}</span> existing ticket{preview.data.matched === 1 ? '' : 's'} match</p>
                  <ul className="mt-2 space-y-1">
                    {preview.data.sample.map((t) => (
                      <li key={t.id} className="truncate text-xs"><Link to={`/tickets/${t.id}`} className="hover:underline"><span className="font-mono text-zinc-400">#{t.id}</span> {t.subject || '(no subject)'}</Link><span className="block truncate text-zinc-400">{t.requester}</span></li>
                    ))}
                  </ul>
                  {preview.data.matched > preview.data.sample.length && <p className="mt-1 text-xs text-zinc-400">and {preview.data.matched - preview.data.sample.length} more</p>}
                </>
              ) : <p className="mt-2 text-sm text-zinc-500">{preview.isPending ? 'Checking…' : ' '}</p>}
            <FormError error={preview.error} />
          </section>
          <section className="card p-4 text-sm">
            <h2 className="font-semibold">In plain words</h2>
            <p className="mt-2 text-zinc-600"><b className="font-medium text-zinc-800">When</b> {conds.length ? conds.map(describeCondition).join(rule.match_any ? ' or ' : ' and ') : '…'}</p>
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
          {dirty ? <ConfirmButton className="btn-ghost" onConfirm={() => nav('/settings/rules')} confirmLabel="Discard changes?">Cancel</ConfirmButton>
            : <Link to="/settings/rules" className="btn-ghost">Cancel</Link>}
          <button type="button" className="btn-primary" onClick={trySave} disabled={save.isPending}>{save.isPending ? 'Saving…' : isNew ? 'Create rule' : 'Save changes'}</button>
        </div>
        <div className="px-4 pb-2 md:px-8"><FormError error={save.error || remove.error} /></div>
      </div>
    </div>
  )
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card p-5">
      <h2 className="mb-4 text-sm font-semibold">{title}</h2>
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

