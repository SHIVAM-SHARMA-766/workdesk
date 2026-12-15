import { AlertTriangle, Clock, Inbox, UserX } from 'lucide-react'
import { Link } from 'react-router-dom'
import { C, Card, Chart, Kpi } from './charts'
import { bucketLabel, change, dur, num, pct, ratio } from './format'
import { useReport } from './Reports'
import type { OverviewReport, SLACounts } from './types'

export const slaRate = (s: SLACounts, kind: 'resp' | 'res') => {
  const met = kind === 'resp' ? s.resp_met : s.res_met, missed = kind === 'resp' ? s.resp_breached : s.res_breached
  return ratio(met, met + missed)
}

export function OverviewTab({ data }: { data: OverviewReport }) {
  const { prevLabel, tickets, fileStem } = useReport()
  const { current: c, previous: p, now, range } = data
  const respRate = slaRate(c.sla, 'resp'), prevResp = slaRate(p.sla, 'resp')
  const resRate = slaRate(c.sla, 'res'), prevRes = slaRate(p.sla, 'res')
  const points = data.series.map((s) => ({ key: s.bucket, values: s.values }))
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Tickets created" value={num(c.created)} delta={change(c.created, p.created)} prevLabel={prevLabel} to={tickets({}, { created: true })}
          hint="New conversations started in this period" />
        <Kpi label="Resolved" value={num(c.resolved)} delta={change(c.resolved, p.resolved)} better="up" prevLabel={prevLabel}
          hint="Tickets moved to resolved or closed in this period (each counted once)" />
        <Kpi label="First response" value={dur(c.first_response.median)} delta={change(c.first_response.median, p.first_response.median)} better="down" prevLabel={prevLabel}
          sub={<span>median</span>} hint="From the customer's first message to the first reply sent to them; auto-acknowledgements do not count" />
        <Kpi label="Resolution time" value={dur(c.resolution.median)} delta={change(c.resolution.median, p.resolution.median)} better="down" prevLabel={prevLabel}
          sub={<span>median</span>} hint="From creation to resolved, for tickets resolved in this period" />
        <Kpi label="Response SLA met" value={respRate == null ? '—' : pct(c.sla.resp_met, c.sla.resp_met + c.sla.resp_breached)}
          delta={respRate == null || prevResp == null ? null : change(respRate, prevResp)} better="up" prevLabel={prevLabel}
          sub={<span>{num(c.sla.resp_breached)} missed</span>} hint="Of tickets created in this period with an SLA policy, how many got their first reply in time" />
        <Kpi label="Reopened" value={num(c.reopened)} delta={change(c.reopened, p.reopened)} better="down" prevLabel={prevLabel}
          sub={<span>{c.resolved ? pct(c.reopened, c.resolved) : '—'} of resolved</span>} hint="Tickets that went back to open after being resolved or closed" />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Created and resolved" hint={`Per ${range.grain}`} className="lg:col-span-2" csvName={`created-resolved-${fileStem}`}
          table={{ head: [range.grain === 'day' ? 'Day' : range.grain === 'week' ? 'Week of' : 'Month', 'Created', 'Resolved'], rows: data.series.map((s) => [s.bucket, s.values.created ?? 0, s.values.resolved ?? 0]) }}>
          <Chart label="Tickets created and resolved over time" points={points} xLabel={(k) => bucketLabel(k, range.grain)} xLong={(k) => bucketLabel(k, range.grain, true)} height={260}
            series={[{ key: 'created', label: 'Created', color: C.brand }, { key: 'resolved', label: 'Resolved', color: C.resolved }]} />
        </Card>

        <Card title="Right now" hint="The queue as it stands, with these filters">
          <Link to={tickets({ status: 'new,open,pending,snoozed' })} className="group block">
            <p className="text-3xl font-semibold tabular-nums group-hover:text-brand-700">{num(now.unresolved)}</p>
            <p className="text-xs text-zinc-500">unresolved tickets</p>
          </Link>
          <ul className="mt-3 space-y-1 text-sm">
            <NowRow icon={<Inbox size={14} />} label="New or open" value={now.new + now.open} to={tickets({ status: 'new,open' })} />
            <NowRow icon={<Clock size={14} />} label="Waiting on the customer" value={now.pending} to={tickets({ status: 'pending' })} />
            <NowRow icon={<Clock size={14} />} label="Snoozed" value={now.snoozed} to={tickets({ status: 'snoozed' })} />
            <NowRow icon={<UserX size={14} />} label="Nobody assigned" value={now.unassigned} to={tickets({ status: 'new,open,pending', assignee: 'none' })} warn={now.unassigned > 0} />
            <NowRow icon={<AlertTriangle size={14} />} label="Overdue" value={now.overdue} to={tickets({ due: 'overdue' })} warn={now.overdue > 0} />
            <NowRow icon={<AlertTriangle size={14} />} label="Urgent or high, unresolved" value={now.urgent_high} to={tickets({ status: 'new,open,pending,snoozed', priority: 'urgent,high' })} />
          </ul>
        </Card>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Kpi label="Replies sent" value={num(c.replies)} delta={change(c.replies, p.replies)} prevLabel={prevLabel} hint="Emails sent to customers from tickets" />
        <Kpi label="Private notes" value={num(c.notes)} delta={change(c.notes, p.notes)} prevLabel={prevLabel} />
        <Kpi label="Resolution SLA met" value={resRate == null ? '—' : pct(c.sla.res_met, c.sla.res_met + c.sla.res_breached)}
          delta={resRate == null || prevRes == null ? null : change(resRate, prevRes)} better="up" prevLabel={prevLabel} sub={<span>{num(c.sla.res_breached)} missed</span>} />
        <Kpi label="Still waiting for a first reply" value={num(c.awaiting_reply)} hint="Customer tickets created in this period that nobody has answered yet"
          to={c.awaiting_reply ? tickets({ status: 'new,open', sort: 'created' }, { created: true }) : undefined} />
      </div>
    </div>
  )
}

function NowRow({ icon, label, value, to, warn }: { icon: React.ReactNode; label: string; value: number; to: string; warn?: boolean }) {
  return (
    <li>
      <Link to={to} className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-zinc-50">
        <span className={warn ? 'text-red-500' : 'text-zinc-400'}>{icon}</span>
        <span className="flex-1 text-zinc-700">{label}</span>
        <span className={`font-medium tabular-nums ${warn ? 'text-red-600' : 'text-zinc-900'}`}>{num(value)}</span>
      </Link>
    </li>
  )
}
