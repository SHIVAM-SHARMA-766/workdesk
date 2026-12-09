import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckCircle2, Eye, EyeOff, MailCheck } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { post } from '../lib/api'
import { AuthLayout, FormError } from './AuthLayout'
import { useRefreshMe } from './useMe'

// One-time links carry their token after "#", which browsers never send to
// the server, so it cannot leak into access logs.
const linkToken = () => decodeURIComponent(window.location.hash.slice(1))

const MIN = 12

function PasswordField({ id, label, value, onChange, autoFocus }: { id: string; label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const [show, setShow] = useState(false)
  const ok = value.length >= MIN
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <div className="relative">
        <input id={id} className="input pr-10" type={show ? 'text' : 'password'} autoComplete="new-password" required minLength={MIN} maxLength={256}
          autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={`${id}-hint`} />
        <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-zinc-400 hover:text-zinc-700" onClick={() => setShow((v) => !v)}
          aria-label={show ? 'Hide password' : 'Show password'}>{show ? <EyeOff size={15} /> : <Eye size={15} />}</button>
      </div>
      <p id={`${id}-hint`} className={`mt-1 flex items-center gap-1 text-xs ${ok ? 'text-emerald-700' : 'text-zinc-500'}`}>
        {ok && <CheckCircle2 size={12} />}At least {MIN} characters{value && !ok ? ` · ${MIN - value.length} more` : ''}. A short sentence works well.
      </p>
    </div>
  )
}

function LinkProblem({ error }: { error: unknown }) {
  return (
    <AuthLayout title="This link no longer works" subtitle="Links work once and expire. Ask your admin for a new invitation, or request a new reset link.">
      <FormError error={error} />
      <a href="/" className="btn-primary mt-4 w-full justify-center">Go to sign in</a>
    </AuthLayout>
  )
}

export function InvitePage() {
  const token = linkToken()
  const refresh = useRefreshMe()
  const navigate = useNavigate()
  const info = useQuery({
    queryKey: ['invite', token],
    queryFn: () => post<{ email: string; name: string; org: string }>('/api/auth/invite/check', { token }),
    retry: false, enabled: !!token,
  })
  const [name, setName] = useState<string | null>(null)
  const [pw, setPw] = useState('')
  const accept = useMutation({
    mutationFn: () => post('/api/auth/invite/accept', { token, name: name ?? info.data?.name ?? '', password: pw }),
    // Next comes two-factor setup, like any first sign-in.
    onSuccess: async () => { await refresh(); navigate('/', { replace: true }) },
  })
  if (!token || info.isError) return <LinkProblem error={info.error ?? new Error('The link is incomplete. Open it straight from the email.')} />
  if (!info.data) return <AuthLayout title="Checking your invitation…"><p className="text-sm text-zinc-500">One moment.</p></AuthLayout>
  const submit = (e: FormEvent) => { e.preventDefault(); accept.mutate() }
  return (
    <AuthLayout title={`Join ${info.data.org}`} subtitle="Choose your name and a password. Two-factor sign-in comes next.">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="inv-email">Email</label>
          <input id="inv-email" className="input bg-zinc-50 text-zinc-600" value={info.data.email} readOnly autoComplete="username" />
        </div>
        <div>
          <label className="label" htmlFor="inv-name">Your name</label>
          <input id="inv-name" className="input" required maxLength={80} value={name ?? info.data.name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          <p className="mt-1 text-xs text-zinc-500">Shown to your team on tickets and tasks.</p>
        </div>
        <PasswordField id="inv-pw" label="Password" value={pw} onChange={setPw} autoFocus />
        <FormError error={accept.error} />
        <button className="btn-primary w-full justify-center" disabled={accept.isPending || pw.length < MIN}>{accept.isPending ? 'Joining…' : 'Join and set up two-factor'}</button>
      </form>
    </AuthLayout>
  )
}

export function ForgotPage() {
  const [email, setEmail] = useState('')
  const send = useMutation({ mutationFn: () => post('/api/auth/forgot', { email }) })
  if (send.isSuccess) {
    return (
      <AuthLayout title="Check your email">
        <div className="flex gap-3 text-sm text-zinc-600">
          <MailCheck size={20} className="mt-0.5 shrink-0 text-emerald-600" />
          <p>If <span className="font-medium text-zinc-900">{email}</span> belongs to an account here, a reset link is on its way. It works once and expires in one hour.</p>
        </div>
        <a href="/" className="btn-ghost mt-5 w-full justify-center border border-zinc-200">Back to sign in</a>
      </AuthLayout>
    )
  }
  return (
    <AuthLayout title="Reset your password" subtitle="We will email you a link to choose a new one.">
      <form onSubmit={(e) => { e.preventDefault(); send.mutate() }} className="space-y-4">
        <div>
          <label className="label" htmlFor="fg-email">Email</label>
          <input id="fg-email" className="input" type="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <FormError error={send.error} />
        <button className="btn-primary w-full justify-center" disabled={send.isPending}>{send.isPending ? 'Sending…' : 'Send reset link'}</button>
        <a href="/" className="block text-center text-sm text-zinc-500 hover:text-zinc-800">Back to sign in</a>
      </form>
    </AuthLayout>
  )
}

export function ResetPage() {
  const token = linkToken()
  const info = useQuery({
    queryKey: ['reset', token],
    queryFn: () => post<{ email: string; org: string }>('/api/auth/reset/check', { token }),
    retry: false, enabled: !!token,
  })
  const [pw, setPw] = useState('')
  const reset = useMutation({ mutationFn: () => post('/api/auth/reset', { token, password: pw }) })
  if (reset.isSuccess) {
    return (
      <AuthLayout title="Password changed">
        <p className="text-sm text-zinc-600">You were signed out on every device. Sign in with your new password and your authenticator code.</p>
        <a href="/" className="btn-primary mt-5 w-full justify-center">Sign in</a>
      </AuthLayout>
    )
  }
  if (!token || info.isError) return <LinkProblem error={info.error ?? new Error('The link is incomplete. Open it straight from the email.')} />
  if (!info.data) return <AuthLayout title="Checking your link…"><p className="text-sm text-zinc-500">One moment.</p></AuthLayout>
  return (
    <AuthLayout title="Choose a new password" subtitle={`For ${info.data.email}`}>
      <form onSubmit={(e) => { e.preventDefault(); reset.mutate() }} className="space-y-4">
        <input type="email" value={info.data.email} autoComplete="username" readOnly hidden />
        <PasswordField id="rs-pw" label="New password" value={pw} onChange={setPw} autoFocus />
        <FormError error={reset.error} />
        <button className="btn-primary w-full justify-center" disabled={reset.isPending || pw.length < MIN}>{reset.isPending ? 'Saving…' : 'Change password'}</button>
      </form>
    </AuthLayout>
  )
}
