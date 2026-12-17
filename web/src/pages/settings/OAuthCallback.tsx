import { useMutation } from '@tanstack/react-query'
import { AlertCircle, Loader2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ApiError, post } from '../../lib/api'
import type { Mailbox } from '../../lib/types'

// Google or Microsoft sends the browser back here after the sign-in. The
// page (not the redirect itself) finishes it, so the session cookie, which
// is SameSite=Strict, goes along.
export function OAuthCallback() {
  const [params] = useSearchParams()
  const nav = useNavigate()
  const state = params.get('state') ?? '', code = params.get('code') ?? ''
  const denied = params.get('error')
  const finish = useMutation({
    mutationFn: () => post<Mailbox>('/api/mailboxes/oauth/finish', { state, code }),
    onSuccess: (m) => nav(`/settings/mailboxes/${m.id}?signed_in=1`, { replace: true }),
  })
  const once = useRef(false)
  useEffect(() => {
    if (once.current || denied || !state) return
    once.current = true
    finish.mutate()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const problem = denied
    ? denied === 'access_denied' ? 'The sign-in was cancelled, or access was not allowed.' : `The provider reported: ${params.get('error_description') || denied}`
    : !state ? 'This page is opened by Google or Microsoft after a sign-in.'
      : finish.error ? (finish.error instanceof ApiError ? finish.error.message : 'Signing in failed. Try again.') : ''
  return (
    <div className="mx-auto max-w-lg px-4 py-16">
      {!problem ? (
        <p className="flex items-center justify-center gap-2 text-sm text-zinc-600" role="status"><Loader2 size={16} className="animate-spin" />Finishing the sign-in…</p>
      ) : (
        <div className="card p-6" role="alert">
          <h1 className="flex items-center gap-2 text-base font-semibold"><AlertCircle size={18} className="text-red-600" />The mailbox was not signed in</h1>
          <p className="mt-2 text-sm text-zinc-600">{problem}</p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link to="/settings/mailboxes" className="btn-primary">Back to mailboxes</Link>
            <Link to="/settings/mailboxes/sign-in-apps" className="btn-ghost border border-zinc-200">Sign-in apps</Link>
          </div>
        </div>
      )}
    </div>
  )
}
