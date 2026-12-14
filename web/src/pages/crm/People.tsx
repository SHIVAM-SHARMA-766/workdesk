import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ConfirmButton } from '../../components/ConfirmButton'
import { AtSign, Building2, Mail, Plus, Search, Ticket, Trash2, UserRound, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { LinkedItems } from '../../components/LinkedItems'
import { del, get, patch, post } from '../../lib/api'
import { ago } from '../../lib/format'
import { useAccess } from '../../lib/access'
import type { Company, CompanyDetail, Contact, ContactDetail } from '../../lib/types'
import { Drawer, Field, Section, Timeline } from './shared'

export function People() {
  const [params, setParams] = useSearchParams()
  const id = Number(params.get('contact')) || null
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const list = useQuery({ queryKey: ['contacts', q], queryFn: () => get<{ items: Contact[] }>(`/api/contacts?q=${encodeURIComponent(q)}`) })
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
      {list.data?.items.length === 0 && <p className="mt-6 text-center text-sm text-zinc-500">{q.trim() ? `No contacts match “${q.trim()}”.` : 'No contacts yet. Customers who email you are added here on their own; you can also add one by hand.'}</p>}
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
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {list.data?.items.map((c) => (
          <button key={c.id} onClick={() => open(c.id)} className="card p-3 text-left hover:border-brand-500">
            <p className="flex items-center gap-2 font-medium"><Building2 size={14} className="text-zinc-400" />{c.name}</p>
            <p className="mt-1 text-xs text-zinc-500">{[c.domain || c.location, `${c.contacts} contact${c.contacts === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</p>
          </button>
        ))}
      </div>
      {id && <CompanyDrawer key={id} id={id} onClose={() => open(null)} />}
    </div>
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
