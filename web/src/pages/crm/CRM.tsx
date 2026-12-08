import { NavLink, useParams } from 'react-router-dom'
import { Calendar } from './Calendar'
import { Offers } from './Offers'
import { Companies, People } from './People'
import { Pipeline } from './Pipeline'
import { Questions } from './Questions'

const TABS = [
  { key: 'pipeline', label: 'Pipeline' }, { key: 'people', label: 'People' }, { key: 'companies', label: 'Companies' },
  { key: 'questions', label: 'Question bank' }, { key: 'offers', label: 'Offers' }, { key: 'calendar', label: 'Calendar' },
]

export function CRM() {
  const { tab = 'pipeline' } = useParams()
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 overflow-x-auto border-b border-zinc-200 px-3 pt-2 md:px-6 md:pt-3 dark:border-zinc-800">
        <h1 className="mr-4 hidden pb-2 font-semibold md:block">Contacts</h1>
        {TABS.map((t) => (
          <NavLink key={t.key} to={`/contacts/${t.key}`}
            className={() => `shrink-0 whitespace-nowrap border-b-2 px-3 pb-2 text-sm ${tab === t.key ? 'border-brand-600 font-medium text-brand-700 dark:text-brand-50' : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'}`}>
            {t.label}
          </NavLink>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'pipeline' && <Pipeline />}
        {tab === 'people' && <People />}
        {tab === 'companies' && <Companies />}
        {tab === 'questions' && <Questions />}
        {tab === 'offers' && <Offers />}
        {tab === 'calendar' && <Calendar />}
      </div>
    </div>
  )
}
