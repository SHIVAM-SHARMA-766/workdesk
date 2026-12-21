import { useMutation, useQuery } from '@tanstack/react-query'
import { Paperclip, Phone, X } from 'lucide-react'
import { useDeferredValue, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { EditorHeader, SaveBar } from '../../components/EditorPage'
import { useAccess } from '../../lib/access'
import { get, post, upload } from '../../lib/api'
import { useAutoGrow } from '../../lib/autogrow'
import { bytes } from '../../lib/format'
import { keyCaps, noKeyboard, shortcut } from '../../lib/keys'
import { useTeam } from '../../lib/team'
import { defaultGroup } from '../settings/RoutingFields'
import type { Contact, Mailbox, NoticeTemplate, Tag, TicketSource, Upload } from '../../lib/types'
import { LOGGED_SOURCES, SOURCE_LABEL, SourceIcon, useGroups, useProjectCounts } from './shared'
import { ModeSwitch, TicketProps, type NewProps } from './NewTicket'

// What is written so far stays in this browser, so a dropped call or a
// reload never loses the notes.
interface Draft extends NewProps { email: string; name: string; source: TicketSource; subject: string; body: string; files: Upload[]; resolved: boolean; notify: boolean; mailbox: number | '' }
const draftKey = (me: number) => `wd.draft.log-ticket.${me}`
const worthKeeping = (d: Draft) => !!(d.email.trim() || d.name.trim() || d.subject.trim() || d.body.trim() || d.files.length)
function loadDraft(me: number): Draft | null {
  try { const d = JSON.parse(localStorage.getItem(draftKey(me)) ?? 'null') as Draft | null; return d && worthKeeping(d) ? d : null } catch { return null }
}
const isEmail = (x: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x.trim())

// A ticket for a customer who phoned, chatted or came by. Nothing is
// emailed: the agent writes down what they asked, and replies go out by
// email from the ticket as usual.
export function LogTicket() {
  const nav = useNavigate()
  const [params] = useSearchParams()
  const { user: me, can, isAdmin } = useAccess()
  const { people } = useTeam()
  const projects = useProjectCounts()
  const groups = useGroups()
  const tagsQ = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const [restored] = useState(() => loadDraft(me?.id ?? 0))
  const [props, setProps] = useState<NewProps>({ where: restored?.where ?? '', priority: restored?.priority ?? 'normal', agent: restored?.agent ?? 0, tags: restored?.tags ?? [] })
  const [email, setEmail] = useState(restored?.email ?? params.get('email') ?? '')
  const [name, setName] = useState(restored?.name ?? params.get('name') ?? '')
  const [source, setSource] = useState<TicketSource>(restored?.source ?? 'phone')
  const [subject, setSubject] = useState(restored?.subject ?? '')
  const [body, setBody] = useState(restored?.body ?? '')
  const [files, setFiles] = useState<Upload[]>(restored?.files ?? [])
  const [resolved, setResolved] = useState(restored?.resolved ?? false)
  const [notify, setNotify] = useState(restored?.notify ?? false)
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const enabled = mbs.data?.items.filter((m) => m.enabled) ?? []
  const [mailbox, setMailbox] = useState<number | ''>(Number(params.get('mailbox')) || restored?.mailbox || '')
  const [note, setNote] = useState(restored ? 'Draft restored' : '')
  // Which customer email this mailbox would send: the acknowledgement, or
  // "Ticket resolved" when logged as resolved (Settings › Customer notifications).
  const notices = useQuery({ queryKey: ['customer-notifications'], queryFn: () => get<{ items: NoticeTemplate[] }>('/api/customer-notifications') })
  const noticeEvent = resolved ? 'resolved' : 'ack'
  const notice = notices.data?.items.find((n) => n.event === noticeEvent)
  const noticeOn = !!notice?.enabled && notice.mailboxes.find((m) => m.mailbox_id === mailbox)?.mode !== 'off'
  const willNotify = notify && noticeOn
  const fileRef = useRef<HTMLInputElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const bodyRef = useAutoGrow<HTMLTextAreaElement>(body)

  useEffect(() => {
    if (enabled.length > 0 && !enabled.some((m) => m.id === mailbox)) setMailbox(enabled[0].id)
  }, [mailbox, enabled])
  useEffect(() => { emailRef.current?.focus() }, [])
  // A restored draft may name a tag, agent or group that is gone by now.
  useEffect(() => {
    const t = tagsQ.data?.items
    if (t && !props.tags.every((id) => t.some((g) => g.id === id))) setProps((p) => ({ ...p, tags: p.tags.filter((id) => t.some((g) => g.id === id)) }))
  }, [tagsQ.data, props.tags])
  useEffect(() => { if (props.agent && people.length > 0 && !people.some((p) => p.id === props.agent)) setProps((p) => ({ ...p, agent: 0 })) }, [props.agent, people])
  useEffect(() => {
    const w = props.where
    if (!w || !projects.data || !groups.data) return
    const id = Number(w.slice(1))
    if (!(w[0] === 'g' ? groups.data.items.some((g) => g.id === id) : projects.data.items.some((p) => p.project_id === id))) setProps((p) => ({ ...p, where: '' }))
  }, [props.where, projects.data, groups.data])

  // Contacts matching what is typed in the email or name box (by name,
  // email, company or phone number).
  const [focus, setFocus] = useState<'email' | 'name' | ''>('')
  const [picked, setPicked] = useState<string[]>([])
  const [hi, setHi] = useState(0)
  const typed = useDeferredValue((focus === 'name' ? name : focus === 'email' ? email : '').trim())
  const matches = useQuery({
    queryKey: ['contacts', typed, 0],
    queryFn: () => get<{ items: Contact[] }>(`/api/contacts?q=${encodeURIComponent(typed)}`).then((r) => r.items.filter((c) => c.emails.length > 0).slice(0, 6)),
    enabled: can('contacts') && typed.length >= 2, staleTime: 30_000,
  })
  const suggestions = focus && typed.length >= 2 && !picked.includes(typed) ? matches.data ?? [] : []
  const pick = (c: Contact) => {
    setEmail(c.emails[0]); setName(c.name); setPicked([c.emails[0], c.name]); setFocus('')
  }
  const onCustomerKey = (e: KeyboardEvent) => {
    if (suggestions.length === 0) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => (h + 1) % suggestions.length) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => (h - 1 + suggestions.length) % suggestions.length) }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); pick(suggestions[Math.min(hi, suggestions.length - 1)]) }
    else if (e.key === 'Escape') { e.preventDefault(); setPicked((p) => [...p, typed]) }
  }
  useEffect(() => setHi(0), [typed])

  const addFiles = useMutation({
    mutationFn: async (list: FileList | File[]) => {
      const out: Upload[] = []
      for (const f of Array.from(list)) out.push(await upload<Upload>('/api/uploads', f))
      return out
    },
    onSuccess: (u) => setFiles((cur) => [...cur, ...u]),
  })

  const draft: Draft = { ...props, email, name, source, subject, body, files, resolved, notify, mailbox }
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
  useEffect(() => () => store(), []) // eslint-disable-line react-hooks/exhaustive-deps
  const dropDraft = () => { draftNow.current.off = true; localStorage.removeItem(draftKey(me?.id ?? 0)) }

  const save = useMutation({
    mutationFn: () => post<{ ticket_id: number }>('/api/tickets/log', {
      mailbox_id: mailbox, requester_email: email.trim(), requester_name: name.trim(), source, subject, body,
      attachment_ids: files.map((f) => f.id), resolved, notify: willNotify,
      priority: props.priority, assignee_id: props.agent, tag_ids: props.tags,
      ...(props.where.startsWith('g') ? { group_id: Number(props.where.slice(1)) } : props.where.startsWith('p') ? { project_id: Number(props.where.slice(1)), group_id: 0 } : {}),
    }),
    onError: () => { saving.current = false },
    onSuccess: (r) => { dropDraft(); nav(`/tickets/${r.ticket_id}`, { replace: true }) },
  })
  const saving = useRef(false)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (saving.current || addFiles.isPending || enabled.length === 0) return
    saving.current = true
    save.mutate()
  }
  const formRef = useRef<HTMLFormElement>(null)
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.defaultPrevented) return
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); formRef.current?.requestSubmit() }
    else if (e.target instanceof HTMLInputElement) e.preventDefault()
  }
  const badEmail = email.trim() !== '' && focus !== 'email' && !isEmail(email)

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 pt-4 md:px-8 md:pt-6">
        <EditorHeader crumbs={[{ label: 'Tickets', to: '/tickets' }]} current="New ticket" icon={<Phone size={20} />} title="New ticket"
          subtitle="Logs a phone call, chat or visit as a ticket. The customer is emailed only if you choose to." />
        <ModeSwitch mode="log" />
        <form ref={formRef} id="log-ticket-form" onSubmit={submit} onKeyDown={onKeyDown} className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
          <div className="min-w-0 space-y-2">
            {mbs.isSuccess && enabled.length === 0 && <p className="text-sm text-red-600">Connect a mailbox in Settings first: replies on the ticket go out from it.</p>}
            <div className="card space-y-4 p-4">
              <fieldset>
                <legend className="label">How did they get in touch?</legend>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4" role="radiogroup" aria-label="Source">
                  {LOGGED_SOURCES.map((v) => (
                    <button type="button" key={v} role="radio" aria-checked={source === v} onClick={() => setSource(v)}
                      className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-2 text-sm ${source === v ? 'border-brand-500 bg-brand-50 font-medium text-brand-800' : 'border-zinc-200 text-zinc-700 hover:border-zinc-300'}`}>
                      <SourceIcon source={v} className="h-4 w-4" />{SOURCE_LABEL[v]}
                    </button>
                  ))}
                </div>
              </fieldset>

              <div className="relative">
                <p className="label">Customer</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input ref={emailRef} className={`input py-1.5 ${badEmail ? 'border-red-400' : ''}`} type="email" required aria-label="Customer email" placeholder="Email, or search contacts"
                    value={email} onChange={(e) => setEmail(e.target.value)} onFocus={() => setFocus('email')} onBlur={() => setFocus('')} onKeyDown={onCustomerKey}
                    role="combobox" aria-expanded={focus === 'email' && suggestions.length > 0} aria-controls="log-contacts" autoComplete="off" />
                  <input className="input py-1.5" aria-label="Customer name" placeholder="Name" maxLength={200}
                    value={name} onChange={(e) => setName(e.target.value)} onFocus={() => setFocus('name')} onBlur={() => setFocus('')} onKeyDown={onCustomerKey}
                    role="combobox" aria-expanded={focus === 'name' && suggestions.length > 0} aria-controls="log-contacts" autoComplete="off" />
                </div>
                {badEmail && <p className="mt-1 text-xs text-red-600">That does not look like an email address. Replies on the ticket go to it.</p>}
                {suggestions.length > 0 && (
                  <ul id="log-contacts" role="listbox" aria-label="Matching contacts" className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-lg border border-zinc-200 bg-white py-1 shadow-lg">
                    {suggestions.map((c, i) => (
                      <li key={c.id} role="option" aria-selected={i === hi} onMouseDown={(e) => { e.preventDefault(); pick(c) }} onMouseEnter={() => setHi(i)}
                        className={`flex cursor-pointer flex-wrap items-baseline gap-x-2 px-3 py-1.5 text-sm ${i === hi ? 'bg-brand-50' : ''}`}>
                        <span className="font-medium text-zinc-800">{c.name || c.emails[0]}</span>
                        <span className="text-xs text-zinc-500">{c.emails[0]}</span>
                        {c.company_name && <span className="text-xs text-zinc-400">{c.company_name}</span>}
                        {c.phone && <span className="ml-auto text-xs text-zinc-400">{c.phone}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <label className="label" htmlFor="log-subject">Subject</label>
                <input id="log-subject" className="input py-1.5" required maxLength={300} placeholder="What it is about, in a few words" value={subject} onChange={(e) => setSubject(e.target.value)} />
              </div>

              <div>
                <label className="label" htmlFor="log-body">What they asked</label>
                <textarea ref={bodyRef} id="log-body" className="input min-h-40 resize-none py-2 leading-relaxed" maxLength={50000} value={body} onChange={(e) => setBody(e.target.value)}
                  placeholder="Write down the request, what you checked and what you told them." onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles.mutate(e.clipboardData.files) } }} />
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
              <div className="flex flex-wrap items-center gap-2">
                <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files?.length) addFiles.mutate(e.target.files); e.target.value = '' }} />
                <button type="button" className="btn-ghost" onClick={() => fileRef.current?.click()} disabled={addFiles.isPending}>
                  <Paperclip size={14} />{addFiles.isPending ? 'Uploading…' : 'Attach files'}
                </button>
                <span className="text-xs text-zinc-500">Photos, screenshots or a recording of the call.{!noKeyboard && <span className="hidden lg:inline"> {keyCaps(['Ctrl', 'Enter']).map((k) => <kbd key={k} className="kbd mr-1">{k}</kbd>)}logs it.</span>}</span>
              </div>
            </div>
          </div>
          <aside className="card p-4 text-sm" aria-label="Ticket properties">
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500">Properties</h2>
            <div className="space-y-4">
              <div>
                <label className="label" htmlFor="log-mailbox">Replies from</label>
                <select id="log-mailbox" className="input py-1.5" value={mailbox} onChange={(e) => setMailbox(Number(e.target.value))} required>
                  {enabled.map((m) => <option key={m.id} value={m.id}>{m.display_name ? `${m.display_name} <${m.email}>` : m.email}</option>)}
                </select>
              </div>
              <TicketProps v={props} defaultGroup={defaultGroup(enabled.find((m) => m.id === mailbox), '', groups.data?.items ?? [])} set={(p) => setProps((cur) => ({ ...cur, ...p }))} />
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" checked={resolved} onChange={(e) => setResolved(e.target.checked)} />
                <span><span className="font-medium text-zinc-800">Already sorted out</span><span className="block text-xs text-zinc-500">Log it as resolved. Otherwise it opens for follow-up.</span></span>
              </label>
              <label className={`flex items-start gap-2 ${noticeOn ? '' : 'opacity-60'}`}>
                <input type="checkbox" className="mt-0.5" checked={willNotify} disabled={!noticeOn} onChange={(e) => setNotify(e.target.checked)} />
                <span>
                  <span className="font-medium text-zinc-800">Email them a confirmation</span>
                  <span className="block text-xs text-zinc-500" data-testid="notify-hint">
                    {!notices.isSuccess ? '…' : noticeOn
                      ? <>Sends the “{notice!.label}” email with the ticket number. Their reply lands on this ticket.</>
                      : <>This mailbox sends no “{notice?.label ?? (resolved ? 'Ticket resolved' : 'New ticket acknowledgement')}” email.{isAdmin && <> Turn it on in <Link to="/settings/customer-notifications" className="text-brand-600 hover:underline">Customer notifications</Link>.</>}</>}
                  </span>
                </span>
              </label>
            </div>
          </aside>
        </form>
        <SaveBar form="log-ticket-form" label={<><Phone size={14} />{resolved ? 'Log as resolved' : 'Log ticket'}{willNotify ? ' and email' : ''}</>} pending={save.isPending} pendingLabel="Logging…"
          disabled={addFiles.isPending || enabled.length === 0} saveTitle={shortcut('Ctrl+Enter')}
          note={keep ? note : ''} onDiscard={keep && !save.isPending ? () => { dropDraft(); nav('/tickets') } : undefined} cancelTo="/tickets"
          error={save.error || addFiles.error} />
      </div>
    </div>
  )
}
