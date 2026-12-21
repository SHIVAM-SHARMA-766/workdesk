import { Check, ChevronDown, ChevronUp, Link2, Maximize2, MessageSquare, PanelRightClose, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { IssueTypeIcon } from '../../components/IssueTypeIcon'
import { Segmented } from '../../components/Segmented'
import { useAccess } from '../../lib/access'
import type { IssueDetail } from '../../lib/types'
import { taskTone } from './colors'
import { TaskActivity } from './TaskActivity'
import { deleteLabel, TaskExtras, TaskProps, TaskTickets, TaskTitle, TaskWork, useCopyLink, useTask, useTaskEdit } from './TaskParts'

// How the task sits beside the board or ticket, by the room there is:
// two panels, one panel with a Details/Activity switch, or (phones) one
// panel over the whole board.
export type DrawerMode = 'double' | 'single' | 'cover'
export const drawerMode = (width: number): DrawerMode => (width >= 1040 ? 'double' : width >= 720 ? 'single' : 'cover')

// The width of an element, for drawerMode.
export function useWidth() {
  const [width, setWidth] = useState(0)
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

// A plain click on a link to a task gives its key, so the page can open it in
// the panels. The links stay real: a new tab, a copied address and the ones
// marked data-full-page still go to the task's own page.
export function clickedTask(e: MouseEvent): { key: string; fullPage: boolean; href: string } | null {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return null
  const a = (e.target as HTMLElement).closest('a')
  const href = a?.getAttribute('href') ?? ''
  const m = /^\/tasks\/([a-z0-9]+-\d+)$/i.exec(href)
  return !a || !m || a.target === '_blank' ? null : { key: m[1].toUpperCase(), fullPage: 'fullPage' in a.dataset, href }
}

const ACTIVITY_KEY = 'workdesk.task-activity'

type Nav = {
  order: string[] // keys of the tasks in view, for next and previous
  onOpen: (key: string) => void
  onClose: () => void
  ticket?: number // the ticket the task is shown beside
}

// A task beside its board or ticket: Details (title, ticket, properties, description,
// files) in one panel, Activity (comments, history, ticket emails) in the
// other. It is part of the page, not a dialog: the page stays usable.
export function TaskDrawers({ taskKey, mode, ...nav }: { taskKey: string; mode: DrawerMode } & Nav) {
  const { id, detail, error } = useTask(taskKey)
  const root = useRef<HTMLElement>(null)
  const { onClose } = nav
  useEffect(() => { root.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Menus, editors and the title use Esc first; a box being typed in keeps its text.
      if (e.key !== 'Escape' || e.defaultPrevented || (e.target as HTMLElement).closest?.('input:not([type=checkbox]), textarea, select, [contenteditable=true]')) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <section ref={root} tabIndex={-1} aria-label={`Task ${taskKey}`} data-drawer={mode}
      className={`drawer-in flex min-w-0 flex-col bg-white outline-none ${mode === 'cover' ? 'absolute inset-0 z-20' : 'shrink-0 border-l border-zinc-200 shadow-[-8px_0_24px_-16px_rgba(0,0,0,0.25)]'}`}>
      {detail && id
        ? <Drawer key={id} id={id} d={detail} mode={mode} {...nav} />
        : (
          <div className={mode === 'cover' ? '' : 'w-[22rem]'}>
            <div className="flex h-11 items-center justify-between border-b border-zinc-200 px-3">
              <span className="font-mono text-xs text-zinc-500">{taskKey}</span>
              <button className="btn-ghost p-1.5" onClick={onClose} aria-label="Close task" title="Close (Esc)"><X size={16} /></button>
            </div>
            {error ? (
              <div className="p-4">
                <h2 className="font-semibold">Task {taskKey} not found</h2>
                <p className="mt-1 text-sm text-zinc-600">It may have been deleted, or it is on a board you don’t have access to.</p>
              </div>
            ) : <p className="p-4 text-sm text-zinc-500" role="status">Loading…</p>}
          </div>
        )}
    </section>
  )
}

function Drawer({ id, d, mode, order, onOpen, onClose, ticket }: { id: number; d: IssueDetail; mode: DrawerMode } & Nav) {
  const { readOnly, allows } = useAccess()
  const edit = useTaskEdit(id, onClose)
  const { issue: is, parent, project } = d
  const [copied, copyLink] = useCopyLink(is.key)
  // Two panels: Activity can be folded away, and stays that way.
  const [showActivity, setShowActivity] = useState(() => localStorage.getItem(ACTIVITY_KEY) !== 'hidden')
  const toggleActivity = () => {
    localStorage.setItem(ACTIVITY_KEY, showActivity ? 'hidden' : 'shown')
    setShowActivity(!showActivity)
  }
  const [tab, setTab] = useState<'details' | 'activity'>('details')
  const at = order.indexOf(is.key)
  const double = mode === 'double'
  const icon = 'btn-ghost shrink-0 p-1.5 text-zinc-600'
  const up = parent ? { key: parent.key, title: parent.title, type: parent.type, what: 'Subtask of' } : is.epic_key && is.type !== 'epic' ? { key: is.epic_key, title: is.epic_title, type: 'epic' as const, what: 'In epic' } : null

  const activity = <TaskActivity id={id} comments={d.comments} readOnly={readOnly} onChange={edit.refresh} panel />
  return (
    <>
      <div className={`h-1 shrink-0 ${taskTone(is).dot}`} aria-hidden />
      <header className="flex h-11 shrink-0 items-center gap-0.5 border-b border-zinc-200 pl-4 pr-2">
        <IssueTypeIcon type={is.type} badge />
        <span className="ml-1.5 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-xs font-semibold text-white" style={{ background: project.color }} title={`On the board ${project.name}`}>{is.key}</span>
        <span className="ml-2 text-[11px] text-emerald-700" role="status">{edit.state}</span>
        <span className="ml-auto flex items-center">
          {at >= 0 && order.length > 1 && (
            <>
              <button className={icon} disabled={at === 0} onClick={() => onOpen(order[at - 1])} aria-label="Previous task" title="Previous task"><ChevronUp size={16} /></button>
              <button className={icon} disabled={at === order.length - 1} onClick={() => onOpen(order[at + 1])} aria-label="Next task" title="Next task"><ChevronDown size={16} /></button>
            </>
          )}
          <button className={icon} onClick={copyLink} aria-label={copied ? 'Link copied' : 'Copy link to this task'} title="Copy link">{copied ? <Check size={15} className="text-emerald-600" /> : <Link2 size={15} />}</button>
          <Link to={`/tasks/${is.key}`} data-full-page className={`${icon} gap-1.5 hover:text-brand-700`} aria-label="Open as a full page" title="Open as a full page"><Maximize2 size={14} />{((double && showActivity) || mode === 'cover') && <span className="text-xs">Full page</span>}</Link>
          {double && (
            <button className={`${icon} gap-1 px-2`} onClick={toggleActivity} aria-expanded={showActivity} aria-controls="task-activity"
              aria-label={showActivity ? 'Hide activity' : `Show activity, ${d.comments.length} comment${d.comments.length === 1 ? '' : 's'}`} title={showActivity ? 'Hide activity' : 'Show comments and history'}>
              {showActivity ? <PanelRightClose size={15} /> : <><MessageSquare size={15} /><span className="text-xs tabular-nums">{d.comments.length}</span></>}
            </button>
          )}
          <button className={icon} onClick={onClose} aria-label="Close task" title="Close (Esc)"><X size={16} /></button>
        </span>
      </header>
      {!double && (
        <div className="flex shrink-0 border-b border-zinc-200 px-3 py-2">
          <Segmented label="Task panel" value={tab} onChange={setTab} options={[{ key: 'details', label: 'Details' }, { key: 'activity', label: 'Activity', count: d.comments.length }]} />
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {(double || tab === 'details') && (
          <div className={`min-w-0 overflow-y-auto p-4 ${mode === 'cover' ? 'flex-1' : 'w-[21rem] 2xl:w-96'}`} role="region" aria-label="Details">
            {up && (
              <Link to={`/tasks/${up.key}`} className="mb-1 flex items-center gap-1 px-1 text-xs text-zinc-500 hover:underline" title={`${up.key} ${up.title}`}>
                {up.what} <IssueTypeIcon type={up.type} size={12} /><span className="truncate">{up.title}</span>
              </Link>
            )}
            <TaskTitle d={d} edit={edit} small />
            <div className="mt-3 space-y-4">
              {mode !== 'cover' && <TaskTickets id={id} except={ticket} />}
              <div>
                <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">{is.type === 'epic' ? 'Epic' : 'Task'}</h2>
                <TaskProps d={d} edit={edit} rows={mode !== 'cover'} brief={mode === 'cover'} />
              </div>
            </div>
            <TaskWork d={d} edit={edit} />
            {mode === 'cover' && <div className="mt-6"><TaskTickets id={id} except={ticket} /></div>}
            <div className="mt-8 space-y-4">
              <TaskExtras d={d} />
              <FormError error={edit.remove.error} />
              {allows('delete_tasks') && (
                <ConfirmButton className="btn-ghost px-2 py-1 text-xs text-red-600" onConfirm={() => edit.remove.mutate()} confirmLabel={deleteLabel(d)}>
                  <Trash2 size={13} />Delete task
                </ConfirmButton>
              )}
            </div>
          </div>
        )}
        {(double ? showActivity : tab === 'activity') && (
          <div id="task-activity" className={`min-w-0 bg-zinc-50 ${double ? 'border-l border-zinc-200' : ''} ${mode === 'cover' ? 'flex-1' : double ? 'w-[21rem] 2xl:w-[26rem]' : 'w-[21rem] 2xl:w-96'}`}>{activity}</div>
        )}
      </div>
    </>
  )
}
