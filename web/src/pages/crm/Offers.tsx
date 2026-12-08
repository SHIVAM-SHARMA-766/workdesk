import { useQuery } from '@tanstack/react-query'
import { Gift, Trophy } from 'lucide-react'
import { Link } from 'react-router-dom'
import { get } from '../../lib/api'
import type { Offer } from '../../lib/types'
import { StatusBadge, money } from './shared'

export function Offers() {
  const list = useQuery({ queryKey: ['offers'], queryFn: () => get<{ items: Offer[] }>('/api/offers') })
  const offers = list.data?.items ?? []
  if (list.isSuccess && offers.length === 0) {
    return <div className="px-6 py-16 text-center text-sm text-zinc-500"><Gift className="mx-auto mb-2 text-zinc-300" size={32} />No offers yet. Record one from an application's drawer.</div>
  }
  const best = Math.max(0, ...offers.map((o) => o.first_year))
  const rows: [string, (o: Offer) => React.ReactNode][] = [
    ['Stage', (o) => o.status && <StatusBadge s={o.status} />],
    ['Base', (o) => money(o.base, o.currency)],
    ['Variable', (o) => money(o.variable, o.currency)],
    ['Joining bonus', (o) => money(o.joining_bonus, o.currency)],
    ['First year', (o) => <b className={o.first_year === best ? 'text-emerald-600' : ''}>{money(o.first_year, o.currency)}{o.first_year === best && offers.length > 1 && <Trophy size={12} className="ml-1 inline" />}</b>],
    ['Equity', (o) => o.equity || '—'],
    ['Work mode', (o) => <span className="capitalize">{o.work_mode}</span>],
    ['Location', (o) => o.location || '—'],
    ['Notice', (o) => o.notice_period || '—'],
    ['Joining', (o) => o.joining_date ?? '—'],
    ['Decide by', (o) => o.deadline ? <span className={new Date(o.deadline) < new Date() ? 'text-red-600' : ''}>{o.deadline}</span> : '—'],
    ['Notes', (o) => <span className="whitespace-pre-wrap text-xs">{o.notes}</span>],
  ]
  return (
    <div className="overflow-x-auto px-3 py-3 md:px-6">
      <table className="card min-w-full overflow-hidden text-sm">
        <thead className="bg-zinc-50 dark:bg-zinc-900">
          <tr><th className="sticky left-0 z-10 bg-zinc-50 px-3 py-2 text-left text-xs font-medium text-zinc-500 dark:bg-zinc-900" />
            {offers.map((o) => <th key={o.application_id} className="min-w-40 px-3 py-2 text-left"><Link className="hover:underline" to={`/contacts/pipeline?app=${o.application_id}`}>{o.company_name}</Link><span className="block text-xs font-normal text-zinc-500">{o.role}</span></th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {rows.map(([label, cell]) => (
            <tr key={label}><td className="sticky left-0 z-10 whitespace-nowrap bg-white px-3 py-2 text-xs font-medium text-zinc-500 dark:bg-zinc-900">{label}</td>{offers.map((o) => <td key={o.application_id} className="px-3 py-2">{cell(o)}</td>)}</tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-zinc-500">First year = base + variable at target + joining bonus. Compare long-term with equity and growth, not just this number.</p>
    </div>
  )
}
