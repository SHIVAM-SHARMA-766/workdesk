import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ArrowDown, ArrowUp, ArrowUpDown, AtSign, Building2, Mail, Plus, Search, Ticket, Trash2, UserRound, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { LinkedItems } from '../../components/LinkedItems'
import { del, get, patch, post } from '../../lib/api'
import { ago, fmtNum, fullTime } from '../../lib/format'

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
import { useAccess } from '../../lib/access'
import type { Company, CompanyDetail, Contact, ContactDetail } from '../../lib/types'
import { Drawer, Field, Section, Timeline } from './shared'

export function People() {
  const [params, setParams] = useSearchParams()
  const id = Number(params.get('contact')) || null
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  // ?company=ID narrows the list to one company's people (from Companies).
  const companyId = Number(params.get('company')) || 0
  const list = useQuery({ queryKey: ['contacts', q, companyId], queryFn: () => get<{ items: Contact[] }>(`/api/contacts?q=${encodeURIComponent(q)}${companyId ? `&company=${companyId}` : ''}`) })
  const companies = useQuery({ queryKey: ['companies', ''], queryFn: () => get<{ items: Company[] }>('/api/companies'), enabled: !!companyId })
  const companyName = companies.data?.items.find((c) => c.id === companyId)?.name
  const clearCompany = () => { const n = new URLSearchParams(params); n.delete('company'); setParams(n, { replace: true }) }
  const open = (cid: number | null) => { const n = new URLSearchParams(params); cid ? n.set('contact', String(cid)) : n.delete('contact'); setParams(n, { replace: true }) }
  const qc = useQueryClient()
  const pending = useQuery({ queryKey: ['contacts', 'from-tickets'], queryFn: () => get<{ pending: number }>('/api/contacts/from-tickets') })
  const importAll = useMutation({
    mutationFn: () => post<{ created: number }>('/api/contacts/from-tickets'),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['contacts'] }); qc.invalidateQueries({ queryKey: ['companies'] }) },
  })
  const waiting = pending.data?.pending ?? 0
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
        <button className="btn-primary ml-auto" onClick={() => setAdding(true)}><Plus size={14} />New contact</button>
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
      {adding && <NewContact onDone={(cid) => { setAdding(false); if (cid) open(cid) }} />}
      {/* Phones: cards */}
      <div className="space-y-2 md:hidden">
        {list.data?.items.map((c) => (
          <button key={c.id} onClick={() => open(c.id)} className="card block w-full p-3 text-left">
            <p className="font-medium">{c.name}{c.title && <span className="font-normal text-zinc-500"> · {c.title}</span>}</p>
            <p className="truncate text-xs text-zinc-500">{[c.company_name, c.emails[0]].filter(Boolean).join(' · ')}</p>
          </button>
        ))}
      </div>
      <table className="card hidden w-full overflow-hidden text-sm md:table">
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
      {list.data?.items.length === 0 && <p className="mt-6 text-center text-sm text-zinc-500">{q.trim() ? `No contacts match “${q.trim()}”.` : companyId ? `No one at ${companyName ?? 'this company'} yet.` : 'No contacts yet. Customers who email you are added here on their own; you can also add one by hand.'}</p>}
      {id && <ContactDrawer key={id} id={id} onClose={() => open(null)} />}
    </div>
  )
}

function NewContact({ onDone }: { onDone: (id?: number) => void }) {
  const qc = useQueryClient()
  const companies = useQuery({ queryKey: ['companies', ''], queryFn: () => get<{ items: Company[] }>('/api/companies') })
  const [f, setF] = useState({ name: '', email: '', company_name: '', title: '' })
  const create = useMutation({
    mutationFn: () => post<Contact>('/api/contacts', { name: f.name, emails: f.email ? [f.email] : [], company_name: f.company_name, title: f.title }),
    onSuccess: (c) => { qc.invalidateQueries({ queryKey: ['contacts'] }); qc.invalidateQueries({ queryKey: ['companies'] }); onDone(c.id) },
  })
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate() }} className="card mb-4 grid gap-2 p-4 sm:grid-cols-4">
      <input className="input" required autoFocus placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <input className="input" type="email" placeholder="Email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      <input className="input" list="people-companies" placeholder="Company" value={f.company_name} onChange={(e) => setF({ ...f, company_name: e.target.value })} />
      <input className="input" placeholder="Title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      <datalist id="people-companies">{companies.data?.items.map((c) => <option key={c.id} value={c.name} />)}</datalist>
      <div className="flex items-center gap-2 sm:col-span-4"><button className="btn-primary">Add</button><button type="button" className="btn-ghost" onClick={() => onDone()}>Cancel</button><FormError error={create.error} /></div>
    </form>
  )
}

export function ContactDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient()
  const key = ['contact', id]
  const d = useQuery({ queryKey: key, queryFn: () => get<ContactDetail>(`/api/contacts/${id}`) })
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['contacts'] }) }
  const update = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/contacts/${id}`, b), onSuccess: refresh })
  const remove = useMutation({ mutationFn: () => del(`/api/contacts/${id}`), onSuccess: () => { refresh(); onClose() } })
  if (!d.data) return <Drawer title="…" onClose={onClose}>{d.isError ? <FormError error={d.error} /> : <p className="text-sm text-zinc-500">Loading…</p>}</Drawer>
  const { contact: c, timeline } = d.data
  return (
    <Drawer onClose={onClose} title={<div className="flex items-center gap-2"><UserRound size={16} className="text-zinc-400" /><h2 className="font-semibold">{c.name}</h2>
      {c.company_id && <Link to={`/contacts/companies?company=${c.company_id}`} className="text-sm text-brand-600 hover:underline">{c.company_name}</Link>}</div>}>
      <FormError error={update.error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" value={c.name} onSave={(v) => v.trim() && update.mutate({ name: v })} />
        <Field label="Title" value={c.title} onSave={(v) => update.mutate({ title: v })} />
        <Field label="Company" value={c.company_name} onSave={(v) => update.mutate(v.trim() ? { company_name: v } : { company_id: 0 })} />
        <Field label="Emails (comma separated)" value={c.emails.join(', ')} onSave={(v) => update.mutate({ emails: v.split(/[,\s]+/).filter(Boolean) })} />
        <Field label="Phone" value={c.phone} onSave={(v) => update.mutate({ phone: v })} />
        <Field label="LinkedIn" value={c.linkedin} onSave={(v) => update.mutate({ linkedin: v })} />
        <Field label="How we met" value={c.source} onSave={(v) => update.mutate({ source: v })} />
      </div>
      <div className="mt-3"><Field label="Notes" multiline value={c.notes} onSave={(v) => update.mutate({ notes: v })} /></div>
      {c.emails.length > 0 && <a href={`mailto:${c.emails[0]}`} className="mt-2 inline-flex items-center gap-1 text-xs text-brand-600 hover:underline"><Mail size={12} />Email {c.emails[0]}</a>}
      <Section title="Timeline"><Timeline items={timeline} target={{ contact_id: id }} onChange={refresh} /></Section>
      <Section title="Linked"><LinkedItems type="contact" id={id} /></Section>
      <div className="mt-8 border-t border-zinc-200 pt-3 text-right">
        <ConfirmButton className="inline-flex items-center gap-1 text-xs text-red-600 hover:underline" onConfirm={() => remove.mutate()} confirmLabel={`Delete ${c.name}?`}><Trash2 size={12} />Delete contact</ConfirmButton>
      </div>
    </Drawer>
  )
}

export function Companies() {
  const [params, setParams] = useSearchParams()
  const id = Number(params.get('company')) || null
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [name, setName] = useState('')
  const list = useQuery({ queryKey: ['companies', q], queryFn: () => get<{ items: Company[] }>(`/api/companies?q=${encodeURIComponent(q)}`) })
  const create = useMutation({ mutationFn: () => post<Company>('/api/companies', { name }), onSuccess: (c) => { setName(''); qc.invalidateQueries({ queryKey: ['companies'] }); open(c.id) } })
  const open = (cid: number | null) => { const n = new URLSearchParams(params); cid ? n.set('company', String(cid)) : n.delete('company'); setParams(n, { replace: true }) }
  const { can } = useAccess()
  const [sort, setSort] = useState<CompanySort>(() => readSort())
  const items = sortCompanies(list.data?.items ?? [], sort)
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
          <button key={c.id} onClick={() => open(c.id)} className="card block w-full p-3 text-left">
            <p className="flex items-center gap-2 font-medium"><Building2 size={14} className="shrink-0 text-zinc-400" /><span className="truncate">{c.name}</span>
              {c.open_tickets > 0 && <span className="ml-auto shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">{c.open_tickets} open</span>}</p>
            <p className="mt-0.5 truncate text-xs text-zinc-500">{[c.domains[0], plural(c.contacts, 'person', 'people'), c.last_activity && ago(c.last_activity)].filter(Boolean).join(' · ')}</p>
          </button>
        ))}
      </div>
      <table className="card hidden w-full overflow-hidden text-sm md:table">
        <thead className="bg-zinc-50 text-left text-xs text-zinc-500"><tr>
          <SortTh k="name" sort={sort} onSort={setSort}>Company</SortTh><th className="px-3 py-2 font-medium">Domains</th>
          <SortTh k="contacts" sort={sort} onSort={setSort} right>People</SortTh><SortTh k="open_tickets" sort={sort} onSort={setSort} right>Open tickets</SortTh>
          <SortTh k="tickets" sort={sort} onSort={setSort} right>All tickets</SortTh><SortTh k="last_activity" sort={sort} onSort={setSort}>Last activity</SortTh>
        </tr></thead>
        <tbody className="divide-y divide-zinc-100">
          {items.map((c) => (
            <tr key={c.id} className="cursor-pointer hover:bg-zinc-50" onClick={() => open(c.id)}>
              <td className="px-3 py-2"><button type="button" className="text-left font-medium hover:text-brand-700" onClick={(e) => { e.stopPropagation(); open(c.id) }}>{c.name}</button>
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
      {list.isSuccess && items.length === 0 && <p className="mt-6 text-center text-sm text-zinc-500">{q.trim() ? `No companies match “${q.trim()}”.` : 'No companies yet. Add one above, or give a contact a company name. Add email domains to a company so its people and tickets join it on their own.'}</p>}
      {id && <CompanyDrawer key={id} id={id} onClose={() => open(null)} />}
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

function CompanyDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient()
  const key = ['company', id]
  const d = useQuery({ queryKey: key, queryFn: () => get<CompanyDetail>(`/api/companies/${id}`) })
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['companies'] }) }
  const update = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/companies/${id}`, b), onSuccess: refresh })
  const remove = useMutation({ mutationFn: () => del(`/api/companies/${id}`), onSuccess: () => { refresh(); onClose() } })
  if (!d.data) return <Drawer title="…" onClose={onClose}>{d.isError ? <FormError error={d.error} /> : <p className="text-sm text-zinc-500">Loading…</p>}</Drawer>
  const { company: c, contacts, timeline } = d.data
  return (
    <Drawer onClose={onClose} title={<h2 className="flex items-center gap-2 font-semibold"><Building2 size={16} className="text-zinc-400" />{c.name}</h2>}>
      <FormError error={update.error || remove.error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" value={c.name} onSave={(v) => v.trim() && update.mutate({ name: v })} />
        <Field label="Website" value={c.website} onSave={(v) => update.mutate({ website: v })} />
        <Field label="Location" value={c.location} onSave={(v) => update.mutate({ location: v })} />
      </div>
      <div className="mt-3"><Field label="Notes (culture, tech stack, people…)" multiline value={c.notes} onSave={(v) => update.mutate({ notes: v })} /></div>
      <Domains company={c} onSaved={refresh} />
      <Section title={`People (${contacts.length})`}>
        {contacts.map((x) => <Link key={x.id} to={`/contacts/people?contact=${x.id}`} className="block py-1 text-sm hover:underline">{x.name}{x.title && <span className="text-zinc-500"> · {x.title}</span>}</Link>)}
      </Section>
      <Section title="Timeline"><Timeline items={timeline} target={{ company_id: id }} onChange={refresh} /></Section>
      <div className="mt-8 border-t border-zinc-200 pt-3 text-right">
        <ConfirmButton className="inline-flex items-center gap-1 text-xs text-red-600 hover:underline" onConfirm={() => remove.mutate()} confirmLabel={`Delete ${c.name}?`}><Trash2 size={12} />Delete company</ConfirmButton>
      </div>
    </Drawer>
  )
}

// Email domains: people writing from them (or a subdomain) belong to this
// company, so their tickets show it and the ticket list can filter by it.
function Domains({ company: c, onSaved }: { company: Company; onSaved: () => void }) {
  const { can } = useAccess()
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState('')
  const save = useMutation({
    mutationFn: (domains: string[]) => patch<Company>(`/api/companies/${c.id}`, { domains }),
    onSuccess: (r) => {
      setDraft('')
      setNote(r.linked ? `${r.linked} contact${r.linked === 1 ? '' : 's'} from the new domain now belong${r.linked === 1 ? 's' : ''} to ${c.name}.` : '')
      onSaved()
    },
  })
  const add = (e: FormEvent) => {
    e.preventDefault()
    const more = draft.split(/[\s,;]+/).filter(Boolean)
    if (more.length) save.mutate([...c.domains, ...more])
  }
  return (
    <section className="mt-5" aria-labelledby={`dom-${c.id}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={`dom-${c.id}`} className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Email domains</h3>
        {can('tickets') && <Link to={`/tickets?view=all&company=${c.id}`} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"><Ticket size={12} />Their tickets</Link>}
      </div>
      <p className="mt-1 text-xs text-zinc-500">People writing from these domains, or their subdomains, belong to {c.name}: their tickets show it, and new contacts join it. Free email providers like gmail.com cannot be added.</p>
      {c.domains.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={`Domains of ${c.name}`}>
          {c.domains.map((d) => (
            <li key={d} className="inline-flex items-center gap-1 rounded-full bg-zinc-100 py-0.5 pl-2 pr-1 text-xs font-medium text-zinc-800">
              <AtSign size={11} className="text-zinc-400" />{d}
              <button type="button" className="rounded-full p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 disabled:opacity-40" disabled={save.isPending}
                onClick={() => save.mutate(c.domains.filter((x) => x !== d))} aria-label={`Remove ${d}`}><X size={11} /></button>
            </li>
          ))}
        </ul>
      )}
      <form className="mt-2 flex gap-2" onSubmit={add}>
        <label className="sr-only" htmlFor={`dom-in-${c.id}`}>Add a domain</label>
        <input id={`dom-in-${c.id}`} className="input py-1.5 text-sm" placeholder={c.domains.length ? 'Add another, like acme.co.uk' : 'acme.com'} value={draft}
          onChange={(e) => { setDraft(e.target.value); save.reset(); setNote('') }} />
        <button className="btn-ghost shrink-0 border border-zinc-200" disabled={!draft.trim() || save.isPending}><Plus size={14} />Add</button>
      </form>
      <FormError error={save.error} />
      {note && <p className="mt-1.5 text-xs text-emerald-700" role="status">{note}</p>}
    </section>
  )
}
