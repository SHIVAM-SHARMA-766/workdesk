import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { get, patch } from '../../lib/api'

// Settings › Help centre: whether public articles are served at /help.
export function HelpCentreSection() {
  const qc = useQueryClient()
  const st = useQuery({ queryKey: ['settings'], queryFn: () => get<{ help_centre_enabled: boolean }>('/api/settings') })
  const save = useMutation({
    mutationFn: (on: boolean) => patch('/api/settings', { help_centre_enabled: on }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  })
  const [copied, setCopied] = useState(false)
  const on = save.isPending ? save.variables : st.data?.help_centre_enabled ?? false
  const url = `${location.origin}/help`
  return (
    <section className="card p-6">
      <label className="flex cursor-pointer items-start justify-between gap-6">
        <span>
          <span className="block text-sm font-semibold text-zinc-900">Public help centre</span>
          <span className="mt-1 block text-sm text-zinc-500">{on ? 'Anyone can read the articles you made public, without signing in.' : 'Off: nobody outside can open it. Articles made public earlier come back when you turn it on.'}</span>
        </span>
        <input type="checkbox" role="switch" className="peer sr-only" checked={on} disabled={!st.isSuccess || save.isPending} onChange={(e) => save.mutate(e.target.checked)} aria-label="Public help centre" />
        <span className="relative mt-0.5 h-5 w-9 shrink-0 rounded-full bg-zinc-300 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-brand-600 peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/40" />
      </label>
      <FormError error={st.error || save.error} />
      {on && !save.isPending && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-zinc-100 pt-4">
          <input className="input min-w-0 flex-1 font-mono text-xs" readOnly value={url} aria-label="Help centre address" onFocus={(e) => e.target.select()} />
          <button className="btn-ghost border border-zinc-200" onClick={async () => { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500) }}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : 'Copy'}</button>
          <a className="btn-ghost border border-zinc-200" href="/help" target="_blank" rel="noopener"><ExternalLink size={14} />Open</a>
        </div>
      )}
      <p className="mt-4 text-sm text-zinc-600">Nothing is public until someone makes it so: open an article in the <Link to="/kb" className="font-medium text-brand-600 hover:underline">knowledge base</Link> and pick Public page from its menu. The name and logo come from <Link to="/settings/organisation" className="font-medium text-brand-600 hover:underline">your company details</Link>.</p>
    </section>
  )
}
