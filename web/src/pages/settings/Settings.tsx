import { AlertCircle, ArrowUpRight, Check, ChevronLeft, ChevronRight, History, Lightbulb, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Navigate, Outlet, useLocation, useParams } from 'react-router-dom'
import { pushRecent, recentKeys, useSettings, useStatuses, type SettingItem, type Status } from './registry'

// Settings is a hub of cards grouped by area (like Freshdesk's admin); each
// setting has its own page at /settings/:key with the area list on the left.
export function SettingsLayout() {
  // /settings/rules/12 still belongs to "rules" in the area list.
  const parts = useLocation().pathname.split('/')
  const key = parts[2] || undefined
  // Editors (e.g. /settings/rules/new) get the full width to work in.
  const focus = parts.length > 3
  const { groups, hub } = useSettings()
  // Your own pages (profile, security…) list only themselves: the admin
  // areas are noise there.
  const mine = groups.find((g) => g.personal && g.items.some((i) => i.key === key))
  const GROUPS = mine ? [mine] : hub
  return (
    <div className="flex min-h-full">
      <aside className={`sticky top-0 hidden ${focus ? '' : 'lg:block'} h-[100dvh] w-72 shrink-0 overflow-y-auto border-r border-zinc-200 bg-white px-3 py-6`}>
        <Link to="/settings" className="mb-4 block px-3 text-xs font-semibold uppercase tracking-wide text-zinc-500 hover:text-zinc-800">Settings</Link>
        <nav className="space-y-1" aria-label="Settings areas">
          {GROUPS.map((g) => {
            const open = !!key && g.items.some((i) => i.key === key)
            return (
              <div key={g.key}>
                <Link to={key ? `/settings/${g.items.find((i) => !i.href)?.key ?? ''}` : `/settings#${g.key}`}
                  onClick={(e) => { if (!key) { e.preventDefault(); document.getElementById(`group-${g.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) } }}
                  className={`flex gap-3 rounded-lg px-3 py-2.5 hover:bg-zinc-100 ${open ? 'text-brand-700' : ''}`}>
                  <g.icon size={18} className={`mt-0.5 shrink-0 ${open ? 'text-brand-600' : 'text-zinc-500'}`} />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{g.title}</span>
                    {!key && <span className="block text-xs text-zinc-500">{g.desc}</span>}
                  </span>
                </Link>
                {key && (
                  <div className="mb-2 ml-[1.35rem] border-l border-zinc-200 pl-3">
                    {g.items.map((i) => i.href ? (
                      <Link key={i.key} to={i.href} className="flex items-center gap-1 rounded-md px-2 py-1.5 text-sm text-zinc-600 hover:bg-zinc-100">
                        {i.title}<ArrowUpRight size={12} className="text-zinc-400" />
                      </Link>
                    ) : (
                      <NavLink key={i.key} to={`/settings/${i.key}`}
                        className={({ isActive }) => `block rounded-md px-2 py-1.5 text-sm ${isActive
                          ? 'bg-brand-50 font-medium text-brand-700'
                          : 'text-zinc-600 hover:bg-zinc-100'}`}>
                        {i.title}
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </nav>
      </aside>
      <div className="min-w-0 flex-1"><Outlet /></div>
    </div>
  )
}

function StatusLine({ s }: { s?: Status }) {
  if (!s) return <span className="block h-4" />
  return (
    <span className={`mt-2 flex items-center gap-1 text-xs ${s.warn ? 'text-amber-700' : 'text-zinc-500'}`}>
      {s.warn && <AlertCircle size={12} />}{s.text}
    </span>
  )
}

function Card({ item, status }: { item: SettingItem; status?: Status }) {
  const to = item.href ?? `/settings/${item.key}`
  return (
    <Link to={to} data-setting={item.key}
      className="group flex gap-3 rounded-xl border border-transparent p-3 transition-colors hover:border-zinc-200 hover:bg-white hover:shadow-sm">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-600 group-hover:bg-brand-50 group-hover:text-brand-600">
        <item.icon size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          {item.title}
          {status?.ok && !status.warn && <Check size={14} className="text-emerald-600" aria-label="Configured" />}
          {item.href && <ArrowUpRight size={13} className="text-zinc-400" aria-label="Opens elsewhere" />}
        </span>
        <span className="mt-0.5 block text-xs leading-5 text-zinc-500">{item.desc}</span>
        <StatusLine s={status} />
      </span>
    </Link>
  )
}

export function SettingsHome() {
  const location = useLocation()
  const statuses = useStatuses()
  const { hub: GROUPS, groups, items: ITEMS, find: findItem } = useSettings()
  const personal = groups.filter((g) => g.personal).flatMap((g) => g.items)
  const [q, setQ] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const recent = useMemo(() => recentKeys().map(findItem).filter(Boolean) as SettingItem[], []) // eslint-disable-line react-hooks/exhaustive-deps

  // "/" jumps to the search box, as in the inbox.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) && !t.isContentEditable) { e.preventDefault(); input.current?.focus() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // /settings#workflows scrolls to that area (breadcrumb links use it).
  useEffect(() => {
    const el = location.hash && document.getElementById(`group-${location.hash.slice(1)}`)
    if (el) el.scrollIntoView({ block: 'start' })
  }, [location.hash])

  // Old links pointed at /settings#mailboxes.
  const legacy = findItem(location.hash.slice(1))
  if (legacy && !legacy.href) return <Navigate to={`/settings/${legacy.key}`} replace />

  const needle = q.trim().toLowerCase()
  const results = needle
    ? ITEMS.filter((i) => `${i.title} ${i.desc} ${i.keywords ?? ''} ${i.group.title}`.toLowerCase().includes(needle))
    : []

  return (
    <div className="mx-auto max-w-6xl px-4 py-5 md:px-8 md:py-8">
      <h1 className="text-xl font-semibold tracking-tight md:text-2xl">Settings</h1>
      <p className="mt-1 text-sm text-zinc-500">Everything that shapes how workdesk works for your team.</p>
      {personal.length > 0 && (
        <p className="mt-2 flex flex-wrap items-center gap-x-1 text-sm text-zinc-500" data-testid="account-links">
          Your own:
          {personal.map((i, n) => (
            <span key={i.key}><Link to={`/settings/${i.key}`} className="text-brand-700 hover:underline">{i.title.toLowerCase()}</Link>{n < personal.length - 1 ? ',' : ''}</span>
          ))}
          <span className="hidden md:inline">· also in the menu under your name</span>
        </p>
      )}

      <div className="relative mt-5">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
        <input ref={input} className="input h-11 pl-9 pr-16 text-[15px]" placeholder="Search settings" aria-label="Search settings"
          value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') setQ('') }} />
        {q
          ? <button className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-zinc-400 hover:text-zinc-700" onClick={() => setQ('')} aria-label="Clear search"><X size={16} /></button>
          : <kbd className="kbd absolute right-3 top-1/2 hidden -translate-y-1/2 md:inline">/</kbd>}
      </div>

      {needle ? (
        <section className="mt-8">
          <h2 className="mb-2 text-sm font-medium text-zinc-500">{results.length ? `${results.length} matching` : 'No setting matches'} “{q.trim()}”</h2>
          <div className="grid gap-1 sm:grid-cols-2 xl:grid-cols-3">
            {results.map((i) => <Card key={i.key} item={i} status={statuses[i.key]} />)}
          </div>
        </section>
      ) : (
        <>
          {recent.length > 0 && (
            <section className="mt-8">
              <h2 className="mb-3 flex items-center gap-2 text-base font-semibold"><History size={16} className="text-zinc-400" />Recent</h2>
              <div className="flex flex-wrap gap-2">
                {recent.map((i) => (
                  <Link key={i.key} to={`/settings/${i.key}`}
                    className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-brand-700 hover:border-brand-300">
                    <i.icon size={15} />{i.title}
                  </Link>
                ))}
              </div>
            </section>
          )}
          {GROUPS.map((g) => {
            const tracked = g.items.filter((i) => statuses[i.key]?.ok !== undefined)
            const done = tracked.filter((i) => statuses[i.key]?.ok).length
            return (
              <section key={g.key} id={`group-${g.key}`} className="mt-10 scroll-mt-6">
                <div className="mb-2 flex items-baseline justify-between gap-3 border-b border-zinc-200 pb-2">
                  <div>
                    <h2 className="text-lg font-semibold">{g.title}</h2>
                    <p className="text-xs text-zinc-500 lg:hidden">{g.desc}</p>
                  </div>
                  {tracked.length > 0 && (
                    <span className={`flex shrink-0 items-center gap-1 text-xs ${done === tracked.length ? 'text-emerald-700' : 'text-zinc-500'}`}>
                      {done} of {tracked.length} configured{done === tracked.length && <Check size={13} />}
                    </span>
                  )}
                </div>
                <div className="grid gap-1 sm:grid-cols-2 xl:grid-cols-3">
                  {g.items.map((i) => <Card key={i.key} item={i} status={statuses[i.key]} />)}
                </div>
              </section>
            )
          })}
        </>
      )}
    </div>
  )
}

export function SettingsPage() {
  const { key } = useParams()
  const { items: ITEMS, find: findItem } = useSettings()
  const item = findItem(key)
  const statuses = useStatuses()
  useEffect(() => { if (item && !item.href) pushRecent(item.key) }, [item])
  if (!item || !item.element) return <Navigate to={item?.href ?? '/settings'} replace />

  // Neighbours in reading order, for quick stepping through everything.
  // Your own pages step among themselves, workspace pages among theirs.
  const pages = ITEMS.filter((i) => !i.href && !!i.group.personal === !!item.group.personal)
  const idx = pages.findIndex((i) => i.key === item.key)
  const prev = pages[idx - 1], next = pages[idx + 1]
  const status = statuses[item.key]

  return (
    <div className="mx-auto max-w-6xl px-4 py-5 md:px-8 md:py-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={15} className="lg:hidden" />Settings</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 lg:block" />
        {item.group.personal
          ? <span className="hidden lg:inline">{item.group.title}</span>
          : <Link to={`/settings#${item.group.key}`} className="hidden hover:text-zinc-900 lg:inline">{item.group.title}</Link>}
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
          <item.icon size={22} />
        </span>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight md:text-2xl">{item.title}</h1>
          <p className="mt-1 max-w-2xl text-sm text-zinc-500">{item.about ?? item.desc}</p>
          {status && <StatusLine s={status} />}
        </div>
      </header>
      {/* Narrower screens: help folds into a bar above the content. */}
      {item.help && (
        <details className="group mb-4 rounded-xl border border-zinc-200 bg-zinc-50/80 text-sm 2xl:hidden">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 font-medium">
            <Lightbulb size={15} className="text-amber-500" />{item.help.title}<ChevronRight size={14} className="ml-auto text-zinc-400 transition-transform group-open:rotate-90" />
          </summary>
          <ol className="space-y-2 px-4 pb-4">
            {item.help.points.map((p, i) => <li key={i} className="flex gap-2.5 text-zinc-600"><span className="w-4 shrink-0 text-right text-xs font-semibold text-zinc-400">{i + 1}.</span><span>{p}</span></li>)}
          </ol>
        </details>
      )}
      <div className={item.help ? 'grid gap-6 2xl:grid-cols-[minmax(0,1fr)_18rem]' : 'max-w-4xl'}>
        <div className="min-w-0">{item.element()}</div>
        {item.help && (
          <aside className="hidden h-fit rounded-xl border border-zinc-200 bg-zinc-50/80 p-5 text-sm 2xl:sticky 2xl:top-6 2xl:block" aria-label="Help">
            <h2 className="flex items-center gap-2 font-semibold"><Lightbulb size={15} className="text-amber-500" />{item.help.title}</h2>
            <ol className="mt-3 space-y-2.5">
              {item.help.points.map((p, i) => (
                <li key={i} className="flex gap-2.5 text-zinc-600">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white text-[11px] font-semibold text-zinc-500 ring-1 ring-zinc-200">{i + 1}</span>
                  <span>{p}</span>
                </li>
              ))}
            </ol>
          </aside>
        )}
      </div>
      <div className="mt-8 flex justify-between gap-3 border-t border-zinc-200 pt-4 text-sm">
        {prev ? <Link to={`/settings/${prev.key}`} className="flex items-center gap-1 text-zinc-500 hover:text-zinc-900"><ChevronLeft size={15} />{prev.title}</Link> : <span />}
        {next && <Link to={`/settings/${next.key}`} className="flex items-center gap-1 text-zinc-500 hover:text-zinc-900">{next.title}<ChevronRight size={15} /></Link>}
      </div>
    </div>
  )
}
