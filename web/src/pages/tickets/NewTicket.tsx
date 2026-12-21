import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckCircle2, Paperclip, Phone, Send, X } from 'lucide-react'
import { LogTicket } from './LogTicket'
import { useDeferredValue, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { keyCaps, shortcut, noKeyboard } from '../../lib/keys'
import { EditorHeader, SaveBar } from '../../components/EditorPage'
import { useAccess } from '../../lib/access'
import { ApiError, get, post, upload } from '../../lib/api'
import { bytes } from '../../lib/format'
import { optionLabel, personName, useTeam } from '../../lib/team'
import { defaultGroup } from '../settings/RoutingFields'
import type { BouncedAddress, Mailbox, Tag, Ticket, TicketGroup, Upload } from '../../lib/types'
import { renderTemplate } from '../../lib/templateVars'
import { MailEditor } from '../../components/MailEditor'
import { BouncedWarning } from './Bounced'
import { TagPicker } from './TagPicker'
import { PRIORITIES, PRIORITY_DOT, PRIORITY_LABEL, useGroups, useProjectCounts, useSingleProject } from './shared'

const split = (s: string) => s.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean)
// "Asha <asha@x.com>" or "asha@x.com" -> asha@x.com
const addressOf = (s: string) => (/<([^>]+)>\s*$/.exec(s)?.[1] ?? s).trim().toLowerCase()
const isEmail = (x: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)

// What is written so far is kept in this browser, like a reply's draft, so
// leaving the page or reloading never loses an email.
interface Draft { to: string; cc: string; bcc: string; subject: string; body: string; files: Upload[]; where: string; priority: string; agent: number; tags: number[]; followUp: number; mailbox: number | ''; from?: string }
const draftKey = (me: number) => `wd.draft.new-ticket.${me}`
const worthKeeping = (d: Draft) => !!(d.to.trim() || d.cc.trim() || d.bcc.trim() || d.subject.trim() || d.body.trim() || d.files.length)
function loadDraft(me: number): Draft | null {
  try { const d = JSON.parse(localStorage.getItem(draftKey(me)) ?? 'null') as Draft | null; return d && worthKeeping(d) ? d : null } catch { return null }
}

// New ticket, on its own page (no popup): an email sent out, or a call,
// chat or visit logged by hand (?mode=log).
export function NewTicket() {
  const [params] = useSearchParams()
  const { allows } = useAccess()
  return params.get('mode') === 'log' || !allows('reply') ? <LogTicket /> : <EmailTicket />
}

// Switches between the two ways of opening a ticket, keeping the mailbox.
export function ModeSwitch({ mode }: { mode: 'email' | 'log' }) {
  const [params] = useSearchParams()
  const mb = params.get('mailbox')
  const { allows } = useAccess()
  if (!allows('reply')) return null // only logging is open to them
  const to = (log: boolean) => {
    const q = new URLSearchParams()
    if (log) q.set('mode', 'log')
    if (mb) q.set('mailbox', mb)
    return `/tickets/new${q.size ? `?${q}` : ''}`
  }
  const cls = (on: boolean) => `flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm sm:flex-none ${on ? 'bg-white font-medium text-zinc-900 shadow-sm' : 'text-zinc-600 hover:text-zinc-900'}`
  return (
    <nav aria-label="Kind of ticket" className="-mt-2 mb-5 flex rounded-lg bg-zinc-100 p-1 sm:inline-flex">
      <Link to={to(false)} replace aria-current={mode === 'email' ? 'page' : undefined} className={cls(mode === 'email')}><Send size={14} />Send an email</Link>
      <Link to={to(true)} replace aria-current={mode === 'log' ? 'page' : undefined} className={cls(mode === 'log')}><Phone size={14} />Log a call or visit</Link>
    </nav>
  )
}

// New outbound ticket. Freshdesk-style: the message on the left, the
// ticket's properties on the right.
function EmailTicket() {
  const nav = useNavigate()
  const [params] = useSearchParams()
  const defaultMailbox = Number(params.get('mailbox')) || undefined
  const projects = useProjectCounts()
  const groups = useGroups()
  const { user: me } = useAccess()
  const { people } = useTeam()
  const tagsQ = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const [restored] = useState(() => loadDraft(me?.id ?? 0))
  const [where, setWhere] = useState(restored?.where ?? '') // "" = mailbox default, p<id> or g<id>
  const [priority, setPriority] = useState(restored?.priority ?? 'normal')
  const [agent, setAgent] = useState(restored?.agent ?? 0)
  const [tags, setTags] = useState<number[]>(restored?.tags ?? [])
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const enabled = mbs.data?.items.filter((m) => m.enabled) ?? []
  const [mailbox, setMailbox] = useState<number | ''>(defaultMailbox ?? restored?.mailbox ?? '')
  const [from, setFrom] = useState(defaultMailbox ? '' : restored?.from ?? '') // an alias of the mailbox; '' = its own address
  const [to, setTo] = useState(restored?.to ?? '')
  const [cc, setCc] = useState(restored?.cc ?? '')
  const [bcc, setBcc] = useState(restored?.bcc ?? '')
  const [showCc, setShowCc] = useState(!!restored?.cc)
  const [showBcc, setShowBcc] = useState(!!restored?.bcc)
  const [subject, setSubject] = useState(restored?.subject ?? '')
  const [body, setBody] = useState(restored?.body ?? '')
  const [followUp, setFollowUp] = useState(restored?.followUp ?? 0)
  const [files, setFiles] = useState<Upload[]>(restored?.files ?? [])
  const [note, setNote] = useState(restored ? 'Draft restored' : '')
  const [halfSaved, setHalfSaved] = useState(0) // sent, but its properties were not saved
  const fileRef = useRef<HTMLInputElement>(null)
  const toRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (enabled.length > 0 && !enabled.some((m) => m.id === mailbox)) setMailbox(enabled[0].id)
  }, [mailbox, enabled])
  const box = enabled.find((m) => m.id === mailbox)
  const alias = box?.aliases.find((a) => a.email === from)
  // An alias removed since the draft was saved: back to the mailbox.
  useEffect(() => { if (from && box && !alias) setFrom('') }, [from, box, alias])
  const aliasClient = alias?.project_id ? projects.data?.items.find((p) => p.project_id === alias.project_id)?.name : undefined
  useEffect(() => { toRef.current?.focus() }, [])
  // A restored draft may name a tag, agent or group that is gone by now.
  useEffect(() => { if (tagsQ.data) setTags((cur) => cur.every((id) => tagsQ.data.items.some((g) => g.id === id)) ? cur : cur.filter((id) => tagsQ.data.items.some((g) => g.id === id))) }, [tagsQ.data])
  useEffect(() => { if (agent && people.length > 0 && !people.some((p) => p.id === agent)) setAgent(0) }, [agent, people])
  useEffect(() => {
    if (!where || !projects.data || !groups.data) return
    const id = Number(where.slice(1))
    if (!(where[0] === 'g' ? groups.data.items.some((g) => g.id === id) : projects.data.items.some((p) => p.project_id === id))) setWhere('')
  }, [where, projects.data, groups.data])

  const addFiles = useMutation({
    mutationFn: async (list: FileList | File[]) => {
      const out: Upload[] = []
      for (const f of Array.from(list)) out.push(await upload<Upload>('/api/uploads', f))
      return out
    },
    onSuccess: (u) => setFiles((cur) => [...cur, ...u]),
  })
  const draft: Draft = { to, cc, bcc, subject, body, files, where, priority, agent, tags, followUp, mailbox, from }
  const draftText = JSON.stringify(draft)
  const keep = worthKeeping(draft)
  const draftNow = useRef({ text: draftText, keep, off: false })
  draftNow.current.text = draftText
  draftNow.current.keep = keep
  const store = () => {
    const d = draftNow.current
    if (d.off) return
    if (d.keep) localStorage.setItem(draftKey(me?.id ?? 0), d.text); else localStorage.removeItem(draftKey(me?.id ?? 0))
  }
  const first = useRef(draftText)
  useEffect(() => {
    if (draftText === first.current) return
    first.current = ''
    const t = setTimeout(() => { store(); setNote(draftNow.current.keep ? 'Draft saved' : '') }, 400)
    return () => clearTimeout(t)
  }, [draftText]) // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving within those 400 ms keeps the last words too.
  useEffect(() => () => store(), []) // eslint-disable-line react-hooks/exhaustive-deps
  const dropDraft = () => { draftNow.current.off = true; localStorage.removeItem(draftKey(me?.id ?? 0)) }

  // Addresses that bounced before: warn, and ask once more before sending.
  const typed = useDeferredValue([to, cc, bcc].flatMap(split).map(addressOf).filter(isEmail).join(','))
  const bounced = useQuery({
    queryKey: ['bounces', typed],
    queryFn: () => get<{ items: BouncedAddress[] }>(`/api/bounces?emails=${encodeURIComponent(typed)}`).then((r) => r.items),
    enabled: typed !== '', staleTime: 30_000,
  })
  const flagged = typed ? bounced.data ?? [] : []
  const flaggedKey = flagged.map((b) => b.email).join(',')
  const [armed, setArmed] = useState('')
  const confirmed = flagged.length > 0 && armed === flaggedKey

  const send = useMutation({
    mutationFn: () => post<{ ticket_id: number; properties_saved: boolean }>('/api/tickets', {
      mailbox_id: mailbox, from, to: split(to), cc: split(cc), bcc: split(bcc), subject, body,
      attachment_ids: files.map((f) => f.id), follow_up_days: followUp, send_to_bounced: confirmed,
      priority, assignee_id: agent, tag_ids: tags,
      ...(where.startsWith('g') ? { group_id: Number(where.slice(1)) } : where.startsWith('p') ? { project_id: Number(where.slice(1)), group_id: 0 } : {}),
    }),
    onError: (e) => {
      sending.current = false
      if (e instanceof ApiError && e.code === 'bounced_recipient') { setArmed(''); bounced.refetch() }
    },
    onSuccess: (r) => {
      dropDraft()
      if (r.properties_saved) nav(`/tickets/${r.ticket_id}`, { replace: true }); else setHalfSaved(r.ticket_id)
    },
  })
  const bouncedError = send.error instanceof ApiError && send.error.code === 'bounced_recipient'
  // A ref, not isPending: two quick Ctrl+Enters land before the next render.
  const sending = useRef(false)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (sending.current || addFiles.isPending || enabled.length === 0) return
    if (flagged.length > 0 && !confirmed) { send.reset(); setArmed(flaggedKey); return }
    sending.current = true
    send.mutate()
  }
  const formRef = useRef<HTMLFormElement>(null)
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || e.defaultPrevented) return
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); formRef.current?.requestSubmit() }
    // Plain Enter in To or Subject would send a half-written email.
    else if (e.target instanceof HTMLInputElement) e.preventDefault()
  }

  if (halfSaved) return (
    <div className="mx-auto max-w-xl px-4 py-16 text-center" role="status">
      <CheckCircle2 size={28} className="mx-auto text-emerald-600" />
      <h1 className="mt-3 text-lg font-semibold">Your email was sent</h1>
      <p className="mt-1 text-sm text-zinc-600">The ticket is open, but its agent, group, priority or tags could not be saved. Set them on the ticket; there is no need to send again.</p>
      <Link to={`/tickets/${halfSaved}`} replace className="btn-primary mt-4 inline-flex">Open ticket #{halfSaved}</Link>
    </div>
  )

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 pt-4 md:px-8 md:pt-6">
        <EditorHeader crumbs={[{ label: 'Tickets', to: '/tickets' }]} current="New ticket" icon={<Send size={20} />} title="New ticket"
          subtitle="Sends an email and opens a ticket for the conversation." />
        <ModeSwitch mode="email" />
        <form ref={formRef} id="new-ticket-form" onSubmit={submit} onKeyDown={onKeyDown} className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0 space-y-2">
          {mbs.isSuccess && enabled.length === 0 && <p className="text-sm text-red-600">Connect a mailbox in Settings first.</p>}
          <div className="card space-y-2 p-4">
            <Row label="From">
              <select className="input py-1.5" value={mailbox === '' ? '' : `${mailbox}|${from}`} required
                onChange={(e) => { const [id, a] = e.target.value.split('|'); setMailbox(Number(id)); setFrom(a ?? '') }}>
                {enabled.map((m) => {
                  const own = <option key={m.id} value={`${m.id}|`}>{m.display_name ? `${m.display_name} <${m.email}>` : m.email}</option>
                  if (!m.aliases.length) return own
                  return (
                    <optgroup key={m.id} label={m.email}>
                      {own}
                      {m.aliases.map((a) => <option key={a.email} value={`${m.id}|${a.email}`}>{`${a.display_name || m.display_name} <${a.email}>`.replace(/^ </, '<')}</option>)}
                    </optgroup>
                  )
                })}
              </select>
            </Row>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1"><Row label="To"><input ref={toRef} className="input py-1.5" required placeholder="name@company.com, Name <x@y.com>" value={to} onChange={(e) => setTo(e.target.value)} /></Row></div>
              {!showCc && <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setShowCc(true)}>Cc</button>}
              {!showBcc && <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setShowBcc(true)}>Bcc</button>}
            </div>
            {showCc && <Row label="Cc"><input autoFocus={!restored?.cc} className="input py-1.5" value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Comma separated addresses" /></Row>}
            {showBcc && <Row label="Bcc"><input autoFocus={!restored?.bcc} className="input py-1.5" value={bcc} onChange={(e) => setBcc(e.target.value)} placeholder="Copied without the others seeing" /></Row>}
            {flagged.length > 0 && <div className="overflow-hidden rounded-lg"><BouncedWarning list={flagged} armed={confirmed} /></div>}
            <Row label="Subject"><input className="input py-1.5" required maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} /></Row>
            <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white focus-within:border-brand-400 focus-within:ring-2 focus-within:ring-brand-100">
              <MailEditor ariaLabel="Message" minRows="min-h-72" placeholder="Write your email…" value={body} onChange={setBody}
                mailboxId={mailbox === '' ? undefined : mailbox} suggestFor={subject}
                fillTemplate={(b) => { const first = split(to)[0] ?? ''; const m = /^(.*?)\s*<([^>]+)>$/.exec(first)
                  return renderTemplate(b, { requester_name: m ? m[1].replace(/"/g, '') : '', requester_email: m ? m[2] : first, subject, mailbox_email: enabled.find((x) => x.id === mailbox)?.email ?? '' } as Ticket) }}
                onPasteFiles={(f) => addFiles.mutate(f)} />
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
              <span className="text-xs text-zinc-500">Your signature and the mailbox one are added automatically. Their reply lands in this ticket.{!noKeyboard && <span className="hidden lg:inline"> {keyCaps(['Ctrl', 'Enter']).map((k) => <kbd key={k} className="kbd mr-1">{k}</kbd>)}sends.</span>}</span>
            </div>
          </div>
        </div>
        <aside className="card p-4 text-sm" aria-label="Ticket properties">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500">Properties</h2>
          <div className="space-y-4">
            <TicketProps v={{ where, priority, agent, tags }} defaultGroup={defaultGroup(box, from, groups.data?.items ?? [])} defaultLabel={alias ? (aliasClient ? `${aliasClient} (the alias’s client)` : 'The mailbox’s client') : undefined} set={(p) => {
              if (p.where !== undefined) setWhere(p.where)
              if (p.priority !== undefined) setPriority(p.priority)
              if (p.agent !== undefined) setAgent(p.agent)
              if (p.tags !== undefined) setTags(p.tags)
            }} />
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
        </form>
        <SaveBar form="new-ticket-form" label={<><Send size={14} />{confirmed ? 'Send anyway' : 'Send'}</>} pending={send.isPending} pendingLabel="Sending…"
          disabled={addFiles.isPending || enabled.length === 0} saveClass={confirmed ? 'btn-danger' : 'btn-primary'} saveTitle={shortcut('Ctrl+Enter')}
          note={keep ? note : ''} onDiscard={keep && !send.isPending ? () => { dropDraft(); nav('/tickets') } : undefined} cancelTo="/tickets"
          error={(bouncedError ? null : send.error) || addFiles.error} />
      </div>
    </div>
  )
}

// The new ticket's properties, the same whether it is emailed or logged.
export interface NewProps { where: string; priority: string; agent: number; tags: number[] } // where: "" = mailbox default, p<id> or g<id>
// defaultGroup: where the sending address's routing puts it when nothing is chosen.
export function TicketProps({ v, set, defaultLabel, defaultGroup }: { v: NewProps; set: (p: Partial<NewProps>) => void; defaultLabel?: string; defaultGroup?: TicketGroup }) {
  const { where, agent, tags, priority } = v
  const projects = useProjectCounts()
  const groups = useGroups()
  const single = useSingleProject()
  const { user: me } = useAccess()
  const { people } = useTeam()
  const tagsQ = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const allTags = tagsQ.data?.items ?? []
  const assignee = people.find((p) => p.id === agent)
  return (
    <>
      <div>
        <label className="label" htmlFor="nt-where">{single ? 'Group' : 'Client / group'}</label>
        <select id="nt-where" className="input py-1.5" value={where} onChange={(e) => set({ where: e.target.value })}>
          <option value="">{single ? `${defaultGroup?.name ?? 'Ungrouped'} (mailbox default)` : (defaultLabel ?? 'The mailbox’s client') + (defaultGroup ? ` / ${defaultGroup.name}` : '')}</option>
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
        <label className="label" htmlFor="nt-agent">Agent</label>
        <select id="nt-agent" className="input py-1.5" value={agent} onChange={(e) => set({ agent: Number(e.target.value) })}>
          <option value={0}>Unassigned</option>
          {people.map((p) => <option key={p.id} value={p.id}>{optionLabel(p, me?.id)}</option>)}
        </select>
        {assignee?.away && <p className="mt-1 text-xs text-amber-700">{personName(assignee)} is away{assignee.away_note ? ` · ${assignee.away_note}` : ''}.</p>}
        {me && agent !== me.id && people.some((p) => p.id === me.id) && <button type="button" className="mt-1 text-xs text-brand-600 hover:underline" onClick={() => set({ agent: me.id })}>Assign to me</button>}
      </div>
      <div>
        <p className="label">Tags</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {allTags.filter((g) => tags.includes(g.id)).map((g) => (
            <span key={g.id} className="inline-flex items-center gap-1 rounded-full py-0.5 pl-2 pr-1 text-xs text-white" style={{ background: g.color }}>
              {g.name}<button type="button" className="rounded-full px-1 hover:bg-black/20" onClick={() => set({ tags: tags.filter((x) => x !== g.id) })} aria-label={`Remove tag ${g.name}`}>×</button>
            </span>
          ))}
          <TagPicker all={allTags} picked={tags} onChange={(t) => set({ tags: t })} />
        </div>
      </div>
      <div>
        <p className="label">Priority</p>
        <div className="grid grid-cols-4 gap-1" role="radiogroup" aria-label="Priority">
          {[...PRIORITIES].reverse().map((p) => (
            <button type="button" key={p} role="radio" aria-checked={priority === p} onClick={() => set({ priority: p })}
              className={`flex items-center justify-center gap-1 rounded-md border px-1 py-1.5 text-xs ${priority === p ? 'border-brand-500 bg-brand-50 font-medium' : 'border-zinc-200 hover:border-zinc-300'}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${PRIORITY_DOT[p]}`} />{PRIORITY_LABEL[p]}
            </button>
          ))}
        </div>
      </div>
    </>
  )
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-center gap-3">
      <span className="w-16 shrink-0 text-right text-xs text-zinc-500">{label}</span>
      <span className="flex-1">{children}</span>
    </label>
  )
}
