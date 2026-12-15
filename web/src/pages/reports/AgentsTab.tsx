import { Card, Info2, SortTable, type Col } from './charts'
import { dur, hours, num, pct } from './format'
import { useReport } from './Reports'
import { Link } from 'react-router-dom'
import type { AgentRow, AgentsReport, GroupRow } from './types'

const NOBODY = 'Nobody'
const NOBODY_HINT = 'Open: tickets nobody is assigned to. Resolved: nobody had the ticket when it was resolved. Replies: sent straight from Gmail, so no agent is known.'

export function AgentsTab({ data }: { data: AgentsReport }) {
  const { tickets, fileStem } = useReport()
  const agents = data.agents.filter((a) => a.id !== 0 || a.open + a.pending + a.resolved + a.replies + a.first_replies > 0)
  const name = (a: AgentRow) => (a.id === 0 ? NOBODY : a.name)
  const who = (a: AgentRow) => (a.id === 0 ? 'none' : String(a.id))
  const maxLoad = Math.max(1, ...agents.map((a) => a.open + a.pending + a.snoozed))
  const link = (to: string, v: number, warn = false) => v ? <Link to={to} className={`hover:underline ${warn ? 'font-medium text-red-600' : ''}`}>{num(v)}</Link> : <span className="text-zinc-300">0</span>

  const agentCols: Col<AgentRow>[] = [
    { key: 'name', label: 'Agent', align: 'left', value: name, render: (a) => (
      <span className="inline-flex items-center gap-1.5">
        <span className={a.id === 0 ? 'italic text-zinc-500' : 'font-medium text-zinc-900'}>{name(a)}</span>
        {a.id === 0 && <Info2 text={NOBODY_HINT} />}
        {a.id !== 0 && !a.active && <span className="rounded bg-zinc-100 px-1 text-[10px] text-zinc-500">deactivated</span>}
      </span>
    ) },
    { key: 'load', label: 'Workload', hint: 'Unresolved tickets they have now: open, waiting on the customer, snoozed', value: (a) => a.open + a.pending + a.snoozed, render: (a) => (
      <Link to={tickets({ assignee: who(a), status: 'new,open,pending,snoozed' })} className="group inline-flex items-center justify-end gap-2" title={`${a.open} open · ${a.pending} waiting · ${a.snoozed} snoozed`}>
        <span className="flex h-2 w-24 overflow-hidden rounded-full bg-zinc-100">
          <span style={{ width: `${(a.open / maxLoad) * 100}%` }} className="bg-brand-600" />
          <span style={{ width: `${(a.pending / maxLoad) * 100}%` }} className="bg-amber-400" />
          <span style={{ width: `${(a.snoozed / maxLoad) * 100}%` }} className="bg-zinc-300" />
        </span>
        <span className="w-7 font-medium group-hover:underline">{a.open + a.pending + a.snoozed}</span>
      </Link>
    ) },
    { key: 'overdue', label: 'Overdue', hint: 'Open tickets past a response or resolution target', value: (a) => a.overdue, render: (a) => link(tickets({ assignee: who(a), due: 'overdue' }), a.overdue, true) },
    { key: 'hot', label: 'Urgent/high', hint: 'Unresolved urgent or high priority tickets they have', value: (a) => a.hot, render: (a) => link(tickets({ assignee: who(a), status: 'new,open,pending,snoozed', priority: 'urgent,high' }), a.hot) },
    { key: 'resolved', label: 'Resolved', hint: 'Tickets they had when they were resolved in this period', value: (a) => a.resolved },
    { key: 'res', label: 'Resolution', hint: 'Median time from creation to resolved', value: (a) => a.res_median, render: (a) => dur(a.res_median) },
    { key: 'sla', label: 'In SLA', hint: 'Of their resolved tickets with a policy, resolved within the target', value: (a) => (a.res_in_sla ? (a.res_in_sla - a.res_breached) / a.res_in_sla : null),
      render: (a) => a.res_in_sla ? pct(a.res_in_sla - a.res_breached, a.res_in_sla) : <span className="text-zinc-300">—</span> },
    { key: 'replies', label: 'Replies', hint: 'Emails sent to customers in this period', value: (a) => a.replies },
    { key: 'fr', label: 'First response', hint: 'Median time to the first reply, on tickets where they sent it', value: (a) => a.fr_median, render: (a) => a.first_replies ? <span title={`${a.first_replies} first replies`}>{dur(a.fr_median)}</span> : <span className="text-zinc-300">—</span> },
    { key: 'notes', label: 'Notes', value: (a) => a.notes },
  ]

  const groupCols = (label: string): Col<GroupRow>[] => [
    { key: 'name', label, align: 'left', value: (g) => `${g.project ?? ''} ${g.name}`, render: (g) => (
      <span className="inline-flex items-center gap-2">
        {g.color && <span className="h-2 w-2 rounded-full" style={{ background: g.color }} />}
        {g.name ? <span>{g.project && <span className="block text-[11px] text-zinc-400 sm:inline sm:text-sm">{g.project}<span className="hidden sm:inline"> › </span></span>}<span className="font-medium text-zinc-900">{g.name}</span></span> : <span className="italic text-zinc-500">Ungrouped</span>}
      </span>
    ) },
    { key: 'unresolved', label: 'Unresolved now', value: (g) => g.unresolved },
    { key: 'created', label: 'Created', value: (g) => g.created },
    { key: 'resolved', label: 'Resolved', value: (g) => g.resolved },
    { key: 'fr', label: 'First response', hint: 'Median', value: (g) => g.fr_median, render: (g) => dur(g.fr_median) },
    { key: 'res', label: 'Resolution', hint: 'Median', value: (g) => g.res_median, render: (g) => dur(g.res_median) },
    { key: 'sla', label: 'SLA met', hint: 'Of tickets created in this period with a policy and settled, both targets met', value: (g) => (g.sla_met + g.sla_missed ? g.sla_met / (g.sla_met + g.sla_missed) : null),
      render: (g) => g.sla_met + g.sla_missed ? <span>{pct(g.sla_met, g.sla_met + g.sla_missed)} <span className="text-xs text-zinc-400">({g.sla_missed} missed)</span></span> : <span className="text-zinc-300">—</span> },
  ]
  const groupLink = (g: GroupRow, kind: 'team' | 'group'): Record<string, string> => (kind === 'team' ? { team: String(g.id) } : { groups: g.id ? String(g.id) : 'none' })
  const withLinks = (cols: Col<GroupRow>[], kind: 'team' | 'group'): Col<GroupRow>[] => cols.map((c) =>
    c.key === 'unresolved' ? { ...c, render: (g) => link(tickets({ ...groupLink(g, kind), status: 'new,open,pending,snoozed' }), g.unresolved) }
      : c.key === 'created' ? { ...c, render: (g) => link(tickets(groupLink(g, kind), { created: true }), g.created) } : c)
  const groupCSV = (rows: GroupRow[]) => rows.map((g) => [g.project ? `${g.project} › ${g.name}` : g.name || 'Ungrouped', g.unresolved, g.created, g.resolved, hours(g.fr_median), hours(g.res_median), g.sla_met, g.sla_missed])
  const groupHead = ['Name', 'Unresolved now', 'Created', 'Resolved', 'Median first response (hours)', 'Median resolution (hours)', 'SLA met', 'SLA missed']

  return (
    <div className="space-y-4">
      <Card title="Agents" hint="Workload is right now; the rest covers this period. Click a column to sort." csvName={`agents-${fileStem}`}
        table={{
          head: ['Agent', 'Open', 'Waiting', 'Snoozed', 'Overdue', 'Urgent/high', 'Resolved', 'Median resolution (hours)', 'Resolved in SLA', 'Resolved with SLA', 'Replies', 'First replies', 'Median first response (hours)', 'Notes'],
          rows: agents.map((a) => [name(a), a.open, a.pending, a.snoozed, a.overdue, a.hot, a.resolved, hours(a.res_median), a.res_in_sla - a.res_breached, a.res_in_sla, a.replies, a.first_replies, hours(a.fr_median), a.notes]),
        }}>
        <SortTable<AgentRow> label="Agents" rows={agents} cols={agentCols} rowKey={(a) => a.id} initial="resolved" pin={(a) => a.id === 0} />
        <p className="mt-3 flex flex-wrap gap-4 text-[11px] text-zinc-500" aria-hidden>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-brand-600" />Open</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-amber-400" />Waiting on the customer</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-zinc-300" />Snoozed</span>
        </p>
      </Card>

      {data.teams.length > 0 && (
        <Card title="Teams" hint="Tickets in the projects and groups each team covers (a ticket can count for several teams)" csvName={`teams-${fileStem}`}
          table={{ head: groupHead, rows: groupCSV(data.teams) }}>
          <SortTable<GroupRow> label="Teams" rows={data.teams} cols={withLinks(groupCols('Team'), 'team')} rowKey={(g) => g.id} initial="created" />
        </Card>
      )}
      <Card title="Groups" csvName={`groups-${fileStem}`} table={{ head: groupHead, rows: groupCSV(data.groups) }}>
        <SortTable<GroupRow> label="Groups" rows={data.groups} cols={withLinks(groupCols('Group'), 'group')} rowKey={(g) => g.id} initial="created" pin={(g) => g.id === 0} />
      </Card>
    </div>
  )
}
