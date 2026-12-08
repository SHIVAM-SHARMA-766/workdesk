import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KanbanSquare, Link2, Mail, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { del, get } from '../lib/api'
import type { LinkItem } from '../lib/types'

const ICON: Record<string, typeof Mail> = { ticket: Mail, issue: KanbanSquare }

export function LinkedItems({ type, id }: { type: string; id: number }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['links', type, id], queryFn: () => get<{ items: LinkItem[] }>(`/api/links?type=${type}&id=${id}`) })
  const unlink = useMutation({ mutationFn: (lid: number) => del(`/api/links/${lid}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['links'] }) })
  if (!q.data?.items.length) return null
  return (
    <div className="space-y-1">
      {q.data.items.map((l) => {
        const Icon = ICON[l.type] ?? Link2
        return (
          <div key={l.id} className="group flex items-center gap-2 text-sm">
            <Icon size={14} className="shrink-0 text-zinc-400" />
            <Link to={l.href} className="truncate text-brand-600 hover:underline">{l.label}</Link>
            {l.kind !== 'related' && <span className="text-[10px] text-zinc-400">{l.kind}</span>}
            <button className="ml-auto hidden text-zinc-400 hover:text-red-600 group-hover:block" aria-label="Unlink" onClick={() => unlink.mutate(l.id)}><X size={12} /></button>
          </div>
        )
      })}
    </div>
  )
}
