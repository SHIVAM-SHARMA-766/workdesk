import { useMutation, useQuery } from '@tanstack/react-query'
import { Paperclip, Send, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { get, post, upload } from '../../lib/api'
import { bytes } from '../../lib/format'
import type { Mailbox, Upload } from '../../lib/types'

const split = (s: string) => s.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean)

export function ComposeDialog({ defaultMailbox, onClose, onSent }: {
  defaultMailbox?: number
  onClose: () => void
  onSent: (ticketId: number) => void
}) {
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const enabled = mbs.data?.items.filter((m) => m.enabled) ?? []
  const [mailbox, setMailbox] = useState<number | ''>(defaultMailbox ?? '')
  const [to, setTo] = useState('')
  const [cc, setCc] = useState('')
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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const addFiles = useMutation({
    mutationFn: async (list: FileList) => {
      const out: Upload[] = []
      for (const f of Array.from(list)) out.push(await upload<Upload>('/api/uploads', f))
      return out
    },
    onSuccess: (u) => setFiles((cur) => [...cur, ...u]),
  })
  const send = useMutation({
    mutationFn: () => post<{ ticket_id: number }>('/api/tickets', {
      mailbox_id: mailbox, to: split(to), cc: split(cc), subject, body,
      attachment_ids: files.map((f) => f.id), follow_up_days: followUp,
    }),
    onSuccess: (r) => onSent(r.ticket_id),
  })
  const submit = (e: FormEvent) => { e.preventDefault(); send.mutate() }
  const dirty = !!(to || subject || body || files.length)

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-end bg-black/30 p-4 sm:items-center sm:justify-center"
      onMouseDown={(e) => { if (e.target === e.currentTarget && (!dirty || confirm('Discard this email?'))) onClose() }}>
      <form onSubmit={submit} className="card flex max-h-[90vh] w-full max-w-2xl flex-col shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <h2 className="font-semibold">New email</h2>
          <button type="button" className="btn-ghost p-1.5" aria-label="Close" onClick={() => (!dirty || confirm('Discard this email?')) && onClose()}><X size={16} /></button>
        </div>
        <div className="space-y-2 overflow-y-auto px-4 py-3">
          {mbs.isSuccess && enabled.length === 0 && <p className="text-sm text-red-600">Connect a mailbox in Settings first.</p>}
          <Row label="From">
            <select className="input py-1.5" value={mailbox} onChange={(e) => setMailbox(Number(e.target.value))} required>
              {enabled.map((m) => <option key={m.id} value={m.id}>{m.display_name ? `${m.display_name} <${m.email}>` : m.email}</option>)}
            </select>
          </Row>
          <Row label="To"><input ref={toRef} className="input py-1.5" required placeholder="name@company.com, Name <x@y.com>" value={to} onChange={(e) => setTo(e.target.value)} /></Row>
          <Row label="Cc"><input className="input py-1.5" value={cc} onChange={(e) => setCc(e.target.value)} /></Row>
          <Row label="Subject"><input className="input py-1.5" required maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} /></Row>
          <textarea className="input min-h-56 resize-y" required placeholder="Write your email…  (Ctrl+Enter to send)" value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }} />
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {files.map((f) => (
                <span key={f.id} className="flex items-center gap-1.5 rounded-md border border-zinc-200 px-2 py-1 text-xs dark:border-zinc-700">
                  <Paperclip size={12} />{f.filename} <span className="text-zinc-400">{bytes(f.size)}</span>
                  <button type="button" aria-label={`Remove ${f.filename}`} onClick={() => setFiles((c) => c.filter((x) => x.id !== f.id))}><X size={12} /></button>
                </span>
              ))}
            </div>
          )}
          <p className="text-xs text-zinc-500">The mailbox signature is added automatically. Their reply opens this conversation in the Inbox.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <button className="btn-primary" disabled={send.isPending || enabled.length === 0}><Send size={14} />{send.isPending ? 'Sending…' : 'Send'}</button>
          <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files?.length) addFiles.mutate(e.target.files); e.target.value = '' }} />
          <button type="button" className="btn-ghost" onClick={() => fileRef.current?.click()} disabled={addFiles.isPending}>
            <Paperclip size={14} />{addFiles.isPending ? 'Uploading…' : 'Attach'}
          </button>
          <select className="input w-auto py-1.5 text-xs" value={followUp} onChange={(e) => setFollowUp(Number(e.target.value))} aria-label="Follow up">
            <option value={0}>No follow-up</option>
            <option value={3}>Follow up in 3 days</option>
            <option value={7}>Follow up in 1 week</option>
            <option value={14}>Follow up in 2 weeks</option>
          </select>
          <FormError error={send.error || addFiles.error} />
        </div>
      </form>
    </div>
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
