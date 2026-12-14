import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, BookOpen, CalendarDays, ChevronDown, ChevronRight, FilePlus2, FolderPlus, ListTree, Pencil, Scissors, Search, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, Outlet, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { del, get, patch, post } from '../../lib/api'
import { ago } from '../../lib/format'
import { ConfirmButton } from '../../components/ConfirmButton'
import type { KBArticleRef, KBCategory, KBOverview, KBPage, KBPageDetail, KBSpace, KBTreeNode } from '../../lib/types'

interface KBArticle { id: number; title: string; space: string; snippet: string; updated_at: string }
import { useAccess } from '../../lib/access'

export function KBLayout() {
  const { can } = useAccess()
  const { id } = useParams()
  const pageId = Number(id) || null
  const spaces = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces') })
  const current = useQuery({ queryKey: ['kb-page', pageId], queryFn: () => get<KBPageDetail>(`/api/kb/pages/${pageId}`), enabled: !!pageId })
  const nav = useNavigate()
  const qc = useQueryClient()
  const [newSpace, setNewSpace] = useState(false)
  const [treeOpen, setTreeOpen] = useState(false)
  const loc = useLocation()
  useEffect(() => { setTreeOpen(false) }, [loc.pathname])
  const today = useMutation({
    mutationFn: () => get<KBPage>('/api/kb/daily'),
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['kb-tree'] }); qc.invalidateQueries({ queryKey: ['kb-spaces'] }); nav(`/kb/${p.id}`) },
  })
  const activeSpace = current.data?.space
  const ancestors = useMemo(() => new Set(current.data?.path.map((p) => p.id) ?? []), [current.data])
  const categories = spaces.data?.items.filter((s) => s.kind === 'normal') ?? []
  const others = spaces.data?.items.filter((s) => s.kind !== 'normal') ?? []
  const newHref = `/kb/new${activeSpace?.kind === 'normal' ? `?space=${activeSpace.id}` : ''}`
  const home = loc.pathname === '/kb' || loc.pathname === '/kb/'

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Phone toolbar */}
      <div className="flex items-center gap-1 border-b border-zinc-200 px-2 py-1.5 md:hidden">
        <button className="btn-ghost py-1" onClick={() => setTreeOpen(true)}><ListTree size={15} />Articles</button>
        {can('journal') && <button className="btn-ghost py-1" onClick={() => today.mutate()}><CalendarDays size={15} />Today</button>}
        <Link className="btn-ghost ml-auto py-1" to={newHref}><FilePlus2 size={15} />New article</Link>
      </div>
      {treeOpen && <div className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={() => setTreeOpen(false)} />}
      <aside className={`${treeOpen ? 'fixed inset-y-0 left-0 z-50 flex w-80 max-w-[85vw] shadow-2xl' : 'hidden'} shrink-0 flex-col border-r border-zinc-200 bg-white md:static md:z-auto md:flex md:w-64 md:max-w-none md:bg-white/50 md:shadow-none`}>
        <div className="flex gap-1 p-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:pt-2">
          <Link className="btn-primary flex-1 py-1.5" to={newHref}><FilePlus2 size={14} />New article</Link>
          {can('journal') && <button className="btn-ghost py-1.5" title="Today's log" onClick={() => today.mutate()}><CalendarDays size={15} />Today</button>}
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-4">
          <Link to="/kb" className={`flex items-center gap-2 rounded px-2 py-1.5 text-sm ${home ? 'bg-brand-50 font-medium text-brand-700' : 'text-zinc-700 hover:bg-zinc-100'}`}>
            <BookOpen size={14} />All categories
          </Link>
          {categories.map((s) => (
            <SpaceTree key={s.id} space={s} activeId={pageId} ancestors={ancestors} defaultOpen={s.id === activeSpace?.id || categories.length === 1} />
          ))}
          {newSpace ? <NewSpace onDone={() => setNewSpace(false)} /> : (
            <button className="mt-3 flex items-center gap-1.5 px-2 text-xs text-zinc-500 hover:text-zinc-800" onClick={() => setNewSpace(true)}>
              <FolderPlus size={13} />New category
            </button>
          )}
          {others.length > 0 && <p className="mt-5 border-t border-zinc-200 px-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Not in the knowledge base</p>}
          {others.map((s) => (
            <SpaceTree key={s.id} space={s} activeId={pageId} ancestors={ancestors} defaultOpen={s.id === activeSpace?.id} />
          ))}
        </div>
      </aside>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto"><Outlet /></div>
    </div>
  )
}

function SpaceTree({ space, activeId, ancestors, defaultOpen }: {
  space: KBSpace; activeId: number | null; ancestors: Set<number>; defaultOpen: boolean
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
        <button className="flex min-w-0 flex-1 items-center gap-1 text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? <ChevronDown size={13} className="shrink-0" /> : <ChevronRight size={13} className="shrink-0" />}
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: space.color }} />
          {space.kind === 'inbox' && <Scissors size={11} className="shrink-0" />}<span className="truncate">{space.name}</span>
          <span className="font-normal normal-case">{space.pages || ''}</span>
        </button>
        {space.kind === 'normal' && <Link className="rounded px-1 text-sm leading-none hover:bg-zinc-200 md:hidden md:group-hover:block" title={`New article in ${space.name}`} aria-label={`New article in ${space.name}`} to={`/kb/new?space=${space.id}`}>+</Link>}
      </div>
      {open && roots.slice(0, limit).map((n) => <Node key={n.id} node={n} kids={kids} depth={0} activeId={activeId} ancestors={ancestors} article={space.kind === 'normal'} />)}
      {open && roots.length > limit && <p className="px-6 text-xs text-zinc-400">+ {roots.length - limit} older entries (search to find)</p>}
      {open && tree.isSuccess && roots.length === 0 && <p className="px-6 py-1 text-xs text-zinc-400">{space.kind === 'normal' ? 'No articles yet' : 'Empty'}</p>}
    </div>
  )
}

function Node({ node, kids, depth, activeId, ancestors, article }: {
  node: KBTreeNode; kids: Map<number | null, KBTreeNode[]>; depth: number; activeId: number | null; ancestors: Set<number>; article: boolean
}) {
  const children = kids.get(node.id) ?? []
  const [open, setOpen] = useState(ancestors.has(node.id))
  useEffect(() => { if (ancestors.has(node.id)) setOpen(true) }, [ancestors, node.id])
  const active = node.id === activeId
  return (
    <div>
      <div className={`group flex items-center rounded text-sm ${active ? 'bg-brand-50 font-medium text-brand-700' : 'text-zinc-700 hover:bg-zinc-100'}`}
        style={{ paddingLeft: depth * 12 + 4 }}>
        <button className={`p-0.5 text-zinc-400 ${children.length ? '' : 'invisible'}`} onClick={() => setOpen((v) => !v)} aria-label={open ? 'Collapse' : 'Expand'}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
        <Link to={`/kb/${node.id}`} className={`flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-1 ${node.draft && !active ? 'text-zinc-500' : ''}`} title={node.title}>
          <span className="truncate">{node.title}</span>
          {node.draft && <span className="shrink-0 rounded bg-amber-100 px-1 text-[10px] font-medium text-amber-800">Draft</span>}
        </Link>
        <Link className="mr-1 hidden rounded px-1 text-xs text-zinc-400 hover:bg-zinc-200 group-hover:block" title={article ? 'New article under this one' : 'Add subpage'} to={`/kb/new?parent=${node.id}`}>+</Link>
      </div>
      {open && children.map((c) => <Node key={c.id} node={c} kids={kids} depth={depth + 1} activeId={activeId} ancestors={ancestors} article={article} />)}
    </div>
  )
}

const SWATCHES = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#64748b']

function NewSpace({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const create = useMutation({
    mutationFn: () => post('/api/kb/spaces', { name }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['kb-spaces'] }); qc.invalidateQueries({ queryKey: ['kb-overview'] }); onDone() },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate() }
  return (
    <form onSubmit={submit} className="mt-3 px-1">
      <input className="input py-1 text-sm" autoFocus placeholder="Category name, e.g. Billing" aria-label="Category name" value={name} onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') onDone() }} onBlur={() => { if (!name.trim()) onDone() }} />
      <FormError error={create.error} />
    </form>
  )
}

// /kb — the knowledge base front page: search, categories, drafts, recent.
export function KBHome() {
  const [q, setQ] = useState('')
  const term = q.trim()
  const overview = useQuery({ queryKey: ['kb-overview'], queryFn: () => get<KBOverview>('/api/kb/overview') })
  const results = useQuery({
    queryKey: ['kb-articles', term],
    queryFn: () => get<{ items: KBArticle[] }>(`/api/kb/articles?q=${encodeURIComponent(term)}&limit=20`),
    enabled: !!term,
  })
  const [adding, setAdding] = useState(false)
  const o = overview.data
  const names = new Map(o?.categories.map((c) => [c.id, c.name]))
  const total = o?.categories.reduce((n, c) => n + c.pages, 0) ?? 0

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 md:px-8 md:py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight md:text-2xl">Knowledge base</h1>
          <p className="mt-1 max-w-xl text-sm text-zinc-500">Answers your team writes once and reuses. Published articles are offered in the reply editor's Insert menu.</p>
        </div>
        <Link className="btn-primary hidden md:inline-flex" to="/kb/new"><FilePlus2 size={15} />New article</Link>
      </div>

      <div className="relative mt-5">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
        <input className="input py-2.5 pl-9" type="search" placeholder="Search published articles" aria-label="Search published articles"
          value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setQ('') }} />
      </div>

      {term ? (
        <section className="mt-4" aria-live="polite">
          {results.data && (results.data.items.length === 0
            ? <p className="py-6 text-sm text-zinc-500">No published article matches "{term}". <Link className="text-brand-700 hover:underline" to={`/search?q=${encodeURIComponent(term)}`}>Search drafts and everything else</Link></p>
            : (
              <>
                <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 bg-white">
                  {results.data.items.map((a) => (
                    <li key={a.id}>
                      <Link to={`/kb/${a.id}`} className="block px-4 py-3 hover:bg-zinc-50">
                        <span className="font-medium">{a.title}</span> <span className="text-xs text-zinc-500">in {a.space}</span>
                        {a.snippet && <span className="mt-0.5 block truncate text-sm text-zinc-500">{a.snippet}</span>}
                      </Link>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-zinc-500"><Link className="hover:underline" to={`/search?q=${encodeURIComponent(term)}`}>Search drafts and everything else</Link></p>
              </>
            ))}
        </section>
      ) : (
        <>
          {o && total === 0 && (
            <div className="mt-6 rounded-xl border border-dashed border-zinc-300 bg-white p-6 text-center">
              <BookOpen className="mx-auto text-zinc-300" size={32} />
              <h2 className="mt-2 font-semibold">Write your first article</h2>
              <p className="mx-auto mt-1 max-w-md text-sm text-zinc-500">Start with the question customers ask most. You can also turn a solved ticket into an article from the ticket's menu.</p>
              <Link className="btn-primary mt-4 inline-flex" to="/kb/new"><FilePlus2 size={15} />New article</Link>
            </div>
          )}

          <section className="mt-6">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Categories</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {o?.categories.map((c) => <CategoryCard key={c.id} category={c} />)}
              {adding ? <CategoryForm onDone={() => setAdding(false)} /> : (
                <button className="flex min-h-28 items-center justify-center gap-1.5 rounded-xl border border-dashed border-zinc-300 text-sm text-zinc-500 hover:border-zinc-400 hover:text-zinc-800" onClick={() => setAdding(true)}>
                  <FolderPlus size={15} />New category
                </button>
              )}
            </div>
          </section>

          {o && o.drafts.length > 0 && (
            <section className="mt-8">
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Drafts <span className="font-normal normal-case">· not offered in replies yet</span></h2>
              <ArticleList items={o.drafts} names={names} />
            </section>
          )}
          {o && o.recent.length > 0 && (
            <section className="mt-8">
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Recently updated</h2>
              <ArticleList items={o.recent} names={names} />
            </section>
          )}
          <p className="mt-10 text-xs text-zinc-400">Tip: link to another article with <code>[[Article title]]</code>, and mention work with <code>[[ticket:12]]</code> or <code>[[issue:WD-3]]</code>.</p>
        </>
      )}
    </div>
  )
}

// /kb/c/:spaceId — every article in one category, in tree order.
export function CategoryPage() {
  const { spaceId } = useParams()
  const sid = Number(spaceId)
  const overview = useQuery({ queryKey: ['kb-overview'], queryFn: () => get<KBOverview>('/api/kb/overview') })
  const tree = useQuery({ queryKey: ['kb-tree', sid], queryFn: () => get<{ items: KBTreeNode[] }>(`/api/kb/spaces/${sid}/tree`) })
  const [editing, setEditing] = useState(false)
  const c = overview.data?.categories.find((x) => x.id === sid)
  const rows = useMemo(() => {
    const kids = new Map<number | null, KBTreeNode[]>()
    for (const n of tree.data?.items ?? []) kids.set(n.parent_id, [...(kids.get(n.parent_id) ?? []), n])
    const out: { node: KBTreeNode; depth: number }[] = []
    const walk = (p: number | null, depth: number) => { for (const n of kids.get(p) ?? []) { out.push({ node: n, depth }); walk(n.id, depth + 1) } }
    walk(null, 0)
    return out
  }, [tree.data])
  if (overview.data && !c) return <p className="p-8 text-sm text-zinc-500">This category doesn't exist or you can't open it. <Link className="text-brand-700 hover:underline" to="/kb">Back to the knowledge base</Link></p>
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 md:px-8 md:py-8">
      <Link to="/kb" className="inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-800"><ArrowLeft size={14} />Knowledge base</Link>
      {c && (editing ? <div className="mt-3"><CategoryForm category={c} onDone={() => setEditing(false)} /></div> : (
        <div className="mt-2 flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight"><span className="h-3 w-3 shrink-0 rounded-full" style={{ background: c.color }} /><span className="truncate">{c.name}</span></h1>
            {c.description && <p className="mt-1 text-sm text-zinc-500">{c.description}</p>}
            <p className="mt-1 text-xs text-zinc-400">{c.published} published{c.drafts > 0 && `, ${c.drafts} draft${c.drafts === 1 ? '' : 's'}`}</p>
          </div>
          <button className="btn-ghost border border-zinc-200" onClick={() => setEditing(true)}><Pencil size={14} />Edit</button>
          <Link className="btn-primary" to={`/kb/new?space=${c.id}`}><FilePlus2 size={15} />New article</Link>
        </div>
      ))}
      <ul className="mt-6 divide-y divide-zinc-100 rounded-lg border border-zinc-200 bg-white text-sm">
        {rows.map(({ node, depth }) => (
          <li key={node.id}>
            <Link to={`/kb/${node.id}`} className="flex items-center gap-2 py-2.5 pr-4 hover:bg-zinc-50" style={{ paddingLeft: 16 + depth * 20 }}>
              <span className={`min-w-0 flex-1 truncate ${depth ? '' : 'font-medium'} ${node.draft ? 'text-zinc-500' : ''}`}>{node.title}</span>
              {node.draft && <span className="shrink-0 rounded bg-amber-100 px-1.5 text-[11px] font-medium text-amber-800">Draft</span>}
              <span className="w-24 shrink-0 text-right text-xs text-zinc-400">{ago(node.updated_at)}</span>
            </Link>
          </li>
        ))}
        {tree.isSuccess && rows.length === 0 && <li className="px-4 py-6 text-center text-zinc-500">No articles yet. <Link className="text-brand-700 hover:underline" to={`/kb/new?space=${sid}`}>Write the first one</Link></li>}
      </ul>
    </div>
  )
}

function ArticleList({ items, names }: { items: KBArticleRef[]; names: Map<number, string> }) {
  return (
    <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 bg-white text-sm">
      {items.map((a) => (
        <li key={a.id}>
          <Link to={`/kb/${a.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-zinc-50">
            <span className="min-w-0 flex-1 truncate font-medium">{a.title}</span>
            <span className="hidden shrink-0 text-xs text-zinc-500 sm:inline">{names.get(a.space_id)}</span>
            <span className="w-24 shrink-0 text-right text-xs text-zinc-400">{ago(a.updated_at)}</span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

function CategoryCard({ category: c }: { category: KBCategory }) {
  const [editing, setEditing] = useState(false)
  if (editing) return <CategoryForm category={c} onDone={() => setEditing(false)} />
  const more = c.published - c.articles.length
  return (
    <div className="group flex flex-col rounded-xl border border-zinc-200 bg-white p-4">
      <div className="flex items-center gap-2">
        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: c.color }} />
        <h3 className="min-w-0 flex-1 truncate font-semibold"><Link className="hover:underline" to={`/kb/c/${c.id}`}>{c.name}</Link></h3>
        <button className="btn-ghost p-1 text-zinc-400 md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100" onClick={() => setEditing(true)} aria-label={`Edit ${c.name}`} title="Edit category"><Pencil size={13} /></button>
      </div>
      {c.description && <p className="mt-1 line-clamp-2 text-sm text-zinc-500">{c.description}</p>}
      <ul className="mt-3 flex-1 space-y-1 text-sm">
        {c.articles.map((a) => <li key={a.id} className="truncate"><Link className="text-zinc-700 hover:text-brand-700 hover:underline" to={`/kb/${a.id}`}>{a.title}</Link></li>)}
        {c.articles.length === 0 && <li className="text-zinc-400">No published articles yet</li>}
      </ul>
      <div className="mt-3 flex items-center gap-2 border-t border-zinc-100 pt-2 text-xs text-zinc-500">
        <span className="flex-1">{c.published} published{c.drafts > 0 && `, ${c.drafts} draft${c.drafts === 1 ? '' : 's'}`}</span>
        {more > 0 && <Link className="font-medium text-brand-700 hover:underline" to={`/kb/c/${c.id}`}>View all</Link>}
        <Link className="font-medium text-brand-700 hover:underline" to={`/kb/new?space=${c.id}`}>+ Article</Link>
      </div>
    </div>
  )
}

function CategoryForm({ category, onDone }: { category?: KBCategory; onDone: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState(category?.name ?? '')
  const [description, setDescription] = useState(category?.description ?? '')
  const [color, setColor] = useState(category?.color ?? SWATCHES[0])
  const refresh = () => { qc.invalidateQueries({ queryKey: ['kb-overview'] }); qc.invalidateQueries({ queryKey: ['kb-spaces'] }); qc.invalidateQueries({ queryKey: ['kb-page'] }) }
  const save = useMutation({
    mutationFn: () => category
      ? patch(`/api/kb/spaces/${category.id}`, { name, description, color })
      : post('/api/kb/spaces', { name, description, color }),
    onSuccess: () => { refresh(); onDone() },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/kb/spaces/${category!.id}`), onSuccess: () => { refresh(); onDone() } })
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate() }
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-xl border border-brand-300 bg-white p-4 shadow-sm"
      onKeyDown={(e) => { if (e.key === 'Escape') onDone() }}>
      <input className="input py-1.5" autoFocus required maxLength={60} placeholder="Category name, e.g. Billing" aria-label="Category name" value={name} onChange={(e) => setName(e.target.value)} />
      <textarea className="input min-h-14 py-1.5 text-sm" maxLength={300} placeholder="What it covers (optional)" aria-label="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Colour">
        {SWATCHES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={color === s} aria-label={s} onClick={() => setColor(s)}
            className={`h-5 w-5 rounded-full ${color === s ? 'ring-2 ring-zinc-900 ring-offset-1' : ''}`} style={{ background: s }} />
        ))}
      </div>
      <div className="mt-1 flex items-center gap-2">
        <button className="btn-primary py-1" disabled={save.isPending}>{category ? 'Save' : 'Add category'}</button>
        <button type="button" className="btn-ghost py-1" onClick={onDone}>Cancel</button>
        {category && (category.pages === 0
          ? <ConfirmButton className="btn-ghost ml-auto py-1 text-red-600" confirmLabel="Delete?" onConfirm={() => remove.mutate()}><Trash2 size={13} />Delete</ConfirmButton>
          : <span className="ml-auto text-xs text-zinc-400" title="Move or delete its articles first">{category.pages} article{category.pages === 1 ? '' : 's'}</span>)}
      </div>
      <FormError error={save.error || remove.error} />
    </form>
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
          <button key={s.id} className="btn-ghost border border-zinc-200" disabled={create.isPending} onClick={() => create.mutate(s.id)}>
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
  // Tasks have their own page, which also says when a key doesn't exist.
  useEffect(() => { nav(`/tasks/${encodeURIComponent(key)}`, { replace: true }) }, [key, nav])
  return <p className="p-8 text-sm text-zinc-500">Opening…</p>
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
      {selection && <blockquote className="max-h-48 overflow-y-auto border-l-4 border-zinc-200 pl-3 text-sm text-zinc-600">{selection}</blockquote>}
      <textarea className="input min-h-20" placeholder="Why it matters (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex items-center gap-2">
        <button className="btn-primary" disabled={!url || save.isPending} autoFocus>Save clip</button>
        <FormError error={save.error} />
      </div>
    </form>
  )
}
