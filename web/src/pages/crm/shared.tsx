
// Text input that saves on blur when the value changed.
export function Field({ label, value, onSave, type = 'text', placeholder, multiline, list }: {
  label: string; value: string; onSave: (v: string) => void; type?: string; placeholder?: string; multiline?: boolean; list?: string
}) {
  const common = {
    className: `input py-1.5 ${multiline ? 'min-h-24' : ''}`, defaultValue: value, placeholder,
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { if (e.target.value !== value) onSave(e.target.value) },
  }
  return (
    <label className="block">
      <span className="label">{label}</span>
      {multiline ? <textarea key={value} {...common} /> : <input key={value} type={type} list={list} {...common}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />}
    </label>
  )
}
