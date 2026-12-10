import { useMutation, useQuery } from '@tanstack/react-query'
import { CornerUpLeft, Paperclip, StickyNote, X } from 'lucide-react'
import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ApiError, get, patch, post, upload } from '../../lib/api'
import { bytes } from '../../lib/format'
import { renderTemplate } from '../../lib/templateVars'
import type { BouncedAddress, ReplyTemplate, Ticket, Upload } from '../../lib/types'
import { BouncedWarning } from './Bounced'
import { decodeMentions, MentionTextarea } from '../../components/Mentions'

export type ComposeMode = 'reply' | 'note'

// Drafts live in localStorage per ticket, so moving to another ticket,
// reloading or closing the tab never loses a half-written reply.
interface Draft { mode: ComposeMode; body: string; cc: string; files: Upload[] }
const draftKey = (id: number) => `wd.draft.ticket.${id}`
export function loadDraft(id: number): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(id)) ?? 'null') as Draft | null
    return d && (d.body.trim() || d.files.length) ? d : null
  } catch { return null }
}
const saveDraft = (id: number, d: Draft) => {
  if (d.body.trim() || d.files.length || d.cc.trim()) localStorage.setItem(draftKey(id), JSON.stringify(d))
  else localStorage.removeItem(draftKey(id))
}
const clearDraft = (id: number) => localStorage.removeItem(draftKey(id))

// The reply / note editor, shown inline under the conversation once the
// user picks Reply or Add note (Freshdesk-style). The parent owns whether
// it is open and in which mode; this component owns the text.
export function Composer({ ticket, bounced = [], mode, onMode, onClose, onSent, onResolved }: {
  ticket: Ticket
  bounced?: BouncedAddress[] // flagged addresses known on this conversation
  mode: ComposeMode
  onMode: (m: ComposeMode) => void
  onClose: () => void
  onSent: () => void
  onResolved: () => void
}) {
  const id = ticket.id
  const initial = useRef(loadDraft(id))
  const [body, setBody] = useState(initial.current?.body ?? '')
  // The ticket's saved Cc list prefills replies (a draft keeps its own).
  const [cc, setCc] = useState(initial.current?.cc ?? (ticket.cc_emails ?? []).join(', '))
  const [showCc, setShowCc] = useState(!!initial.current?.cc || (ticket.cc_emails ?? []).length > 0)
  const [files, setFiles] = useState<Upload[]>(initial.current?.files ?? [])
  const [followUp, setFollowUp] = useState(0)
  const [savedNote, setSavedNote] = useState(initial.current ? 'Draft restored' : '')
  const ref = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const note = mode === 'note'

  useEffect(() => {
    ref.current?.focus()
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [mode])
  // Save the draft shortly after typing stops.
  useEffect(() => {
    const t = setTimeout(() => {
      saveDraft(id, { mode, body, cc, files })
      if (body.trim()) setSavedNote('Draft saved')
    }, 400)
    return () => clearTimeout(t)
  }, [id, mode, body, cc, files])

  const addFiles = useMutation({
    mutationFn: async (list: FileList) => {
      const out: Upload[] = []
      for (const f of Array.from(list)) out.push(await upload<Upload>('/api/uploads', f))
      return out
    },
    onSuccess: (u) => setFiles((cur) => [...cur, ...u]),
  })
  // Recipients that bounced before: the requester and any Cc, checked as typed.
  const ccList = useDeferredValue(cc.split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))
  const ccBounced = useQuery({
    queryKey: ['bounces', ccList.join(',')],
    queryFn: () => get<{ items: BouncedAddress[] }>(`/api/bounces?emails=${encodeURIComponent(ccList.join(','))}`).then((r) => r.items),
    enabled: mode === 'reply' && ccList.length > 0, staleTime: 30_000,
  })
  const flagged = mode === 'reply' ? [
    ...bounced.filter((b) => b.email === ticket.requester_email.toLowerCase() || ccList.includes(b.email)),
    ...(ccBounced.data ?? []).filter((b) => !bounced.some((x) => x.email === b.email)),
  ] : []
  const flaggedKey = flagged.map((b) => b.email).join(',')
  const [armed, setArmed] = useState('') // the flagged set the sender agreed to send to
  const confirmed = flagged.length > 0 && armed === flaggedKey
  const templates = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: ReplyTemplate[] }>('/api/reply-templates') })
  const send = useMutation({
    mutationFn: async (andResolve: boolean) => {
      if (mode === 'reply') await post(`/api/tickets/${id}/reply`, { body: decodeMentions(body).text, cc: cc.split(/[,\s]+/).filter(Boolean), follow_up_days: followUp, attachment_ids: files.map((f) => f.id), send_to_bounced: confirmed })
      else await post(`/api/tickets/${id}/notes`, { body })
      if (andResolve) await patch(`/api/tickets/${id}`, { status: 'resolved' })
      return andResolve
    },
    onError: (e) => {
      // Flagged since this page loaded: show the warning and ask again.
      if (e instanceof ApiError && e.code === 'bounced_recipient') { setArmed(''); onSent() }
    },
    onSuccess: (resolved) => {
      clearDraft(id)
      setBody(''); setCc(''); setFiles([]); setFollowUp(0)
      onSent()
      if (resolved) onResolved(); else onClose()
    },
  })
  const discard = () => { clearDraft(id); setBody(''); setCc(''); setFiles([]); onClose() }
  const insertTemplate = (tid: string) => {
    const tpl = templates.data?.items.find((x) => String(x.id) === tid)
    if (!tpl) return
    const text = renderTemplate(tpl.body, ticket)
    setBody((b) => (b.trim() ? `${b.trimEnd()}\n\n${text}` : text))
    ref.current?.focus()
  }
  const canSend = !!body.trim() && !send.isPending && !addFiles.isPending
  // The first press with a flagged recipient only arms "Send anyway".
  const trySend = (andResolve: boolean) => {
    if (flagged.length > 0 && !confirmed) { send.reset(); setArmed(flaggedKey); return }
    send.mutate(andResolve)
  }
  const bouncedError = send.error instanceof ApiError && send.error.code === 'bounced_recipient'
  const hasTemplates = (templates.data?.items.length ?? 0) > 0

  return (
    <section aria-label={note ? 'Add a note' : 'Reply'}
      className={`overflow-hidden rounded-xl border shadow-sm ${note ? 'border-amber-300 bg-amber-50/70' : 'border-brand-300 bg-white'}`}>
      <div className={`flex items-center gap-1 border-b px-2 py-1.5 text-sm ${note ? 'border-amber-200' : 'border-zinc-100'}`}>
        <div role="tablist" aria-label="Reply or note" className="flex gap-0.5">
          <button role="tab" aria-selected={!note} className={`btn py-1 ${!note ? 'bg-zinc-100 font-medium' : 'text-zinc-500'}`} onClick={() => onMode('reply')}><CornerUpLeft size={14} />Reply</button>
          <button role="tab" aria-selected={note} className={`btn py-1 ${note ? 'bg-amber-200/70 font-medium' : 'text-zinc-500'}`} onClick={() => onMode('note')}><StickyNote size={14} />Note</button>
        </div>
        <span className="ml-auto text-xs text-zinc-400" aria-live="polite">{savedNote}</span>
        {body.trim()
          ? <ConfirmButton className="btn-ghost p-1.5" onConfirm={discard} confirmLabel="Discard draft?" title="Discard" ariaLabel="Discard draft"><X size={15} /></ConfirmButton>
          : <button className="btn-ghost p-1.5" onClick={discard} aria-label="Close editor" title="Close"><X size={15} /></button>}
      </div>

      {!note && (
        <div className="space-y-1.5 border-b border-zinc-100 px-4 py-2 text-sm">
          <div className="flex items-center gap-2">
            <span className="w-8 text-xs text-zinc-500">To</span>
            <span className="min-w-0 flex-1 truncate">{ticket.requester_name ? `${ticket.requester_name} <${ticket.requester_email}>` : ticket.requester_email}</span>
            {!showCc && <button className="text-xs text-brand-600 hover:underline" onClick={() => setShowCc(true)}>Cc</button>}
          </div>
          {showCc && (
            <div className="flex items-center gap-2">
              <label htmlFor="reply-cc" className="w-8 text-xs text-zinc-500">Cc</label>
              <input id="reply-cc" className="input py-1" placeholder="Comma separated addresses" value={cc} onChange={(e) => setCc(e.target.value)} />
            </div>
          )}
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <span className="w-8">From</span><span style={{ color: ticket.mailbox_color }}>{ticket.mailbox_email}</span>
          </div>
        </div>
      )}

      {!note && <BouncedWarning list={flagged} armed={confirmed} />}

      <MentionTextarea ref={ref} aria-label={note ? 'Note' : 'Reply'} mentions={note}
        className={`block min-h-36 w-full resize-y border-0 bg-transparent px-4 py-3 text-sm outline-none placeholder:text-zinc-400`}
        placeholder={note ? 'Only your team can see notes. Type @ to mention someone. Ctrl+Enter to add.' : 'Write your reply. Ctrl+Enter to send, Ctrl+Shift+Enter to send and resolve.'}
        value={body} onChange={setBody}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && canSend) { e.preventDefault(); trySend(e.shiftKey) } }} />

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
        <button className={confirmed ? 'btn bg-red-600 text-white hover:bg-red-700' : 'btn-primary'} disabled={!canSend} onClick={() => trySend(false)} title="Ctrl+Enter">
          {send.isPending ? 'Sending…' : note ? 'Add note' : confirmed ? 'Send anyway' : 'Send'}
        </button>
        <button className="btn-ghost border border-zinc-200" disabled={!canSend} onClick={() => trySend(true)} title="Ctrl+Shift+Enter">
          {note ? 'Add and resolve' : confirmed ? 'Send anyway and resolve' : 'Send and resolve'}
        </button>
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
            <select className="input w-auto py-1.5 text-xs" value={followUp} onChange={(e) => setFollowUp(Number(e.target.value))} aria-label="Follow up"
              title="Reopens the ticket if they have not answered by then">
              <option value={0}>No follow-up</option>
              <option value={1}>Follow up in 1 day</option>
              <option value={3}>Follow up in 3 days</option>
              <option value={7}>Follow up in 1 week</option>
              <option value={14}>Follow up in 2 weeks</option>
            </select>
          </>
        )}
      </div>
      {((send.error && !bouncedError) || addFiles.error) && <div className="px-4 pb-3"><FormError error={send.error || addFiles.error} /></div>}
    </section>
  )
}
