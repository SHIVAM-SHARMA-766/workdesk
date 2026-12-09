import { Search, Settings2, Wand2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { Scenario } from '../../lib/types'
import { describeScenario, useScenarios } from '../settings/scenarios/ScenariosList'
import { useRuleNames } from '../settings/rules/RuleParts'

// The list inside the Scenarios menu (ticket page and bulk bar).
export function ScenarioMenu({ onPick, blocked }: { onPick: (s: Scenario) => void; blocked?: string }) {
  const list = useScenarios()
  const { names } = useRuleNames()
  const [q, setQ] = useState('')
  const items = (list.data ?? []).filter((s) => !q.trim() || `${s.name} ${s.description}`.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <div className="text-sm" role="menu" aria-label="Scenarios">
      {(list.data?.length ?? 0) > 6 && (
        <div className="relative mb-1">
          <Search size={13} className="absolute left-2 top-2 text-zinc-400" />
          <input className="input py-1 pl-7 text-sm" placeholder="Find a scenario" value={q} onChange={(e) => setQ(e.target.value)} autoFocus aria-label="Find a scenario" />
        </div>
      )}
      {blocked && <p className="mb-1 rounded bg-amber-50 px-2 py-1.5 text-xs text-amber-900">{blocked}</p>}
      {list.isPending && <p className="px-2 py-1.5 text-zinc-500">Loading…</p>}
      {list.data?.length === 0 && <p className="px-2 py-1.5 text-zinc-500">No scenarios yet.</p>}
      <div className="max-h-80 overflow-y-auto">
        {items.map((s) => (
          <button key={s.id} role="menuitem" disabled={!!blocked} onClick={() => onPick(s)} title={describeScenario(s, names)}
            className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-100 disabled:opacity-50">
            <Wand2 size={14} className="mt-0.5 shrink-0 text-violet-500" />
            <span className="min-w-0">
              <span className="block truncate font-medium">{s.name}{!s.shared && <span className="ml-1.5 text-[10px] font-normal text-zinc-400">mine</span>}</span>
              <span className="block truncate text-xs text-zinc-500">{s.description || describeScenario(s, names)}</span>
            </span>
          </button>
        ))}
      </div>
      <Link to="/settings/scenarios" className="mt-1 flex items-center gap-1.5 border-t border-zinc-100 px-2 pb-1 pt-2 text-xs text-brand-600 hover:underline"><Settings2 size={12} />Manage scenarios</Link>
    </div>
  )
}
