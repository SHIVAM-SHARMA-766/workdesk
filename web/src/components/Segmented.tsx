// A small set of mutually exclusive filters (All / Unread, Active / Invited):
// one row of buttons, the chosen one in the brand colour.
export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string
  value: T
  options: { key: T; label: React.ReactNode; count?: number }[]
  onChange: (v: T) => void
}) {
  return (
    <div className="flex rounded-lg border border-zinc-200 bg-white p-0.5 text-sm" role="tablist" aria-label={label}>
      {options.map((o) => {
        const on = o.key === value
        return (
          <button key={o.key} type="button" role="tab" aria-selected={on} onClick={() => onChange(o.key)}
            className={`flex items-center whitespace-nowrap rounded-md px-3 py-1 ${on ? 'bg-brand-50 font-medium text-brand-700' : 'text-zinc-600 hover:bg-zinc-100'}`}>
            {o.label}{o.count !== undefined && <span className={`ml-1.5 text-xs ${on ? 'text-brand-500' : 'text-zinc-400'}`}>{o.count}</span>}
          </button>
        )
      })}
    </div>
  )
}
