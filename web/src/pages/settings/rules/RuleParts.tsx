import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { get } from '../../../lib/api'
import { useFields } from '../../../lib/fields'
import { personName, useTeam, useTeams } from '../../../lib/team'
import type { RuleAction, RuleCondition, RuleEvent, RuleTrigger, Tag } from '../../../lib/types'
import { useCustomStatuses, useGroups, useProjectCounts } from '../../tickets/shared'
import {
  actionsFor, allStatusFor, EVENTS, isTicketText, isTimeField, noValue, PRIORITY_VALUES, RULE_VARS, SET_OPS, statusValuesFor, TEXT_OPS, TICKET_FIELDS, TIME_FIELDS, TIME_OPS,
  type Names,
} from './ruleMeta'

type Opt = readonly [string, string]

// Everything a rule or scenario editor needs to name ids, in one hook.
export function useRuleNames() {
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const projects = useProjectCounts()
  const groups = useGroups()
  const fieldsQ = useFields()
  const allPeople = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: { id: number; name: string; email: string; status?: string; role?: string }[] }>('/api/agents') })
  const teamsQ = useTeams()
  const { people } = useTeam()
  const statuses = useCustomStatuses()
  const names: Names = { statuses: statuses.data?.items ?? [], tags: tags.data?.items ?? [], groups: groups.data?.items ?? [], projects: projects.data?.items ?? [], people: allPeople.data?.items ?? [], fields: fieldsQ.data ?? [], teams: teamsQ.data ?? [] }
  return { names, people, loaded: !!(statuses.data && tags.data && projects.data && groups.data && allPeople.data && teamsQ.data) }
}

// Options for a set-valued field (conditions and events).
export function setOptions(field: string, n: Names, people: { id: number; name: string; email: string }[]): readonly Opt[] {
  switch (field) {
    case 'status': return allStatusFor(n)
    case 'priority': return PRIORITY_VALUES
    case 'assignee': case 'person': return [['0', 'Nobody'], ...people.map((p) => [String(p.id), personName(p)] as const)]
    case 'team': return (n.teams ?? []).map((t) => [String(t.id), t.name] as const)
    case 'project': return n.projects.map((p) => [String(p.project_id), p.name] as const)
    case 'group': return [['0', 'No group'], ...n.groups.map((g) => [String(g.id), `${n.projects.find((p) => p.project_id === g.project_id)?.name ?? ''} › ${g.name}`] as const)]
    case 'tag': return n.tags.map((t) => [String(t.id), t.name] as const)
  }
  return []
}

// A multi-value picker: chips for what is picked, a select to add more.
export function ValueChips({ options, value, onChange, label, invalid }: { options: readonly Opt[]; value: string; onChange: (v: string) => void; label: string; invalid?: boolean }) {
  const picked = value.split(',').filter(Boolean)
  const rest = options.filter(([k]) => !picked.includes(k))
  const name = (k: string) => options.find((o) => o[0] === k)?.[1] ?? '(removed)'
  return (
    <div className={`flex min-h-[2.125rem] flex-wrap items-center gap-1 rounded-md border bg-white px-1.5 py-1 ${invalid ? 'border-red-400' : 'border-zinc-300'}`} role="group" aria-label={label}>
      {picked.map((k) => (
        <span key={k} className="inline-flex items-center gap-1 rounded-full bg-brand-50 py-0.5 pl-2 pr-1 text-xs text-brand-800">
          {name(k)}
          <button type="button" className="rounded-full p-0.5 hover:bg-brand-100" aria-label={`Remove ${name(k)}`} onClick={() => onChange(picked.filter((x) => x !== k).join(','))}><X size={11} /></button>
        </span>
      ))}
      {rest.length > 0 && (
        <select className="select-bare min-w-24 flex-1 border-0 bg-transparent py-0.5 pl-0 text-xs text-zinc-600 outline-none" value="" aria-label={`Add to ${label}`}
          onChange={(e) => e.target.value && onChange([...picked, e.target.value].join(','))}>
          <option value="">{picked.length ? '+ or…' : 'Choose…'}</option>
          {rest.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      )}
      {options.length === 0 && <span className="px-1 text-xs text-zinc-500">Nothing to pick yet</span>}
    </div>
  )
}

// One condition on a ticket (update and scheduled rules).
export function TicketConditionRow({ c, i, timed, onChange, onRemove, names, people, showErrors }: {
  c: RuleCondition; i: number; timed: boolean; onChange: (c: RuleCondition) => void; onRemove: () => void
  names: Names; people: { id: number; name: string; email: string }[]; showErrors: boolean
}) {
  const time = isTimeField(c.field)
  const text = isTicketText(c.field)
  const empty = showErrors && !c.value.trim()
  const pickField = (f: string) => {
    if (isTimeField(f)) onChange({ field: f as RuleCondition['field'], op: 'gt', value: time ? c.value : '24' })
    else if (isTicketText(f)) onChange({ field: f as RuleCondition['field'], op: 'contains', value: '' })
    else onChange({ field: f as RuleCondition['field'], op: 'is', value: '' })
  }
  const fieldChoices = (names.fields ?? []).filter((f) => f.kind === 'dropdown' || f.kind === 'multi' || f.kind === 'checkbox')
  const hint = TIME_FIELDS.find((f) => f.key === c.field)?.hint || TICKET_FIELDS.find((f) => f.key === c.field)?.hint
  return (
    <div className="grid items-start gap-2 sm:grid-cols-2 xl:grid-cols-[12rem_8.5rem_minmax(0,1fr)_auto]">
      <select className="input py-1.5" aria-label={`Condition ${i + 1} field`} value={c.field} onChange={(e) => pickField(e.target.value)}>
        <optgroup label="Ticket">{TICKET_FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>
        {timed && <optgroup label="Time">{TIME_FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>}
      </select>
      <select className="input py-1.5" aria-label={`Condition ${i + 1} operator`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as RuleCondition['op'] })}>
        {(time ? TIME_OPS : text ? TEXT_OPS : SET_OPS).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
      <div className="min-w-0">
        {time && (
          <div className="flex items-center gap-2">
            <input type="number" min={0.5} max={8760} step={0.5} className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Condition ${i + 1} hours`}
              value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} />
            <span className="shrink-0 text-sm text-zinc-500">hours{Number(c.value) >= 48 ? ` (${+(Number(c.value) / 24).toFixed(1)} days)` : ''}</span>
          </div>
        )}
        {text && (
          <input className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Condition ${i + 1} value`} value={c.value}
            placeholder={c.field === 'requester' ? '@client.com' : 'text to look for'} onChange={(e) => onChange({ ...c, value: e.target.value })} />
        )}
        {!time && !text && c.field !== 'field' && (
          <ValueChips label={`Condition ${i + 1} values`} invalid={empty} options={setOptions(c.field, names, people)} value={c.value} onChange={(v) => onChange({ ...c, value: v })} />
        )}
        {c.field === 'field' && (() => {
          const [fid, val = ''] = c.value.split('=')
          const fd = fieldChoices.find((x) => String(x.id) === fid)
          return (
            <div className="grid gap-2 sm:grid-cols-2">
              <select className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Condition ${i + 1} ticket field`} value={fid ?? ''}
                onChange={(e) => onChange({ ...c, value: e.target.value ? `${e.target.value}=` : '' })}>
                <option value="">Choose a field…</option>
                {fieldChoices.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </select>
              {fd && (
                <select className={`input py-1.5 ${!val && showErrors ? 'border-red-400' : ''}`} aria-label={`Condition ${i + 1} field value`} value={val}
                  onChange={(e) => onChange({ ...c, value: `${fid}=${e.target.value}` })}>
                  <option value="">Choose…</option>
                  {fd.kind === 'checkbox' ? <><option value="yes">Yes</option><option value="no">No</option></> : fd.choices.map((ch) => <option key={ch.id} value={ch.id}>{ch.label}</option>)}
                </select>
              )}
            </div>
          )
        })()}
        {hint && <p className="mt-1 text-xs text-zinc-500">{hint}</p>}
      </div>
      <button type="button" className="btn-ghost justify-self-end p-2" onClick={onRemove} aria-label={`Remove condition ${i + 1}`}><X size={15} /></button>
    </div>
  )
}

// One event an update rule reacts to, with optional from/to.
export function EventRow({ e, i, onChange, onRemove, canRemove, names, people }: {
  e: RuleEvent; i: number; onChange: (e: RuleEvent) => void; onRemove: () => void; canRemove: boolean
  names: Names; people: { id: number; name: string; email: string }[]
}) {
  const meta = EVENTS.find((x) => x.key === e.type)
  const opts = (k?: string): readonly Opt[] => k === 'status' ? allStatusFor(names) : k === 'priority' ? PRIORITY_VALUES : k ? setOptions(k, names, people) : []
  return (
    <div className="grid items-start gap-2 sm:grid-cols-[13rem_minmax(0,1fr)_auto]">
      <select className="input py-1.5" aria-label={`Event ${i + 1}`} value={e.type} onChange={(x) => onChange({ type: x.target.value as RuleEvent['type'] })}>
        {EVENTS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
      </select>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-zinc-600">
        {meta?.from && (
          <label className="flex items-center gap-1.5">from
            <select className="input w-auto py-1.5" aria-label={`Event ${i + 1} from`} value={e.from ?? ''} onChange={(x) => onChange({ ...e, from: x.target.value || undefined })}>
              <option value="">anything</option>{opts(meta.from).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
        )}
        {meta?.to && (
          <label className="flex items-center gap-1.5">{e.type === 'tag_added' ? 'which' : 'to'}
            <select className="input w-auto max-w-[16rem] py-1.5" aria-label={`Event ${i + 1} to`} value={e.to ?? ''} onChange={(x) => onChange({ ...e, to: x.target.value || undefined })}>
              <option value="">{e.type === 'tag_added' ? 'any tag' : 'anything'}</option>{opts(meta.to).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
        )}
      </div>
      <button type="button" className="btn-ghost justify-self-end p-2 disabled:opacity-30" disabled={!canRemove} onClick={onRemove} aria-label={`Remove event ${i + 1}`}><X size={15} /></button>
    </div>
  )
}

function Vars({ onPick }: { onPick: (v: string) => void }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1" aria-label="Placeholders">
      {RULE_VARS.map(([k, l]) => (
        <button key={k} type="button" title={k} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(k)}
          className="rounded-full border border-zinc-200 bg-white px-2 py-0.5 text-[11px] text-zinc-600 hover:border-brand-300 hover:text-brand-700">{l}</button>
      ))}
    </div>
  )
}

// Text with placeholder chips that insert at the caret.
function VarText({ value, onChange, label, rows, placeholder, invalid, single }: { value: string; onChange: (v: string) => void; label: string; rows?: number; placeholder?: string; invalid?: boolean; single?: boolean }) {
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null)
  const insert = (v: string) => {
    const el = ref.current
    const at = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? at
    onChange(value.slice(0, at) + v + value.slice(end))
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + v.length, at + v.length) })
  }
  const cls = `input py-1.5 text-sm ${invalid ? 'border-red-400' : ''}`
  return (
    <div>
      {single ? <input ref={ref} className={cls} aria-label={label} placeholder={placeholder} value={value} maxLength={300} onChange={(e) => onChange(e.target.value)} />
        : <textarea ref={ref} className={`${cls} min-h-20`} rows={rows} aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />}
      <Vars onPick={insert} />
    </div>
  )
}

// One action (rules and scenarios).
export function ActionRow({ a, i, where, onChange, onRemove, canRemove, names, people, showErrors, extra }: {
  a: RuleAction; i: number; where: RuleTrigger | 'scenario'; onChange: (a: RuleAction) => void; onRemove: () => void; canRemove: boolean
  names: Names; people: { id: number; name: string; email: string }[]; showErrors: boolean; extra?: ReactNode
}) {
  const choices = actionsFor(where)
  const meta = choices.find((x) => x.key === a.type)
  const empty = showErrors && !noValue(a.type) && a.type !== 'notify' && !a.value.trim()
  const set = (v: string) => onChange({ ...a, value: v })
  const sel = (aria: string, opts: readonly Opt[], placeholder = 'Choose…') => (
    <select className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} ${aria}`} value={a.value} onChange={(e) => set(e.target.value)}>
      <option value="">{placeholder}</option>{opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </select>
  )
  const fields = names.fields ?? []
  const groupNames = [...new Set(names.groups.map((g) => g.name))]
  return (
    <div className="rounded-lg border border-zinc-200 p-3">
      <div className="grid items-start gap-2 sm:grid-cols-[13rem_minmax(0,1fr)_auto]">
        <select className="input py-1.5" aria-label={`Action ${i + 1}`} value={a.type}
          onChange={(e) => { const t = e.target.value as RuleAction['type']; onChange({ type: t, value: t === 'notify' ? 'assignee' : '', text: '' }) }}>
          {choices.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
        </select>
        <div className="min-w-0 space-y-2">
          {a.type === 'set_group' && (
            <select className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} group`} value={a.value} onChange={(e) => set(e.target.value)}>
              <option value="">Choose a group…</option>
              {names.projects.map((p) => (
                <optgroup key={p.project_id} label={p.name}>
                  {names.groups.filter((g) => g.project_id === p.project_id).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </optgroup>
              ))}
            </select>
          )}
          {a.type === 'set_group_by_name' && (
            <>
              <input className={`input py-1.5 ${empty ? 'border-red-400' : ''}`} list={`gn-${i}`} aria-label={`Action ${i + 1} group name`} placeholder="Security & logins" maxLength={60}
                value={a.value} onChange={(e) => set(e.target.value)} />
              <datalist id={`gn-${i}`}>{groupNames.map((n) => <option key={n} value={n} />)}</datalist>
            </>
          )}
          {a.type === 'set_project' && sel('project', names.projects.map((p) => [String(p.project_id), p.name] as const), 'Choose a client…')}
          {a.type === 'set_priority' && sel('priority', PRIORITY_VALUES)}
          {a.type === 'set_status' && sel('status', statusValuesFor(names))}
          {(a.type === 'add_tag' || a.type === 'remove_tag') && (
            names.tags.length === 0
              ? <p className="py-2 text-sm text-zinc-500">No tags yet. <Link to="/settings/tags" className="text-brand-600 hover:underline">Create tags</Link> first.</p>
              : sel('tag', names.tags.map((t) => [String(t.id), t.name] as const), 'Choose a tag…')
          )}
          {a.type === 'mark_read' && <p className="py-2 text-sm text-zinc-500">The ticket starts as read.</p>}
          {a.type === 'unassign' && <p className="py-2 text-sm text-zinc-500">Nobody owns the ticket afterwards.</p>}
          {a.type === 'set_field' && (() => {
            const [fid, val = ''] = a.value.split(/=(.*)/s)
            const fd = fields.find((x) => String(x.id) === fid)
            const setVal = (v: string) => set(`${fid}=${v}`)
            return (
              <div className="grid gap-2 sm:grid-cols-2">
                <select className={`input py-1.5 ${!fd && showErrors ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} field`} value={fid ?? ''}
                  onChange={(e) => set(e.target.value ? `${e.target.value}=` : '')}>
                  <option value="">Choose a field…</option>
                  {fields.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </select>
                {fd && (fd.kind === 'dropdown' || fd.kind === 'multi') && (
                  <select className={`input py-1.5 ${!val && showErrors ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} value`} value={val} onChange={(e) => setVal(e.target.value)}>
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
                  <input className={`input py-1.5 ${!val && showErrors ? 'border-red-400' : ''}`} aria-label={`Action ${i + 1} value`} type={fd.kind === 'number' ? 'number' : fd.kind === 'date' ? 'date' : 'text'}
                    value={val} onChange={(e) => setVal(e.target.value)} />
                )}
              </div>
            )
          })()}
          {a.type === 'assign' && sel('person', [...(where === 'scenario' ? [['me', 'Me (whoever runs it)'] as const] : []), ...people.map((p) => [String(p.id), personName(p)] as const)], 'Choose a person…')}
          {a.type === 'assign_team' && (
            <div className="space-y-1">
              {sel('team', (names.teams ?? []).map((t) => [String(t.id), t.name] as const), 'Choose a team…')}
              {names.teams?.length === 0 && <p className="text-xs text-zinc-500">No teams yet. <Link to="/settings/teams/new" className="text-brand-600 hover:underline">Make one</Link> first.</p>}
            </div>
          )}
          {a.type === 'assign_round_robin' && (() => {
            const picked = a.value.split(',').filter(Boolean)
            const flip = (id: string) => set((picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]).join(','))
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
          {a.type === 'notify' && (() => {
            const parts = a.value.split(',').filter(Boolean)
            const flip = (k: string) => set((parts.includes(k) ? parts.filter((x) => x !== k) : [...parts, k]).join(','))
            const ids = parts.filter((p) => /^\d+$/.test(p))
            const setIds = (v: string) => set([...parts.filter((p) => !/^\d+$/.test(p)), ...v.split(',').filter(Boolean)].join(','))
            return (
              <>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm" role="group" aria-label={`Action ${i + 1} who`}>
                  <label className="flex items-center gap-1.5"><input type="checkbox" checked={parts.includes('assignee')} onChange={() => flip('assignee')} />The ticket’s agent</label>
                  <label className="flex items-center gap-1.5"><input type="checkbox" checked={parts.includes('team')} onChange={() => flip('team')} />Its team (members not away)</label>
                </div>
                <ValueChips label={`Action ${i + 1} people`} options={people.map((p) => [String(p.id), personName(p)] as const)} value={ids.join(',')} onChange={setIds} />
                {showErrors && !parts.length && <p className="text-xs text-red-600">Choose who to notify.</p>}
                <VarText label={`Action ${i + 1} message`} single value={a.text ?? ''} onChange={(t) => onChange({ ...a, text: t })} placeholder="Message (optional), e.g. #{{ticket.id}} needs a look" />
              </>
            )
          })()}
          {a.type === 'add_note' && (
            <VarText label={`Action ${i + 1} note`} rows={3} invalid={showErrors && !a.text?.trim()} value={a.text ?? ''} onChange={(t) => onChange({ ...a, text: t })} placeholder="Only your team sees notes." />
          )}
          {a.type === 'email_requester' && (
            <>
              <VarText label={`Action ${i + 1} subject`} single invalid={showErrors && !a.value.trim()} value={a.value} onChange={(v) => set(v)} placeholder="Subject, e.g. Any update on #{{ticket.id}}?" />
              <VarText label={`Action ${i + 1} email`} rows={5} invalid={showErrors && !a.text?.trim()} value={a.text ?? ''} onChange={(t) => onChange({ ...a, text: t })} placeholder={'Hi {{requester.first_name}},\n\n…'} />
            </>
          )}
        </div>
        <button type="button" className="btn-ghost justify-self-end p-2 disabled:opacity-30" disabled={!canRemove} onClick={onRemove} aria-label={`Remove action ${i + 1}`}><X size={15} /></button>
      </div>
      {meta?.hint[where] && <p className="mt-1.5 text-xs text-zinc-500">{meta.hint[where]}</p>}
      {empty && <p className="mt-1 text-xs text-red-600">Make a choice.</p>}
      {extra}
    </div>
  )
}
