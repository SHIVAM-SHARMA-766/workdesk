import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowLeft, Paperclip, Send, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { get, patch, post, upload } from '../../lib/api'
import { bytes } from '../../lib/format'
import type { Mailbox, Ticket, Upload } from '../../lib/types'
import { renderTemplate } from '../../lib/templateVars'
import { MailEditor } from '../../components/MailEditor'
import { PRIORITIES, PRIORITY_DOT, PRIORITY_LABEL, useGroups, useProjectCounts, useSingleProject } from './shared'

const split = (s: string) => s.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean)

// New outbound ticket, on its own page (no popup). Freshdesk-style: the
// message on the left, the ticket's properties on the right.
export function NewTicket() {
  const nav = useNavigate()
  const [params] = useSearchParams()
  const defaultMailbox = Number(params.get('mailbox')) || undefined
  const projects = useProjectCounts()
  const groups = useGroups()
  const single = useSingleProject()
  const [where, setWhere] = useState('') // "" = mailbox default, p<id> or g<id>
  const [priority, setPriority] = useState('normal')
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const enabled = mbs.data?.items.filter((m) => m.enabled) ?? []
  const [mailbox, setMailbox] = useState<number | ''>(defaultMailbox ?? '')
  const [to, setTo] = useState('')
  const [cc, setCc] = useState('')
  const [bcc, setBcc] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [followUp, setFollowUp] = useState(0)
  const [files, setFiles] = useState<Upload[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const toRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (mailbox === '' && enabled.length > 0) setMailbox(enabled[0].id)
  }, [mailbox, enabled])
  useEffect(() => { toRef.current?.focus() }, [])

  const addFiles = useMutation({
    mutationFn: async (list: FileList | File[]) => {
      const out: Upload[] = []
      for (const f of Array.from(list)) out.push(await upload<Upload>('/api/uploads', f))
      return out
    },
    onSuccess: (u) => setFiles((cur) => [...cur, ...u]),
  })
  const send = useMutation({
    mutationFn: async () => {
      const r = await post<{ ticket_id: number }>('/api/tickets', {
        mailbox_id: mailbox, to: split(to), cc: split(cc), bcc: split(bcc), subject, body,
        attachment_ids: files.map((f) => f.id), follow_up_days: followUp,
      })
      const props: Record<string, unknown> = {}
      if (where.startsWith('g')) props.group_id = Number(where.slice(1))
      if (where.startsWith('p')) { props.project_id = Number(where.slice(1)); props.group_id = 0 }
      if (priority !== 'normal') props.priority = priority
      if (Object.keys(props).length) await patch(`/api/tickets/${r.ticket_id}`, props)
      return r.ticket_id
    },
    onSuccess: (id) => nav(`/tickets/${id}`, { replace: true }),
  })
  const submit = (e: FormEvent) => { e.preventDefault(); send.mutate() }

  return (
    <form onSubmit={submit} className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-zinc-200 bg-white px-3 py-2.5 md:px-5">
        <Link to="/tickets" className="btn-ghost -ml-1 p-1.5" aria-label="Back to tickets"><ArrowLeft size={18} /></Link>
        <h1 className="text-lg font-semibold tracking-tight">New ticket</h1>
        <span className="hidden text-sm text-zinc-500 sm:inline">· sends an email and opens a ticket for the conversation</span>
        <div className="ml-auto flex items-center gap-2">
          <Link to="/tickets" className="btn-ghost">Cancel</Link>
          <button className="btn-primary" disabled={send.isPending || enabled.length === 0}><Send size={14} />{send.isPending ? 'Sending…' : 'Send'}</button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row">
        <div className="min-w-0 flex-1 space-y-2 p-4 md:p-6">
          {mbs.isSuccess && enabled.length === 0 && <p className="text-sm text-red-600">Connect a mailbox in Settings first.</p>}
          <div className="card space-y-2 p-4">
            <Row label="From">
              <select className="input py-1.5" value={mailbox} onChange={(e) => setMailbox(Number(e.target.value))} required>
                {enabled.map((m) => <option key={m.id} value={m.id}>{m.display_name ? `${m.display_name} <${m.email}>` : m.email}</option>)}
              </select>
            </Row>
            <Row label="To"><input ref={toRef} className="input py-1.5" required placeholder="name@company.com, Name <x@y.com>" value={to} onChange={(e) => setTo(e.target.value)} /></Row>
            <Row label="Cc"><input className="input py-1.5" value={cc} onChange={(e) => setCc(e.target.value)} /></Row>
            <Row label="Bcc"><input className="input py-1.5" value={bcc} onChange={(e) => setBcc(e.target.value)} placeholder="Copied without the others seeing" aria-label="Bcc" /></Row>
            <Row label="Subject"><input className="input py-1.5" required maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} /></Row>
            <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white focus-within:border-brand-400 focus-within:ring-2 focus-within:ring-brand-100">
              <MailEditor ariaLabel="Message" minRows="min-h-72" placeholder="Write your email…  (Ctrl+Enter to send)" value={body} onChange={setBody}
                mailboxId={mailbox === '' ? undefined : mailbox} suggestFor={subject}
                fillTemplate={(b) => { const first = split(to)[0] ?? ''; const m = /^(.*?)\s*<([^>]+)>$/.exec(first)
                  return renderTemplate(b, { requester_name: m ? m[1].replace(/"/g, '') : '', requester_email: m ? m[2] : first, subject, mailbox_email: enabled.find((x) => x.id === mailbox)?.email ?? '' } as Ticket) }}
                onPasteFiles={(f) => addFiles.mutate(f)}
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }} />
            </div>
            {files.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {files.map((f) => (
                  <span key={f.id} className="flex items-center gap-1.5 rounded-md border border-zinc-200 px-2 py-1 text-xs">
                    <Paperclip size={12} />{f.filename} <span className="text-zinc-400">{bytes(f.size)}</span>
                    <button type="button" aria-label={`Remove ${f.filename}`} onClick={() => setFiles((c) => c.filter((x) => x.id !== f.id))}><X size={12} /></button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files?.length) addFiles.mutate(e.target.files); e.target.value = '' }} />
              <button type="button" className="btn-ghost" onClick={() => fileRef.current?.click()} disabled={addFiles.isPending}>
                <Paperclip size={14} />{addFiles.isPending ? 'Uploading…' : 'Attach files'}
              </button>
              <span className="text-xs text-zinc-500">The mailbox signature is added automatically. Their reply lands in this ticket.</span>
            </div>
            <FormError error={send.error || addFiles.error} />
          </div>
        </div>
        <aside className="w-full shrink-0 border-t border-zinc-200 bg-white p-4 text-sm lg:w-80 lg:border-l lg:border-t-0" aria-label="Ticket properties">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500">Properties</h2>
          <div className="space-y-4">
            <div>
              <label className="label" htmlFor="nt-where">{single ? 'Group' : 'Client / group'}</label>
              <select id="nt-where" className="input py-1.5" value={where} onChange={(e) => setWhere(e.target.value)}>
                <option value="">{single ? 'Ungrouped (mailbox default)' : 'The mailbox’s client'}</option>
                {single ? projects.data?.items.flatMap((p) => (groups.data?.items ?? []).filter((g) => g.project_id === p.project_id)
                  .map((g) => <option key={g.id} value={`g${g.id}`}>{g.name}</option>)) : projects.data?.items.map((p) => (
                  <optgroup key={p.project_id} label={p.name}>
                    <option value={`p${p.project_id}`}>{p.name} / Ungrouped</option>
                    {(groups.data?.items ?? []).filter((g) => g.project_id === p.project_id).map((g) => <option key={g.id} value={`g${g.id}`}>{p.name} / {g.name}</option>)}
                  </optgroup>
                ))}
              </select>
            </div>
            <div>
              <p className="label">Priority</p>
              <div className="grid grid-cols-4 gap-1" role="radiogroup" aria-label="Priority">
                {[...PRIORITIES].reverse().map((p) => (
                  <button type="button" key={p} role="radio" aria-checked={priority === p} onClick={() => setPriority(p)}
                    className={`flex items-center justify-center gap-1 rounded-md border px-1 py-1.5 text-xs ${priority === p ? 'border-brand-500 bg-brand-50 font-medium' : 'border-zinc-200 hover:border-zinc-300'}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${PRIORITY_DOT[p]}`} />{PRIORITY_LABEL[p]}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="label" htmlFor="nt-follow">Follow up</label>
              <select id="nt-follow" className="input py-1.5" value={followUp} onChange={(e) => setFollowUp(Number(e.target.value))}>
                <option value={0}>No follow-up</option>
                <option value={3}>Reopen in 3 days if no reply</option>
                <option value={7}>Reopen in 1 week if no reply</option>
                <option value={14}>Reopen in 2 weeks if no reply</option>
              </select>
            </div>
            <p className="text-xs text-zinc-500">The ticket starts as “Waiting on them” and reopens when they reply.</p>
          </div>
        </aside>
      </div>
    </form>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-center gap-3">
      <span className="w-16 shrink-0 text-right text-xs text-zinc-500">{label}</span>
      <span className="flex-1">{children}</span>
    </label>
  )
}
