import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FormError } from '../auth/AuthLayout'
import { get, patch } from '../lib/api'

interface Settings { load_remote_images: boolean }

export function PreferencesSection() {
  const qc = useQueryClient()
  const st = useQuery({ queryKey: ['settings'], queryFn: () => get<Settings>('/api/settings') })
  const save = useMutation({
    mutationFn: (p: Partial<Settings>) => patch<Settings>('/api/settings', p),
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s)
      qc.invalidateQueries({ queryKey: ['ticket'] })
    },
  })
  return (
    <section className="card p-6">
      <h2 className="font-semibold">Preferences</h2>
      <label className="mt-4 flex items-start gap-3 text-sm">
        <input type="checkbox" className="mt-1" checked={st.data?.load_remote_images ?? true} disabled={!st.data}
          onChange={(e) => save.mutate({ load_remote_images: e.target.checked })} />
        <span>
          <span className="font-medium">Show email images automatically</span>
          <span className="block text-xs text-zinc-500">
            Images are fetched by the server, so senders never see your IP or browser. They can still tell the email was opened.
            Turn off to block them and load per message instead.
          </span>
        </span>
      </label>
      <FormError error={save.error} />
    </section>
  )
}
