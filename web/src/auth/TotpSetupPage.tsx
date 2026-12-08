import { useMutation } from '@tanstack/react-query'
import QRCode from 'qrcode'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { post } from '../lib/api'
import { AuthLayout, FormError } from './AuthLayout'
import { RecoveryCodes } from './RecoveryCodes'
import { useRefreshMe } from './useMe'

interface Setup { secret: string; uri: string }

export function TotpSetupPage() {
  const refresh = useRefreshMe()
  const [qr, setQr] = useState('')
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [saved, setSaved] = useState(false)

  const setup = useMutation({
    mutationFn: () => post<Setup>('/api/auth/totp/setup'),
    onSuccess: async (s) => setQr(await QRCode.toDataURL(s.uri, { margin: 1, width: 200 })),
  })
  const confirm = useMutation({
    mutationFn: () => post<{ recovery_codes: string[] }>('/api/auth/totp/confirm', { code }),
    onSuccess: (r) => setCodes(r.recovery_codes),
  })
  // Generate the secret exactly once (StrictMode runs effects twice in dev, and a
  // second call would replace the secret behind an already-rendered QR code).
  const started = useRef(false)
  const start = setup.mutate
  useEffect(() => {
    if (started.current) return
    started.current = true
    start()
  }, [start])

  if (codes) {
    return (
      <AuthLayout title="Save your recovery codes" subtitle="Each code works once if you lose your phone. They will not be shown again.">
        <RecoveryCodes codes={codes} />
        <label className="mt-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          I have saved these codes somewhere safe
        </label>
        <button className="btn-primary mt-4 w-full" disabled={!saved} onClick={() => refresh()}>Continue to workdesk</button>
      </AuthLayout>
    )
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    confirm.mutate()
  }
  return (
    <AuthLayout title="Set up two-factor authentication" subtitle="2FA is required. Scan this with Google Authenticator, Aegis, 1Password or similar.">
      <div className="flex flex-col items-center gap-3">
        {qr ? <img src={qr} alt="TOTP QR code" className="h-48 w-48 rounded-lg bg-white p-2" /> : <div className="h-48 w-48 animate-pulse rounded-lg bg-zinc-200 dark:bg-zinc-800" />}
        {setup.data && (
          <details className="w-full text-xs text-zinc-500">
            <summary className="cursor-pointer">Can't scan? Enter the key manually</summary>
            <code className="mt-2 block break-all rounded bg-zinc-100 p-2 font-mono dark:bg-zinc-800">{setup.data.secret}</code>
          </details>
        )}
      </div>
      <form onSubmit={submit} className="mt-5 space-y-4">
        <div>
          <label className="label" htmlFor="code">6-digit code from the app</label>
          <input id="code" className="input text-center font-mono text-lg tracking-widest" inputMode="numeric"
            autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
        <FormError error={setup.error || confirm.error} />
        <button className="btn-primary w-full" disabled={confirm.isPending || !setup.data}>Enable 2FA</button>
      </form>
    </AuthLayout>
  )
}
