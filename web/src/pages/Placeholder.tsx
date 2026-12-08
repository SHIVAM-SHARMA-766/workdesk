import { Construction } from 'lucide-react'
import { Page } from './Page'

export function Placeholder({ title, phase, blurb }: { title: string; phase: number; blurb: string }) {
  return (
    <Page title={title}>
      <div className="card flex flex-col items-center px-6 py-16 text-center">
        <Construction className="text-zinc-400" size={32} />
        <p className="mt-3 font-medium">Coming in phase {phase}</p>
        <p className="mt-1 max-w-md text-sm text-zinc-500">{blurb}</p>
      </div>
    </Page>
  )
}
