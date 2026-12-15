import { PRIORITY_LABEL } from '../tickets/shared'
import { BarList, C, Card, Chart, Kpi, PRIORITY_COLOR, SortTable, type BarItem } from './charts'
import { bucketLabel, change, dur, hours, num, pct } from './format'
import { Grid, useReport } from './Reports'
import type { Dist, PriorityTimes, TimesReport } from './types'

const FIRST_LABEL: Record<string, string> = {
  lt1h: 'Under 1 hour', '1to4h': '1 – 4 hours', '4to8h': '4 – 8 hours', '8to24h': '8 – 24 hours', '1to3d': '1 – 3 days', gt3d: 'Over 3 days',
}
const RES_LABEL: Record<string, string> = {
  lt4h: 'Under 4 hours', '4to24h': '4 – 24 hours', '1to3d': '1 – 3 days', '3to7d': '3 – 7 days', '7to30d': '7 – 30 days', gt30d: 'Over 30 days',
}
// Faster buckets in green, slower in amber/red.
const SHADES = ['#10b981', '#34d399', '#a3e635', '#f59e0b', '#f97316', '#dc2626']

export function TimesTab({ data }: { data: TimesReport }) {
  const { prevLabel, fileStem } = useReport()
  const { current: c, previous: p, range } = data
  const dist = (d: Dist[], labels: Record<string, string>): BarItem[] => d.every((x) => !x.count) ? [] : d.map((x, i) => ({ key: x.key, label: labels[x.key], count: x.count, color: SHADES[i] }))
  const replied = c.resolved - data.no_reply
  const xl = (k: string) => bucketLabel(k, range.grain), xLong = (k: string) => bucketLabel(k, range.grain, true)
  const pts = (key: string) => data.series.map((s) => ({ key: s.bucket, values: { [key]: s.values[key] } }))

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Kpi label="First response · median" value={dur(c.first_response.median)} delta={change(c.first_response.median, p.first_response.median)} better="down" prevLabel={prevLabel}
          sub={<span>{num(c.first_response.n)} answered</span>} hint="From the customer's first message to the first reply sent to them, for tickets created in this period" />
        <Kpi label="First response · average / 90%" value={<span>{dur(c.first_response.avg)}<span className="text-base font-normal text-zinc-400"> / {dur(c.first_response.p90)}</span></span>}
          hint="Average, and the time within which 9 in 10 tickets got a first reply" sub={c.awaiting_reply ? <span className="text-amber-700">{c.awaiting_reply} still waiting</span> : undefined} />
        <Kpi label="Resolution · median" value={dur(c.resolution.median)} delta={change(c.resolution.median, p.resolution.median)} better="down" prevLabel={prevLabel}
          sub={<span>{num(c.resolved)} resolved</span>} hint="From creation to resolved, for tickets resolved in this period" />
        <Kpi label="Resolution · average / 90%" value={<span>{dur(c.resolution.avg)}<span className="text-base font-normal text-zinc-400"> / {dur(c.resolution.p90)}</span></span>} />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Kpi label="Resolved on the first reply" value={replied > 0 ? pct(data.one_touch, replied) : '—'} sub={<span>{num(data.one_touch)} of {num(replied)}</span>}
          hint="Resolved tickets that needed exactly one reply" better="up" />
        <Kpi label="Replies per resolved ticket" value={data.replies_avg == null ? '—' : data.replies_avg.toFixed(1)} hint="Average replies sent before resolving (tickets with at least one reply)" />
        <Kpi label="Resolved without a reply" value={num(data.no_reply)} hint="Closed without writing back: spam that slipped through, duplicates, automatic closes" />
        <Kpi label="Reopened" value={num(c.reopened)} delta={change(c.reopened, p.reopened)} better="down" prevLabel={prevLabel} />
      </div>

      <Grid>
        <Card title="How long the first reply took" hint="Tickets created in this period" csvName={`first-response-spread-${fileStem}`}
          table={{ head: ['Time to first reply', 'Tickets'], rows: data.first_dist.map((x) => [FIRST_LABEL[x.key], x.count]) }}>
          <BarList items={dist(data.first_dist, FIRST_LABEL)} limit={6} empty="No replies in this period" />
        </Card>
        <Card title="How long resolving took" hint="Tickets resolved in this period" csvName={`resolution-spread-${fileStem}`}
          table={{ head: ['Time to resolve', 'Tickets'], rows: data.res_dist.map((x) => [RES_LABEL[x.key], x.count]) }}>
          <BarList items={dist(data.res_dist, RES_LABEL)} limit={6} empty="Nothing resolved in this period" />
        </Card>
        <Card title="First response over time" hint={`Median per ${range.grain}`} csvName={`first-response-trend-${fileStem}`}
          table={{ head: ['Period', 'Median first response (hours)'], rows: data.series.map((s) => [s.bucket, hours(s.values.first_response)]) }}>
          <Chart label="Median first response over time" points={pts('first_response')} xLabel={xl} xLong={xLong} format={dur} unit="minutes" empty="No replies in this period"
            series={[{ key: 'first_response', label: 'Median first response', color: C.brand, kind: 'line' }]} />
        </Card>
        <Card title="Resolution time over time" hint={`Median per ${range.grain}`} csvName={`resolution-trend-${fileStem}`}
          table={{ head: ['Period', 'Median resolution (hours)'], rows: data.series.map((s) => [s.bucket, hours(s.values.resolution)]) }}>
          <Chart label="Median resolution time over time" points={pts('resolution')} xLabel={xl} xLong={xLong} format={dur} unit="minutes" empty="Nothing resolved in this period"
            series={[{ key: 'resolution', label: 'Median resolution', color: C.resolved, kind: 'line' }]} />
        </Card>
      </Grid>

      <Card title="By priority" hint="Medians" csvName={`times-by-priority-${fileStem}`}
        table={{ head: ['Priority', 'Created', 'Median first response (hours)', 'Resolved', 'Median resolution (hours)'], rows: data.by_priority.map((x) => [PRIORITY_LABEL[x.priority as keyof typeof PRIORITY_LABEL], x.created, hours(x.first_response), x.resolved, hours(x.resolution)]) }}>
        <SortTable<PriorityTimes> label="Response and resolution by priority" rows={data.by_priority} rowKey={(r) => r.priority} initial="order"
          cols={[
            { key: 'order', label: 'Priority', align: 'left', value: (r) => -['urgent', 'high', 'normal', 'low'].indexOf(r.priority),
              render: (r) => <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: PRIORITY_COLOR[r.priority] }} />{PRIORITY_LABEL[r.priority as keyof typeof PRIORITY_LABEL]}</span> },
            { key: 'created', label: 'Created', value: (r) => r.created },
            { key: 'fr', label: 'First response', value: (r) => r.first_response, render: (r) => dur(r.first_response) },
            { key: 'resolved', label: 'Resolved', value: (r) => r.resolved },
            { key: 'res', label: 'Resolution', value: (r) => r.resolution, render: (r) => dur(r.resolution) },
          ]} />
      </Card>
    </div>
  )
}
