import { useQuery } from '@tanstack/react-query'
import { AlignLeft, Calendar, CheckSquare, ChevronDownSquare, Hash, ListChecks, Type as TypeIcon, type LucideIcon } from 'lucide-react'
import { get } from './api'
import type { FieldKind, TicketField } from './types'
import { fmtDate } from './format'

export const KINDS: { key: FieldKind; label: string; hint: string; icon: LucideIcon }[] = [
  { key: 'dropdown', label: 'Dropdown', hint: 'Pick one from a list', icon: ChevronDownSquare },
  { key: 'multi', label: 'Multi-select', hint: 'Pick several from a list', icon: ListChecks },
  { key: 'text', label: 'Single-line text', hint: 'Short text, up to 255 characters', icon: TypeIcon },
  { key: 'paragraph', label: 'Paragraph', hint: 'Longer text', icon: AlignLeft },
  { key: 'number', label: 'Number', hint: 'Amounts, counts, IDs', icon: Hash },
  { key: 'date', label: 'Date', hint: 'A calendar date', icon: Calendar },
  { key: 'checkbox', label: 'Checkbox', hint: 'Yes or no', icon: CheckSquare },
]
export const KIND_LABEL = Object.fromEntries(KINDS.map((k) => [k.key, k.label])) as Record<FieldKind, string>
export const KIND_ICON = Object.fromEntries(KINDS.map((k) => [k.key, k.icon])) as Record<FieldKind, LucideIcon>

// Every active ticket field, in order (shared cache with the settings page).
export function useFields(withArchived = false) {
  return useQuery({
    queryKey: ['ticket-fields', withArchived],
    queryFn: () => get<{ items: TicketField[] }>(`/api/ticket-fields${withArchived ? '?archived=1' : ''}`).then((r) => r.items),
    staleTime: 60_000,
  })
}

export const appliesTo = (f: TicketField, project: number | null) => f.project_ids === null || (project !== null && f.project_ids.includes(project))

export const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || v === false

// A value as people read it ("Production", "Web, API", "Yes", "1 Dec 2026").
export function fieldText(f: TicketField, v: unknown): string {
  if (isEmpty(v)) return ''
  switch (f.kind) {
    case 'dropdown': return f.choices.find((c) => c.id === v)?.label ?? ''
    case 'multi': return (v as string[]).map((id) => f.choices.find((c) => c.id === id)?.label).filter(Boolean).join(', ')
    case 'checkbox': return v ? 'Yes' : ''
    case 'date': return fmtDate(`${v}T00:00:00`, { day: 'numeric', month: 'short', year: 'numeric' })
    default: return String(v)
  }
}

export const sameValue = (a: unknown, b: unknown) => JSON.stringify(isEmpty(a) ? null : a) === JSON.stringify(isEmpty(b) ? null : b)
