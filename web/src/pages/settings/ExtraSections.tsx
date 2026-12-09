import { useQuery } from '@tanstack/react-query'

const SHORTCUTS: { group: string; keys: [string[], string][] }[] = [
  { group: 'Everywhere', keys: [
    [['Ctrl', 'K'], 'Search and run commands'],
    [['['], 'Collapse or expand the sidebar'],
    [['Esc'], 'Close a drawer or dialog'],
  ] },
  { group: 'Inbox', keys: [
    [['j'], 'Next conversation'],
    [['k'], 'Previous conversation'],
    [['/'], 'Focus the search box'],
    [['c'], 'Write a new email'],
  ] },
  { group: 'Knowledge editor', keys: [
    [['Ctrl', 'B'], 'Bold'],
    [['Ctrl', 'I'], 'Italic'],
    [['Ctrl', 'K'], 'Wrap selection in a [[page link]]'],
    [['Tab'], 'Indent'],
  ] },
  { group: 'Boards', keys: [
    [['Enter'], 'Add the card you are typing'],
    [['Ctrl', 'Enter'], 'Post a comment'],
  ] },
]

export function ShortcutsSection() {
  return (
    <section className="card divide-y divide-zinc-100">
      {SHORTCUTS.map((g) => (
        <div key={g.group} className="p-6">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-zinc-500">{g.group}</h3>
          <dl className="space-y-2">
            {g.keys.map(([keys, what]) => (
              <div key={what} className="flex items-center justify-between gap-4 text-sm">
                <dt>{what}</dt>
                <dd className="flex shrink-0 gap-1">{keys.map((k) => <kbd key={k} className="kbd">{k}</kbd>)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  )
}

export function useVersion() {
  return useQuery({
    queryKey: ['healthz'],
    queryFn: async () => (await (await fetch('/healthz')).json()) as { status: string; version?: string },
    staleTime: 5 * 60_000,
  })
}

export function AboutSection() {
  const v = useVersion()
  const rows: [string, React.ReactNode][] = [
    ['Version', <code key="v" className="font-mono">{v.data?.version ?? '…'}</code>],
    ['Server', v.data?.status === 'ok' ? <span key="s" className="text-emerald-600">Healthy</span> : (v.data?.status ?? '…')],
    ['Backups', 'Nightly to OCI Object Storage, with a monthly restore drill'],
    ['Your data', 'Stays on this server. Mail stays in Gmail; workdesk keeps a copy for search'],
  ]
  return (
    <section className="card p-6">
      <dl className="divide-y divide-zinc-100 text-sm">
        {rows.map(([k, val]) => (
          <div key={k} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:gap-6">
            <dt className="w-32 shrink-0 text-zinc-500">{k}</dt>
            <dd>{val}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
