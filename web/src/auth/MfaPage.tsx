import { useMutation } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { post } from '../lib/api'
import { AuthLayout, FormError } from './AuthLayout'
import { useRefreshMe } from './useMe'

export function MfaPage() {
  const [code, setCode] = useState('')
  const [useRecovery, setUseRecovery] = useState(false)
  const box = useRef<HTMLInputElement>(null)
  const refresh = useRefreshMe()
  const m = useMutation({
    mutationFn: () => post('/api/auth/mfa', { code }),
    onSuccess: () => refresh(),
    onError: () => box.current?.select(),
  })
  const cancel = useMutation({ mutationFn: () => post('/api/auth/logout'), onSuccess: () => refresh() })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    m.mutate()
  }
  return (
    <AuthLayout
      title="Two-factor authentication"
      subtitle={useRecovery ? 'Enter one of your recovery codes.' : 'Enter the 6-digit code from your authenticator app.'}
    >
      <form onSubmit={submit} className="space-y-4">
        <input ref={box} aria-label={useRecovery ? 'Recovery code' : '6-digit code'} className="input text-center font-mono text-lg tracking-widest" autoFocus required
          inputMode={useRecovery ? 'text' : 'numeric'} autoComplete="one-time-code"
          placeholder={useRecovery ? 'xxxx-xxxx-xxxx-xxxx' : '123456'}
          value={code} onChange={(e) => setCode(e.target.value)} />
        <FormError error={m.error} />
        <button className="btn-primary w-full" disabled={m.isPending}>{m.isPending ? 'Verifying…' : 'Verify'}</button>
        <div className="flex justify-between text-xs">
          <button type="button" className="text-brand-600 hover:underline" onClick={() => { setUseRecovery(!useRecovery); setCode(''); m.reset(); box.current?.focus() }}>
            {useRecovery ? 'Use authenticator code' : 'Use a recovery code'}
          </button>
          <button type="button" className="text-zinc-500 hover:underline" onClick={() => cancel.mutate()}>Back to sign in</button>
        </div>
      </form>
    </AuthLayout>
  )
}
