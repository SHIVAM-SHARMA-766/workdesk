import { useQuery } from '@tanstack/react-query'
import { BookOpen, Building2, KanbanSquare, Mail, PenTool, Search, Settings, UserRound } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { get } from '../lib/api'
import { ago, fullTime } from '../lib/format'
import { StatusPill } from '../pages/tickets/shared'
import type { SearchResult } from '../lib/types'
import { useSettings } from '../pages/settings/registry'
import { useNav } from './nav'

const TYPES: { key: SearchResult['type']; label: string; icon: typeof Mail }[] = [
  { key: 'ticket', label: 'Tickets', icon: Mail }, { key: 'issue', label: 'Board tasks', icon: KanbanSquare },
  { key: 'page', label: 'Knowledge', icon: BookOpen }, { key: 'drawing', label: 'Drawings', icon: PenTool },
  { key: 'contact', label: 'Contacts', icon: UserRound }, { key: 'company', label: 'Companies', icon: Building2 },
]

// Search across everything, as a page (no popup). The header search box
// lands here; typing updates the URL so results can be bookmarked or shared.
export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState(params.get('q') ?? '')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { setQ(params.get('q') ?? '') }, [params])
  useEffect(() => { input.current?.focus() }, [])
  // Debounce typing into the URL.
  useEffect(() => {
    const t = setTimeout(() => { if ((params.get('q') ?? '') !== q.trim()) setParams(q.trim() ? { q: q.trim() } : {}, { replace: true }) }, 250)
    return () => clearTimeout(t)
  }, [q]) // eslint-disable-line react-hooks/exhaustive-deps
  const term = (params.get('q') ?? '').trim()
  const results = useQuery({
    queryKey: ['search', term],
    queryFn: () => get<{ items: SearchResult[] }>(`/api/search?q=${encodeURIComponent(term)}`),
    enabled: term.length >= 2,
    placeholderData: (prev) => prev,
  })
  const lower = term.toLowerCase()
  const { nav: allNav } = useNav()
  const nav = allNav.filter((n) => lower && n.label.toLowerCase().includes(lower))
  const { items: SETTINGS } = useSettings()
  const settings = SETTINGS.filter((s) => lower.length >= 2 && `${s.title} ${s.desc} ${s.keywords ?? ''}`.toLowerCase().includes(lower)).slice(0, 6)
  const byType = useMemo(() => {
    const m = new Map<string, SearchResult[]>()
    for (const r of results.data?.items ?? []) m.set(r.type, [...(m.get(r.type) ?? []), r])
    return m
  }, [results.data])
  const total = (results.data?.items.length ?? 0) + nav.length + settings.length

  return (
    <div className="mx-auto max-w-4xl px-4 py-5 md:px-8 md:py-8">
      <div className="relative">
        <Search size={18} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" />
        <input ref={input} className="input h-12 pl-11 text-base" placeholder="Search tickets, tasks, pages, contacts…" aria-label="Search"
          value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setQ('') }} />
      </div>
      {term.length < 2 ? (
        <p className="mt-8 text-center text-sm text-zinc-500">Type at least two characters. Press <kbd className="kbd">Ctrl</kbd> <kbd className="kbd">K</kbd> anywhere to jump here.</p>
      ) : (
        <div className="mt-6 space-y-8">
          <p className="text-sm text-zinc-500">{results.isFetching && !results.data ? 'Searching…' : `${total} result${total === 1 ? '' : 's'} for “${term}”`}</p>
          {nav.length > 0 && (
            <Group title="Go to">
              {nav.map((n) => <Row key={n.to} to={n.to} icon={n.icon} title={n.label} />)}
            </Group>
          )}
          {TYPES.filter((t) => byType.has(t.key)).map((t) => (
            <Group key={t.key} title={t.label} count={byType.get(t.key)!.length}
              more={t.key === 'ticket' ? <Link to={`/tickets?view=all&q=${encodeURIComponent(term)}`} className="font-medium normal-case tracking-normal text-brand-600 hover:underline">See all in Tickets</Link> : undefined}>
              {byType.get(t.key)!.map((r) => <Row key={`${r.type}-${r.id}`} to={r.href} icon={t.icon} title={r.title} snippet={r.snippet} term={term}
                lead={r.type === 'ticket' ? `#${r.id}` : undefined}
                side={r.type === 'ticket' && r.status ? <>
                  <StatusPill s={r.status} name={r.status_name} />
                  {r.at && <span className="whitespace-nowrap text-xs text-zinc-400" title={fullTime(r.at)}>{ago(r.at)}</span>}
                </> : undefined} />)}
            </Group>
          ))}
          {settings.length > 0 && (
            <Group title="Settings">
              {settings.map((s) => <Row key={s.key} to={s.href ?? `/settings/${s.key}`} icon={s.icon ?? Settings} title={s.title} snippet={s.desc} />)}
            </Group>
          )}
          {!results.isFetching && total === 0 && <p className="text-center text-sm text-zinc-500">Nothing found. Try fewer words.</p>}
        </div>
      )}
    </div>
  )
}

function Group({ title, count, more, children }: { title: string; count?: number; more?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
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

function Row({ to, icon: Icon, title, snippet, term, lead, side }: { to: string; icon: typeof Mail; title: string; snippet?: string; term?: string; lead?: string; side?: React.ReactNode }) {
  return (
    <li>
      <Link to={to} className="flex items-start gap-3 px-4 py-2.5 hover:bg-zinc-50">
        <Icon size={16} className="mt-0.5 shrink-0 text-zinc-400" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{lead && <span className="mr-1.5 font-mono text-xs font-normal text-zinc-400">{lead}</span>}<Marked text={title} term={term} /></span>
          {snippet && <span className="block truncate text-xs text-zinc-500"><Marked text={snippet} term={term} /></span>}
        </span>
        {side && <span className="flex shrink-0 items-center gap-2">{side}</span>}
      </Link>
    </li>
  )
}
