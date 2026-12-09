import { useState } from 'react'
import { PRIORITY_LABEL } from '../tickets/shared'
import { BarList, C, Card, Chart, Heatmap, Kpi, PRIORITY_COLOR, type BarItem } from './charts'
import { bucketLabel, change, num } from './format'
import { Grid, useReport } from './Reports'
import type { Slice, VolumeReport } from './types'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export function VolumeTab({ data }: { data: VolumeReport }) {
  const { prevLabel, tickets, fileStem } = useReport()
  const { range } = data
  const days = data.series.length && range.grain === 'day' ? data.series.length : Math.max(1, Math.round((new Date(range.to).getTime() - new Date(range.from).getTime()) / 86400000) + 1)
  // Busiest weekday and hour from the heatmap.
  const byDay = data.heatmap.map((r) => r.reduce((a, b) => a + b, 0))
  const byHour = Array.from({ length: 24 }, (_, h) => data.heatmap.reduce((a, r) => a + r[h], 0))
  const topDay = byDay.indexOf(Math.max(...byDay)), topHour = byHour.indexOf(Math.max(...byHour))
  const hour = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })
  const typeFields = data.fields
  const [fieldId, setFieldId] = useState<number | null>(null)
  const field = typeFields.find((f) => f.field_id === fieldId) ?? typeFields[0]

  const rows = (s: Slice[], label: (x: Slice) => string = (x) => x.label) => s.map((x) => [label(x), x.count, x.open] as (string | number)[])
  const sub = (x: Slice) => (x.open ? `${x.open} open` : undefined)
  const created = { created: true }

  const mailboxes: BarItem[] = data.mailboxes.map((x) => ({ key: x.key, label: x.label, count: x.count, color: x.color, sub: sub(x), to: tickets({ mailbox: x.key }, created) }))
  const priorities: BarItem[] = data.priorities.map((x) => ({ key: x.key, label: PRIORITY_LABEL[x.key as keyof typeof PRIORITY_LABEL] ?? x.key, count: x.count, color: PRIORITY_COLOR[x.key], sub: sub(x), to: tickets({ priority: x.key }, created) }))
  const projects: BarItem[] = data.projects.map((x) => ({ key: x.key, label: x.label || 'No project', italic: !x.label, count: x.count, color: x.color || undefined, sub: sub(x), to: x.key !== '0' ? tickets({ projects: x.key }, created) : undefined }))
  const groups: BarItem[] = data.groups.map((x) => ({ key: x.key, label: x.label || 'Ungrouped', italic: !x.label, count: x.count, color: x.color || undefined, sub: sub(x), to: tickets({ groups: x.key === '0' ? 'none' : x.key }, created) }))
  const tags: BarItem[] = data.tags.map((x) => ({ key: x.key, label: x.label, count: x.count, color: x.color, sub: sub(x), to: tickets({ tag: x.key }, created) }))
  const customers: BarItem[] = data.customers.map((x) => ({ key: x.key, label: x.label, count: x.count, sub: x.label !== x.key ? x.key : undefined, to: tickets({ q: x.key }, created) }))
  const fieldItems: BarItem[] = (field?.slices ?? []).map((x) => ({ key: x.key, label: x.key === 'none' ? 'Not set' : x.label, italic: x.key === 'none', count: x.count, sub: sub(x), to: field ? tickets({ [`f${field.field_id}`]: x.key }, created) : undefined }))

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Tickets created" value={num(data.created)} delta={change(data.created, data.prev_created)} prevLabel={prevLabel} to={tickets({}, created)} />
        <Kpi label="Resolved" value={num(data.resolved)} sub={<span>{data.created ? `${Math.round((data.resolved / data.created) * 100)}% of created` : ''}</span>} />
        <Kpi label="Per day" value={(data.created / days).toFixed(data.created / days < 10 ? 1 : 0)} sub={<span>average over {days} day{days === 1 ? '' : 's'}</span>} />
        <Kpi label="Busiest time" value={data.created ? DAYS[topDay] : '—'} sub={data.created ? <span>most often around {hour(topHour)}</span> : undefined} />
      </div>

      <Card title="Tickets created and resolved" hint={`Per ${range.grain}`} csvName={`volume-${fileStem}`}
        table={{ head: ['Period', 'Created', 'Resolved'], rows: data.series.map((s) => [s.bucket, s.values.created ?? 0, s.values.resolved ?? 0]) }}>
        <Chart label="Tickets created and resolved over time" points={data.series.map((s) => ({ key: s.bucket, values: s.values }))} height={240}
          xLabel={(k) => bucketLabel(k, range.grain)} xLong={(k) => bucketLabel(k, range.grain, true)}
          series={[{ key: 'created', label: 'Created', color: C.brand }, { key: 'resolved', label: 'Resolved', color: C.resolved }]} />
      </Card>

      <Card title="When tickets arrive" hint="Tickets created, by weekday and hour (your time zone). Use it to plan who is on shift." csvName={`arrivals-${fileStem}`}
        table={{ head: ['Day', ...Array.from({ length: 24 }, (_, h) => `${h}:00`)], rows: data.heatmap.map((r, d) => [DAYS[d], ...r]) }}>
        <Heatmap data={data.heatmap} />
      </Card>

      <Grid cols="md:grid-cols-2 xl:grid-cols-3">
        <Card title="By mailbox" hint="Where the mail came in" csvName={`by-mailbox-${fileStem}`} table={{ head: ['Mailbox', 'Created', 'Still open'], rows: rows(data.mailboxes) }}>
          <BarList items={mailboxes} />
        </Card>
        <Card title="By priority" csvName={`by-priority-${fileStem}`} table={{ head: ['Priority', 'Created', 'Still open'], rows: rows(data.priorities) }}>
          <BarList items={priorities} />
        </Card>
        {field && (
          <Card title={`By ${field.label.toLowerCase()}`} csvName={`by-${field.label.toLowerCase().replace(/\W+/g, '-')}-${fileStem}`}
            table={{ head: [field.label, 'Created', 'Still open'], rows: field.slices.map((x) => [x.key === 'none' ? 'Not set' : x.label, x.count, x.open]) }}
            actions={typeFields.length > 1 && (
              <select className="rounded-md border border-zinc-200 bg-white py-0.5 pl-2 pr-7 text-xs" aria-label="Break down by field" value={field.field_id} onChange={(e) => setFieldId(Number(e.target.value))}>
                {typeFields.map((f) => <option key={f.field_id} value={f.field_id}>{f.label}</option>)}
              </select>
            )}>
            <BarList items={fieldItems} />
          </Card>
        )}
        <Card title="By project" csvName={`by-project-${fileStem}`} table={{ head: ['Project', 'Created', 'Still open'], rows: rows(data.projects, (x) => x.label || 'No project') }}>
          <BarList items={projects} />
        </Card>
        <Card title="By group" csvName={`by-group-${fileStem}`} table={{ head: ['Group', 'Created', 'Still open'], rows: rows(data.groups, (x) => x.label || 'Ungrouped') }}>
          <BarList items={groups} />
        </Card>
        <Card title="Top tags" hint="Tickets can carry several tags" csvName={`by-tag-${fileStem}`} table={{ head: ['Tag', 'Tickets', 'Still open'], rows: rows(data.tags) }}>
          <BarList items={tags} empty="No tagged tickets in this period" total={data.created} />
        </Card>
        <Card title="Top customers" hint="Who wrote in most" className="md:col-span-2 xl:col-span-1" csvName={`top-customers-${fileStem}`}
          table={{ head: ['Customer', 'Email', 'Tickets', 'Still open'], rows: data.customers.map((x) => [x.label, x.key, x.count, x.open]) }}>
          <BarList items={customers} total={data.created} />
        </Card>
      </Grid>
    </div>
  )
}
