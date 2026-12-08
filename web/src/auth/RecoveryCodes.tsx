import { Copy, Download } from 'lucide-react'

export function RecoveryCodes({ codes }: { codes: string[] }) {
  const text = codes.join('\n')
  const download = () => {
    const url = URL.createObjectURL(new Blob([`workdesk recovery codes\n\n${text}\n`], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'workdesk-recovery-codes.txt'
    a.click()
    URL.revokeObjectURL(url)
  }
  return (
    <div>
      <div className="grid grid-cols-2 gap-2 rounded-lg bg-zinc-100 p-4 font-mono text-sm dark:bg-zinc-800">
        {codes.map((c) => <span key={c}>{c}</span>)}
      </div>
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn-ghost" onClick={() => navigator.clipboard.writeText(text)}><Copy size={14} />Copy</button>
        <button type="button" className="btn-ghost" onClick={download}><Download size={14} />Download</button>
      </div>
    </div>
  )
}
