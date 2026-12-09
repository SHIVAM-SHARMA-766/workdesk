import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, Columns3, List, Plus, Search, Settings2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { personName, useTeam } from '../../lib/team'
import { useAccess } from '../../lib/access'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { get, post } from '../../lib/api'
import { suggestKey } from '../../lib/projectKey'
import type { Board, Project } from '../../lib/types'
import { Page } from '../Page'
import { BoardView } from './BoardView'
import { CalendarView } from './CalendarView'
import { IssueDrawer } from './IssueDrawer'
import { ListView } from './ListView'
import { ProjectSettings } from './ProjectSettings'

const COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899']

export function BoardsHome() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<{ items: Project[] }>('/api/projects') })
  const [creating, setCreating] = useState(false)
  const nav = useNavigate()
  useEffect(() => { if (projects.data?.items.length === 0) setCreating(true) }, [projects.data])
  return (
    <Page title="Boards" actions={!creating && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={14} />New project</button>}>
      {creating && <NewProject onDone={(p) => { setCreating(false); if (p) nav(`/boards/${p.id}`) }} nextColor={COLORS[(projects.data?.items.length ?? 0) % COLORS.length]} />}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {projects.data?.items.map((p) => (
          <Link key={p.id} to={`/boards/${p.id}`} className="card p-4 hover:border-brand-500">
            <div className="flex items-center gap-2">
              <span className="rounded px-1.5 py-0.5 font-mono text-xs font-semibold text-white" style={{ background: p.color }}>{p.key}</span>
              <span className="font-medium">{p.name}</span>
            </div>
            {p.description && <p className="mt-2 line-clamp-2 text-sm text-zinc-500">{p.description}</p>}
            <p className="mt-3 text-xs text-zinc-500">{p.open_issues} open issues</p>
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
      <input className="input" placeholder="Project name, e.g. Job hunt" required autoFocus value={name}
        onChange={(e) => { setName(e.target.value); if (!keyTouched) setKey(suggest(e.target.value)) }} />
      <input className="input font-mono uppercase" placeholder="KEY" required maxLength={10} value={key}
        onChange={(e) => { setKeyTouched(true); setKey(e.target.value.toUpperCase()) }} title="Issue prefix, e.g. JH -> JH-12" />
      <input className="input sm:col-span-2" placeholder="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} />
      <div className="flex items-center gap-2 sm:col-span-2">
        <button className="btn-primary" disabled={create.isPending}>Create project</button>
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
  const { people } = useTeam()
  const { user: me } = useAccess()
  const issueId = Number(params.get('issue')) || null
  const [search, setSearch] = useState(q)
  const [settings, setSettings] = useState(false)
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k)
    setParams(next, { replace: true })
  }
  const boardKey = ['board', projectId, sprint, q, assignee]
  const board = useQuery({
    queryKey: boardKey,
    queryFn: () => get<Board>(`/api/projects/${projectId}/board?${new URLSearchParams({ sprint, q, assignee })}`),
  })
  const p = board.data?.project
  const tab = (key: string, label: string, Icon: typeof List) => (
    <button onClick={() => set({ view: key === 'board' ? null : key })}
      className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm ${view === key ? 'bg-zinc-200/70 font-medium' : 'text-zinc-600 hover:bg-zinc-100'}`}>
      <Icon size={14} />{label}
    </button>
  )

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 px-3 py-2 md:gap-3 md:px-6 md:py-3">
        <Link to="/boards" className="text-sm text-zinc-500 hover:underline">Boards</Link>
        <span className="text-zinc-300">/</span>
        {p && <span className="rounded px-1.5 py-0.5 font-mono text-xs font-semibold text-white" style={{ background: p.color }}>{p.key}</span>}
        <h1 className="font-semibold">{p?.name ?? '…'}</h1>
        <div className="flex gap-1 md:ml-4">{tab('board', 'Board', Columns3)}{tab('list', 'List', List)}{tab('calendar', 'Calendar', CalendarDays)}</div>
        <div className="flex w-full flex-wrap items-center gap-2 md:ml-auto md:w-auto">
          {view !== 'calendar' && (
            <select className="input w-auto py-1 text-sm" value={sprint || board.data?.sprint || 'all'} onChange={(e) => set({ sprint: e.target.value })} aria-label="Sprint">
              <option value="all">All issues</option>
              <option value="backlog">Backlog (no sprint)</option>
              {board.data?.sprints.filter((s) => s.state !== 'closed').map((s) => (
                <option key={s.id} value={s.id}>{s.name}{s.state === 'active' ? ' (active)' : ''}</option>
              ))}
            </select>
          )}
          {view !== 'calendar' && (
            <select className="input w-auto py-1 text-sm" value={assignee} onChange={(e) => set({ assignee: e.target.value || null })} aria-label="Assignee">
              <option value="">Everyone</option>
              <option value="me">My tasks</option>
              <option value="none">Unassigned</option>
              {people.filter((x) => x.id !== me?.id).map((x) => <option key={x.id} value={x.id}>{personName(x)}</option>)}
            </select>
          )}
          <form onSubmit={(e) => { e.preventDefault(); set({ q: search || null }) }} className="relative">
            <Search size={14} className="absolute left-2.5 top-2 text-zinc-400" />
            <input className="input w-40 py-1 pl-8 text-sm md:w-48" placeholder="Filter issues" value={search} onChange={(e) => setSearch(e.target.value)} />
          </form>
          <button className="btn-ghost py-1" onClick={() => setSettings(true)}><Settings2 size={14} />Settings</button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {board.isError && <p className="p-6"><FormError error={board.error} /></p>}
        {board.data && view === 'board' && <BoardView board={board.data} queryKey={boardKey} onOpen={(iid) => set({ issue: String(iid) })} />}
        {board.data && view === 'list' && <ListView board={board.data} onOpen={(iid) => set({ issue: String(iid) })} />}
        {board.data && view === 'calendar' && <CalendarView projectId={projectId} onOpen={(iid) => set({ issue: String(iid) })} />}
      </div>
      {issueId && <IssueDrawer key={issueId} id={issueId} onClose={() => set({ issue: null })} onOpen={(iid) => set({ issue: String(iid) })} />}
      {settings && board.data && <ProjectSettings board={board.data} onClose={() => setSettings(false)} />}
    </div>
  )
}
