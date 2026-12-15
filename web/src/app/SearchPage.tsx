import { useQuery } from '@tanstack/react-query'
import { BookOpen, Building2, CheckCircle2, KanbanSquare, Mail, PenTool, Search, Settings, UserRound } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { PageTitle } from '../pages/Page'
import { get } from '../lib/api'
import { ago, fullTime } from '../lib/format'
import { StatusPill } from '../pages/tickets/shared'
import type { SearchResult, TicketStatus } from '../lib/types'
import { useSettings } from '../pages/settings/registry'
import { useNav } from './nav'

type Kind = SearchResult['type']
const TYPES: { key: Kind; label: string; one: string; many: string; icon: typeof Mail }[] = [
  { key: 'ticket', label: 'Tickets', one: 'ticket', many: 'tickets', icon: Mail }, { key: 'issue', label: 'Board tasks', one: 'board task', many: 'board tasks', icon: KanbanSquare },
  { key: 'page', label: 'Knowledge', one: 'knowledge page', many: 'knowledge pages', icon: BookOpen }, { key: 'drawing', label: 'Drawings', one: 'drawing', many: 'drawings', icon: PenTool },
  { key: 'contact', label: 'Contacts', one: 'contact', many: 'contacts', icon: UserRound }, { key: 'company', label: 'Companies', one: 'company', many: 'companies', icon: Building2 },
]
const isKind = (s: string | null): s is Kind => TYPES.some((t) => t.key === s)

// Search across everything, as a page (no popup). The header search box
// lands here; typing updates the URL (q, and type when narrowed to one kind)
// so results can be bookmarked or shared.
export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState(params.get('q') ?? '')
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const type = isKind(params.get('type')) ? params.get('type') as Kind : null
  useEffect(() => { setQ(params.get('q') ?? '') }, [params])
  useEffect(() => { input.current?.focus() }, [])
  // Ctrl+K while already here: back to the box with the text selected.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); input.current?.select() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const setURL = (next: { q?: string; type?: Kind | null }) => {
    const nq = next.q ?? (params.get('q') ?? '')
    const nt = next.type === undefined ? type : next.type
    const p: Record<string, string> = {}
    if (nq) p.q = nq
    if (nt) p.type = nt
    setParams(p, { replace: true })
  }
  // Debounce typing into the URL.
  useEffect(() => {
    const t = setTimeout(() => { if ((params.get('q') ?? '') !== q.trim()) setURL({ q: q.trim() }) }, 250)
    return () => clearTimeout(t)
  }, [q]) // eslint-disable-line react-hooks/exhaustive-deps
  const term = (params.get('q') ?? '').trim()
  // The everything view always loads: it gives the per-type counts for the tabs.
  const all = useQuery({
    queryKey: ['search', term],
    queryFn: () => get<{ items: SearchResult[]; limit: number }>(`/api/search?q=${encodeURIComponent(term)}`),
    enabled: term.length >= 2,
    placeholderData: (prev) => prev,
  })
  const one = useQuery({
    queryKey: ['search', term, type],
    queryFn: () => get<{ items: SearchResult[]; limit: number }>(`/api/search?q=${encodeURIComponent(term)}&type=${type}`),
    enabled: term.length >= 2 && !!type,
    placeholderData: (prev) => prev,
  })
  const lower = term.toLowerCase()
  const { nav: allNav } = useNav()
  const nav = type ? [] : allNav.filter((n) => lower && n.label.toLowerCase().includes(lower))
  const { items: SETTINGS } = useSettings()
  const settings = type ? [] : SETTINGS.filter((s) => lower.length >= 2 && `${s.title} ${s.desc} ${s.keywords ?? ''}`.toLowerCase().includes(lower)).slice(0, 6)
  const group = (items: SearchResult[] | undefined) => {
    const m = new Map<Kind, SearchResult[]>()
    for (const r of items ?? []) m.set(r.type, [...(m.get(r.type) ?? []), r])
    return m
  }
  const counts = useMemo(() => group(all.data?.items), [all.data])
  const byType = useMemo(() => (type ? group(one.data?.items) : counts), [type, one.data, counts])
  const perType = all.data?.limit ?? 8
  // Contacts and companies come from one searcher sharing its limit, so
  // "more" there means the shared limit was reached.
  const full = (k: Kind) => (k === 'contact' || k === 'company'
    ? (counts.get('contact')?.length ?? 0) + (counts.get('company')?.length ?? 0) >= perType
    : (counts.get(k)?.length ?? 0) >= perType)
  const loading = type ? one.isFetching && !one.data : all.isFetching && !all.data
  const shown = type ? (byType.get(type)?.length ?? 0) : (all.data?.items.length ?? 0) + nav.length + settings.length
  const tabs = TYPES.filter((t) => counts.has(t.key) || t.key === type)

  // Arrow keys move between the box and the results.
  const links = () => Array.from(list.current?.querySelectorAll<HTMLAnchorElement>('a[data-result]') ?? [])
  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const all = links()
    const i = all.indexOf(document.activeElement as HTMLAnchorElement)
    if (i < 0) return
    e.preventDefault()
    if (e.key === 'ArrowUp' && i === 0) input.current?.focus()
    else all[Math.min(all.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-5 md:px-8 md:py-8">
      <PageTitle title="Search" className="mb-4" />
      <div className="relative">
        <Search size={18} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" />
        <input ref={input} type="search" className="input h-12 pl-11 text-base" placeholder="Search tickets, tasks, pages, contacts…" aria-label="Search"
          value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQ('')
            if (e.key === 'ArrowDown') { const first = links()[0]; if (first) { e.preventDefault(); first.focus() } }
          }} />
      </div>
      {term.length < 2 ? (
        <p className="mt-8 text-center text-sm text-zinc-500">Type at least two characters. Search finds tickets (and the mail in them), board tasks, knowledge pages, drawings, contacts and settings.</p>
      ) : (
        <>
          {tabs.length > 0 && (
            <nav className="-mx-1 mt-4 flex gap-1 overflow-x-auto px-1 pb-1" aria-label="Result types">
              <Tab active={!type} onClick={() => setURL({ type: null })}>All</Tab>
              {tabs.map((t) => (
                <Tab key={t.key} active={type === t.key} onClick={() => setURL({ type: t.key })}>
                  {t.label}<span className="text-zinc-400">{type === t.key && one.data
                    ? `${shown}${shown >= one.data.limit ? '+' : ''}`
                    : `${counts.get(t.key)?.length ?? 0}${full(t.key) ? '+' : ''}`}</span>
                </Tab>
              ))}
            </nav>
          )}
          <div ref={list} onKeyDown={onListKey} className="mt-4 space-y-8">
            <p className="text-sm text-zinc-500" aria-live="polite">
              {loading ? 'Searching…' : type
                ? `${shown}${one.data && shown >= one.data.limit ? '+' : ''} ${TYPES.find((t) => t.key === type)![shown === 1 ? 'one' : 'many']} matching “${term}”`
                : `${shown} result${shown === 1 ? '' : 's'} for “${term}”`}
            </p>
            {nav.length > 0 && (
              <Group title="Go to">
                {nav.map((n) => <Row key={n.to} to={n.to} icon={n.icon} title={n.label} />)}
              </Group>
            )}
            {TYPES.filter((t) => byType.has(t.key)).map((t) => (
              <Group key={t.key} title={t.label} count={type ? undefined : byType.get(t.key)!.length}
                more={!type && full(t.key)
                  ? <button className="font-medium normal-case tracking-normal text-brand-600 hover:underline" onClick={() => setURL({ type: t.key })}>Show more {t.many}</button>
                  : type === 'ticket' ? <Link to={`/tickets?view=all&q=${encodeURIComponent(term)}`} className="font-medium normal-case tracking-normal text-brand-600 hover:underline">Open in Tickets</Link> : undefined}>
                {byType.get(t.key)!.map((r) => <ResultRow key={`${r.type}-${r.id}`} r={r} icon={t.icon} term={term} />)}
              </Group>
            ))}
            {settings.length > 0 && (
              <Group title="Settings">
                {settings.map((s) => <Row key={s.key} to={s.href ?? `/settings/${s.key}`} icon={s.icon ?? Settings} title={s.title} snippet={s.desc} />)}
              </Group>
            )}
            {!loading && !(type ? one.isFetching : all.isFetching) && shown === 0 && (
              <div className="card px-6 py-10 text-center">
                <Search size={22} className="mx-auto text-zinc-300" />
                <p className="mt-2 text-sm font-medium">Nothing matches “{term}”</p>
                <p className="mt-1 text-sm text-zinc-500">{type ? <>Try <button className="text-brand-600 hover:underline" onClick={() => setURL({ type: null })}>all types</button>, or fewer words.</> : 'Try fewer or shorter words: each word matches the start of a word, so “inv” finds “invoice”.'}</p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} aria-current={active ? 'true' : undefined}
      className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-sm ${active ? 'border-brand-600 bg-brand-50 font-medium text-brand-700' : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'}`}>
      {children}
    </button>
  )
}

function Group({ title, count, more, children }: { title: string; count?: number; more?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">{title}{count ? <span className="text-zinc-400">{count}</span> : null}{more && <span className="ml-auto">{more}</span>}</h2>
      <ul className="card divide-y divide-zinc-100 overflow-hidden">{children}</ul>
    </section>
  )
}

// Mark where the search words appear (plain text, no HTML from the server).
function Marked({ text, term }: { text: string; term?: string }) {
  const words = (term ?? '').toLowerCase().split(/\s+/).filter((w) => w.length >= 2)
  if (!words.length) return <>{text}</>
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
  return <>{text.split(re).map((part, i) => (i % 2 ? <mark key={i} className="rounded-sm bg-amber-100 px-0.5 text-inherit">{part}</mark> : part))}</>
}

function State({ r }: { r: SearchResult }) {
  if (r.type === 'ticket' && r.status) return <StatusPill s={r.status as TicketStatus} name={r.status_name} />
  if (r.type === 'issue' && r.status_name) return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${r.done ? 'bg-emerald-50 text-emerald-700' : 'bg-zinc-100 text-zinc-700'}`}>
      {r.done && <CheckCircle2 size={11} />}{r.status_name}
    </span>
  )
  return null
}

function ResultRow({ r, icon, term }: { r: SearchResult; icon: typeof Mail; term: string }) {
  const when = r.at ? <span className="whitespace-nowrap text-xs text-zinc-400" title={fullTime(r.at)}>{ago(r.at)}</span> : null
  const state = <State r={r} />
  return (
    <Row to={r.href} icon={icon} title={r.title} term={term} lead={r.ref} meta={r.meta} snippet={r.snippet}
      side={(r.status_name || r.status || r.at) ? <>{state}{when}</> : undefined} />
  )
}

function Row({ to, icon: Icon, title, snippet, term, lead, meta, side }: { to: string; icon: typeof Mail; title: string; snippet?: string; term?: string; lead?: string; meta?: string; side?: React.ReactNode }) {
  return (
    <li>
      <Link to={to} data-result className="flex items-start gap-3 px-4 py-3 hover:bg-zinc-50 focus:bg-brand-50 focus:outline-none">
        <Icon size={16} className="mt-0.5 shrink-0 text-zinc-400" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-1.5">
            {lead && <span className="shrink-0 font-mono text-xs text-zinc-400">{lead}</span>}
            <span className="truncate text-sm font-medium"><Marked text={title} term={term} /></span>
          </span>
          {meta && <span className="block truncate text-xs text-zinc-600"><Marked text={meta} term={term} /></span>}
          {snippet && <span className="mt-0.5 line-clamp-2 text-xs text-zinc-500"><Marked text={snippet} term={term} /></span>}
          {side && <span className="mt-1.5 flex items-center gap-2 sm:hidden">{side}</span>}
        </span>
        {side && <span className="hidden shrink-0 items-center gap-2 sm:flex">{side}</span>}
      </Link>
    </li>
  )
}
