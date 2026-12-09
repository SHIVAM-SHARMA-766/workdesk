import { ago } from '../../lib/format'
import { PRIORITY_LABEL, StatusPill } from '../tickets/shared'
import { BarList, C, Card, Chart, Kpi, PRIORITY_COLOR, type BarItem } from './charts'
import { bucketLabel, num, pct } from './format'
import { Grid, TicketLink, useReport } from './Reports'
import type { BacklogReport, BacklogTicket } from './types'

const AGES = [
  { key: 'lt1d', label: 'Under a day' }, { key: '1to3d', label: '1 – 3 days' }, { key: '3to7d', label: '3 – 7 days' },
  { key: '7to14d', label: '1 – 2 weeks' }, { key: '14to30d', label: '2 – 4 weeks' }, { key: 'gt30d', label: 'Over a month' },
]
const PRIOS = ['urgent', 'high', 'normal', 'low'] as const

export function BacklogTab({ data }: { data: BacklogReport }) {
  const { tickets, fileStem } = useReport()
  const { now, range } = data
  const ages = AGES.map((a) => {
    const values: Record<string, number> = {}
    for (const p of PRIOS) values[p] = data.ages.find((c) => c.age === a.key && c.priority === p)?.count ?? 0
    return { key: a.key, values }
  })
  const older = ages.slice(3).reduce((s, a) => s + PRIOS.reduce((x, p) => x + a.values[p], 0), 0)
  const statuses: BarItem[] = [
    { key: 'new', label: 'New', count: now.new, color: C.sky, to: tickets({ status: 'new' }) },
    { key: 'open', label: 'Open', count: now.open, color: C.brand, to: tickets({ status: 'open' }) },
    { key: 'pending', label: 'Waiting on the customer', count: now.pending, color: C.amber, to: tickets({ status: 'pending' }) },
    { key: 'snoozed', label: 'Snoozed', count: now.snoozed, color: C.zinc, to: tickets({ status: 'snoozed' }) },
  ].filter((x) => x.count > 0)
  const groups: BarItem[] = data.groups.map((g) => ({ key: g.key, label: g.label || 'Ungrouped', italic: !g.label, count: g.count, color: g.color || undefined,
    to: tickets({ groups: g.key === '0' ? 'none' : g.key, status: 'new,open,pending,snoozed' }) }))

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label="Unresolved now" value={num(now.unresolved)} to={tickets({ status: 'new,open,pending,snoozed' })} />
        <Kpi label="Older than a week" value={num(older)} sub={<span>{now.unresolved ? pct(older, now.unresolved) : '—'} of the backlog</span>}
          to={older ? tickets({ status: 'new,open,pending,snoozed', sort: 'created' }) : undefined} />
        <Kpi label="Nobody assigned" value={num(now.unassigned)} to={tickets({ status: 'new,open,pending', assignee: 'none' })} />
        <Kpi label="Overdue" value={num(now.overdue)} to={tickets({ due: 'overdue' })} />
        <Kpi label="Reopened in this period" value={num(data.reopened)} sub={<span>{data.resolved ? pct(data.reopened, data.resolved) : '—'} of resolved</span>}
          hint="Tickets that went back to open after being resolved or closed" />
      </div>

      <Card title="Unresolved over time" hint={`Tickets still open at the end of each ${range.grain}`} csvName={`backlog-trend-${fileStem}`}
        table={{ head: ['End of', 'Unresolved'], rows: data.series.map((s) => [s.bucket, s.values.unresolved ?? 0]) }}>
        <Chart label="Unresolved tickets over time" points={data.series.map((s) => ({ key: s.bucket, values: s.values }))} height={220}
          xLabel={(k) => bucketLabel(k, range.grain)} xLong={(k) => bucketLabel(k, range.grain, true)}
          series={[{ key: 'unresolved', label: 'Unresolved', color: C.brand, kind: 'line' }]} />
      </Card>

      <Grid cols="lg:grid-cols-3">
        <Card title="How old the backlog is" hint="Unresolved tickets by age and priority" className="lg:col-span-2" csvName={`backlog-age-${fileStem}`}
          table={{ head: ['Age', 'Urgent', 'High', 'Normal', 'Low'], rows: AGES.map((a, i) => [a.label, ...PRIOS.map((p) => ages[i].values[p])]) }}>
          <Chart label="Unresolved tickets by age and priority" points={ages} stacked height={230} empty="No unresolved tickets"
            xLabel={(k) => AGES.find((a) => a.key === k)!.label}
            series={PRIOS.map((p) => ({ key: p, label: PRIORITY_LABEL[p], color: PRIORITY_COLOR[p] }))} />
        </Card>
        <Card title="By status" hint="Right now">
          <BarList items={statuses} empty="No unresolved tickets" />
          <h3 className="mb-1 mt-4 text-xs font-medium text-zinc-500">By group</h3>
          <BarList items={groups} limit={6} empty="No unresolved tickets" />
        </Card>
      </Grid>

      <Grid>
        <Card title="Oldest unresolved" hint="Waiting the longest" csvName={`oldest-${fileStem}`}
          table={{ head: ['Ticket', 'Subject', 'Requester', 'Status', 'Priority', 'Agent', 'Created'], rows: data.oldest.map((t) => [`#${t.id}`, t.subject, t.requester, t.status, t.priority, t.assignee, t.created_at]) }}>
          <TicketList items={data.oldest} empty="No unresolved tickets" right={(t) => <span title={new Date(t.created_at).toLocaleString()}>{ago(t.created_at)}</span>} />
        </Card>
        <Card title="Reopened most" hint="In this period" csvName={`reopened-${fileStem}`}
          table={{ head: ['Ticket', 'Subject', 'Requester', 'Times reopened', 'Last reopened', 'Status', 'Agent'], rows: data.most_reopened.map((t) => [`#${t.id}`, t.subject, t.requester, t.reopens ?? 0, t.last_reopen ?? '', t.status, t.assignee]) }}>
          <TicketList items={data.most_reopened} empty="Nothing was reopened in this period" right={(t) => <span>{t.reopens}×</span>} />
        </Card>
      </Grid>
    </div>
  )
}

function TicketList({ items, empty, right }: { items: BacklogTicket[]; empty: string; right: (t: BacklogTicket) => React.ReactNode }) {
  if (!items.length) return <p className="py-6 text-center text-xs text-zinc-400">{empty}</p>
  return (
    <ul className="divide-y divide-zinc-100">
      {items.map((t) => (
        <li key={t.id} className="flex items-center gap-3 py-2 text-sm">
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: PRIORITY_COLOR[t.priority] }} title={PRIORITY_LABEL[t.priority as keyof typeof PRIORITY_LABEL]} />
          <div className="min-w-0 flex-1">
            <TicketLink id={t.id}><span className="block truncate font-medium">{t.subject || '(no subject)'}</span></TicketLink>
            <p className="truncate text-xs text-zinc-500">#{t.id} · {t.requester}{t.assignee ? ` · ${t.assignee}` : ' · nobody assigned'}</p>
          </div>
          <StatusPill s={t.status as never} />
          <span className="w-16 shrink-0 text-right text-xs tabular-nums text-zinc-500">{right(t)}</span>
        </li>
      ))}
    </ul>
  )
}

