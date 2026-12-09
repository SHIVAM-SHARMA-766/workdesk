import { useMutation } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { post } from '../lib/api'
import { AuthLayout, FormError } from './AuthLayout'
import { useRefreshMe } from './useMe'

export function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const refresh = useRefreshMe()
  const m = useMutation({
    mutationFn: () => post<{ state: string }>('/api/auth/login', { email, password }),
    onSuccess: () => refresh(),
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
          <div className="flex items-baseline justify-between">
            <label className="label" htmlFor="password">Password</label>
            <a href="/forgot" className="text-xs text-brand-600 hover:underline">Forgot password?</a>
          </div>
          <input id="password" className="input" type="password" autoComplete="current-password" required
            value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <FormError error={m.error} />
        <button className="btn-primary w-full" disabled={m.isPending}>{m.isPending ? 'Signing in…' : 'Continue'}</button>
      </form>
    </AuthLayout>
  )
}
