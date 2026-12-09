import type { TicketField, ProjectCount, Rule, RuleAction, RuleCondition, Tag, TicketGroup } from '../../../lib/types'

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

export const ACTIONS: { key: RuleAction['type']; label: string; hint: string }[] = [
  { key: 'set_group', label: 'Move to group', hint: 'Only when the mail opens a new ticket' },
  { key: 'set_group_by_name', label: 'Move to group named…', hint: 'Same-named group in the ticket’s own project, for every mailbox' },
  { key: 'set_project', label: 'Move to project', hint: 'Only when the mail opens a new ticket' },
  { key: 'set_priority', label: 'Set priority', hint: '' },
  { key: 'set_status', label: 'Set status', hint: '' },
  { key: 'add_tag', label: 'Add tag', hint: '' },
  { key: 'mark_read', label: 'Mark as read', hint: '' },
  { key: 'set_field', label: 'Set field', hint: 'Type or one of your ticket fields' },
  { key: 'assign', label: 'Assign to', hint: 'Only if nobody owns the ticket yet' },
  { key: 'assign_round_robin', label: 'Assign round-robin', hint: 'Takes turns between the people picked; skips anyone away or who cannot see the ticket' },
  { key: 'assign_team', label: 'Share among a team', hint: 'Takes turns between the team’s members who are not away; follows the team as people join or leave' },
]
export const PRIORITY_VALUES = [['low', 'Low'], ['normal', 'Normal'], ['high', 'High'], ['urgent', 'Urgent']] as const
export const STATUS_VALUES = [['open', 'Open'], ['pending', 'Waiting on them'], ['resolved', 'Resolved'], ['closed', 'Closed'], ['spam', 'Spam']] as const

export const blankRule = (): Partial<Rule> => ({
  name: '', enabled: true, stop: true, mailbox_id: null, match_any: false,
  conditions: [{ field: 'from', op: 'contains_any', value: '' }],
  actions: [{ type: 'set_group', value: '' }],
})

// Starting points for common setups (group values are picked by the user).
export const TEMPLATES: { name: string; about: string; rule: Partial<Rule> }[] = [
  { name: 'Code hosting', about: 'GitHub / GitLab mail into a group',
    rule: { name: 'Code hosting', stop: true, match_any: false, conditions: [{ field: 'from', op: 'contains_any', value: 'github.com, gitlab.com' }], actions: [{ type: 'set_group', value: '' }] } },
  { name: 'Security alerts', about: 'Sign-in and security mail, high priority',
    rule: { name: 'Security alerts', stop: true, match_any: true, conditions: [{ field: 'subject', op: 'contains_any', value: 'security alert, new sign-in, verification code' }], actions: [{ type: 'set_group_by_name', value: 'Security & logins' }, { type: 'set_priority', value: 'high' }] } },
  { name: 'Gmail Promotions', about: 'Promotions tab into a group, low priority',
    rule: { name: 'Promotions', stop: true, match_any: false, conditions: [{ field: 'category', op: 'equals', value: 'promotions' }], actions: [{ type: 'set_group_by_name', value: 'Newsletters' }, { type: 'set_priority', value: 'low' }] } },
  { name: 'CI failures', about: 'Failed builds become high priority',
    rule: { name: 'CI failures', stop: false, match_any: false, conditions: [{ field: 'subject', op: 'contains_any', value: 'run failed, build failed, failed:' }], actions: [{ type: 'set_priority', value: 'high' }] } },
]

export interface Names { tags: Tag[]; groups: TicketGroup[]; projects: ProjectCount[]; people?: { id: number; name: string; email: string }[]; fields?: TicketField[]; teams?: { id: number; name: string }[] }
const who = (n: Names, id: string) => { const p = n.people?.find((x) => String(x.id) === id.trim()); return p ? (p.name || p.email) : '(someone removed)' }

export function describeCondition(c: RuleCondition): string {
  const field = FIELDS.find((f) => f.key === c.field)?.label.toLowerCase() ?? c.field
  if (c.field === 'category') {
    const tab = TABS.find((t) => t[0] === c.value)?.[1] ?? c.value
    return `Gmail tab ${c.op === 'equals' ? 'is' : 'is not'} ${tab}`
  }
  const op = TEXT_OPS.find((o) => o.key === c.op)?.label ?? c.op
  return `${field} ${op} “${c.value}”`
}

export function describeAction(a: RuleAction, n: Names): string {
  switch (a.type) {
    case 'set_group': {
      const g = n.groups.find((x) => String(x.id) === a.value)
      const p = n.projects.find((x) => x.project_id === g?.project_id)
      return g ? `move to ${p?.name ?? ''} › ${g.name}` : 'move to a group (missing)'
    }
    case 'set_group_by_name': return `move to group “${a.value}” in its project`
    case 'set_project': return `move to ${n.projects.find((x) => String(x.project_id) === a.value)?.name ?? 'a project (missing)'}`
    case 'set_priority': return `priority ${PRIORITY_VALUES.find((p) => p[0] === a.value)?.[1] ?? a.value}`
    case 'set_status': return `status ${STATUS_VALUES.find((p) => p[0] === a.value)?.[1] ?? a.value}`
    case 'add_tag': return `tag ${n.tags.find((t) => String(t.id) === a.value)?.name ?? '(missing)'}`
    case 'mark_read': return 'mark as read'
    case 'set_field': {
      const [fid, v] = a.value.split('=')
      const f = n.fields?.find((x) => String(x.id) === fid)
      if (!f) return 'set a field (missing)'
      const shown = f.kind === 'dropdown' || f.kind === 'multi' ? f.choices.find((c) => c.id === v)?.label ?? '(removed choice)' : f.kind === 'checkbox' ? (v === 'yes' ? 'Yes' : 'No') : `“${v ?? ''}”`
      return `${f.label} ${f.kind === 'multi' ? '+' : '='} ${shown}`
    }
    case 'assign': return `assign to ${who(n, a.value)}`
    case 'assign_round_robin': return `assign in turn to ${a.value.split(',').filter(Boolean).map((id) => who(n, id)).join(', ')}`
    case 'assign_team': return `share among ${n.teams?.find((t) => String(t.id) === a.value)?.name ?? 'a team (missing)'}`
  }
}

// Client-side checks so the form can point at the exact problem.
export function ruleProblems(r: Partial<Rule>): string[] {
  const out: string[] = []
  if (!r.name?.trim()) out.push('Give the rule a name.')
  ;(r.conditions ?? []).forEach((c, i) => { if (!c.value.trim()) out.push(`Condition ${i + 1} needs a value.`) })
  if (!(r.conditions ?? []).length) out.push('Add at least one condition.')
  ;(r.actions ?? []).forEach((a, i) => {
    if (a.type !== 'mark_read' && !a.value.trim()) out.push(`Action ${i + 1} needs a choice.`)
    else if (a.type === 'set_field' && !/^\d+=.+/.test(a.value)) out.push(`Action ${i + 1}: pick a field and a value.`)
    else if (a.type === 'assign_round_robin' && a.value.split(',').filter(Boolean).length < 2) out.push(`Action ${i + 1}: pick at least two people to take turns.`)
  })
  if (!(r.actions ?? []).length) out.push('Add at least one action.')
  return out
}
