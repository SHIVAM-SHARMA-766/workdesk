import { Bookmark, Bug, CheckSquare, Layers, Wrench } from 'lucide-react'
import type { IssueType } from '../lib/types'

const MAP = {
  task: { icon: CheckSquare, cls: 'text-sky-600' },
  bug: { icon: Bug, cls: 'text-red-600' },
  story: { icon: Bookmark, cls: 'text-emerald-600' },
  epic: { icon: Layers, cls: 'text-violet-600' },
  chore: { icon: Wrench, cls: 'text-zinc-500' },
}

export const ISSUE_TYPES: IssueType[] = ['task', 'bug', 'story', 'epic', 'chore']

export function IssueTypeIcon({ type, size = 14 }: { type: IssueType; size?: number }) {
  const { icon: Icon, cls } = MAP[type] ?? MAP.task
  return <Icon size={size} className={`shrink-0 ${cls}`} aria-label={type} />
}

export const PRIORITY_DOT: Record<string, string> = {
  urgent: 'bg-red-600', high: 'bg-amber-500', normal: 'bg-zinc-300 dark:bg-zinc-600', low: 'bg-zinc-200 dark:bg-zinc-700',
}
