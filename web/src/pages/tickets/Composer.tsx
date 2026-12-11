import { useMutation, useQuery } from '@tanstack/react-query'
import { CornerUpLeft, Forward, Paperclip, PenLine, StickyNote, X } from 'lucide-react'
import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ApiError, get, patch, post, upload } from '../../lib/api'
import { useAccess } from '../../lib/access'
import { ago, bytes, fullTime } from '../../lib/format'
import { renderTemplate } from '../../lib/templateVars'
import type { BouncedAddress, Message, Present, ReplyTemplate, Ticket, Upload } from '../../lib/types'
import { BouncedWarning } from './Bounced'
import { decodeMentions, MentionTextarea } from '../../components/Mentions'

export type ComposeMode = 'reply' | 'note' | 'forward'

// Drafts live in localStorage per ticket, so moving to another ticket,
// reloading or closing the tab never loses a half-written reply.
interface Draft {
  mode: ComposeMode; body: string; cc: string; files: Upload[]
  bcc?: string
  // Forward: recipients, subject, the email forwarded and whether its files go along.
  to?: string; subject?: string; fwd?: number; attach?: boolean
  // The newest message there when the draft was started (collision check).
  seen?: number
}
const draftKey = (id: number) => `wd.draft.ticket.${id}`
export function loadDraft(id: number): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(id)) ?? 'null') as Draft | null
    return d && (d.body.trim() || d.files.length || d.to?.trim()) ? d : null
  } catch { return null }
}
const saveDraft = (id: number, d: Draft) => {
  if (d.body.trim() || d.files.length || d.cc.trim() || d.to?.trim()) localStorage.setItem(draftKey(id), JSON.stringify(d))
  else localStorage.removeItem(draftKey(id))
}
const clearDraft = (id: number) => localStorage.removeItem(draftKey(id))

const split = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)
const isEmail = (x: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)

// The reply / note / forward editor, shown inline under the conversation
// once the user picks one (Freshdesk-style). The parent owns whether it is
// open and in which mode; this component owns the text.
export function Composer({ ticket, messages = [], others = [], forwardOf, bounced = [], mode, onMode, onClose, onSent, onResolved }: {
  ticket: Ticket
  messages?: Message[]
  others?: Present[] // teammates on this ticket right now
  forwardOf?: number | null // the email to forward; default the newest
  bounced?: BouncedAddress[] // flagged addresses known on this conversation
  mode: ComposeMode
  onMode: (m: ComposeMode, fwd?: number) => void
  onClose: () => void
  onSent: () => void
  onResolved: () => void
}) {
  const id = ticket.id
  const { user: me } = useAccess()
  const initial = useRef(loadDraft(id))
  // Collision check: what was there when this reply was started. Messages
  // after it from someone else (customer mail, a teammate's reply or note)
  // are shown, and sending needs a second press until they are seen.
  const newestId = messages.reduce((n, m) => Math.max(n, m.id), 0)
  const [seen, setSeen] = useState(initial.current?.seen ?? newestId)
  const newer = messages.filter((m) => m.id > seen && m.kind !== 'bounce' && m.kind !== 'notice' && (m.author_id == null || m.author_id !== me?.id))
  const [ackNew, setAckNew] = useState(0) // the newest id the sender agreed to send past
  const [body, setBody] = useState(initial.current?.body ?? '')
  // The ticket's saved Cc list prefills replies (a draft keeps its own).
  const [cc, setCc] = useState(initial.current?.cc ?? (ticket.cc_emails ?? []).join(', '))
  const [showCc, setShowCc] = useState(!!initial.current?.cc || (ticket.cc_emails ?? []).length > 0)
  const [bcc, setBcc] = useState(initial.current?.bcc ?? '')
  const [showBcc, setShowBcc] = useState(!!initial.current?.bcc)
  const [to, setTo] = useState(initial.current?.to ?? '')
  const [attach, setAttach] = useState(initial.current?.attach ?? true)
  // The email being forwarded: the one picked, else the draft's, else the newest.
  const emails = messages.filter((m) => m.direction !== 'note' && m.kind !== 'bounce')
  const fwdId = forwardOf ?? initial.current?.fwd
  const source = emails.find((m) => m.id === fwdId) ?? emails[emails.length - 1]
  const fwdFiles = (source?.attachments ?? []).filter((a) => !a.inline)
  const defaultSubject = /^(fwd?):/i.test(ticket.subject.trim()) ? ticket.subject : `Fwd: ${ticket.subject || '(no subject)'}`
  const [subject, setSubject] = useState(initial.current?.subject ?? defaultSubject)
  const [files, setFiles] = useState<Upload[]>(initial.current?.files ?? [])
  const [followUp, setFollowUp] = useState(0)
  const [savedNote, setSavedNote] = useState(initial.current ? 'Draft restored' : '')
  const ref = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const note = mode === 'note'
  const forward = mode === 'forward'

  const toRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // A forward starts with who it goes to.
    const el = forward && !toRef.current?.value ? toRef.current : ref.current
    el?.focus()
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [mode]) // eslint-disable-line react-hooks/exhaustive-deps
  // Save the draft shortly after typing stops.
  useEffect(() => {
    const t = setTimeout(() => {
      saveDraft(id, { mode, body, cc, files, bcc, seen, ...(forward ? { to, subject, fwd: source?.id, attach } : {}) })
      if (body.trim() || (forward && to.trim())) setSavedNote('Draft saved')
    }, 400)
    return () => clearTimeout(t)
  }, [id, mode, body, cc, files, bcc, to, subject, forward, source?.id, attach, seen])

  const addFiles = useMutation({
    mutationFn: async (list: FileList) => {
      const out: Upload[] = []
      for (const f of Array.from(list)) out.push(await upload<Upload>('/api/uploads', f))
      return out
    },
    onSuccess: (u) => setFiles((cur) => [...cur, ...u]),
  })
  // Recipients that bounced before: the requester (on replies) and every
  // address typed, checked as typed.
  const ccList = useDeferredValue([...(forward ? split(to) : []), ...(showCc ? split(cc) : []), ...(showBcc ? split(bcc) : [])].map((x) => x.toLowerCase()).filter(isEmail))
  const ccBounced = useQuery({
    queryKey: ['bounces', ccList.join(',')],
    queryFn: () => get<{ items: BouncedAddress[] }>(`/api/bounces?emails=${encodeURIComponent(ccList.join(','))}`).then((r) => r.items),
    enabled: !note && ccList.length > 0, staleTime: 30_000,
  })
  const flagged = !note ? [
    ...bounced.filter((b) => (!forward && b.email === ticket.requester_email.toLowerCase()) || ccList.includes(b.email)),
    ...(ccBounced.data ?? []).filter((b) => !bounced.some((x) => x.email === b.email)),
  ] : []
  const flaggedKey = flagged.map((b) => b.email).join(',')
  const [armed, setArmed] = useState('') // the flagged set the sender agreed to send to
  const confirmed = flagged.length > 0 && armed === flaggedKey
  const reply = mode === 'reply'
  const collided = reply && newer.length > 0
  const confirmedNew = collided && ackNew === newestId
  const templates = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: ReplyTemplate[] }>('/api/reply-templates') })
  const send = useMutation({
    mutationFn: async (andResolve: boolean) => {
      const ccs = showCc ? split(cc) : []
      const bccs = showBcc ? split(bcc) : []
      if (reply) await post(`/api/tickets/${id}/reply`, { body: decodeMentions(body).text, cc: ccs, bcc: bccs, follow_up_days: followUp, attachment_ids: files.map((f) => f.id), send_to_bounced: confirmed,
        seen_message_id: confirmedNew ? newestId : seen })
      else if (forward) await post(`/api/tickets/${id}/forward`, { message_id: source?.id ?? 0, to: split(to), cc: ccs, bcc: bccs, subject, body: decodeMentions(body).text,
        include_attachments: attach && fwdFiles.length > 0, attachment_ids: files.map((f) => f.id), send_to_bounced: confirmed })
      else await post(`/api/tickets/${id}/notes`, { body })
      if (andResolve) await patch(`/api/tickets/${id}`, { status: 'resolved' })
      return andResolve
    },
    onError: (e) => {
      // Flagged since this page loaded: show the warning and ask again.
      if (e instanceof ApiError && e.code === 'bounced_recipient') { setArmed(''); onSent() }
      // Someone wrote since this page last loaded: reload to show it.
      if (e instanceof ApiError && e.code === 'ticket_changed') { setAckNew(0); onSent() }
    },
    onSuccess: (resolved) => {
      clearDraft(id)
      setBody(''); setCc(''); setBcc(''); setTo(''); setFiles([]); setFollowUp(0); setSubject(defaultSubject)
      onSent()
      if (resolved) onResolved(); else onClose()
    },
  })
  const discard = () => { clearDraft(id); setSeen(newestId); setAckNew(0); setBody(''); setCc(''); setBcc(''); setTo(''); setFiles([]); setSubject(defaultSubject); onClose() }
  const insertTemplate = (tid: string) => {
    const tpl = templates.data?.items.find((x) => String(x.id) === tid)
    if (!tpl) return
    const text = renderTemplate(tpl.body, ticket)
    setBody((b) => (b.trim() ? `${b.trimEnd()}\n\n${text}` : text))
    ref.current?.focus()
  }
  const badTo = forward && split(to).some((x) => !isEmail(x))
  const canSend = (forward ? split(to).length > 0 && !badTo && !!source : !!body.trim()) && !send.isPending && !addFiles.isPending
  // The first press with a flagged recipient only arms "Send anyway".
  const trySend = (andResolve: boolean) => {
    if (flagged.length > 0 && !confirmed) { send.reset(); setArmed(flaggedKey); return }
    if (collided && !confirmedNew) { send.reset(); setAckNew(newestId); return }
    send.mutate(andResolve)
  }
  const bouncedError = send.error instanceof ApiError && (send.error.code === 'bounced_recipient' || send.error.code === 'ticket_changed')
  const anyway = confirmed || confirmedNew
  const writers = others.filter((p) => p.state !== 'viewing')
  const hasTemplates = (templates.data?.items.length ?? 0) > 0

  return (
    <section aria-label={note ? 'Add a note' : forward ? 'Forward' : 'Reply'}
      className={`overflow-hidden rounded-xl border shadow-sm ${note ? 'border-amber-300 bg-amber-50/70' : 'border-brand-300 bg-white'}`}>
      <div className={`flex items-center gap-1 border-b px-2 py-1.5 text-sm ${note ? 'border-amber-200' : 'border-zinc-100'}`}>
        <div role="tablist" aria-label="Reply, note or forward" className="flex gap-0.5">
          <button role="tab" aria-selected={mode === 'reply'} className={`btn py-1 ${mode === 'reply' ? 'bg-zinc-100 font-medium' : 'text-zinc-500'}`} onClick={() => onMode('reply')}><CornerUpLeft size={14} />Reply</button>
          <button role="tab" aria-selected={note} className={`btn py-1 ${note ? 'bg-amber-200/70 font-medium' : 'text-zinc-500'}`} onClick={() => onMode('note')}><StickyNote size={14} />Note</button>
          <button role="tab" aria-selected={forward} className={`btn py-1 ${forward ? 'bg-violet-100 font-medium text-violet-900' : 'text-zinc-500'}`} onClick={() => onMode('forward')} disabled={emails.length === 0}
            title={emails.length === 0 ? 'No email on this ticket to forward' : 'Send an email of this ticket to someone else (f)'}><Forward size={14} />Forward</button>
        </div>
        <span className="ml-auto text-xs text-zinc-400" aria-live="polite">{savedNote}</span>
        {body.trim()
          ? <ConfirmButton className="btn-ghost p-1.5" onConfirm={discard} confirmLabel="Discard draft?" title="Discard" ariaLabel="Discard draft"><X size={15} /></ConfirmButton>
          : <button className="btn-ghost p-1.5" onClick={discard} aria-label="Close editor" title="Close"><X size={15} /></button>}
      </div>

      {!note && (
        <div className="space-y-1.5 border-b border-zinc-100 px-4 py-2 text-sm">
          <div className="flex items-center gap-2">
            {forward ? <label htmlFor="fwd-to" className="w-8 text-xs text-zinc-500">To</label> : <span className="w-8 text-xs text-zinc-500">To</span>}
            {forward
              ? <input ref={toRef} id="fwd-to" className={`input py-1 ${badTo ? 'border-red-400' : ''}`} placeholder="Who should get it: name@company.com, …" value={to} onChange={(e) => setTo(e.target.value)} aria-invalid={badTo} />
              : <span className="min-w-0 flex-1 truncate">{ticket.requester_name ? `${ticket.requester_name} <${ticket.requester_email}>` : ticket.requester_email}</span>}
            {!showCc && <button className="text-xs text-brand-600 hover:underline" onClick={() => setShowCc(true)}>Cc</button>}
            {!showBcc && <button className="text-xs text-brand-600 hover:underline" onClick={() => setShowBcc(true)} title="Copied without the others seeing">Bcc</button>}
          </div>
          {badTo && <p className="pl-10 text-xs text-red-600">Check the addresses: {split(to).filter((x) => !isEmail(x)).join(', ')}</p>}
          {showCc && (
            <div className="flex items-center gap-2">
              <label htmlFor="reply-cc" className="w-8 text-xs text-zinc-500">Cc</label>
              <input id="reply-cc" className="input py-1" placeholder="Comma separated addresses" value={cc} onChange={(e) => setCc(e.target.value)} />
            </div>
          )}
          {showBcc && (
            <div className="flex items-center gap-2">
              <label htmlFor="reply-bcc" className="w-8 text-xs text-zinc-500">Bcc</label>
              <input id="reply-bcc" className="input py-1" placeholder="Copied without the others seeing" value={bcc} onChange={(e) => setBcc(e.target.value)} />
            </div>
          )}
          {forward && (
            <div className="flex items-center gap-2">
              <label htmlFor="fwd-subject" className="w-8 text-xs text-zinc-500">Subj.</label>
              <input id="fwd-subject" className="input py-1" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={300} />
            </div>
          )}
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <span className="w-8">From</span><span style={{ color: ticket.mailbox_color }}>{ticket.mailbox_email}</span>
          </div>
        </div>
      )}

      {!note && <BouncedWarning list={flagged} armed={confirmed} />}

      {writers.length > 0 && (
        <p className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-900" role="status">
          <PenLine size={13} className="shrink-0" />
          {writers.map((p) => `${p.name} ${p.state === 'replying' ? 'is replying' : p.state === 'noting' ? 'is adding a note' : 'is forwarding'}`).join(' · ')} too, since {ago(writers[0].since)}.
        </p>
      )}
      {collided && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-900" role="alert" aria-label="New since you started">
          <span className="flex-1">
            <b>{newer[newer.length - 1].author_name || newer[newer.length - 1].from_name || newer[newer.length - 1].from_email}</b>{' '}
            {newer[newer.length - 1].direction === 'in' ? 'wrote in' : newer[newer.length - 1].direction === 'note' ? 'added a note' : 'replied'} {ago(newer[newer.length - 1].sent_at)}
            {newer.length > 1 && <> ({newer.length} new messages)</>} while you were writing. Read it above before you send.
          </span>
          {!confirmedNew && <button className="text-xs font-medium underline" onClick={() => document.querySelector(`[data-message="${newer[0].id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Show it</button>}
          <button className="text-xs font-medium underline" onClick={() => { setSeen(newestId); setAckNew(0) }}>I have read it</button>
        </div>
      )}

      <MentionTextarea ref={ref} aria-label={note ? 'Note' : forward ? 'Message above the forward' : 'Reply'} mentions={note}
        className={`block min-h-36 w-full resize-y border-0 bg-transparent px-4 py-3 text-sm outline-none placeholder:text-zinc-400`}
        placeholder={note ? 'Only your team can see notes. Type @ to mention someone. Ctrl+Enter to add.' : forward ? 'Add a message above the forwarded email (optional). Ctrl+Enter to forward.' : 'Write your reply. Ctrl+Enter to send, Ctrl+Shift+Enter to send and resolve.'}
        value={body} onChange={setBody}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && canSend) { e.preventDefault(); trySend(e.shiftKey && !forward) } }} />

      {forward && source && (
        <div className="mx-4 mb-3 rounded-lg border border-violet-200 bg-violet-50/50 px-3 py-2 text-xs" aria-label="Forwarded email">
          <p className="flex flex-wrap items-center gap-x-1.5 text-zinc-600">
            <Forward size={12} className="text-violet-600" /><span className="font-medium text-zinc-800">Forwarding</span>
            <span>{source.direction === 'out' ? 'our reply' : 'the email from'} {source.direction === 'out' ? '' : (source.from_name || source.from_email)}</span>
            <span className="text-zinc-400">· {fullTime(source.sent_at)}</span>
            {emails.length > 1 && (
              <select className="input ml-auto w-auto py-0.5 text-xs" value={source.id} onChange={(e) => onMode('forward', Number(e.target.value))} aria-label="Email to forward">
                {[...emails].reverse().map((m) => <option key={m.id} value={m.id}>{(m.direction === 'out' ? 'Reply' : m.from_name || m.from_email) + ' · ' + fullTime(m.sent_at)}</option>)}
              </select>
            )}
          </p>
          <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-zinc-500">{source.text.trim() || '(no text)'}</p>
          {fwdFiles.length > 0 && (
            <label className="mt-1.5 flex items-center gap-1.5 text-zinc-700">
              <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} />
              Include its {fwdFiles.length === 1 ? 'attachment' : `${fwdFiles.length} attachments`} ({fwdFiles.map((a) => a.filename).join(', ')}, {bytes(fwdFiles.reduce((n, a) => n + a.size, 0))})
            </label>
          )}
          <p className="mt-1 text-zinc-500">The customer does not get this. Their answer comes back into this ticket.</p>
        </div>
      )}

      {!note && files.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 pb-2">
          {files.map((f) => (
            <span key={f.id} className="flex items-center gap-1.5 rounded-md border border-zinc-200 px-2 py-1 text-xs">
              <Paperclip size={12} />{f.filename} <span className="text-zinc-400">{bytes(f.size)}</span>
              <button aria-label={`Remove ${f.filename}`} onClick={() => setFiles((c) => c.filter((x) => x.id !== f.id))}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}

      <div className={`flex flex-wrap items-center gap-2 border-t px-3 py-2 ${note ? 'border-amber-200' : 'border-zinc-100'}`}>
        <button className={anyway ? 'btn-danger' : 'btn-primary'} disabled={!canSend} onClick={() => trySend(false)} title="Ctrl+Enter">
          {send.isPending ? 'Sending…' : note ? 'Add note' : anyway ? (forward ? 'Forward anyway' : 'Send anyway') : forward ? 'Forward' : 'Send'}
        </button>
        {!forward && (
          <button className="btn-ghost border border-zinc-200" disabled={!canSend} onClick={() => trySend(true)} title="Ctrl+Shift+Enter">
            {note ? 'Add and resolve' : anyway ? 'Send anyway and resolve' : 'Send and resolve'}
          </button>
        )}
        {!note && (
          <>
            <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files?.length) addFiles.mutate(e.target.files); e.target.value = '' }} />
            <button className="btn-ghost py-1.5" onClick={() => fileRef.current?.click()} disabled={addFiles.isPending} title="Attach files (max 20 MB total)">
              <Paperclip size={14} />{addFiles.isPending ? 'Uploading…' : 'Attach'}
            </button>
            {hasTemplates && (
              <select className="input w-auto py-1.5 text-xs" value="" onChange={(e) => insertTemplate(e.target.value)} aria-label="Insert template">
                <option value="">Insert template…</option>
                {templates.data?.items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
            {!forward && <select className="input w-auto py-1.5 text-xs" value={followUp} onChange={(e) => setFollowUp(Number(e.target.value))} aria-label="Follow up"
              title="Reopens the ticket if they have not answered by then">
              <option value={0}>No follow-up</option>
              <option value={1}>Follow up in 1 day</option>
              <option value={3}>Follow up in 3 days</option>
              <option value={7}>Follow up in 1 week</option>
              <option value={14}>Follow up in 2 weeks</option>
            </select>}
          </>
        )}
      </div>
      {((send.error && !bouncedError) || addFiles.error) && <div className="px-4 pb-3"><FormError error={send.error || addFiles.error} /></div>}
    </section>
  )
}
