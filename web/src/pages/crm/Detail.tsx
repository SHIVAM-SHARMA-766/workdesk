import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AtSign, Building2, Mail, Plus, Ticket, Trash2, UserPlus, UserRound, X } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { EditorHeader } from '../../components/EditorPage'
import { LinkedItems } from '../../components/LinkedItems'
import { del, get, patch, post } from '../../lib/api'
import { useAccess } from '../../lib/access'
import { ago, fmtNum } from '../../lib/format'
import type { Company, CompanyDetail, Contact, ContactDetail } from '../../lib/types'
import { Field } from './shared'
import { History } from './History'
import { NoteBox } from './NoteBox'

// Contacts and companies each have a page of their own (they used to open
// in a drawer over the list). Fields save when you leave them.

function Card({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-5" aria-label={title}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  )
}

function Page({ children }: { children: ReactNode }) {
  return <div className="h-full overflow-y-auto"><div className="mx-auto max-w-5xl px-4 pb-16 pt-4 md:px-8 md:pt-6">{children}</div></div>
}

function Missing({ error, back, label }: { error: unknown; back: string; label: string }) {
  return (
    <Page>
      <div className="py-10 text-center">
        <FormError error={error} />
        <Link to={back} className="text-sm text-brand-600 hover:underline">Back to {label}</Link>
      </div>
    </Page>
  )
}

export function ContactPage() {
  const id = Number(useParams().id)
  const qc = useQueryClient()
  const nav = useNavigate()
  const { can, allows } = useAccess()
  const key = ['contact', id]
  const d = useQuery({ queryKey: key, queryFn: () => get<ContactDetail>(`/api/contacts/${id}`) })
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['contacts'] }); qc.invalidateQueries({ queryKey: ['history'] }) }
  const update = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/contacts/${id}`, b), onSuccess: refresh })
  const remove = useMutation({ mutationFn: () => del(`/api/contacts/${id}`), onSuccess: () => { refresh(); nav('/contacts/people', { replace: true }) } })
  if (d.isError) return <Missing error={d.error} back="/contacts/people" label="people" />
  if (!d.data) return <Page><p className="text-sm text-zinc-500">Loading…</p></Page>
  const { contact: c } = d.data
  const email = c.emails[0]

  return (
    <Page>
      <EditorHeader crumbs={[{ label: 'Contacts', to: '/contacts/people' }]} current={c.name}
        icon={<UserRound size={22} />} title={c.name}
        subtitle={(c.title || c.company_id) && <>
          {c.title}{c.title && c.company_id ? ' at ' : ''}
          {c.company_id && <Link to={`/contacts/companies/${c.company_id}`} className="text-brand-600 hover:underline">{c.company_name}</Link>}
        </>}
        actions={email && <a href={`mailto:${email}`} className="btn-ghost border border-zinc-300"><Mail size={14} />Email</a>} />
      <FormError error={update.error || remove.error} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-6">
          <Card title="Details">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name" value={c.name} onSave={(v) => v.trim() && update.mutate({ name: v })} />
              <Field label="Title" value={c.title} onSave={(v) => update.mutate({ title: v })} />
              <Field label="Company" value={c.company_name} onSave={(v) => update.mutate(v.trim() ? { company_name: v } : { company_id: 0 })} />
              <Field label="Emails (comma separated)" value={c.emails.join(', ')} onSave={(v) => update.mutate({ emails: v.split(/[,\s]+/).filter(Boolean) })} />
              <Field label="Phone" value={c.phone} onSave={(v) => update.mutate({ phone: v })} />
              <Field label="LinkedIn" value={c.linkedin} onSave={(v) => update.mutate({ linkedin: v })} />
              <Field label="How we met" value={c.source} onSave={(v) => update.mutate({ source: v })} />
            </div>
            <div className="mt-4"><NoteBox label="Notes" testId="contact-notes" value={c.notes} at={c.notes_updated_at} by={c.notes_updated_by} onSave={(v) => update.mutateAsync({ notes: v })}
              placeholder="What the team should know about them: how they like to be reached, past problems, context." empty="Nothing noted yet. Notes show on every ticket from them." /></div>
          </Card>
          <Card title="Communication history"><History base={`/api/contacts/${id}`} target={{ contact_id: id }} /></Card>
        </div>
        <aside className="space-y-6">
          <Card title="Tickets">
            <p className="text-sm text-zinc-600">
              {c.tickets > 0 ? `${fmtNum(c.tickets)} ticket${c.tickets === 1 ? '' : 's'}` : 'No tickets yet'}
              {c.last_contact && <span className="block text-xs text-zinc-500">Last in touch {ago(c.last_contact)}</span>}
            </p>
            {c.tickets > 0 && email && can('tickets') && (
              <Link to={`/tickets?view=all&q=${encodeURIComponent(email)}`} className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline"><Ticket size={14} />Their tickets</Link>
            )}
          </Card>
          <Card title="Linked"><LinkedItems type="contact" id={id} /></Card>
          {allows('delete_contacts') && <ConfirmButton className="btn-ghost w-full justify-center border border-red-200 text-red-700 hover:bg-red-50" onConfirm={() => remove.mutate()} confirmLabel={`Delete ${c.name}?`}><Trash2 size={14} />Delete contact</ConfirmButton>}
        </aside>
      </div>
    </Page>
  )
}

export function NewContactPage() {
  const qc = useQueryClient()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const companies = useQuery({ queryKey: ['companies', ''], queryFn: () => get<{ items: Company[] }>('/api/companies') })
  const [f, setF] = useState({ name: '', email: '', company_name: params.get('company_name') ?? '', title: '', phone: '' })
  const create = useMutation({
    mutationFn: () => post<Contact>('/api/contacts', { name: f.name.trim(), emails: f.email.trim() ? [f.email.trim()] : [], company_name: f.company_name.trim(), title: f.title.trim(), phone: f.phone.trim() }),
    onSuccess: (c) => { qc.invalidateQueries({ queryKey: ['contacts'] }); qc.invalidateQueries({ queryKey: ['companies'] }); nav(`/contacts/people/${c.id}`, { replace: true }) },
  })
  const field = (k: keyof typeof f, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <input className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...props} />
    </label>
  )
  return (
    <Page>
      <div className="mx-auto max-w-2xl">
        <EditorHeader crumbs={[{ label: 'Contacts', to: '/contacts/people' }]} current="New contact" icon={<UserPlus size={22} />} title="New contact"
          subtitle="Customers who email you are added on their own; add anyone else here." />
        <form className="card space-y-4 p-5 md:p-6" onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate() }}>
          {field('name', 'Name', { required: true, autoFocus: true, maxLength: 200 })}
          {field('email', 'Email', { type: 'email', placeholder: 'name@company.com' })}
          <div className="grid gap-4 sm:grid-cols-2">
            {field('company_name', 'Company', { list: 'new-contact-companies', placeholder: 'Picks an existing one or makes it' })}
            {field('title', 'Title', { placeholder: 'e.g. IT manager' })}
          </div>
          {field('phone', 'Phone', { type: 'tel' })}
          <datalist id="new-contact-companies">{companies.data?.items.map((c) => <option key={c.id} value={c.name} />)}</datalist>
          <FormError error={create.error} />
          <div className="flex items-center gap-2 border-t border-zinc-100 pt-4">
            <button className="btn-primary" disabled={create.isPending || !f.name.trim()}>{create.isPending ? 'Adding…' : 'Add contact'}</button>
            <Link to="/contacts/people" className="btn-ghost">Cancel</Link>
          </div>
        </form>
      </div>
    </Page>
  )
}

export function NewCompanyPage() {
  const qc = useQueryClient()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const companies = useQuery({ queryKey: ['companies', ''], queryFn: () => get<{ items: Company[] }>('/api/companies') })
  const [f, setF] = useState({ name: params.get('name') ?? '', domains: '', website: '', location: '' })
  const name = f.name.trim()
  const taken = name ? companies.data?.items.find((c) => c.name.toLowerCase() === name.toLowerCase()) : undefined
  const create = useMutation({
    mutationFn: () => post<Company>('/api/companies', { name, domains: f.domains.split(/[\s,]+/).filter(Boolean), website: f.website.trim(), location: f.location.trim() }),
    onSuccess: (c) => { qc.invalidateQueries({ queryKey: ['companies'] }); nav(`/contacts/companies/${c.id}`, { replace: true }) },
  })
  const field = (k: keyof typeof f, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <input className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...props} />
      {hint && <span className="mt-1 block text-xs text-zinc-500">{hint}</span>}
    </label>
  )
  return (
    <Page>
      <div className="mx-auto max-w-2xl">
        <EditorHeader crumbs={[{ label: 'Companies', to: '/contacts/companies' }]} current="New company" icon={<Building2 size={22} />} title="New company"
          subtitle="Companies also appear on their own when a contact names one." />
        <form className="card space-y-4 p-5 md:p-6" onSubmit={(e: FormEvent) => { e.preventDefault(); if (name && !taken) create.mutate() }}>
          {field('name', 'Name', { required: true, autoFocus: true, maxLength: 120, 'aria-describedby': taken ? 'company-taken' : undefined })}
          {taken && <p id="company-taken" className="-mt-2 text-sm text-amber-800" role="status">{taken.name} is already a company. <Link to={`/contacts/companies/${taken.id}`} className="font-medium underline">Open it</Link></p>}
          {field('domains', 'Email domains', { placeholder: 'acme.com, acme.io', autoCapitalize: 'none', spellCheck: false }, 'People who email from these join the company on their own, and so do their tickets.')}
          <div className="grid gap-4 sm:grid-cols-2">
            {field('website', 'Website', { placeholder: 'https://acme.com', maxLength: 300 })}
            {field('location', 'Location', { placeholder: 'e.g. Bengaluru', maxLength: 120 })}
          </div>
          <FormError error={create.error} />
          <div className="flex items-center gap-2 border-t border-zinc-100 pt-4">
            <button className="btn-primary" disabled={create.isPending || !name || !!taken}>{create.isPending ? 'Adding…' : 'Add company'}</button>
            <Link to="/contacts/companies" className="btn-ghost">Cancel</Link>
          </div>
        </form>
      </div>
    </Page>
  )
}

export function CompanyPage() {
  const id = Number(useParams().id)
  const qc = useQueryClient()
  const nav = useNavigate()
  const { can, allows } = useAccess()
  const key = ['company', id]
  const d = useQuery({ queryKey: key, queryFn: () => get<CompanyDetail>(`/api/companies/${id}`) })
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['companies'] }); qc.invalidateQueries({ queryKey: ['history'] }) }
  const update = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/companies/${id}`, b), onSuccess: refresh })
  const remove = useMutation({ mutationFn: () => del(`/api/companies/${id}`), onSuccess: () => { refresh(); nav('/contacts/companies', { replace: true }) } })
  if (d.isError) return <Missing error={d.error} back="/contacts/companies" label="companies" />
  if (!d.data) return <Page><p className="text-sm text-zinc-500">Loading…</p></Page>
  const { company: c, contacts } = d.data

  return (
    <Page>
      <EditorHeader crumbs={[{ label: 'Companies', to: '/contacts/companies' }]} current={c.name}
        icon={<Building2 size={22} />} title={c.name}
        subtitle={[c.location, c.website].filter(Boolean).join(' · ') || undefined}
        actions={can('tickets') && <Link to={`/tickets?view=all&company=${c.id}`} className="btn-ghost border border-zinc-300"><Ticket size={14} />Their tickets</Link>} />
      <FormError error={update.error || remove.error} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <Card title="Details">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name" value={c.name} onSave={(v) => v.trim() && update.mutate({ name: v })} />
              <Field label="Website" value={c.website} onSave={(v) => update.mutate({ website: v })} />
              <Field label="Location" value={c.location} onSave={(v) => update.mutate({ location: v })} />
            </div>
            <div className="mt-4"><NoteBox label="Notes" testId="company-notes" value={c.notes} at={c.notes_updated_at} by={c.notes_updated_by} onSave={(v) => update.mutateAsync({ notes: v })}
              placeholder="What the team should know about this company: plan, renewal, key people, special handling." empty="Nothing noted yet. Notes show on every ticket from its people." /></div>
          </Card>
          <Card title="Communication history"><History base={`/api/companies/${id}`} target={{ company_id: id }} /></Card>
        </div>
        <aside className="space-y-6">
          <Card title="At a glance">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-xs text-zinc-500">Open tickets</dt><dd className="text-lg font-semibold tabular-nums">{fmtNum(c.open_tickets)}</dd></div>
              <div><dt className="text-xs text-zinc-500">All tickets</dt><dd className="text-lg font-semibold tabular-nums">{fmtNum(c.tickets)}</dd></div>
            </dl>
            {c.last_activity && <p className="mt-2 text-xs text-zinc-500">Last activity {ago(c.last_activity)}</p>}
          </Card>
          <Domains company={c} onSaved={refresh} />
          <Card title={`People (${contacts.length})`}
            right={<Link to={`/contacts/people/new?company_name=${encodeURIComponent(c.name)}`} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"><Plus size={12} />Add</Link>}>
            {contacts.length === 0 && <p className="text-sm text-zinc-500">No one yet. People writing from its domains join on their own.</p>}
            <ul className="-mx-2">
              {contacts.map((x) => (
                <li key={x.id}><Link to={`/contacts/people/${x.id}`} className="block rounded-md px-2 py-1.5 text-sm hover:bg-zinc-50">
                  <span className="font-medium">{x.name}</span>{x.title && <span className="block text-xs text-zinc-500">{x.title}</span>}
                </Link></li>
              ))}
            </ul>
          </Card>
          <Card title="Knowledge and links" right={can('kb') && <Link to={`/kb/new?company=${id}`} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"><Plus size={12} />New page</Link>}>
            <LinkedItems type="company" id={id} />
            <p className="text-xs text-zinc-500 [&:not(:first-child)]:hidden">{can('kb') ? 'Keep what this company needs and what you learn about it in a knowledge page. New page starts one from the company profile template.' : 'Tickets, tasks and pages linked to this company show here.'}</p>
          </Card>
          {allows('delete_contacts') && <ConfirmButton className="btn-ghost w-full justify-center border border-red-200 text-red-700 hover:bg-red-50" onConfirm={() => remove.mutate()} confirmLabel={`Delete ${c.name}?`}><Trash2 size={14} />Delete company</ConfirmButton>}
        </aside>
      </div>
    </Page>
  )
}

// Email domains: people writing from them (or a subdomain) belong to this
// company, so their tickets show it and the ticket list can filter by it.
function Domains({ company: c, onSaved }: { company: Company; onSaved: () => void }) {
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
    <Card title="Email domains">
      <p className="text-xs text-zinc-500">People writing from these domains, or their subdomains, belong to {c.name}: their tickets show it, and new contacts join it. Free email providers like gmail.com cannot be added.</p>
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
    </Card>
  )
}
