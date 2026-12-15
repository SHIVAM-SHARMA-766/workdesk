import { AlertTriangle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAccess } from '../../lib/access'
import { PRIORITY_LABEL } from '../tickets/shared'
import { C, Card, Chart, Delta, Meter, SortTable } from './charts'
import { bucketLabel, change, num, pct } from './format'
import { slaRate } from './OverviewTab'
import { Grid, useReport } from './Reports'
import type { SLACounts, SLAReport, SLARow } from './types'

export function SlaTab({ data }: { data: SLAReport }) {
  const { prevLabel, tickets, fileStem } = useReport()
  const { isAdmin } = useAccess()
  const { current: c, previous: p, now, range } = data
  const s = c.sla
  const created = { created: true }
  const xl = (k: string) => bucketLabel(k, range.grain), xLong = (k: string) => bucketLabel(k, range.grain, true)
  const pts = data.series.map((x) => ({ key: x.bucket, values: x.values }))
  const rate = (r: SLACounts, k: 'resp' | 'res') => { const met = k === 'resp' ? r.resp_met : r.res_met, miss = k === 'resp' ? r.resp_breached : r.res_breached; return pct(met, met + miss) }
  const tableRows = (rows: SLARow[], label: (r: SLARow) => string) => rows.map((r) => [label(r), r.sla.with_policy, r.sla.resp_met, r.sla.resp_breached, rate(r.sla, 'resp'), r.sla.res_met, r.sla.res_breached, rate(r.sla, 'res')])
  const head = ['', 'Tickets', 'Response met', 'Response missed', 'Response met %', 'Resolution met', 'Resolution missed', 'Resolution met %']
  const cols = (label: string, render: (r: SLARow) => React.ReactNode) => [
    { key: 'label', label, align: 'left' as const, value: (r: SLARow) => r.label, render },
    { key: 'n', label: 'Tickets', value: (r: SLARow) => r.sla.with_policy },
    { key: 'rr', label: 'Response met', value: (r: SLARow) => { const t = r.sla.resp_met + r.sla.resp_breached; return t ? r.sla.resp_met / t : null }, render: (r: SLARow) => <Rate met={r.sla.resp_met} missed={r.sla.resp_breached} /> },
    { key: 'rm', label: 'Missed', value: (r: SLARow) => r.sla.resp_breached },
    { key: 'sr', label: 'Resolution met', value: (r: SLARow) => { const t = r.sla.res_met + r.sla.res_breached; return t ? r.sla.res_met / t : null }, render: (r: SLARow) => <Rate met={r.sla.res_met} missed={r.sla.res_breached} /> },
    { key: 'sm', label: 'Missed', value: (r: SLARow) => r.sla.res_breached },
  ]

  if (s.with_policy === 0 && data.no_policy > 0) {
    return (
      <div className="card p-8 text-center">
        <p className="text-sm font-medium text-zinc-900">No ticket in this period had an SLA policy</p>
        <p className="mt-1 text-sm text-zinc-500">{num(data.no_policy)} tickets were created without targets.</p>
        {isAdmin && <Link to="/settings/sla-policies" className="btn-primary mt-4 inline-flex">Set up SLA policies</Link>}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <Grid>
        <Target title="First response target" met={s.resp_met} missed={s.resp_breached} pending={s.resp_pending}
          rate={slaRate(s, 'resp')} prev={slaRate(p.sla, 'resp')} prevLabel={prevLabel}
          missedTo={tickets({ due: 'breached' }, created)} />
        <Target title="Resolution target" met={s.res_met} missed={s.res_breached} pending={s.res_pending}
          rate={slaRate(s, 'res')} prev={slaRate(p.sla, 'res')} prevLabel={prevLabel}
          missedTo={tickets({ due: 'breached' }, created)} />
      </Grid>

      <div className="card flex flex-wrap items-center gap-x-6 gap-y-2 p-4 text-sm">
        <span className="font-medium text-zinc-900">Right now</span>
        <Link to={tickets({ due: 'response_overdue' })} className="inline-flex items-center gap-1.5 hover:underline">
          <AlertTriangle size={14} className={now.response_overdue ? 'text-red-500' : 'text-zinc-400'} />Response overdue <b className="tabular-nums">{num(now.response_overdue)}</b>
        </Link>
        <Link to={tickets({ due: 'resolution_overdue' })} className="inline-flex items-center gap-1.5 hover:underline">
          <AlertTriangle size={14} className={now.resolution_overdue ? 'text-red-500' : 'text-zinc-400'} />Resolution overdue <b className="tabular-nums">{num(now.resolution_overdue)}</b>
        </Link>
        {data.no_policy > 0 && (
          <Link to={tickets({ due: 'none' }, created)} className="ml-auto text-xs text-zinc-500 hover:underline">{num(data.no_policy)} tickets in this period had no SLA policy</Link>
        )}
      </div>

      <Grid>
        <Card title="First response target over time" hint={`Tickets created per ${range.grain}`} csvName={`sla-response-trend-${fileStem}`}
          table={{ head: ['Period', 'Met', 'Missed'], rows: data.series.map((x) => [x.bucket, x.values.resp_met ?? 0, x.values.resp_breached ?? 0]) }}>
          <Chart label="First response target met and missed over time" points={pts} xLabel={xl} xLong={xLong} stacked
            series={[{ key: 'resp_met', label: 'Met', color: C.resolved }, { key: 'resp_breached', label: 'Missed', color: C.red }]} />
        </Card>
        <Card title="Resolution target over time" hint={`Tickets created per ${range.grain}`} csvName={`sla-resolution-trend-${fileStem}`}
          table={{ head: ['Period', 'Met', 'Missed'], rows: data.series.map((x) => [x.bucket, x.values.res_met ?? 0, x.values.res_breached ?? 0]) }}>
          <Chart label="Resolution target met and missed over time" points={pts} xLabel={xl} xLong={xLong} stacked
            series={[{ key: 'res_met', label: 'Met', color: C.resolved }, { key: 'res_breached', label: 'Missed', color: C.red }]} />
        </Card>
      </Grid>

      <Card title="By policy" csvName={`sla-by-policy-${fileStem}`} table={{ head: ['Policy', ...head.slice(1)], rows: tableRows(data.by_policy, (r) => r.label) }}>
        <SortTable<SLARow> label="SLA by policy" rows={data.by_policy} rowKey={(r) => r.key} initial="n"
          cols={cols('Policy', (r) => isAdmin ? <Link to={`/settings/sla-policies/${r.key}`} className="hover:text-brand-700 hover:underline">{r.label}</Link> : r.label)} />
      </Card>
      <Card title="By priority" csvName={`sla-by-priority-${fileStem}`} table={{ head: ['Priority', ...head.slice(1)], rows: tableRows(data.by_priority, (r) => PRIORITY_LABEL[r.key as keyof typeof PRIORITY_LABEL] ?? r.key) }}>
        <SortTable<SLARow> label="SLA by priority" rows={data.by_priority.filter((r) => r.sla.with_policy > 0)} rowKey={(r) => r.key} initial="order"
          cols={[{ ...cols('Priority', () => null)[0], key: 'order', value: (r) => -['urgent', 'high', 'normal', 'low'].indexOf(r.key), render: (r) => PRIORITY_LABEL[r.key as keyof typeof PRIORITY_LABEL] ?? r.key }, ...cols('', () => null).slice(1)]} />
      </Card>
    </div>
  )
}

function Rate({ met, missed }: { met: number; missed: number }) {
  const t = met + missed
  if (!t) return <span className="text-zinc-400">—</span>
  const r = met / t
  return <span className={`font-medium ${r >= 0.9 ? 'text-emerald-700' : r >= 0.75 ? 'text-amber-700' : 'text-red-600'}`}>{Math.round(r * 100)}%</span>
}

function Target({ title, met, missed, pending, rate, prev, prevLabel, missedTo }: {
  title: string; met: number; missed: number; pending: number; rate: number | null; prev: number | null; prevLabel: string; missedTo: string
}) {
  const total = met + missed + pending
  return (
    <section className="card p-4" aria-label={title}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900">{title}</h2>
          <p className="mt-0.5 text-xs text-zinc-500">Tickets created in this period with an SLA policy</p>
        </div>
        <div className="text-right">
          <p className={`text-3xl font-semibold tabular-nums ${rate == null ? 'text-zinc-400' : rate >= 0.9 ? 'text-emerald-700' : rate >= 0.75 ? 'text-amber-600' : 'text-red-600'}`}>
            {rate == null ? '—' : `${Math.round(rate * 100)}%`}
          </p>
          <p className="text-xs text-zinc-500">met{rate != null && prev != null && change(rate, prev) != null && <> · <Delta d={change(rate, prev)} better="up" prevLabel={prevLabel} /></>}</p>
        </div>
      </div>
      <div className="mt-4">
        <Meter total={total} parts={[
          { label: 'Met', value: met, color: C.resolved },
          { label: 'Missed', value: missed, color: C.red, to: missed ? missedTo : undefined },
          { label: 'Not due yet', value: pending, color: '#d4d4d8' },
        ]} />
      </div>
    </section>
  )
}
