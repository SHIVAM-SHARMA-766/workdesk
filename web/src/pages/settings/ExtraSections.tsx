import { useQuery } from '@tanstack/react-query'
import { Monitor, Moon, Sun } from 'lucide-react'
import { useTheme, type ThemeMode } from '../../lib/theme'

const MODES: { mode: ThemeMode; label: string; icon: typeof Sun; hint: string }[] = [
  { mode: 'light', label: 'Light', icon: Sun, hint: 'Always light' },
  { mode: 'dark', label: 'Dark', icon: Moon, hint: 'Always dark' },
  { mode: 'system', label: 'System', icon: Monitor, hint: 'Follow the device setting' },
]

export function AppearanceSection() {
  const theme = useTheme()
  return (
    <section className="card p-6">
      <h3 className="text-sm font-medium">Theme</h3>
      <div className="mt-3 grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Theme">
        {MODES.map(({ mode, label, icon: Icon, hint }) => {
          const on = theme.mode === mode
          return (
            <button key={mode} role="radio" aria-checked={on} onClick={() => theme.setMode(mode)}
              className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-colors ${on
                ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500 dark:bg-brand-500/10'
                : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-700 dark:hover:border-zinc-600'}`}>
              <Icon size={18} className={on ? 'text-brand-600' : 'text-zinc-500'} />
              <span>
                <span className="block text-sm font-medium">{label}</span>
                <span className="block text-xs text-zinc-500">{hint}</span>
              </span>
            </button>
          )
        })}
      </div>
      <p className="mt-5 text-xs text-zinc-500">
        The sidebar can be collapsed to icons with the button at its bottom, or by pressing <kbd className="kbd">[</kbd>. The choice is remembered on this device.
      </p>
    </section>
  )
}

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
    <section className="card divide-y divide-zinc-100 dark:divide-zinc-800">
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
      <dl className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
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
