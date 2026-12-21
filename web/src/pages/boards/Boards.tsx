import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, Columns3, KanbanSquare, Layers, List, Plus, Search, Settings2, Filter } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import { Empty } from '../../components/Empty'
import { personName, useTeam } from '../../lib/team'
import { useAccess } from '../../lib/access'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { get, post } from '../../lib/api'
import { suggestKey } from '../../lib/projectKey'
import type { Board, Issue, Project } from '../../lib/types'
import { Page } from '../Page'
import { BoardView } from './BoardView'
import { CalendarView } from './CalendarView'
import { EpicsView } from './EpicsView'
import { ListView, listOrder } from './ListView'
import { clickedTask, drawerMode, TaskDrawers, useWidth } from '../tasks/TaskDrawers'

const COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899']

export function BoardsHome() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<{ items: Project[] }>('/api/projects') })
  const [creating, setCreating] = useState(false)
  const nav = useNavigate()
  const canMake = useAccess().allows('manage_boards')
  const none = projects.data?.items.length === 0
  return (
    <Page title="Boards" actions={!creating && !none && canMake && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={14} />New board</button>}>
      {creating && <NewProject onDone={(p) => { setCreating(false); if (p) nav(`/boards/${p.id}`) }} nextColor={COLORS[(projects.data?.items.length ?? 0) % COLORS.length]} />}
      {none && !creating && (
        <Empty icon={KanbanSquare} title="No boards yet" action={canMake && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={14} />New board</button>}>
          A board tracks work that takes more than a reply: tasks in columns, with sprints and epics when you need them.
        </Empty>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {projects.data?.items.map((p) => (
          <Link key={p.id} to={`/boards/${p.id}`} className="card p-4 hover:border-brand-500">
            <div className="flex items-center gap-2">
              <span className="rounded px-1.5 py-0.5 font-mono text-xs font-semibold text-white" style={{ background: p.color }}>{p.key}</span>
              <span className="font-medium">{p.name}</span>
            </div>
            {p.description && <p className="mt-2 line-clamp-2 text-sm text-zinc-500">{p.description}</p>}
            <p className="mt-3 text-xs text-zinc-500">{p.open_issues} open task{p.open_issues === 1 ? '' : 's'}</p>
          </Link>
        ))}
      </div>
    </Page>
  )
}

function NewProject({ onDone, nextColor }: { onDone: (p?: Project) => void; nextColor: string }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [keyTouched, setKeyTouched] = useState(false)
  const [description, setDescription] = useState('')
  const create = useMutation({
    mutationFn: () => post<Project>('/api/projects', { name, key, description, color: nextColor }),
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['projects'] }); onDone(p) },
  })
  // Suggest a free key from the name: "Job Hunt 2027" -> "JH2"
  const existing = useQuery({ queryKey: ['projects'], queryFn: () => get<{ items: Project[] }>('/api/projects') })
  const suggest = (n: string) => suggestKey(n, existing.data?.items.map((p) => p.key))
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate() }
  return (
    <form onSubmit={submit} className="card mb-6 grid gap-3 p-4 sm:grid-cols-[1fr_8rem]">
      <input className="input" placeholder="Board name, e.g. Website relaunch" required autoFocus value={name}
        onChange={(e) => { setName(e.target.value); if (!keyTouched) setKey(suggest(e.target.value)) }} />
      <input className="input font-mono uppercase" placeholder="KEY" required maxLength={10} value={key}
        onChange={(e) => { setKeyTouched(true); setKey(e.target.value.toUpperCase()) }} title="Starts every task number on this board, e.g. WR gives WR-12" />
      <input className="input sm:col-span-2" placeholder="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} />
      <div className="flex items-center gap-2 sm:col-span-2">
        <button className="btn-primary" disabled={create.isPending}>Create board</button>
        <button type="button" className="btn-ghost" onClick={() => onDone()}>Cancel</button>
        <span className="text-xs text-zinc-500">Starts with Backlog → To do → In progress → Review → Done.</span>
        <FormError error={create.error} />
      </div>
    </form>
  )
}

export function ProjectPage() {
  const { id } = useParams()
  const projectId = Number(id)
  const [params, setParams] = useSearchParams()
  const view = params.get('view') ?? 'board'
  const sprint = params.get('sprint') ?? ''
  const q = params.get('q') ?? ''
  const assignee = params.get('assignee') ?? ''
  const epic = params.get('epic') ?? ''
  const { people } = useTeam()
  const { user: me, readOnly } = useAccess()
  const nav = useNavigate()
  // Older links used ?issue=<id>.
  const legacyIssue = params.get('issue')
  useEffect(() => { if (legacyIssue) nav(`/tasks/${legacyIssue}`, { replace: true }) }, [legacyIssue, nav])
  const [search, setSearch] = useState(q)
  // Phones fold the filters away behind one button that counts the ones on.
  const [filtersOpen, setFiltersOpen] = useState(false)
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k)
    setParams(next, { replace: true })
  }
  const boardKey = ['board', projectId, sprint, q, assignee, epic]
  const board = useQuery({
    queryKey: boardKey,
    queryFn: () => get<Board>(`/api/projects/${projectId}/board?${new URLSearchParams({ sprint, q, assignee, epic })}`),
  })
  // ?task=WD-12 opens that task beside the board. Opening adds a history
  // entry (Back closes it); going from one task to the next does not.
  const task = (params.get('task') ?? '').toUpperCase()
  const openTask = (key: string) => {
    const next = new URLSearchParams(params)
    next.set('task', key)
    setParams(next, { replace: !!task })
  }
  const closeTask = useCallback(() => setParams((p) => { const next = new URLSearchParams(p); next.delete('task'); return next }, { replace: true }), [setParams])
  // Ctrl/Cmd-click opens the task in a new tab.
  const open = (is: Issue, e?: { ctrlKey: boolean; metaKey: boolean }) => {
    if (e && (e.ctrlKey || e.metaKey)) window.open(`/tasks/${is.key}`, '_blank', 'noopener')
    else openTask(is.key)
  }
  // Task links anywhere in the board or its panels (list rows, epics,
  // subtasks, text) open beside the board too.
  const onTaskLink = (e: MouseEvent) => {
    const t = clickedTask(e)
    if (!t || t.fullPage) return
    e.preventDefault()
    e.stopPropagation()
    openTask(t.key)
  }
  // Closing the task puts the keyboard back on its card.
  const lastTask = useRef('')
  useEffect(() => {
    if (!task && lastTask.current) document.querySelector<HTMLElement>(`[data-card][data-task="${CSS.escape(lastTask.current)}"]`)?.focus()
    lastTask.current = task
  }, [task])
  const [root, width] = useWidth()
  const mode = drawerMode(width)
  const covered = !!task && mode === 'cover'
  const [calOrder, setCalOrder] = useState<string[]>([])
  const order = !board.data ? [] : view === 'list' ? listOrder(board.data).map((i) => i.key)
    : view === 'board' ? board.data.columns.flatMap((c) => board.data.issues.filter((i) => i.column_id === c.id)).map((i) => i.key) : view === 'calendar' ? calOrder : []
  // New task starts in the sprint and epic being looked at.
  const effSprint = sprint || board.data?.sprint || ''
  const newParams = new URLSearchParams()
  if (/^\d+$/.test(effSprint)) newParams.set('sprint', effSprint)
  if (/^\d+$/.test(epic)) newParams.set('epic', epic)
  const newHref = `/boards/${projectId}/new${newParams.size ? `?${newParams}` : ''}`
  // From a day of the calendar: that due date. The calendar shows every
  // sprint, so none is filled in.
  const newOn = (due: string) => `/boards/${projectId}/new?${new URLSearchParams({ due, ...(/^\d+$/.test(epic) ? { epic } : {}) })}`
  const p = board.data?.project
  const activeFilters = [epic, assignee, q].filter(Boolean).length + (view !== 'calendar' && sprint && sprint !== (board.data?.sprint || 'all') ? 1 : 0)
  const tab = (key: string, label: string, Icon: typeof List) => (
    <button role="tab" aria-selected={view === key} onClick={() => set({ view: key === 'board' ? null : key })}
      className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm ${view === key ? 'bg-zinc-200/70 font-medium' : 'text-zinc-600 hover:bg-zinc-100'}`}>
      <Icon size={14} className="hidden sm:block" />{label}
    </button>
  )

  return (
    <div ref={root} className="relative flex h-full flex-col">
      <div className={`flex flex-wrap items-center gap-2 border-b border-zinc-200 px-3 py-2 md:gap-3 md:px-6 md:py-3 ${covered ? 'invisible' : ''}`}>
        <Link to="/boards" className="text-sm text-zinc-500 hover:underline">Boards</Link>
        <span className="text-zinc-300">/</span>
        {p && <span className="rounded px-1.5 py-0.5 font-mono text-xs font-semibold text-white" style={{ background: p.color }}>{p.key}</span>}
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight md:flex-none">{p?.name ?? '…'}</h1>
        {/* Two rows at every width: title and actions, then views and filters */}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Link className="btn-ghost py-1" to={`/boards/${projectId}/settings`} aria-label="Board settings" title="Board settings"><Settings2 size={14} /><span className="hidden sm:inline">Settings</span></Link>
          {!readOnly && (
            <Link to={view === 'epics' ? `/boards/${projectId}/new?type=epic` : newHref} className="btn-primary py-1"><Plus size={14} />
              <span className="sm:hidden">New</span><span className="hidden sm:inline">{view === 'epics' ? 'New epic' : 'New task'}</span></Link>
          )}
        </div>
        <div className="h-0 basis-full" aria-hidden />
        <div className="flex w-full items-center gap-1 md:w-auto">
          <div className="flex gap-0.5 sm:gap-1" role="tablist" aria-label="Views">{tab('board', 'Board', Columns3)}{tab('list', 'List', List)}{tab('epics', 'Epics', Layers)}{tab('calendar', 'Calendar', CalendarDays)}</div>
          {view !== 'epics' && (
            <button className={`btn-ghost ml-auto border py-1 md:hidden ${filtersOpen || activeFilters ? 'border-brand-200 bg-brand-50 text-brand-700' : 'border-zinc-200'}`}
              onClick={() => setFiltersOpen(!filtersOpen)} aria-expanded={filtersOpen} aria-controls="board-filters"
              aria-label={activeFilters ? `Filters, ${activeFilters} on` : 'Filters'}>
              <Filter size={14} />Filters{activeFilters > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[11px] font-semibold tabular-nums text-white">{activeFilters}</span>}
            </button>
          )}
        </div>
        <div id="board-filters" className={`${filtersOpen ? 'grid' : 'hidden'} w-full grid-cols-2 gap-2 md:ml-auto md:flex md:w-auto md:flex-wrap md:items-center [&>*]:min-w-0`}>
          {view !== 'epics' && (board.data?.epics.length ?? 0) > 0 && (
            <select className="input py-1 text-sm md:w-auto md:max-w-48" value={epic} onChange={(e) => set({ epic: e.target.value || null })} aria-label="Epic">
              <option value="">All epics</option>
              <option value="none">No epic</option>
              {board.data?.epics.filter((x) => !x.done || String(x.id) === epic).map((x) => <option key={x.id} value={x.id}>{x.key} {x.title}</option>)}
            </select>
          )}
          {view !== 'calendar' && view !== 'epics' && (
            <select className="input py-1 text-sm md:w-auto" value={sprint || board.data?.sprint || 'all'} onChange={(e) => set({ sprint: e.target.value })} aria-label="Sprint">
              <option value="all">All tasks</option>
              <option value="backlog">Backlog (no sprint)</option>
              {board.data?.sprints.filter((s) => s.state !== 'closed').map((s) => (
                <option key={s.id} value={s.id}>{s.name}{s.state === 'active' ? ' (active)' : ''}</option>
              ))}
            </select>
          )}
          {view !== 'epics' && (
            <select className="input py-1 text-sm md:w-auto" value={assignee} onChange={(e) => set({ assignee: e.target.value || null })} aria-label="Assignee">
              <option value="">Everyone</option>
              <option value="me">My tasks</option>
              <option value="none">Unassigned</option>
              {people.filter((x) => x.id !== me?.id).map((x) => <option key={x.id} value={x.id}>{personName(x)}</option>)}
            </select>
          )}
          {view !== 'epics' && <form onSubmit={(e) => { e.preventDefault(); set({ q: search || null }) }} className="relative col-span-2">
            <Search size={14} className="absolute left-2.5 top-2 text-zinc-400" />
            <input className="input py-1 pl-8 text-sm md:w-48" placeholder="Filter tasks" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Filter tasks" />
          </form>}
        </div>
      </div>
      <div className="flex min-h-0 flex-1" onClickCapture={onTaskLink}>
        <div className={`min-w-0 flex-1 overflow-auto ${covered ? 'invisible' : ''}`}>
          {board.isError && <p className="p-6"><FormError error={board.error} /></p>}
          {board.data && view === 'board' && <BoardView board={board.data} queryKey={boardKey} onOpen={open} epic={epic} selected={task} />}
          {board.data && view === 'list' && <ListView board={board.data} selected={task} filtered={!!(epic || assignee || q)}
            onClear={() => { setSearch(''); set({ epic: null, assignee: null, q: null }) }} onAll={() => set({ sprint: 'all' })} />}
          {board.data && view === 'epics' && <EpicsView board={board.data} onFilter={(id) => set({ view: null, epic: String(id), sprint: 'all' })} />}
          {board.data && view === 'calendar' && <CalendarView projectId={projectId} filters={{ q, assignee, epic }} month={params.get('month') ?? ''} selected={task} newHref={newOn} onMonth={(v) => set({ month: v })} onOpen={open} onOrder={setCalOrder} />}
        </div>
        {task && width > 0 && <TaskDrawers taskKey={task} mode={mode} order={order} onOpen={openTask} onClose={closeTask} />}
      </div>
    </div>
  )
}
