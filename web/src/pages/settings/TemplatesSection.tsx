import { useQuery } from '@tanstack/react-query'
import { ChevronRight, MessageSquareText, Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { get } from '../../lib/api'
import type { ReplyTemplate } from '../../lib/types'

// Starting points offered while the list is empty; each opens the editor
// pre-filled, so nothing is saved until the person says so.
export const STARTERS: { name: string; body: string }[] = [
  { name: 'Thanks, we are on it', body: 'Hi {{requester.first_name}},\n\nThanks for getting in touch. We are looking into this now and will update you as soon as we know more.\n\nBest regards,' },
  { name: 'Need more details', body: 'Hi {{requester.first_name}},\n\nTo help with this, could you send us:\n\n- what you were trying to do\n- what happened instead\n- a screenshot, if you have one\n\nThanks,' },
  { name: 'Fixed: please confirm', body: 'Hi {{requester.first_name}},\n\nThis should now be fixed. Could you check and let us know if everything works on your side?\n\nBest regards,' },
  { name: 'Closing the loop', body: 'Hi {{requester.first_name}},\n\nWe haven’t heard back, so we’ll close this request for now. Just reply to this email if you still need help and it will open again.\n\nBest regards,' },
]

export function TemplatesSection() {
  const list = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: ReplyTemplate[] }>('/api/reply-templates') })
  const items = list.data?.items ?? []
  return (
    <div className="space-y-4">
      {items.length > 0 && (
        <div className="flex justify-end">
          <Link to="/settings/templates/new" className="btn-primary"><Plus size={15} />New template</Link>
        </div>
      )}
      {list.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      <FormError error={list.error} />
      {list.data && items.length === 0 && (
        <section className="card p-6">
          <div className="flex flex-col items-center gap-2 text-center">
            <MessageSquareText size={28} className="text-zinc-300" />
            <p className="text-sm font-medium">No templates yet</p>
            <p className="max-w-md text-xs text-zinc-500">Start from one of these and make it yours, or write your own.</p>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            {STARTERS.map((s) => (
              <Link key={s.name} to="/settings/templates/new" state={{ starter: s }} className="rounded-lg border border-zinc-200 p-3 text-left hover:border-brand-300 hover:bg-brand-50/40">
                <span className="block text-sm font-medium">{s.name}</span>
                <span className="mt-1 line-clamp-3 whitespace-pre-line text-xs text-zinc-500">{s.body.replace('{{requester.first_name}}', 'Priya')}</span>
              </Link>
            ))}
          </div>
          <div className="mt-4 text-center"><Link to="/settings/templates/new" className="btn-primary"><Plus size={15} />Write your own</Link></div>
        </section>
      )}
      {items.length > 0 && (
        <ul className="card divide-y divide-zinc-100 overflow-hidden">
          {items.map((t) => (
            <li key={t.id}>
              <Link to={`/settings/templates/${t.id}`} className="flex items-start gap-3 px-4 py-3 hover:bg-zinc-50">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{t.name}</span>
                  <span className="line-clamp-2 whitespace-pre-line text-xs text-zinc-500">{t.body}</span>
                </span>
                <ChevronRight size={15} className="mt-0.5 shrink-0 text-zinc-300" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
