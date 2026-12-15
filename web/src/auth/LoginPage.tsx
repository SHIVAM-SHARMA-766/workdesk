import { useMutation } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { PasswordInput } from '../components/PasswordInput'
import { post } from '../lib/api'
import { AuthLayout, FormError } from './AuthLayout'
import { useRefreshMe } from './useMe'

export function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const pw = useRef<HTMLInputElement>(null)
  const refresh = useRefreshMe()
  const m = useMutation({
    mutationFn: () => post<{ state: string }>('/api/auth/login', { email, password }),
    onSuccess: () => refresh(),
    // Most often the password was mistyped: ready to type it again.
    onError: () => pw.current?.select(),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    m.mutate()
  }
  return (
    <AuthLayout title="Sign in">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="email">Email</label>
          <input id="email" className="input" type="email" autoComplete="username" autoFocus required
            value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="password">Password</label>
          <PasswordInput id="password" ref={pw} autoComplete="current-password" required
            value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <FormError error={m.error} />
        <button className="btn-primary w-full" disabled={m.isPending}>{m.isPending ? 'Signing in…' : 'Sign in'}</button>
        {/* After the button, so Tab goes from the email to the password. */}
        <Link to="/forgot" state={{ email }} className="block text-center text-sm text-brand-600 hover:underline">Forgot password?</Link>
      </form>
    </AuthLayout>
  )
}
