import type {
  TicketField, ProjectCount, Rule, RuleAction, RuleActionType, RuleCondition, RuleEvent, RuleEventType, RuleTrigger, Tag, TicketCondField, TicketGroup, TimeCondField, CustomStatus } from '../../../lib/types'

// --- Triggers ---

export const TRIGGERS: { key: RuleTrigger; label: string; short: string; about: string }[] = [
  { key: 'email', label: 'When an email arrives', short: 'Email arrives', about: 'Sort, tag, prioritise and route mail as it comes in.' },
  { key: 'update', label: 'When a ticket is updated', short: 'Ticket updated', about: 'React to a status change, a new owner, a reply or a note.' },
  { key: 'time', label: 'On a schedule', short: 'Scheduled', about: 'Every 5 minutes, look at open tickets: chase quiet customers, escalate stale tickets, close resolved ones.' },
]
export const triggerOf = (r: Partial<Rule>): RuleTrigger => r.trigger ?? 'email'

// --- Email conditions ---

export const FIELDS: { key: RuleCondition['field']; label: string; hint: string }[] = [
  { key: 'from', label: 'Sender', hint: 'Name and address, e.g. GitHub <noreply@github.com>' },
  { key: 'subject', label: 'Subject', hint: 'The email subject' },
  { key: 'body', label: 'Body', hint: 'The plain-text body' },
  { key: 'to', label: 'To / Cc', hint: 'Every recipient address' },
  { key: 'category', label: 'Gmail tab', hint: 'Primary, Updates, Promotions, Social or Forums' },
  { key: 'mailbox', label: 'Received in', hint: 'The workdesk mailbox address' },
]

export const TEXT_OPS: { key: RuleCondition['op']; label: string }[] = [
  { key: 'contains', label: 'contains' },
  { key: 'contains_any', label: 'contains any of' },
  { key: 'not_contains', label: 'does not contain' },
  { key: 'equals', label: 'is exactly' },
  { key: 'starts_with', label: 'starts with' },
  { key: 'ends_with', label: 'ends with' },
]
// Gmail tab is a closed list: "is" / "is not".
export const TAB_OPS: { key: RuleCondition['op']; label: string }[] = [{ key: 'equals', label: 'is' }, { key: 'not_contains', label: 'is not' }]
export const TABS = [['primary', 'Primary'], ['updates', 'Updates'], ['promotions', 'Promotions'], ['social', 'Social'], ['forums', 'Forums']] as const

// --- Ticket and time conditions (update and scheduled rules) ---

export const TICKET_FIELDS: { key: TicketCondField; label: string; kind: 'set' | 'text'; hint: string }[] = [
  { key: 'status', label: 'Status', kind: 'set', hint: '' },
  { key: 'priority', label: 'Priority', kind: 'set', hint: '' },
  { key: 'assignee', label: 'Agent', kind: 'set', hint: '“Nobody” matches unassigned tickets' },
  { key: 'team', label: 'Team', kind: 'set', hint: 'A team covering the ticket’s project or group' },
  { key: 'project', label: 'Project', kind: 'set', hint: '' },
  { key: 'group', label: 'Group', kind: 'set', hint: '“No group” matches ungrouped tickets' },
  { key: 'tag', label: 'Tags', kind: 'set', hint: '“is” = has any of these tags' },
  { key: 'field', label: 'Ticket field', kind: 'set', hint: 'Type, or a dropdown or checkbox field' },
  { key: 'requester', label: 'Customer', kind: 'text', hint: 'Name and address, e.g. Asha <asha@client.com>' },
  { key: 'subject', label: 'Subject', kind: 'text', hint: 'The ticket subject' },
]
export const TIME_FIELDS: { key: TimeCondField; label: string; hint: string }[] = [
  { key: 'status_hours', label: 'Hours in this status', hint: 'Since the status last changed' },
  { key: 'created_hours', label: 'Hours since created', hint: '' },
  { key: 'customer_reply_hours', label: 'Hours since the customer wrote', hint: 'Only tickets the customer has written on' },
  { key: 'agent_reply_hours', label: 'Hours since we replied', hint: 'Only tickets with a reply' },
  { key: 'response_overdue_hours', label: 'Hours the response is overdue', hint: 'Only while a response is overdue (SLA)' },
  { key: 'resolution_overdue_hours', label: 'Hours the resolution is overdue', hint: 'Only while the resolution is overdue (SLA)' },
  { key: 'resolution_due_hours', label: 'Hours until resolution is due', hint: 'Only before the resolution due time (SLA)' },
]
export const SET_OPS: { key: RuleCondition['op']; label: string }[] = [{ key: 'is', label: 'is' }, { key: 'is_not', label: 'is not' }]
export const TIME_OPS: { key: RuleCondition['op']; label: string }[] = [{ key: 'gt', label: 'more than' }, { key: 'lt', label: 'less than' }]
export const isTimeField = (f: string) => TIME_FIELDS.some((x) => x.key === f)
export const isTicketText = (f: string) => f === 'requester' || f === 'subject'

export const ALL_STATUS = [['new', 'New'], ['open', 'Open'], ['pending', 'Waiting on them'], ['snoozed', 'Snoozed'], ['resolved', 'Resolved'], ['closed', 'Closed'], ['spam', 'Spam']] as const
export const PRIORITY_VALUES = [['low', 'Low'], ['normal', 'Normal'], ['high', 'High'], ['urgent', 'Urgent']] as const
export const STATUS_VALUES = [['open', 'Open'], ['pending', 'Waiting on them'], ['resolved', 'Resolved'], ['closed', 'Closed'], ['spam', 'Spam']] as const

// --- Events (update rules) ---

export const EVENTS: { key: RuleEventType; label: string; from?: 'status' | 'priority'; to?: 'status' | 'priority' | 'person' | 'group' | 'project' | 'tag' }[] = [
  { key: 'status', label: 'Status changes', from: 'status', to: 'status' },
  { key: 'priority', label: 'Priority changes', from: 'priority', to: 'priority' },
  { key: 'assignee', label: 'Agent changes', to: 'person' },
  { key: 'group', label: 'Group changes', to: 'group' },
  { key: 'project', label: 'Project changes', to: 'project' },
  { key: 'tag_added', label: 'A tag is added', to: 'tag' },
  { key: 'customer_replied', label: 'The customer replies' },
  { key: 'agent_replied', label: 'An agent replies' },
  { key: 'note_added', label: 'A note is added' },
]
export const PERFORMERS = [['any', 'Anyone'], ['agent', 'An agent'], ['customer', 'The customer'], ['system', 'The system (scheduled rules)']] as const

// --- Actions ---

type Where = RuleTrigger | 'scenario'
export const ACTIONS: { key: RuleActionType; label: string; hint: Partial<Record<Where, string>>; where: Where[] }[] = [
  { key: 'set_status', label: 'Set status', hint: {}, where: ['email', 'update', 'time', 'scenario'] },
  { key: 'set_priority', label: 'Set priority', hint: {}, where: ['email', 'update', 'time', 'scenario'] },
  { key: 'assign', label: 'Assign to', hint: { email: 'Only if nobody owns the ticket yet', update: 'Only if nobody owns the ticket yet', time: 'Only if nobody owns the ticket yet' }, where: ['email', 'update', 'time', 'scenario'] },
  { key: 'assign_round_robin', label: 'Assign round-robin', hint: { email: 'Takes turns between the people picked; skips anyone away or who cannot see the ticket' }, where: ['email', 'update', 'time'] },
  { key: 'assign_team', label: 'Share among a team', hint: { email: 'Takes turns between the team’s members who are not away; only if nobody owns the ticket', update: 'Takes turns between the team’s members who are not away; only if nobody owns the ticket', time: 'Takes turns between the team’s members who are not away; only if nobody owns the ticket', scenario: 'Only if nobody owns the ticket yet' }, where: ['email', 'update', 'time', 'scenario'] },
  { key: 'unassign', label: 'Unassign', hint: {}, where: ['update', 'time', 'scenario'] },
  { key: 'set_group', label: 'Move to group', hint: { email: 'Only when the mail opens a new ticket' }, where: ['email', 'update', 'time', 'scenario'] },
  { key: 'set_group_by_name', label: 'Move to group named…', hint: { email: 'Same-named group in the ticket’s own project, for every mailbox' }, where: ['email'] },
  { key: 'set_project', label: 'Move to project', hint: { email: 'Only when the mail opens a new ticket' }, where: ['email', 'update', 'time', 'scenario'] },
  { key: 'set_field', label: 'Set field', hint: { email: 'Type or one of your ticket fields' }, where: ['email', 'update', 'time', 'scenario'] },
  { key: 'add_tag', label: 'Add tag', hint: {}, where: ['email', 'update', 'time', 'scenario'] },
  { key: 'remove_tag', label: 'Remove tag', hint: {}, where: ['update', 'time', 'scenario'] },
  { key: 'mark_read', label: 'Mark as read', hint: {}, where: ['email'] },
  { key: 'notify', label: 'Notify people', hint: { email: 'In-app, and by email if they have it on', update: 'In-app, and by email if they have it on', time: 'In-app, and by email if they have it on. Good for reminders.', scenario: 'In-app, and by email if they have it on' }, where: ['email', 'update', 'time', 'scenario'] },
  { key: 'add_note', label: 'Add a private note', hint: { scenario: 'Written as you' }, where: ['email', 'update', 'time', 'scenario'] },
  { key: 'email_requester', label: 'Email the customer', hint: { email: 'Sent from the ticket’s mailbox, in its thread. Never to spam, automated mail or bounced addresses.', update: 'Sent from the ticket’s mailbox, in its thread. Never to spam, automated mail or bounced addresses.', time: 'Sent from the ticket’s mailbox, in its thread. Never to spam, automated mail or bounced addresses.' }, where: ['email', 'update', 'time'] },
]
export const actionsFor = (w: Where) => ACTIONS.filter((a) => a.where.includes(w))
export const TEXT_ACTIONS: RuleActionType[] = ['notify', 'add_note', 'email_requester']
export const noValue = (t: RuleActionType) => t === 'mark_read' || t === 'unassign' || t === 'add_note'

// Placeholders the server fills in notes, notifications and emails.
export const RULE_VARS: [string, string][] = [
  ['{{requester.first_name}}', 'Customer first name'], ['{{requester.name}}', 'Customer name'], ['{{requester.email}}', 'Customer email'],
  ['{{ticket.id}}', 'Ticket number'], ['{{ticket.subject}}', 'Subject'], ['{{mailbox.name}}', 'Mailbox name'], ['{{mailbox.email}}', 'Mailbox address'], ['{{org.name}}', 'Company'],
]
const KNOWN_VARS = new Set(RULE_VARS.map(([k]) => k))
export const unknownVars = (t: string) => [...new Set((t.match(/\{\{[^}]*\}\}/g) ?? []).filter((m) => !KNOWN_VARS.has(m)))]

export const blankRule = (trigger: RuleTrigger = 'email'): Partial<Rule> => ({
  name: '', enabled: true, stop: trigger === 'email', mailbox_id: null, match_any: false, trigger, performer: 'any',
  events: trigger === 'update' ? [{ type: 'status' }] : [],
  conditions: trigger === 'email' ? [{ field: 'from', op: 'contains_any', value: '' }]
    : trigger === 'time' ? [{ field: 'status', op: 'is', value: 'pending' }, { field: 'status_hours', op: 'gt', value: '48' }] : [],
  actions: trigger === 'email' ? [{ type: 'set_group', value: '' }] : [{ type: 'notify', value: 'assignee', text: '' }],
})

// Starting points for common setups (group/person values are picked by the user).
export const TEMPLATES: { name: string; about: string; rule: Partial<Rule> }[] = [
  { name: 'Code hosting', about: 'GitHub / GitLab mail into a group',
    rule: { trigger: 'email', name: 'Code hosting', stop: true, match_any: false, conditions: [{ field: 'from', op: 'contains_any', value: 'github.com, gitlab.com' }], actions: [{ type: 'set_group', value: '' }] } },
  { name: 'Security alerts', about: 'Sign-in and security mail, high priority',
    rule: { trigger: 'email', name: 'Security alerts', stop: true, match_any: true, conditions: [{ field: 'subject', op: 'contains_any', value: 'security alert, new sign-in, verification code' }], actions: [{ type: 'set_group_by_name', value: 'Security & logins' }, { type: 'set_priority', value: 'high' }] } },
  { name: 'Gmail Promotions', about: 'Promotions tab into a group, low priority',
    rule: { trigger: 'email', name: 'Promotions', stop: true, match_any: false, conditions: [{ field: 'category', op: 'equals', value: 'promotions' }], actions: [{ type: 'set_group_by_name', value: 'Newsletters' }, { type: 'set_priority', value: 'low' }] } },
  { name: 'CI failures', about: 'Failed builds become high priority',
    rule: { trigger: 'email', name: 'CI failures', stop: false, match_any: false, conditions: [{ field: 'subject', op: 'contains_any', value: 'run failed, build failed, failed:' }], actions: [{ type: 'set_priority', value: 'high' }] } },
  { name: 'Tell the owner', about: 'Notify the agent when their customer replies',
    rule: { trigger: 'update', name: 'Customer replied: tell the owner', stop: false, performer: 'customer', events: [{ type: 'customer_replied' }], conditions: [{ field: 'assignee', op: 'is_not', value: '0' }],
      actions: [{ type: 'notify', value: 'assignee', text: '{{requester.first_name}} replied on #{{ticket.id}}' }] } },
  { name: 'Urgent alert', about: 'Tell the team when a ticket turns urgent',
    rule: { trigger: 'update', name: 'Urgent: alert the team', stop: false, events: [{ type: 'priority', to: 'urgent' }], conditions: [],
      actions: [{ type: 'notify', value: 'team', text: '#{{ticket.id}} is now urgent: {{ticket.subject}}' }] } },
  { name: 'Reopened goes high', about: 'A customer reopening a resolved ticket raises its priority',
    rule: { trigger: 'update', name: 'Reopened by the customer', stop: false, performer: 'customer', events: [{ type: 'status', from: 'resolved', to: 'open' }], conditions: [],
      actions: [{ type: 'set_priority', value: 'high' }] } },
  { name: 'Chase quiet customers', about: 'Waiting on them for 3 days: a friendly nudge',
    rule: { trigger: 'time', name: 'Chase after 3 days', stop: false, conditions: [{ field: 'status', op: 'is', value: 'pending' }, { field: 'status_hours', op: 'gt', value: '72' }],
      actions: [{ type: 'email_requester', value: 'Any update on #{{ticket.id}}?', text: 'Hi {{requester.first_name}},\n\nJust checking in on “{{ticket.subject}}”. Is there anything else we can help with?\n\n{{org.name}}' }] } },
  { name: 'Close resolved', about: 'Resolved for 3 days becomes closed',
    rule: { trigger: 'time', name: 'Close after 3 days resolved', stop: false, conditions: [{ field: 'status', op: 'is', value: 'resolved' }, { field: 'status_hours', op: 'gt', value: '72' }],
      actions: [{ type: 'set_status', value: 'closed' }] } },
  { name: 'Nobody picked it up', about: 'Unassigned for 4 hours: remind the team',
    rule: { trigger: 'time', name: 'Unassigned for 4 hours', stop: false, conditions: [{ field: 'assignee', op: 'is', value: '0' }, { field: 'status', op: 'is', value: 'new,open' }, { field: 'created_hours', op: 'gt', value: '4' }],
      actions: [{ type: 'notify', value: 'team', text: '#{{ticket.id}} has waited 4 hours without an owner.' }] } },
  { name: 'Overdue escalation', about: 'Resolution overdue: urgent, and the team hears',
    rule: { trigger: 'time', name: 'Resolution overdue', stop: false, conditions: [{ field: 'resolution_overdue_hours', op: 'gt', value: '0.5' }],
      actions: [{ type: 'set_priority', value: 'urgent' }, { type: 'notify', value: 'team,assignee', text: '#{{ticket.id}} is past its resolution time.' }] } },
]

// --- Plain-words descriptions ---

export interface Names { statuses?: CustomStatus[]; tags: Tag[]; groups: TicketGroup[]; projects: ProjectCount[]; people?: { id: number; name: string; email: string }[]; fields?: TicketField[]; teams?: { id: number; name: string }[] }
const who = (n: Names, id: string) => { const p = n.people?.find((x) => String(x.id) === id.trim()); return p ? (p.name || p.email) : '(someone removed)' }
const label = <T extends readonly (readonly [string, string])[]>(list: T, v: string) => list.find((x) => x[0] === v)?.[1] ?? (/^s\d+$/.test(v) ? '(deleted status)' : v)

// Status lists with each custom status ("s<id>") after the one it behaves like.
const withCustom = (list: readonly (readonly [string, string])[], n?: Names): (readonly [string, string])[] =>
  list.flatMap((x) => [x, ...((x[0] === 'open' || x[0] === 'pending') ? (n?.statuses ?? []).filter((c) => c.base === x[0]).map((c) => [`s${c.id}`, c.name] as const) : [])])
export const allStatusFor = (n?: Names) => withCustom(ALL_STATUS, n)
export const statusValuesFor = (n?: Names) => withCustom(STATUS_VALUES, n)
const orList = (xs: string[]) => xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`

// valueName names one id/value of a set field.
export function valueName(field: string, v: string, n: Names): string {
  switch (field) {
    case 'status': return label(allStatusFor(n), v)
    case 'priority': return label(PRIORITY_VALUES, v)
    case 'assignee': case 'person': return v === '0' ? 'nobody' : who(n, v)
    case 'team': return n.teams?.find((t) => String(t.id) === v)?.name ?? '(team removed)'
    case 'project': return n.projects.find((p) => String(p.project_id) === v)?.name ?? '(project removed)'
    case 'group': {
      if (v === '0') return 'no group'
      const g = n.groups.find((x) => String(x.id) === v)
      const p = n.projects.find((x) => x.project_id === g?.project_id)
      return g ? `${p ? `${p.name} › ` : ''}${g.name}` : '(group removed)'
    }
    case 'tag': return n.tags.find((t) => String(t.id) === v)?.name ?? '(tag removed)'
    case 'field': {
      const [fid, val] = v.split('=')
      const f = n.fields?.find((x) => String(x.id) === fid)
      if (!f) return '(field removed)'
      const shown = f.kind === 'checkbox' ? (val === 'yes' ? 'Yes' : 'No') : f.choices.find((c) => c.id === val)?.label ?? '(removed choice)'
      return `${f.label} = ${shown}`
    }
  }
  return v
}

export function describeCondition(c: RuleCondition, n?: Names): string {
  if (c.field === 'category') {
    const tab = TABS.find((t) => t[0] === c.value)?.[1] ?? c.value
    return `Gmail tab ${c.op === 'equals' ? 'is' : 'is not'} ${tab}`
  }
  const time = TIME_FIELDS.find((f) => f.key === c.field)
  if (time) return `${time.label.toLowerCase()} is ${c.op === 'gt' ? 'more than' : 'less than'} ${c.value}`
  const tf = TICKET_FIELDS.find((f) => f.key === c.field)
  if (tf && tf.kind === 'set') {
    const vals = c.value.split(',').filter(Boolean).map((v) => n ? valueName(c.field, v, n) : v)
    if (c.field === 'tag') return `${c.op === 'is' ? 'has tag' : 'has none of the tags'} ${orList(vals)}`
    if (c.field === 'field') return `${c.op === 'is' ? '' : 'not '}${orList(vals)}`.trim()
    return `${tf.label.toLowerCase()} ${c.op === 'is' ? 'is' : 'is not'} ${orList(vals)}`
  }
  const field = (tf?.label ?? FIELDS.find((f) => f.key === c.field)?.label ?? c.field).toLowerCase()
  const op = TEXT_OPS.find((o) => o.key === c.op)?.label ?? c.op
  return `${field} ${op} “${c.value}”`
}

export function describeEvent(e: RuleEvent, n: Names): string {
  const ev = EVENTS.find((x) => x.key === e.type)
  if (!ev) return e.type
  const base: Record<RuleEventType, string> = {
    status: 'status changes', priority: 'priority changes', assignee: 'the agent changes', group: 'the group changes', project: 'the project changes',
    tag_added: 'a tag is added', customer_replied: 'the customer replies', agent_replied: 'an agent replies', note_added: 'a note is added',
  }
  let s = base[e.type]
  if (e.from && ev.from) s += ` from ${valueName(ev.from, e.from, n)}`
  if (e.to && ev.to) s += e.type === 'tag_added' ? ` (${valueName('tag', e.to, n)})` : ` to ${valueName(ev.to, e.to, n)}`
  return s
}

export function describeNotify(v: string, n: Names): string {
  return orList(v.split(',').filter(Boolean).map((x) => x === 'assignee' ? 'the agent' : x === 'team' ? 'the team' : who(n, x)))
}

export function describeAction(a: RuleAction, n: Names): string {
  switch (a.type) {
    case 'set_group': return n.groups.some((x) => String(x.id) === a.value) ? `move to ${valueName('group', a.value, n)}` : 'move to a group (missing)'
    case 'set_group_by_name': return `move to group “${a.value}” in its project`
    case 'set_project': return `move to ${n.projects.find((x) => String(x.project_id) === a.value)?.name ?? 'a project (missing)'}`
    case 'set_priority': return `priority ${label(PRIORITY_VALUES, a.value)}`
    case 'set_status': return `status ${label(statusValuesFor(n), a.value)}`
    case 'add_tag': return `tag ${n.tags.find((t) => String(t.id) === a.value)?.name ?? '(missing)'}`
    case 'remove_tag': return `remove tag ${n.tags.find((t) => String(t.id) === a.value)?.name ?? '(missing)'}`
    case 'mark_read': return 'mark as read'
    case 'unassign': return 'unassign'
    case 'set_field': {
      const [fid, v] = a.value.split('=')
      const f = n.fields?.find((x) => String(x.id) === fid)
      if (!f) return 'set a field (missing)'
      const shown = f.kind === 'dropdown' || f.kind === 'multi' ? f.choices.find((c) => c.id === v)?.label ?? '(removed choice)' : f.kind === 'checkbox' ? (v === 'yes' ? 'Yes' : 'No') : `“${v ?? ''}”`
      return `${f.label} ${f.kind === 'multi' ? '+' : '='} ${shown}`
    }
    case 'assign': return a.value === 'me' ? 'assign to me' : `assign to ${who(n, a.value)}`
    case 'assign_round_robin': return `assign in turn to ${a.value.split(',').filter(Boolean).map((id) => who(n, id)).join(', ')}`
    case 'assign_team': return `share among ${n.teams?.find((t) => String(t.id) === a.value)?.name ?? 'a team (missing)'}`
    case 'notify': return `notify ${describeNotify(a.value, n) || '…'}`
    case 'add_note': return 'add a private note'
    case 'email_requester': return `email the customer “${a.value}”`
  }
}

// Client-side checks so the form can point at the exact problem.
export function actionProblems(acts: RuleAction[]): string[] {
  const out: string[] = []
  acts.forEach((a, i) => {
    const n = `Action ${i + 1}`
    if (TEXT_ACTIONS.includes(a.type)) {
      const bad = unknownVars(`${a.value} ${a.text ?? ''}`)
      if (bad.length) out.push(`${n}: unknown placeholder ${bad.join(', ')}.`)
    }
    if (a.type === 'add_note') { if (!a.text?.trim()) out.push(`${n}: write the note.`) }
    else if (a.type === 'email_requester') { if (!a.value.trim()) out.push(`${n}: write a subject.`); else if (!a.text?.trim()) out.push(`${n}: write the email.`) }
    else if (a.type === 'notify') { if (!a.value.trim()) out.push(`${n}: choose who to notify.`) }
    else if (!noValue(a.type) && !a.value.trim()) out.push(`${n} needs a choice.`)
    else if (a.type === 'set_field' && !/^\d+=.+/.test(a.value)) out.push(`${n}: pick a field and a value.`)
    else if (a.type === 'assign_round_robin' && a.value.split(',').filter(Boolean).length < 2) out.push(`${n}: pick at least two people to take turns.`)
  })
  if (!acts.length) out.push('Add at least one action.')
  return out
}

export function ruleProblems(r: Partial<Rule>): string[] {
  const out: string[] = []
  const trig = triggerOf(r)
  if (!r.name?.trim()) out.push('Give the rule a name.')
  const conds = r.conditions ?? []
  conds.forEach((c, i) => {
    if (!c.value.trim()) out.push(`Condition ${i + 1} needs a value.`)
    else if (isTimeField(c.field) && !(Number(c.value) > 0 && Number(c.value) <= 8760)) out.push(`Condition ${i + 1}: hours must be between 0.5 and 8760.`)
    else if (c.field === 'field' && !/^\d+=.+/.test(c.value.split(',')[0] ?? '')) out.push(`Condition ${i + 1}: pick a field and a value.`)
  })
  if (trig !== 'update' && !conds.length) out.push('Add at least one condition.')
  if (trig === 'time' && conds.length && !conds.some((c) => isTimeField(c.field))) out.push('Add a time condition, such as “hours in this status”.')
  if (trig === 'update' && !(r.events ?? []).length) out.push('Pick at least one event.')
  return [...out, ...actionProblems(r.actions ?? [])]
}
