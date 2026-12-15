import { Navigate, NavLink, useParams } from 'react-router-dom'
import { Companies, People } from './People'

const TABS = [
  { key: 'people', label: 'People' }, { key: 'companies', label: 'Companies' },
]

export function CRM() {
  const { tab = 'people' } = useParams()
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 overflow-x-auto border-b border-zinc-200 px-3 pt-2 md:px-6 md:pt-3">
        <h1 className="mr-4 hidden pb-1.5 text-lg font-semibold tracking-tight md:block">Contacts</h1>
        {TABS.map((t) => (
          <NavLink key={t.key} to={`/contacts/${t.key}`}
            className={() => `shrink-0 whitespace-nowrap border-b-2 px-3 pb-2 text-sm ${tab === t.key ? 'border-brand-600 font-medium text-brand-700' : 'border-transparent text-zinc-500 hover:text-zinc-800'}`}>
            {t.label}
          </NavLink>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'people' && <People />}
        {tab === 'companies' && <Companies />}
        {tab === 'calendar' && <Navigate to="/boards" replace />}
      </div>
    </div>
  )
}
