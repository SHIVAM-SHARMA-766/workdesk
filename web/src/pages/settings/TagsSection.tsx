import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Tags, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { ColorPicker, PALETTE } from '../../components/ColorPicker'
import { Empty } from '../../components/Empty'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { del, get, post } from '../../lib/api'
import type { Tag } from '../../lib/types'

export function TagsSection() {
  const qc = useQueryClient()
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const [name, setName] = useState('')
  const [color, setColor] = useState(PALETTE[0])
  const create = useMutation({
    mutationFn: () => post<Tag>('/api/tags', { name, color }),
    onSuccess: () => {
      setName('')
      qc.invalidateQueries({ queryKey: ['tags'] })
    },
  })
  const remove = useMutation({
    mutationFn: (id: number) => del(`/api/tags/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tags'] }),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    create.mutate()
  }
  return (
    <section className="card p-6">
      <form onSubmit={submit} className="max-w-md space-y-3">
        <div className="flex gap-2">
          <input className="input" placeholder="New tag" aria-label="New tag" required maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn-primary shrink-0" disabled={create.isPending}>Add</button>
        </div>
        <ColorPicker colors={PALETTE} value={color} onChange={setColor} />
      </form>
      <div className="mt-2"><FormError error={create.error || remove.error} /></div>
      <div className="mt-4 flex flex-wrap gap-2">
        {tags.data?.items.map((t) => (
          <span key={t.id} className="group inline-flex items-center gap-1.5 rounded-full border border-zinc-200 py-1 pl-2.5 pr-1.5 text-sm">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: t.color }} />
            {t.name}
            <ConfirmButton className="rounded p-0.5 text-zinc-400 hover:text-red-600" ariaLabel={`Delete ${t.name}`} title="Delete" disabled={remove.isPending}
              confirmLabel="Delete and take it off everything?" onConfirm={() => remove.mutate(t.id)}>
              <Trash2 size={12} />
            </ConfirmButton>
          </span>
        ))}
      </div>
      {tags.data?.items.length === 0 && <Empty card={false} icon={Tags} title="No tags yet">Add one above, or type a new name on any ticket.</Empty>}
    </section>
  )
}
