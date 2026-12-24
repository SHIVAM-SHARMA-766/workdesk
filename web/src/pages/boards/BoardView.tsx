import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckSquare, ChevronLeft, ChevronRight, Layers, ListTree, Plus } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type FormEvent } from 'react'
import { IssueTypeIcon } from '../../components/IssueTypeIcon'
import { post } from '../../lib/api'
import { initials } from '../../lib/format'
import { usePhone } from '../../lib/media'
import type { Board, BoardColumn, Issue } from '../../lib/types'
import { columnTones, DueTag } from '../tasks/colors'
import { fmtPoints, PointsBadge } from '../tasks/TaskSections'
import { PRIORITY_DOT } from '../tickets/shared'

type OpenFn = (is: Issue, e?: { ctrlKey: boolean; metaKey: boolean }) => void

// Kanban with native HTML5 drag and drop. A drop computes the cards above and
// below the drop point and sends them as after_id/before_id; the server
// assigns a fractional position between them.
export function BoardView({ board, queryKey, onOpen, epic, selected }: { board: Board; queryKey: unknown[]; onOpen: OpenFn; epic?: string; selected?: string }) {
  const qc = useQueryClient()
  const [dragId, setDragId] = useState<number | null>(null)
  const [drop, setDrop] = useState<{ col: number; index: number } | null>(null)
  const [wipWarn, setWipWarn] = useState<string | null>(null)
  const byCol = new Map<number, Issue[]>()
  for (const c of board.columns) byCol.set(c.id, [])
  for (const i of board.issues) byCol.get(i.column_id)?.push(i)

  const move = useMutation({
    mutationFn: ({ id, ...body }: { id: number; column_id: number; after_id: number; before_id: number }) =>
      post<{ wip_exceeded: boolean }>(`/api/issues/${id}/move`, body),
    onSuccess: (r, v) => {
      const col = board.columns.find((c) => c.id === v.column_id)
      setWipWarn(r.wip_exceeded && col ? `${col.name} is over its WIP limit of ${col.wip_limit}.` : null)
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['board', board.project.id] }),
  })

  // Index of the gap under the pointer, computed from the DOM so a drop never
  // depends on a dragover state update having rendered yet.
  const indexAt = (e: DragEvent) => {
    const cards = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[data-card]')]
    for (let i = 0; i < cards.length; i++) {
      const r = cards[i].getBoundingClientRect()
      if (e.clientY < r.top + r.height / 2) return i
    }
    return cards.length
  }

  const onDragOver = (e: DragEvent, col: BoardColumn) => {
    e.preventDefault()
    const index = indexAt(e)
    if (drop?.col !== col.id || drop.index !== index) setDrop({ col: col.id, index })
  }

  const onDrop = (e: DragEvent, col: BoardColumn) => {
    e.preventDefault()
    const id = dragId ?? Number(e.dataTransfer.getData('text/plain'))
    if (!id) return
    const list = (byCol.get(col.id) ?? [])
    const without = list.filter((i) => i.id !== id)
    // index is computed against the rendered list (which still contains the dragged card)
    const draggedIdx = list.findIndex((i) => i.id === id)
    let idx = indexAt(e)
    if (draggedIdx !== -1 && draggedIdx < idx) idx -= 1
    const after = without[idx - 1]
    const before = without[idx]
    const same = draggedIdx !== -1 && draggedIdx === idx
    setDragId(null)
    setDrop(null)
    if (same) return
    // Optimistic: move the card in the cached board right away.
    qc.setQueryData<Board>(queryKey, (old) => old && {
      ...old, issues: reorder(old.issues, id, col.id, after?.id, before?.id),
    })
    move.mutate({ id, column_id: col.id, after_id: after?.id ?? 0, before_id: before?.id ?? 0 })
  }

  // The open task's card stays in sight as its panels take room from the board.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = root.current
    if (!el || !selected) return
    const show = () => el.querySelector(`[data-task="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const ro = new ResizeObserver(show) // also runs once at the start
    ro.observe(el)
    return () => ro.disconnect()
  }, [selected])

  // Which columns are out of sight, and (phones) which one is in front.
  const scroller = useRef<HTMLDivElement>(null)
  const phone = usePhone()
  const [view, setView] = useState<{ left: string[]; right: string[]; front: number }>({ left: [], right: [], front: 0 })
  const look = () => {
    const el = scroller.current
    if (!el) return
    const box = el.getBoundingClientRect()
    const left: string[] = [], right: string[] = []
    let front = 0, best = Infinity
    for (const c of el.querySelectorAll<HTMLElement>('[data-column]')) {
      const r = c.getBoundingClientRect()
      const mid = r.left + r.width / 2
      if (mid < box.left) left.push(c.dataset.name ?? '')
      else if (mid > box.right) right.push(c.dataset.name ?? '')
      const off = Math.abs(mid - (box.left + box.width / 2))
      if (off < best) { best = off; front = Number(c.dataset.column) }
    }
    setView((v) => (v.front === front && v.left.join('\n') === left.join('\n') && v.right.join('\n') === right.join('\n') ? v : { left, right, front }))
  }
  const tones = columnTones(board.columns)
  const columnsKey = board.columns.map((c) => `${c.id}:${c.name}`).join('|')
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    look()
    const ro = new ResizeObserver(look)
    ro.observe(el)
    return () => ro.disconnect()
  }, [columnsKey])
  const showColumn = (id: number, behavior: ScrollBehavior = 'smooth') =>
    scroller.current?.querySelector(`[data-column="${id}"]`)?.scrollIntoView({ behavior, inline: 'center', block: 'nearest' })
  // A phone shows one column at a time: start at the first with work in it,
  // not at an empty one.
  useLayoutEffect(() => {
    if (!phone || selected) return
    const has = (c: BoardColumn) => board.issues.some((i) => i.column_id === c.id)
    const first = board.columns.find((c) => c.category !== 'done' && has(c)) ?? board.columns.find(has)
    if (first) showColumn(first.id, 'auto')
  }, [phone]) // eslint-disable-line react-hooks/exhaustive-deps
  // The strip keeps the column in front in sight, without moving the page.
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = strip.current, b = el?.querySelector<HTMLElement>('[aria-current=true]')
    if (el && b) el.scrollTo({ left: b.offsetLeft - (el.clientWidth - b.offsetWidth) / 2, behavior: 'smooth' })
  }, [view.front])

  return (
    <div ref={root} className="flex h-full flex-col">
      <div ref={strip} className="relative flex shrink-0 gap-1 overflow-x-auto border-b border-zinc-200 px-3 py-2 [scrollbar-width:none] md:hidden" role="group" aria-label="Columns">
        {board.columns.map((c) => {
          const n = byCol.get(c.id)?.length ?? 0
          const on = view.front === c.id
          const over = !!c.wip_limit && n > c.wip_limit
          return (
            <button key={c.id} onClick={() => showColumn(c.id)} aria-current={on} aria-label={`${c.name}, ${n} task${n === 1 ? '' : 's'}${over ? ', over its limit' : ''}`}
              className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-sm ${on ? 'bg-brand-50 font-medium text-brand-700' : 'text-zinc-600'}`}>
              <span className={`h-2 w-2 rounded-full ${tones.get(c.id)!.dot}`} aria-hidden />{c.name}<span className={`text-xs tabular-nums ${over ? 'font-semibold text-red-700' : on ? 'text-brand-600' : 'text-zinc-500'}`}>{n}</span>
            </button>
          )
        })}
      </div>
      {wipWarn && (
        <div className="mx-3 mt-3 rounded-md bg-amber-50 md:mx-4 px-3 py-2 text-sm text-amber-900">
          {wipWarn} <button className="ml-2 underline" onClick={() => setWipWarn(null)}>Dismiss</button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1">
        <div ref={scroller} onScroll={look} className="flex min-w-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto p-3 md:snap-none md:p-4">
          {board.columns.map((col) => {
            const cards = byCol.get(col.id) ?? []
            const over = !!col.wip_limit && cards.length > col.wip_limit
            const points = cards.reduce((n, c) => n + (c.story_points ?? 0), 0)
            return (
              <div key={col.id} data-column={col.id} data-name={col.name} className={`flex w-[86vw] shrink-0 snap-center flex-col rounded-xl border-t-[3px] bg-zinc-100/80 md:w-auto md:min-w-56 md:max-w-80 md:flex-1 ${tones.get(col.id)!.edge}`}
                onDragOver={(e) => onDragOver(e, col)} onDrop={(e) => onDrop(e, col)} onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null)
                }}>
                <div className={`flex items-center gap-2 rounded-t-xl px-3 py-2.5 text-sm ${over ? 'bg-red-100 text-red-800' : ''}`}>
                  <span className={`h-2 w-2 shrink-0 rounded-full ${tones.get(col.id)!.dot}`} aria-hidden />
                  <span className="font-medium">{col.name}</span>
                  <span className="text-xs text-zinc-500" title={col.wip_limit ? `${cards.length} task${cards.length === 1 ? '' : 's'}; WIP limit ${col.wip_limit} (the most this column should hold)` : `${cards.length} task${cards.length === 1 ? '' : 's'}`}>{cards.length}{!!col.wip_limit && ` / ${col.wip_limit}`}</span>
                  {points > 0 && <span className="rounded-full bg-white/70 px-1.5 text-[11px] text-zinc-600" title={`${points} story points in ${col.name}`}>{fmtPoints(points)} pts</span>}
                  {col.category === 'done' && <span className="ml-auto text-[10px] uppercase tracking-wide text-zinc-400">done</span>}
                </div>
                <div className="flex min-h-16 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
                  {cards.map((is, i) => (
                    <div key={is.id}>
                      {drop?.col === col.id && drop.index === i && <DropLine />}
                      <Card issue={is} selected={selected === is.key} dragging={dragId === is.id} onOpen={(e) => onOpen(is, e)}
                        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(is.id)); setDragId(is.id) }}
                        onDragEnd={() => { setDragId(null); setDrop(null) }} />
                    </div>
                  ))}
                  {drop?.col === col.id && drop.index === cards.length && <DropLine />}
                  <QuickAdd projectId={board.project.id} columnId={col.id} sprint={board.sprint} epic={epic} />
                </div>
              </div>
            )
          })}
        </div>
        {!phone && dragId === null && (
          <>
            <MoreColumns side="left" names={view.left} onClick={() => scroller.current?.scrollBy({ left: -scroller.current.clientWidth * 0.8, behavior: 'smooth' })} />
            <MoreColumns side="right" names={view.right} onClick={() => scroller.current?.scrollBy({ left: scroller.current.clientWidth * 0.8, behavior: 'smooth' })} />
          </>
        )}
      </div>
    </div>
  )
}

// Says which columns are past the edge of the board, and goes there.
function MoreColumns({ side, names, onClick }: { side: 'left' | 'right'; names: string[]; onClick: () => void }) {
  if (names.length === 0) return null
  const text = names.length <= 2 ? names.join(', ') : `${names.length} more columns`
  return (
    <button onClick={onClick} title={names.join(', ')} aria-label={`Show ${names.join(', ')}`} data-more={side}
      className={`absolute bottom-7 z-10 flex max-w-56 items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-md hover:border-brand-400 hover:text-brand-700 ${side === 'left' ? 'left-3' : 'right-3'}`}>
      {side === 'left' && <ChevronLeft size={14} className="shrink-0" />}<span className="truncate">{text}</span>{side === 'right' && <ChevronRight size={14} className="shrink-0" />}
    </button>
  )
}

function reorder(issues: Issue[], id: number, col: number, afterId?: number, beforeId?: number): Issue[] {
  const moving = issues.find((i) => i.id === id)
  if (!moving) return issues
  const rest = issues.filter((i) => i.id !== id)
  const colIssues = rest.filter((i) => i.column_id === col)
  const a = colIssues.find((i) => i.id === afterId)?.position
  const b = colIssues.find((i) => i.id === beforeId)?.position
  const pos = a != null && b != null ? (a + b) / 2 : a != null ? a + 1024 : b != null ? b - 1024 : Math.max(0, ...colIssues.map((i) => i.position)) + 1024
  return [...rest, { ...moving, column_id: col, position: pos }].sort((x, y) => x.position - y.position)
}

function DropLine() {
  return <div className="my-1 h-0.5 rounded bg-brand-500" />
}

function Card({ issue: is, dragging, selected, onOpen, onDragStart, onDragEnd }: {
  issue: Issue; dragging: boolean; selected: boolean; onOpen: (e?: { ctrlKey: boolean; metaKey: boolean }) => void; onDragStart: (e: DragEvent) => void; onDragEnd: () => void
}) {
  const done = !!is.completed_at
  return (
    <div data-card data-task={is.key} aria-current={selected || undefined} draggable onDragStart={onDragStart} onDragEnd={onDragEnd} onClick={(e) => onOpen(e)} role="link" tabIndex={0} aria-label={`${is.key} ${is.title}`}
      onKeyDown={(e) => { if (e.key === 'Enter') onOpen(e) }}
      className={`relative cursor-pointer overflow-hidden scroll-m-3 rounded-lg border bg-white p-2.5 text-sm shadow-sm hover:border-brand-400 ${selected ? 'border-brand-500 ring-2 ring-brand-500/25' : 'border-zinc-200'} ${dragging ? 'opacity-40' : ''}`}>
      {!done && (is.priority === 'high' || is.priority === 'urgent') && <span className={`absolute inset-y-0 left-0 w-1 ${PRIORITY_DOT[is.priority]}`} aria-hidden />}
      {/* Long titles stop at three lines (one when done); the task page has the rest. */}
      <p className={`break-words leading-snug ${done ? 'line-clamp-1 text-zinc-400 line-through' : 'line-clamp-3'}`} title={is.title}>{is.title}</p>
      {is.epic_key && (
        <p className="mt-1 flex items-center gap-1 truncate text-[11px] text-violet-700" title={`Epic ${is.epic_key} ${is.epic_title}`}>
          <Layers size={11} className="shrink-0" /><span className="truncate">{is.epic_title}</span>
        </p>
      )}
      {is.tags.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {is.tags.map((t) => <span key={t.id} className="rounded px-1.5 text-[10px] text-white" style={{ background: t.color }}>{t.name}</span>)}
        </div>
      )}
      <div className="mt-2 flex items-center gap-2 text-xs text-zinc-500">
        <IssueTypeIcon type={is.type} />
        <span className="font-mono">{is.key}</span>
        <span className={`h-2 w-2 rounded-full ${PRIORITY_DOT[is.priority]}`} title={`${is.priority} priority`} />
        {is.subtask_count > 0 && <span className="flex items-center gap-0.5" title="Subtasks"><ListTree size={12} />{is.subtasks_done}/{is.subtask_count}</span>}
        {is.checklist_total > 0 && <span className="flex items-center gap-0.5" title="Checklist"><CheckSquare size={12} />{is.checklist_done}/{is.checklist_total}</span>}
        {is.story_points != null && <PointsBadge points={is.story_points} />}
        {is.due_date && <DueTag due={is.due_date} done={done} className="ml-auto" />}
        {is.assignee_id && (
          <span className={`${is.due_date ? '' : 'ml-auto'} flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-100 text-[9px] font-semibold text-brand-700`}
            title={`Assigned to ${is.assignee_name}`} aria-label={`Assigned to ${is.assignee_name}`}>{initials(is.assignee_name, '')}</span>
        )}
      </div>
    </div>
  )
}

function QuickAdd({ projectId, columnId, sprint, epic }: { projectId: number; columnId: number; sprint: string; epic?: string }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const sprintId = /^\d+$/.test(sprint) ? Number(sprint) : undefined
  const add = useMutation({
    mutationFn: () => post(`/api/projects/${projectId}/issues`, { title, column_id: columnId, sprint_id: sprintId, epic_id: epic && /^\d+$/.test(epic) ? Number(epic) : undefined }),
    onSuccess: () => { setTitle(''); qc.invalidateQueries({ queryKey: ['board', projectId] }) },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); if (title.trim()) add.mutate() }
  if (!open) {
    return (
      <button className="flex items-center gap-1 rounded-md px-2 py-1.5 text-left text-xs text-zinc-500 hover:bg-zinc-200/60" onClick={() => setOpen(true)}>
        <Plus size={13} />Add task
      </button>
    )
  }
  return (
    <form onSubmit={submit}>
      <textarea className="input min-h-14 text-sm" autoFocus placeholder="What needs doing?  (Enter to add, Esc to close)" value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (title.trim()) add.mutate() }
          if (e.key === 'Escape') { setOpen(false); setTitle('') }
        }}
        onBlur={() => { if (!title.trim()) setOpen(false) }} />
    </form>
  )
}
