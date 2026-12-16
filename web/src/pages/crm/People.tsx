import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, ArrowUpDown, Building2, Plus, Search, UserRound, X } from 'lucide-react'
import { useState } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { ClearButton, Empty } from '../../components/Empty'
import { FormError } from '../../auth/AuthLayout'
import { get, post } from '../../lib/api'
import { ago, fmtNum, fullTime } from '../../lib/format'

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
import { useAccess } from '../../lib/access'
import type { Company, Contact } from '../../lib/types'

export function People() {
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState('')
  const nav = useNavigate()
  // Older links opened a drawer with ?contact=ID; contacts have a page now.
  const legacy = Number(params.get('contact')) || 0
  // ?company=ID narrows the list to one company's people (from Companies).
  const companyId = Number(params.get('company')) || 0
  const list = useQuery({ queryKey: ['contacts', q, companyId], queryFn: () => get<{ items: Contact[] }>(`/api/contacts?q=${encodeURIComponent(q)}${companyId ? `&company=${companyId}` : ''}`) })
  const companies = useQuery({ queryKey: ['companies', ''], queryFn: () => get<{ items: Company[] }>('/api/companies'), enabled: !!companyId })
  const companyName = companies.data?.items.find((c) => c.id === companyId)?.name
  const clearCompany = () => { const n = new URLSearchParams(params); n.delete('company'); setParams(n, { replace: true }) }
  const open = (cid: number) => nav(`/contacts/people/${cid}`)
  const qc = useQueryClient()
  const pending = useQuery({ queryKey: ['contacts', 'from-tickets'], queryFn: () => get<{ pending: number }>('/api/contacts/from-tickets') })
  const importAll = useMutation({
    mutationFn: () => post<{ created: number }>('/api/contacts/from-tickets'),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['contacts'] }); qc.invalidateQueries({ queryKey: ['companies'] }) },
  })
  const waiting = pending.data?.pending ?? 0
  if (legacy) return <Navigate to={`/contacts/people/${legacy}`} replace />
  return (
    <div className="px-3 py-3 md:px-6">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72"><Search size={14} className="absolute left-2.5 top-2.5 text-zinc-400" />
          <input className="input py-1.5 pl-8" placeholder="Name, email, company, title" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        {companyId > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 py-1 pl-2.5 pr-1 text-xs font-medium text-brand-700">
            <Building2 size={12} />At {companyName ?? '…'}
            <button type="button" className="rounded-full p-0.5 hover:bg-brand-100" onClick={clearCompany} aria-label="Show people from every company"><X size={12} /></button>
          </span>
        )}
        <Link className="btn-primary ml-auto" to="/contacts/people/new"><Plus size={14} />New contact</Link>
      </div>
      {waiting > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-brand-100 bg-brand-50/60 px-4 py-3 text-sm" role="status">
          <UserRound size={16} className="shrink-0 text-brand-600" />
          <span className="min-w-0 flex-1">{waiting} customer{waiting === 1 ? '' : 's'} who wrote in {waiting === 1 ? 'is' : 'are'} not a contact yet. New customers are added on their own from now on.</span>
          <button className="btn-primary" disabled={importAll.isPending} onClick={() => importAll.mutate()}>{importAll.isPending ? 'Adding…' : `Add ${waiting === 1 ? 'them' : `all ${waiting}`}`}</button>
          <FormError error={importAll.error} />
        </div>
      )}
      {importAll.data && waiting === 0 && <p className="mb-3 text-sm text-emerald-700" role="status">Added {importAll.data.created} contact{importAll.data.created === 1 ? '' : 's'}, with companies for business domains.</p>}
      {/* Phones: cards */}
      <div className="space-y-2 md:hidden">
        {list.data?.items.map((c) => (
          <Link key={c.id} to={`/contacts/people/${c.id}`} className="card block w-full p-3 text-left">
            <p className="font-medium">{c.name}{c.title && <span className="font-normal text-zinc-500"> · {c.title}</span>}</p>
            <p className="truncate text-xs text-zinc-500">{[c.company_name, c.emails[0]].filter(Boolean).join(' · ')}</p>
          </Link>
        ))}
      </div>
      <table className={`card hidden w-full overflow-hidden text-sm ${list.data?.items.length === 0 ? '' : 'md:table'}`}>
        <thead className="bg-zinc-50 text-left text-xs text-zinc-500"><tr>{['Name', 'Company', 'Email', 'Tickets', 'Last touch'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-zinc-100">
          {list.data?.items.map((c) => (
            <tr key={c.id} className="cursor-pointer hover:bg-zinc-50" onClick={() => open(c.id)}>
              <td className="px-3 py-2"><span className="font-medium">{c.name}</span>{c.title && <span className="block text-xs text-zinc-500">{c.title}</span>}</td>
              <td className="px-3 py-2 text-zinc-600">{c.company_name}</td>
              <td className="px-3 py-2 text-zinc-600">{c.emails[0]}{c.emails.length > 1 && <span className="text-xs text-zinc-400"> +{c.emails.length - 1}</span>}</td>
              <td className="px-3 py-2 text-zinc-600">{c.tickets > 0 ? <Link to={`/tickets?view=all&q=${encodeURIComponent(c.emails[0] ?? '')}`} onClick={(e) => e.stopPropagation()} className="hover:text-brand-700 hover:underline">{c.tickets}</Link> : <span className="text-zinc-400">0</span>}</td>
              <td className="px-3 py-2 text-xs text-zinc-500">{c.last_contact ? `${ago(c.last_contact)}` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.data?.items.length === 0 && (q.trim()
        ? <Empty icon={Search} title={`No contacts match “${q.trim()}”`} action={<ClearButton onClick={() => setQ('')} />}>{companyId > 0 && <>Only people at {companyName ?? 'this company'} are searched.</>}</Empty>
        : companyId ? <Empty icon={UserRound} title={`No one at ${companyName ?? 'this company'} yet`} action={<ClearButton onClick={clearCompany}>Show everyone</ClearButton>}>People writing from its domains join on their own.</Empty>
          : <Empty icon={UserRound} title="No contacts yet">Customers who email you are added here on their own. You can also add one by hand.</Empty>)}
    </div>
  )
}

export function Companies() {
  const [params] = useSearchParams()
  // Older links opened a drawer with ?company=ID; companies have a page now.
  const legacy = Number(params.get('company')) || 0
  const nav = useNavigate()
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [name, setName] = useState('')
  const list = useQuery({ queryKey: ['companies', q], queryFn: () => get<{ items: Company[] }>(`/api/companies?q=${encodeURIComponent(q)}`) })
  const create = useMutation({ mutationFn: () => post<Company>('/api/companies', { name }), onSuccess: (c) => { setName(''); qc.invalidateQueries({ queryKey: ['companies'] }); open(c.id) } })
  const open = (cid: number) => nav(`/contacts/companies/${cid}`)
  const { can } = useAccess()
  const [sort, setSort] = useState<CompanySort>(() => readSort())
  const items = sortCompanies(list.data?.items ?? [], sort)
  if (legacy) return <Navigate to={`/contacts/companies/${legacy}`} replace />
  return (
    <div className="px-3 py-3 md:px-6">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72"><Search size={14} className="absolute left-2.5 top-2.5 text-zinc-400" />
          <input className="input py-1.5 pl-8" placeholder="Search companies" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <form className="flex w-full gap-2 sm:ml-auto sm:w-auto" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate() }}>
          <input className="input py-1.5" placeholder="New company" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn-primary"><Plus size={14} />Add</button>
        </form>
      </div>
      <FormError error={create.error} />
      {/* Phones: cards, with the table's sort as a dropdown */}
      <div className="space-y-2 md:hidden">
        {items.length > 1 && (
          <label className="flex items-center justify-end gap-2 text-xs text-zinc-500">Sort
            <select className="select-bare text-xs" value={`${sort.key}:${sort.desc ? 'd' : 'a'}`}
              onChange={(e) => { const [k, d] = e.target.value.split(':'); const next = { key: k as SortKey, desc: d === 'd' }; localStorage.setItem(SORT_KEY, JSON.stringify(next)); setSort(next) }}>
              <option value="name:a">Name</option><option value="open_tickets:d">Most open tickets</option>
              <option value="last_activity:d">Recent activity</option><option value="contacts:d">Most people</option>
              <option value="tickets:d">Most tickets</option><option value="name:d">Name, Z to A</option>
              {!['name:a', 'name:d', 'open_tickets:d', 'last_activity:d', 'contacts:d', 'tickets:d'].includes(`${sort.key}:${sort.desc ? 'd' : 'a'}`) && <option value={`${sort.key}:${sort.desc ? 'd' : 'a'}`}>As set on a wide screen</option>}
            </select>
          </label>
        )}
        {items.map((c) => (
          <Link key={c.id} to={`/contacts/companies/${c.id}`} className="card block w-full p-3 text-left">
            <p className="flex items-center gap-2 font-medium"><Building2 size={14} className="shrink-0 text-zinc-400" /><span className="truncate">{c.name}</span>
              {c.open_tickets > 0 && <span className="ml-auto shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">{c.open_tickets} open</span>}</p>
            <p className="mt-0.5 truncate text-xs text-zinc-500">{[c.domains[0], plural(c.contacts, 'person', 'people'), c.last_activity && ago(c.last_activity)].filter(Boolean).join(' · ')}</p>
          </Link>
        ))}
      </div>
      <table className={`card hidden w-full overflow-hidden text-sm ${list.isSuccess && items.length === 0 ? '' : 'md:table'}`}>
        <thead className="bg-zinc-50 text-left text-xs text-zinc-500"><tr>
          <SortTh k="name" sort={sort} onSort={setSort}>Company</SortTh><th className="px-3 py-2 font-medium">Domains</th>
          <SortTh k="contacts" sort={sort} onSort={setSort} right>People</SortTh><SortTh k="open_tickets" sort={sort} onSort={setSort} right>Open tickets</SortTh>
          <SortTh k="tickets" sort={sort} onSort={setSort} right>All tickets</SortTh><SortTh k="last_activity" sort={sort} onSort={setSort}>Last activity</SortTh>
        </tr></thead>
        <tbody className="divide-y divide-zinc-100">
          {items.map((c) => (
            <tr key={c.id} className="cursor-pointer hover:bg-zinc-50" onClick={() => open(c.id)}>
              <td className="px-3 py-2"><Link to={`/contacts/companies/${c.id}`} className="font-medium hover:text-brand-700" onClick={(e) => e.stopPropagation()}>{c.name}</Link>
                {c.location && <span className="block text-xs text-zinc-500">{c.location}</span>}</td>
              <td className="px-3 py-2 text-zinc-600">{c.domains[0] ?? <span className="text-zinc-400">—</span>}{c.domains.length > 1 && <span className="text-xs text-zinc-400"> +{c.domains.length - 1}</span>}</td>
              <td className="px-3 py-2 text-right tabular-nums text-zinc-600">{c.contacts > 0 ? <Link to={`/contacts/people?company=${c.id}`} onClick={(e) => e.stopPropagation()} className="hover:text-brand-700 hover:underline">{fmtNum(c.contacts)}</Link> : <span className="text-zinc-400">0</span>}</td>
              <td className="px-3 py-2 text-right tabular-nums">{c.open_tickets > 0 && can('tickets')
                ? <Link to={`/tickets?view=active&company=${c.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-brand-700 hover:underline" aria-label={`${c.open_tickets} open tickets from ${c.name}`}>{fmtNum(c.open_tickets)}</Link>
                : <span className={c.open_tickets > 0 ? 'font-medium' : 'text-zinc-400'}>{fmtNum(c.open_tickets)}</span>}</td>
              <td className="px-3 py-2 text-right tabular-nums text-zinc-600">{c.tickets > 0 && can('tickets')
                ? <Link to={`/tickets?view=all&company=${c.id}`} onClick={(e) => e.stopPropagation()} className="hover:text-brand-700 hover:underline">{fmtNum(c.tickets)}</Link>
                : <span className={c.tickets > 0 ? '' : 'text-zinc-400'}>{fmtNum(c.tickets)}</span>}</td>
              <td className="px-3 py-2 text-xs text-zinc-500">{c.last_activity ? <span title={fullTime(c.last_activity)}>{ago(c.last_activity)}</span> : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.isSuccess && items.length === 0 && (q.trim()
        ? <Empty icon={Search} title={`No companies match “${q.trim()}”`} action={<ClearButton onClick={() => setQ('')} />} />
        : <Empty icon={Building2} title="No companies yet">Add one above, or give a contact a company name. With its email domains filled in, people and tickets join it on their own.</Empty>)}
    </div>
  )
}

// Companies sort on the page (the list is at most 500). Numbers and dates
// start with the biggest or newest; the choice is kept per browser.
type SortKey = 'name' | 'contacts' | 'open_tickets' | 'tickets' | 'last_activity'
type CompanySort = { key: SortKey; desc: boolean }
const SORT_KEY = 'wd.companies.sort'
function readSort(): CompanySort {
  try {
    const v = JSON.parse(localStorage.getItem(SORT_KEY) ?? '')
    if (['name', 'contacts', 'open_tickets', 'tickets', 'last_activity'].includes(v?.key)) return { key: v.key, desc: !!v.desc }
  } catch { /* default */ }
  return { key: 'name', desc: false }
}
function sortCompanies(list: Company[], { key, desc }: CompanySort): Company[] {
  const val = (c: Company) => key === 'name' ? c.name.toLowerCase() : key === 'last_activity' ? (c.last_activity ? Date.parse(c.last_activity) : -Infinity) : c[key]
  return [...list].sort((a, b) => {
    const x = val(a), y = val(b)
    const r = x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name)
    return desc && x !== y ? -r : r
  })
}
function SortTh({ k, sort, onSort, right, children }: { k: SortKey; sort: CompanySort; onSort: (s: CompanySort) => void; right?: boolean; children: string }) {
  const on = sort.key === k
  const Icon = on ? (sort.desc ? ArrowDown : ArrowUp) : ArrowUpDown
  const pick = () => {
    const next = { key: k, desc: on ? !sort.desc : k !== 'name' }
    localStorage.setItem(SORT_KEY, JSON.stringify(next))
    onSort(next)
  }
  return (
    <th className={`px-3 py-2 font-medium ${right ? 'text-right' : ''}`} aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
      <button type="button" onClick={pick} className={`group inline-flex items-center gap-1 hover:text-zinc-800 ${on ? 'text-zinc-800' : ''}`}>
        {children}<Icon size={12} className={on ? '' : 'opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60'} aria-hidden />
      </button>
    </th>
  )
}
