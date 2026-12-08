import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, CalendarDays, ChevronDown, ChevronRight, FilePlus2, FolderPlus, ListTree, Scissors } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, Outlet, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { get, post } from '../../lib/api'
import type { KBPage, KBPageDetail, KBSpace, KBTreeNode } from '../../lib/types'
import { NewPageDialog } from './KBDialogs'

export function KBLayout() {
  const { id } = useParams()
  const pageId = Number(id) || null
  const spaces = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces') })
  const current = useQuery({ queryKey: ['kb-page', pageId], queryFn: () => get<KBPageDetail>(`/api/kb/pages/${pageId}`), enabled: !!pageId })
  const nav = useNavigate()
  const qc = useQueryClient()
  const [newPage, setNewPage] = useState<{ spaceId: number; parentId?: number } | null>(null)
  const [newSpace, setNewSpace] = useState(false)
  const [treeOpen, setTreeOpen] = useState(false)
  const loc = useLocation()
  useEffect(() => { setTreeOpen(false) }, [loc.pathname])
  const today = useMutation({
    mutationFn: () => get<KBPage>('/api/kb/daily'),
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['kb-tree'] }); qc.invalidateQueries({ queryKey: ['kb-spaces'] }); nav(`/kb/${p.id}`) },
  })
  const activeSpace = current.data?.space.id
  const ancestors = useMemo(() => new Set(current.data?.path.map((p) => p.id) ?? []), [current.data])
  const notes = spaces.data?.items.find((s) => s.kind === 'normal')

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Phone toolbar */}
      <div className="flex items-center gap-1 border-b border-zinc-200 px-2 py-1.5 md:hidden dark:border-zinc-800">
        <button className="btn-ghost py-1" onClick={() => setTreeOpen(true)}><ListTree size={15} />Pages</button>
        <button className="btn-ghost py-1" onClick={() => today.mutate()}><CalendarDays size={15} />Today</button>
        <button className="btn-ghost ml-auto py-1" onClick={() => notes && setNewPage({ spaceId: activeSpace ?? notes.id })}><FilePlus2 size={15} />New</button>
      </div>
      {treeOpen && <div className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={() => setTreeOpen(false)} />}
      <aside className={`${treeOpen ? 'fixed inset-y-0 left-0 z-50 flex w-80 max-w-[85vw] shadow-2xl' : 'hidden'} shrink-0 flex-col border-r border-zinc-200 bg-white md:static md:z-auto md:flex md:w-64 md:max-w-none md:bg-white/50 md:shadow-none dark:border-zinc-800 dark:bg-zinc-900 md:dark:bg-zinc-900/50`}>
        <div className="flex gap-1 p-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:pt-2">
          <button className="btn-primary flex-1 py-1.5" onClick={() => notes && setNewPage({ spaceId: activeSpace ?? notes.id })}><FilePlus2 size={14} />New page</button>
          <button className="btn-ghost py-1.5" title="Today's log" onClick={() => today.mutate()}><CalendarDays size={15} />Today</button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-4">
          {spaces.data?.items.map((s) => (
            <SpaceTree key={s.id} space={s} activeId={pageId} ancestors={ancestors} defaultOpen={s.id === activeSpace || s.kind === 'normal'}
              onNew={(parentId) => setNewPage({ spaceId: s.id, parentId })} />
          ))}
          {newSpace ? <NewSpace onDone={() => setNewSpace(false)} /> : (
            <button className="mt-3 flex items-center gap-1.5 px-2 text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200" onClick={() => setNewSpace(true)}>
              <FolderPlus size={13} />New space
            </button>
          )}
        </div>
      </aside>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto"><Outlet /></div>
      {newPage && <NewPageDialog {...newPage} spaces={spaces.data?.items ?? []} onClose={() => setNewPage(null)}
        onCreated={(p) => { setNewPage(null); nav(`/kb/${p.id}?edit=1`) }} />}
    </div>
  )
}

function SpaceTree({ space, activeId, ancestors, defaultOpen, onNew }: {
  space: KBSpace; activeId: number | null; ancestors: Set<number>; defaultOpen: boolean; onNew: (parentId?: number) => void
}) {
  const [open, setOpen] = useState(defaultOpen)
  useEffect(() => { if (defaultOpen) setOpen(true) }, [defaultOpen])
  const tree = useQuery({ queryKey: ['kb-tree', space.id], queryFn: () => get<{ items: KBTreeNode[] }>(`/api/kb/spaces/${space.id}/tree`), enabled: open })
  const kids = useMemo(() => {
    const m = new Map<number | null, KBTreeNode[]>()
    for (const n of tree.data?.items ?? []) m.set(n.parent_id, [...(m.get(n.parent_id) ?? []), n])
    return m
  }, [tree.data])
  const roots = kids.get(null) ?? []
  const limit = space.kind === 'journal' ? 31 : Infinity
  return (
    <div className="mt-2">
      <div className="group flex items-center gap-1 rounded px-1 py-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">
        <button className="flex flex-1 items-center gap-1 text-left" onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span className="h-2 w-2 rounded-full" style={{ background: space.color }} />
          {space.kind === 'inbox' && <Scissors size={11} />}{space.name}
          <span className="font-normal normal-case">{space.pages || ''}</span>
        </button>
        {space.kind === 'normal' && <button className="hidden rounded px-1 hover:bg-zinc-200 group-hover:block dark:hover:bg-zinc-800" title="New page here" onClick={() => onNew()}>+</button>}
      </div>
      {open && roots.slice(0, limit).map((n) => <Node key={n.id} node={n} kids={kids} depth={0} activeId={activeId} ancestors={ancestors} onNew={onNew} />)}
      {open && roots.length > limit && <p className="px-6 text-xs text-zinc-400">+ {roots.length - limit} older entries (search to find)</p>}
      {open && tree.isSuccess && roots.length === 0 && <p className="px-6 py-1 text-xs text-zinc-400">Empty</p>}
    </div>
  )
}

function Node({ node, kids, depth, activeId, ancestors, onNew }: {
  node: KBTreeNode; kids: Map<number | null, KBTreeNode[]>; depth: number; activeId: number | null; ancestors: Set<number>; onNew: (parentId?: number) => void
}) {
  const children = kids.get(node.id) ?? []
  const [open, setOpen] = useState(ancestors.has(node.id))
  useEffect(() => { if (ancestors.has(node.id)) setOpen(true) }, [ancestors, node.id])
  const active = node.id === activeId
  return (
    <div>
      <div className={`group flex items-center rounded text-sm ${active ? 'bg-brand-50 font-medium text-brand-700 dark:bg-brand-500/15 dark:text-brand-50' : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'}`}
        style={{ paddingLeft: depth * 12 + 4 }}>
        <button className={`p-0.5 text-zinc-400 ${children.length ? '' : 'invisible'}`} onClick={() => setOpen((v) => !v)} aria-label={open ? 'Collapse' : 'Expand'}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
        <Link to={`/kb/${node.id}`} className="flex-1 truncate py-1 pr-1" title={node.title}>{node.title}</Link>
        <button className="mr-1 hidden rounded px-1 text-xs text-zinc-400 hover:bg-zinc-200 group-hover:block dark:hover:bg-zinc-700" title="Add subpage" onClick={() => onNew(node.id)}>+</button>
      </div>
      {open && children.map((c) => <Node key={c.id} node={c} kids={kids} depth={depth + 1} activeId={activeId} ancestors={ancestors} onNew={onNew} />)}
    </div>
  )
}

function NewSpace({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const create = useMutation({ mutationFn: () => post('/api/kb/spaces', { name }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['kb-spaces'] }); onDone() } })
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate() }
  return (
    <form onSubmit={submit} className="mt-3 px-1">
      <input className="input py-1 text-sm" autoFocus placeholder="Space name, e.g. DevOps" value={name} onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') onDone() }} onBlur={() => { if (!name.trim()) onDone() }} />
      <FormError error={create.error} />
    </form>
  )
}

export function KBHome() {
  const nav = useNavigate()
  const qc = useQueryClient()
  const today = useMutation({ mutationFn: () => get<KBPage>('/api/kb/daily'), onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['kb-tree'] }); nav(`/kb/${p.id}`) } })
  return (
    <div className="mx-auto max-w-2xl px-8 py-16 text-center">
      <BookOpen className="mx-auto text-zinc-300" size={40} />
      <h1 className="mt-4 text-xl font-semibold">Knowledge</h1>
      <p className="mt-2 text-sm text-zinc-500">
        Markdown pages with <code>[[wiki links]]</code>, backlinks, templates and history. Mention work with <code>[[ticket:12]]</code> or <code>[[issue:WD-3]]</code>.
      </p>
      <div className="mt-6 flex justify-center gap-2">
        <button className="btn-primary" onClick={() => today.mutate()}><CalendarDays size={15} />Open today's log</button>
      </div>
    </div>
  )
}

// /kb/w/:title — follow a [[wiki link]]: open the page, or offer to create it.
export function WikiResolve() {
  const { title = '' } = useParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const spaces = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces') })
  const page = useQuery({ queryKey: ['kb-by-title', title], queryFn: () => get<{ id: number }>(`/api/kb/pages/by-title?title=${encodeURIComponent(title)}`), retry: false })
  useEffect(() => { if (page.data) nav(`/kb/${page.data.id}`, { replace: true }) }, [page.data, nav])
  const create = useMutation({
    mutationFn: (spaceId: number) => post<KBPage>('/api/kb/pages', { space_id: spaceId, title }),
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['kb-tree'] }); qc.invalidateQueries({ queryKey: ['kb-page'] }); nav(`/kb/${p.id}?edit=1`, { replace: true }) },
  })
  if (!page.isError) return <p className="p-8 text-sm text-zinc-500">Opening…</p>
  return (
    <div className="mx-auto max-w-lg px-8 py-16">
      <h1 className="text-lg font-semibold">"{title}" does not exist yet</h1>
      <p className="mt-1 text-sm text-zinc-500">Create it in:</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {spaces.data?.items.filter((s) => s.kind === 'normal').map((s) => (
          <button key={s.id} className="btn-ghost border border-zinc-200 dark:border-zinc-700" disabled={create.isPending} onClick={() => create.mutate(s.id)}>
            <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name}
          </button>
        ))}
      </div>
      <FormError error={create.error} />
    </div>
  )
}

// /go/issue/:key — [[issue:WD-3]] mention target.
export function GoIssue() {
  const { key = '' } = useParams()
  const nav = useNavigate()
  const q = useQuery({ queryKey: ['issue-key', key], queryFn: () => get<{ id: number; project_id: number }>(`/api/issues/by-key/${encodeURIComponent(key)}`), retry: false })
  useEffect(() => { if (q.data) nav(`/boards/${q.data.project_id}?issue=${q.data.id}`, { replace: true }) }, [q.data, nav])
  return <p className="p-8 text-sm text-zinc-500">{q.isError ? `No issue ${key}.` : 'Opening…'}</p>
}

// /kb/clip?url=&title=&sel= — web clipper bookmarklet target.
export function Clip() {
  const [params] = useSearchParams()
  const nav = useNavigate()
  const [title, setTitle] = useState(params.get('title') ?? '')
  const [note, setNote] = useState('')
  const url = params.get('url') ?? ''
  const selection = params.get('sel') ?? ''
  const save = useMutation({ mutationFn: () => post<KBPage>('/api/kb/clip', { url, title, selection, note }), onSuccess: (p) => nav(`/kb/${p.id}`, { replace: true }) })
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate() }
  return (
    <form onSubmit={submit} className="mx-auto max-w-xl space-y-3 px-8 py-10">
      <h1 className="flex items-center gap-2 text-lg font-semibold"><Scissors size={18} />Clip to knowledge</h1>
      <p className="truncate text-sm text-zinc-500">{url || 'No URL given'}</p>
      <input className="input" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
      {selection && <blockquote className="max-h-48 overflow-y-auto border-l-4 border-zinc-200 pl-3 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">{selection}</blockquote>}
      <textarea className="input min-h-20" placeholder="Why it matters (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex items-center gap-2">
        <button className="btn-primary" disabled={!url || save.isPending} autoFocus>Save clip</button>
        <FormError error={save.error} />
      </div>
    </form>
  )
}
