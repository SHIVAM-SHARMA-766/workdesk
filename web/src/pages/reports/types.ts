// Shapes returned by GET /api/reports/{name}. Durations are minutes.

export type Grain = 'day' | 'week' | 'month'
export type RangeInfo = { from: string; to: string; prev_from: string; prev_to: string; grain: Grain; tz: string }
export type TimeStat = { n: number; median: number | null; avg: number | null; p90: number | null }
export type SLACounts = {
  with_policy: number; resp_met: number; resp_breached: number; resp_pending: number
  res_met: number; res_breached: number; res_pending: number
}
export type PeriodStats = {
  created: number; resolved: number; reopened: number; replies: number; notes: number
  first_response: TimeStat; resolution: TimeStat; awaiting_reply: number; sla: SLACounts
}
export type NowStats = {
  unresolved: number; new: number; open: number; pending: number; snoozed: number; unassigned: number
  overdue: number; response_overdue: number; resolution_overdue: number; urgent_high: number
}
export type SeriesPoint = { bucket: string; values: Record<string, number | null> }
export type Slice = { key: string; label: string; color?: string; count: number; open: number }
export type Dist = { key: string; count: number }

export type OverviewReport = { range: RangeInfo; current: PeriodStats; previous: PeriodStats; now: NowStats; series: SeriesPoint[] }
export type FieldBreakdown = { field_id: number; label: string; type: boolean; slices: Slice[] }
export type VolumeReport = {
  range: RangeInfo; created: number; prev_created: number; resolved: number; series: SeriesPoint[]; heatmap: number[][]
  mailboxes: Slice[]; priorities: Slice[]; projects: Slice[]; groups: Slice[]; fields: FieldBreakdown[]; tags: Slice[]; customers: Slice[]
}
export type PriorityTimes = { priority: string; created: number; first_response: number | null; resolved: number; resolution: number | null }
export type TimesReport = {
  range: RangeInfo; current: PeriodStats; previous: PeriodStats; first_dist: Dist[]; res_dist: Dist[]; series: SeriesPoint[]
  by_priority: PriorityTimes[]; one_touch: number; no_reply: number; replies_avg: number | null
}
export type SLARow = { key: string; label: string; sla: SLACounts }
export type SLAReport = {
  range: RangeInfo; current: PeriodStats; previous: PeriodStats; now: NowStats; no_policy: number; series: SeriesPoint[]
  by_policy: SLARow[]; by_priority: SLARow[]
}
export type AgentRow = {
  id: number; name: string; active: boolean; open: number; pending: number; snoozed: number; overdue: number; hot: number
  assigned: number; resolved: number; res_median: number | null; res_breached: number; res_in_sla: number
  replies: number; notes: number; first_replies: number; fr_median: number | null
}
export type GroupRow = {
  id: number; name: string; project?: string; color: string; unresolved: number; created: number; resolved: number
  fr_median: number | null; res_median: number | null; sla_met: number; sla_missed: number
}
export type AgentsReport = { range: RangeInfo; agents: AgentRow[]; teams: GroupRow[]; groups: GroupRow[] }
export type AgeCell = { age: string; priority: string; count: number }
export type BacklogTicket = {
  id: number; subject: string; requester: string; status: string; priority: string; assignee: string; created_at: string
  reopens?: number; last_reopen?: string
}
export type BacklogReport = {
  range: RangeInfo; now: NowStats; ages: AgeCell[]; groups: Slice[]; oldest: BacklogTicket[]; series: SeriesPoint[]
  reopened: number; resolved: number; most_reopened: BacklogTicket[]
}
