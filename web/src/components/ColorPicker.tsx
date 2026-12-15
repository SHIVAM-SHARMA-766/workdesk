import { Check } from 'lucide-react'

// A row of colours to pick from. A colour from elsewhere (an import, an
// older palette) joins the row, so the current one always shows as picked.
export function ColorPicker({ colors, value, onChange }: { colors: string[]; value: string; onChange: (c: string) => void }) {
  const all = colors.some((c) => c.toLowerCase() === value.toLowerCase()) || !value ? colors : [value, ...colors]
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Colour">
      {all.map((c) => {
        const on = c.toLowerCase() === value.toLowerCase()
        return (
          <button key={c} type="button" role="radio" aria-checked={on} aria-label={c} onClick={() => onChange(c)}
            className={`flex h-7 w-7 items-center justify-center rounded-full ${on ? 'ring-2 ring-zinc-900 ring-offset-2' : ''}`} style={{ background: c }}>
            {on && <Check size={13} className="text-white" />}
          </button>
        )
      })}
    </div>
  )
}
