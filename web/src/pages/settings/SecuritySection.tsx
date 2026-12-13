import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ConfirmButton } from '../../components/ConfirmButton'
import { useState, type FormEvent } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { RecoveryCodes } from '../../auth/RecoveryCodes'
import { useMe } from '../../auth/useMe'
import { post } from '../../lib/api'

export function SecuritySection() {
  const { data: me } = useMe()
  const qc = useQueryClient()
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const regen = useMutation({
    mutationFn: () => post<{ recovery_codes: string[] }>('/api/auth/recovery-codes', { code }),
    onSuccess: (r) => {
      setCodes(r.recovery_codes)
      setCode('')
      qc.invalidateQueries({ queryKey: ['me'] })
    },
  })
  const logoutAll = useMutation({
    mutationFn: () => post('/api/auth/logout-all'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    regen.mutate()
  }
  return (
    <section className="card p-6">
      <p className="text-sm">Signed in as <b>{me?.user?.email}</b>. Two-factor authentication is <span className="font-medium text-emerald-600">on</span>.</p>
      <p className="mt-1 text-sm">Recovery codes left: <b>{me?.recovery_codes_remaining}</b> of 10</p>
      {codes ? (
        <div className="mt-3">
          <p className="mb-2 text-sm text-amber-700">New codes. The old ones no longer work. Save these now.</p>
          <RecoveryCodes codes={codes} />
        </div>
      ) : (
        <form onSubmit={submit} className="mt-3 flex max-w-md items-start gap-2">
          <input className="input font-mono" placeholder="Current 6-digit code" inputMode="numeric" required
            value={code} onChange={(e) => setCode(e.target.value)} />
          <button className="btn-primary shrink-0" disabled={regen.isPending}>New recovery codes</button>
        </form>
      )}
      <div className="mt-2"><FormError error={regen.error} /></div>
      <hr className="my-5 border-zinc-200" />
      <ConfirmButton className="btn-ghost border border-red-200 text-red-700 hover:bg-red-50" onConfirm={() => logoutAll.mutate()} confirmLabel="Sign out on every device, this one too?">
        Sign out everywhere
      </ConfirmButton>
    </section>
  )
}
