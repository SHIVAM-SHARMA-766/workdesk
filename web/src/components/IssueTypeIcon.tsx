import { Bookmark, Bug, CheckSquare, Layers, Wrench } from 'lucide-react'
import type { IssueType } from '../lib/types'

const MAP = {
  task: { icon: CheckSquare, cls: 'text-sky-600', bg: 'bg-sky-100' },
  bug: { icon: Bug, cls: 'text-red-600', bg: 'bg-red-100' },
  story: { icon: Bookmark, cls: 'text-emerald-600', bg: 'bg-emerald-100' },
  epic: { icon: Layers, cls: 'text-violet-600', bg: 'bg-violet-100' },
  chore: { icon: Wrench, cls: 'text-zinc-500', bg: 'bg-zinc-200' },
}

export const ISSUE_TYPES: IssueType[] = ['task', 'bug', 'story', 'epic', 'chore']

// `badge` puts it on a small square of its colour.
export function IssueTypeIcon({ type, size = 14, badge }: { type: IssueType; size?: number; badge?: boolean }) {
  const { icon: Icon, cls, bg } = MAP[type] ?? MAP.task
  const icon = <Icon size={size} className={`shrink-0 ${cls}`} aria-label={type} />
  return badge ? <span className={`flex shrink-0 items-center justify-center rounded p-1 ${bg}`}>{icon}</span> : icon
}
