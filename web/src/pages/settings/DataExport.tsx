import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Archive, BookOpen, Building2, CheckCircle2, Download, FileSpreadsheet, KanbanSquare, Loader2, PenTool, Settings2, ShieldOff, Ticket, Trash2, UsersRound } from 'lucide-react'
import { useState } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { del, get, post } from '../../lib/api'
import { bytes, fmtNum, fullTime } from '../../lib/format'

interface ExportJob {
  id: number
  requested_name: string
  status: 'running' | 'done' | 'failed' | 'expired'
  include_files: boolean
  stage: string
  step: number
  steps: number
  rows: number
  files: number
  missing_files: number
  size: number
  error: string
  created_at: string
  finished_at: string | null
  expires_at: string | null
  downloads: number
  last_download_at: string | null
}
interface ExportPage {
  items: ExportJob[]
  estimate: { db_bytes: number; files: number; files_bytes: number; free_bytes: number }
  needs_bytes: { with_files: number; without_files: number }
  owner: boolean
  left_out: string[]
  retention_days: number
}

const HOLDS: { icon: typeof Ticket; title: string; text: string }[] = [
  { icon: Ticket, title: 'Tickets', text: 'Every ticket with its emails, notes, properties, statuses, tags and history, plus tickets.csv' },
  { icon: Building2, title: 'Contacts', text: 'Contacts, companies and their history' },
  { icon: KanbanSquare, title: 'Boards', text: 'Boards, tasks, sprints, checklists, comments and time logged' },
  { icon: BookOpen, title: 'Knowledge', text: 'Pages as Markdown in their tree, with every saved version' },
  { icon: PenTool, title: 'Canvas', text: 'Drawings and their pages' },
  { icon: UsersRound, title: 'People', text: 'Agents, teams, notifications and the full activity log' },
  { icon: Settings2, title: 'Setup', text: 'Mailboxes, clients, groups, fields, rules, SLA policies, templates and views' },
  { icon: FileSpreadsheet, title: 'Files', text: 'Attachments, page and canvas images, if you include them' },
]

const daysLeft = (iso: string) => {
  const d = Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000)
  return d <= 1 ? 'Expires within a day' : `Expires in ${d} days`
}

// Settings → Workspace → Data export: the owner takes a copy of everything the
// workspace holds, made in the background and kept for a week. Starting one
// and the ones made come first; what is inside is explained below them.
export function DataExport() {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['data-exports'],
    queryFn: () => get<ExportPage>('/api/data-exports'),
    refetchInterval: (query) => (query.state.data?.items.some((j) => j.status === 'running') ? 1500 : false),
  })
  const [withFiles, setWithFiles] = useState(true)
  const start = useMutation({
    mutationFn: () => post<ExportJob>('/api/data-exports', { include_files: withFiles }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['data-exports'] }),
  })
  const remove = useMutation({
    mutationFn: (id: number) => del(`/api/data-exports/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['data-exports'] }),
  })

  if (q.isPending) return <p className="text-sm text-zinc-500">Loading…</p>
  if (q.isError) return <FormError error={q.error} />
  const d = q.data
  const running = d.items.find((j) => j.status === 'running')
  const need = withFiles ? d.needs_bytes.with_files : d.needs_bytes.without_files
  const lowDisk = d.estimate.free_bytes >= 0 && d.estimate.free_bytes < need

  return (
    <div className="space-y-6">
      {running ? (
        <section className="card border-brand-200 p-4 md:p-5" aria-live="polite" aria-labelledby="ex-running">
          <div className="flex items-center gap-2">
            <Loader2 size={16} className="animate-spin text-brand-600" />
            <h3 id="ex-running" className="text-sm font-semibold">Making export #{running.id}</h3>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-label="Export progress"
            aria-valuemin={0} aria-valuemax={running.steps || 1} aria-valuenow={running.step}>
            <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${running.steps ? Math.max(4, (running.step / running.steps) * 100) : 4}%` }} />
          </div>
          <p className="mt-2 text-xs text-zinc-600">
            {running.stage || 'Starting'}{running.steps > 0 && <> · step {running.step} of {running.steps}</>}{running.rows > 0 && <> · {fmtNum(running.rows)} rows so far</>}
          </p>
          <p className="mt-1 text-xs text-zinc-500">It carries on if you leave this page. It will be listed below when it is ready.</p>
        </section>
      ) : d.owner ? (
        <section className="card p-4 md:p-5" aria-labelledby="ex-new">
          <h3 id="ex-new" className="text-sm font-semibold">New export</h3>
          <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-200 p-3 hover:bg-zinc-50">
            <input type="checkbox" className="mt-0.5" checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-zinc-900">Include files</span>
              <span className="block text-xs text-zinc-500">
                {d.estimate.files === 0 ? 'There are no files yet.' : `${fmtNum(d.estimate.files)} file${d.estimate.files === 1 ? '' : 's'}, ${bytes(d.estimate.files_bytes)}: attachments, page images and canvas images.`}
              </span>
            </span>
          </label>
          {lowDisk && (
            <p className="mt-3 flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900" role="alert">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              The server has {bytes(d.estimate.free_bytes)} free and this export needs about {bytes(need)}.{withFiles && ' Leave out files, or free some space.'}
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button className="btn-primary" disabled={start.isPending || lowDisk} onClick={() => start.mutate()}>
              {start.isPending ? <Loader2 size={15} className="animate-spin" /> : <Archive size={15} />}Start export
            </button>
            <span className="min-w-0 flex-1 basis-64 text-xs text-zinc-500">Ready in a minute or two. Kept for {d.retention_days} days; only you can download it, and each download is in the audit log. It holds customers’ emails, so keep the file somewhere safe.</span>
          </div>
          <FormError error={start.error} />
        </section>
      ) : (
        <p className="card flex items-start gap-2 p-4 text-sm text-zinc-600"><ShieldOff size={15} className="mt-0.5 shrink-0 text-zinc-400" />Only the workspace owner can start and download exports. You can see the ones they made.</p>
      )}

      <section aria-labelledby="ex-list">
        <h3 id="ex-list" className="mb-2 text-sm font-semibold">Exports <span className="font-normal text-zinc-500">· last {d.retention_days} days are downloadable</span></h3>
        {d.items.length === 0 ? (
          <p className="rounded-xl border border-dashed border-zinc-300 p-5 text-center text-sm text-zinc-500">No exports yet.{d.owner && !running && ' The one you start shows here, ready to download.'}</p>
        ) : (
          <ul className="card divide-y divide-zinc-100" aria-label="Data exports">
            {d.items.map((j) => (
              <li key={j.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" data-export={j.id}>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 text-sm">
                    <span className="font-medium text-zinc-900">Export #{j.id}</span>
                    <StatusChip j={j} />
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    {fullTime(j.created_at)}{j.requested_name && <> · by {j.requested_name}</>} · {j.include_files ? 'with files' : 'without files'}
                    {j.status === 'done' && <> · {bytes(j.size)} · {fmtNum(j.rows)} rows{j.include_files && <>, {fmtNum(j.files)} files</>}</>}
                  </p>
                  {j.status === 'done' && j.expires_at && (
                    <p className="mt-0.5 text-xs text-zinc-500">
                      {daysLeft(j.expires_at)} · {j.downloads === 0 ? 'not downloaded yet' : `downloaded ${j.downloads === 1 ? 'once' : `${j.downloads} times`}, last ${fullTime(j.last_download_at!)}`}
                    </p>
                  )}
                  {j.missing_files > 0 && <p className="mt-0.5 text-xs text-amber-700">{j.missing_files} file{j.missing_files === 1 ? ' was' : 's were'} missing on the server and left out.</p>}
                  {j.status === 'failed' && j.error && <p className="mt-0.5 break-words text-xs text-red-700">{j.error}</p>}
                </div>
                {d.owner && j.status === 'done' && (
                  <a className="btn-primary py-1.5" href={`/api/data-exports/${j.id}/download`} download onClick={() => setTimeout(() => qc.invalidateQueries({ queryKey: ['data-exports'] }), 1500)}>
                    <Download size={14} />Download
                  </a>
                )}
                {d.owner && j.status !== 'running' && (
                  <ConfirmButton className="btn-ghost py-1.5 text-red-600" onConfirm={() => remove.mutate(j.id)} confirmLabel="Delete for good?" ariaLabel={`Delete export ${j.id}`}>
                    <Trash2 size={14} />
                  </ConfirmButton>
                )}
              </li>
            ))}
          </ul>
        )}
        <FormError error={remove.error} />
      </section>

      <section className="card p-4 md:p-5" aria-labelledby="ex-holds">
        <h3 id="ex-holds" className="text-sm font-semibold">What an export holds</h3>
        <p className="mt-1 text-xs text-zinc-500">Everything is from the same moment, so it all agrees. It opens anywhere: JSON for tools and moving to another system, CSV for spreadsheets, Markdown for pages.</p>
        <ul className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {HOLDS.map((h) => (
            <li key={h.title} className="flex gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700"><h.icon size={15} /></span>
              <span className="min-w-0"><span className="block text-sm font-medium text-zinc-900">{h.title}</span><span className="block text-xs text-zinc-500">{h.text}</span></span>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex gap-3 rounded-lg bg-zinc-50 p-3">
          <ShieldOff size={15} className="mt-0.5 shrink-0 text-zinc-500" />
          <div className="min-w-0 text-xs text-zinc-600">
            <p className="font-medium text-zinc-800">Never in an export</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">{d.left_out.map((x) => <li key={x}>{x}</li>)}</ul>
          </div>
        </div>
      </section>
    </div>
  )
}

function StatusChip({ j }: { j: ExportJob }) {
  const cls = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium'
  switch (j.status) {
    case 'running': return <span className={`${cls} bg-brand-50 text-brand-700`}><Loader2 size={10} className="animate-spin" />Making</span>
    case 'done': return <span className={`${cls} bg-emerald-50 text-emerald-700`}><CheckCircle2 size={10} />Ready</span>
    case 'failed': return <span className={`${cls} bg-red-50 text-red-700`}><AlertTriangle size={10} />Failed</span>
    default: return <span className={`${cls} bg-zinc-100 text-zinc-500`}>Expired</span>
  }
}
