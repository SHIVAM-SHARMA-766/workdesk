import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { FormError } from '../auth/AuthLayout'
import { RecoveryCodes } from '../auth/RecoveryCodes'
import { useMe } from '../auth/useMe'
import { del, get, post } from '../lib/api'
import type { Tag } from '../lib/types'
import { MailboxesSection } from './MailboxesSection'
import { ClipperSection } from './ClipperSection'
import { Page } from './Page'
import { PreferencesSection } from './PreferencesSection'
import { RulesSection } from './RulesSection'
import { TemplatesSection } from './TemplatesSection'

export function Settings() {
  return (
    <Page title="Settings">
      <div className="space-y-6">
        <MailboxesSection />
        <PreferencesSection />
        <RulesSection />
        <TemplatesSection />
        <TagsSection />
        <ClipperSection />
        <SecuritySection />
      </div>
    </Page>
  )
}

function Section({ title, desc, children }: { title: string; desc: string; children: React.ReactNode }) {
  return (
    <section className="card p-6">
      <h2 className="font-semibold">{title}</h2>
      <p className="mb-4 mt-1 text-sm text-zinc-500">{desc}</p>
      {children}
    </section>
  )
}

function SecuritySection() {
  const { data: me } = useMe()
  const qc = useQueryClient()
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const regen = useMutation({
    mutationFn: () => post<{ recovery_codes: string[] }>('/api/auth/recovery-codes', { code }),
    onSuccess: (r) => {
      setCodes(r.recovery_codes)
      setCode('')
      qc.invalidateQueries({ queryKey: ['me'] })
    },
  })
  const logoutAll = useMutation({
    mutationFn: () => post('/api/auth/logout-all'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    regen.mutate()
  }
  return (
    <Section title="Security" desc={`Signed in as ${me?.user?.email}. Two-factor authentication is on.`}>
      <p className="text-sm">Recovery codes left: <b>{me?.recovery_codes_remaining}</b> of 10</p>
      {codes ? (
        <div className="mt-3">
          <p className="mb-2 text-sm text-amber-700 dark:text-amber-300">New codes. The old ones no longer work. Save these now.</p>
          <RecoveryCodes codes={codes} />
        </div>
      ) : (
        <form onSubmit={submit} className="mt-3 flex max-w-md items-start gap-2">
          <input className="input font-mono" placeholder="Current 6-digit code" inputMode="numeric" required
            value={code} onChange={(e) => setCode(e.target.value)} />
          <button className="btn-primary shrink-0" disabled={regen.isPending}>New recovery codes</button>
        </form>
      )}
      <div className="mt-2"><FormError error={regen.error} /></div>
      <hr className="my-5 border-zinc-200 dark:border-zinc-800" />
      <button className="btn-danger" onClick={() => confirm('Sign out on every device, including this one?') && logoutAll.mutate()}>
        Sign out everywhere
      </button>
    </Section>
  )
}

function TagsSection() {
  const qc = useQueryClient()
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const [name, setName] = useState('')
  const [color, setColor] = useState('#6366f1')
  const create = useMutation({
    mutationFn: () => post<Tag>('/api/tags', { name, color }),
    onSuccess: () => {
      setName('')
      qc.invalidateQueries({ queryKey: ['tags'] })
    },
  })
  const remove = useMutation({
    mutationFn: (id: number) => del(`/api/tags/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tags'] }),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    create.mutate()
  }
  return (
    <Section title="Tags" desc="Tags work everywhere: tickets, issues, pages, boards and contacts.">
      <form onSubmit={submit} className="flex max-w-md gap-2">
        <input type="color" aria-label="Tag color" className="h-9 w-10 cursor-pointer rounded border border-zinc-300 dark:border-zinc-700"
          value={color} onChange={(e) => setColor(e.target.value)} />
        <input className="input" placeholder="New tag" required maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn-primary shrink-0" disabled={create.isPending}>Add</button>
      </form>
      <div className="mt-2"><FormError error={create.error} /></div>
      <div className="mt-4 flex flex-wrap gap-2">
        {tags.data?.items.map((t) => (
          <span key={t.id} className="group inline-flex items-center gap-1.5 rounded-full border border-zinc-200 py-1 pl-2.5 pr-1.5 text-sm dark:border-zinc-700">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: t.color }} />
            {t.name}
            <button className="rounded p-0.5 text-zinc-400 hover:text-red-600" aria-label={`Delete ${t.name}`} onClick={() => remove.mutate(t.id)}>
              <Trash2 size={12} />
            </button>
          </span>
        ))}
        {tags.data?.items.length === 0 && <span className="text-sm text-zinc-500">No tags yet.</span>}
      </div>
    </Section>
  )
}
