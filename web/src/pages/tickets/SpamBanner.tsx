import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, ShieldCheck, ShieldOff } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { useAccess } from '../../lib/access'
import { del, get, post } from '../../lib/api'

interface BlockedSender { id: number; pattern: string; domain: boolean; hits: number }
interface SenderCheck { email: string; domain: string; free: boolean; own: boolean; block: BlockedSender | null }

// On a spam ticket: say what spam means here, release it, or block its
// sender (the address, or the whole domain when it is not a shared mail
// service or our own).
export function SpamBanner({ email, readOnly, onNotSpam, pending }: { email: string; readOnly: boolean; onNotSpam: () => void; pending: boolean }) {
  const qc = useQueryClient()
  const { isAdmin } = useAccess()
  const check = useQuery({ queryKey: ['sender-check', email], enabled: !!email, queryFn: () => get<SenderCheck>(`/api/blocked-senders/check?email=${encodeURIComponent(email)}`) })
  const done = () => { qc.invalidateQueries({ queryKey: ['sender-check', email] }); qc.invalidateQueries({ queryKey: ['blocked-senders'] }) }
  const block = useMutation({ mutationFn: (pattern: string) => post('/api/blocked-senders', { pattern, note: 'From a spam ticket' }), onSuccess: done })
  const unblock = useMutation({ mutationFn: (id: number) => del(`/api/blocked-senders/${id}`), onSuccess: done })
  const c = check.data
  const busy = block.isPending || unblock.isPending
  return (
    <div className="border-b border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-900 md:px-6" role="status" data-testid="spam-banner">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex min-w-0 basis-full items-start gap-2 sm:basis-0 sm:flex-1">
          <ShieldOff size={15} className="mt-0.5 shrink-0 text-red-600" />
          <span className="min-w-0">
            Marked as spam: no rules, SLA or notifications.{' '}
            {c?.block && <>Mail from <b>{c.block.pattern}</b>{c.block.domain ? ' (the whole domain)' : ''} is blocked and comes straight here.</>}
          </span>
        </span>
        {!readOnly && (
          <span className="ml-6 flex flex-wrap items-center gap-1.5 sm:ml-0">
            {c && !c.block && (
              <>
                <button className="btn-ghost border border-red-200 bg-white py-1 text-xs text-red-700" disabled={busy} onClick={() => block.mutate(c.email)}><Ban size={13} />Block {c.email}</button>
                {!c.free && !c.own && <button className="btn-ghost border border-red-200 bg-white py-1 text-xs text-red-700" disabled={busy} onClick={() => block.mutate(c.domain)}><Ban size={13} />Block all of {c.domain}</button>}
              </>
            )}
            {c?.block && <button className="btn-ghost border border-red-200 bg-white py-1 text-xs" disabled={busy} onClick={() => unblock.mutate(c.block!.id)}>Unblock</button>}
            <button className="btn-primary py-1 text-xs" disabled={pending} onClick={onNotSpam}><ShieldCheck size={13} />{pending ? 'Moving…' : 'Not spam'}</button>
          </span>
        )}
      </div>
      {c?.free && !c.block && !readOnly && <p className="ml-6 mt-1 text-xs text-red-800">{c.domain} is a shared mail service, so only this address can be blocked.</p>}
      {block.isSuccess && c?.block && <p className="ml-6 mt-1 text-xs text-red-800">Blocked.{isAdmin && <> See every blocked sender in <Link className="font-medium underline" to="/settings/spam">Settings → Spam</Link>.</>}</p>}
      <div className="ml-6"><FormError error={block.error || unblock.error} /></div>
    </div>
  )
}
