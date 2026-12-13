import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ConfirmButton } from '../../components/ConfirmButton'
import { Plus, Search, Star, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { del, get, patch, post } from '../../lib/api'
import type { Company, Question } from '../../lib/types'

export function Questions() {
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const [q, setQ] = useState('')
  const [topic, setTopic] = useState('')
  const [company, setCompany] = useState(Number(params.get('company')) || 0)
  const focus = Number(params.get('id')) || null
  const list = useQuery({
    queryKey: ['questions', q, topic, company],
    queryFn: () => get<{ items: Question[] }>(`/api/questions?${new URLSearchParams({ q, topic, company: String(company) })}`),
  })
  const topics = useQuery({ queryKey: ['question-topics'], queryFn: () => get<{ items: string[] }>('/api/questions/topics') })
  const companies = useQuery({ queryKey: ['companies', ''], queryFn: () => get<{ items: Company[] }>('/api/companies') })
  const refresh = () => { qc.invalidateQueries({ queryKey: ['questions'] }); qc.invalidateQueries({ queryKey: ['question-topics'] }) }
  const add = useMutation({ mutationFn: () => post('/api/questions', { question: 'New question', topic, company_id: company || undefined }), onSuccess: refresh })
  return (
    <div className="px-3 py-3 md:px-6">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72"><Search size={14} className="absolute left-2.5 top-2.5 text-zinc-400" />
          <input className="input py-1.5 pl-8" placeholder="Search questions and answers" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select className="input w-auto py-1.5" value={topic} onChange={(e) => setTopic(e.target.value)} aria-label="Topic">
          <option value="">All topics</option>{topics.data?.items.map((t) => <option key={t}>{t}</option>)}
        </select>
        <select className="input w-auto py-1.5" value={company} onChange={(e) => setCompany(Number(e.target.value))} aria-label="Company">
          <option value={0}>All companies</option>{companies.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <span className="text-xs text-zinc-500">Weakest first (by confidence)</span>
        <button className="btn-primary ml-auto" onClick={() => add.mutate()}><Plus size={14} />Add question</button>
      </div>
      <div className="space-y-2">
        {list.data?.items.map((x) => <QuestionCard key={x.id} q={x} open={x.id === focus} onChange={refresh} />)}
        {list.data?.items.length === 0 && <p className="py-8 text-center text-sm text-zinc-500">No questions yet. Log the ones you get asked; review the low-confidence ones before interviews.</p>}
      </div>
    </div>
  )
}

function QuestionCard({ q, open, onChange }: { q: Question; open: boolean; onChange: () => void }) {
  const save = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/questions/${q.id}`, b), onSuccess: onChange })
  const rm = useMutation({ mutationFn: () => del(`/api/questions/${q.id}`), onSuccess: onChange })
  const area = (k: 'my_answer' | 'better_answer', label: string) => (
    <label className="block"><span className="label">{label}</span>
      <textarea className="input min-h-20 text-sm" defaultValue={q[k]} onBlur={(e) => e.target.value !== q[k] && save.mutate({ [k]: e.target.value })} /></label>
  )
  return (
    <details className="card group p-3" open={open || q.question === 'New question'}>
      <summary className="flex cursor-pointer items-center gap-2 text-sm">
        <span className="flex-1 font-medium">{q.question}</span>
        {q.topic && <span className="rounded bg-zinc-100 px-1.5 text-xs">{q.topic}</span>}
        {q.company_name && <span className="text-xs text-zinc-500">{q.company_name}</span>}
        <span className="flex" aria-label={`Confidence ${q.confidence} of 5`}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" onClick={(e) => { e.preventDefault(); save.mutate({ confidence: q.confidence === n ? n - 1 : n }) }} aria-label={`Set confidence ${n}`}>
              <Star size={13} className={n <= q.confidence ? 'fill-amber-400 text-amber-400' : 'text-zinc-300'} />
            </button>
          ))}
        </span>
      </summary>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="block sm:col-span-2"><span className="label">Question</span>
          <input className="input text-sm" defaultValue={q.question} onBlur={(e) => e.target.value.trim() && e.target.value !== q.question && save.mutate({ question: e.target.value })} /></label>
        <label className="block"><span className="label">Topic</span>
          <input className="input text-sm" defaultValue={q.topic} placeholder="Kubernetes, Linux, behavioural…" onBlur={(e) => e.target.value !== q.topic && save.mutate({ topic: e.target.value })} /></label>
        <div />
        {area('my_answer', 'What I said')}{area('better_answer', 'Better answer')}
      </div>
      <div className="mt-2 flex items-center">
        <FormError error={save.error} />
        <ConfirmButton className="ml-auto inline-flex items-center gap-1 text-xs text-red-600 hover:underline" onConfirm={() => rm.mutate()} confirmLabel="Delete this question?"><Trash2 size={12} />Delete</ConfirmButton>
      </div>
    </details>
  )
}
