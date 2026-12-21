import { Check, ChevronRight, Link2, Trash2 } from 'lucide-react'
import { useEffect } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { IssueTypeIcon } from '../../components/IssueTypeIcon'
import { useAccess } from '../../lib/access'
import { useMedia } from '../../lib/media'
import type { IssueDetail } from '../../lib/types'
import { TaskActivity } from './TaskActivity'
import { deleteLabel, TaskExtras, TaskProps, TaskTickets, TaskTitle, TaskWork, useCopyLink, useTask, useTaskEdit } from './TaskParts'

// /tasks/:ref — a task on its own page. ref is its key (WD-12) or, from
// older links, its numeric id (replaced by the key once loaded).
export function TaskPage() {
  const { ref = '' } = useParams()
  const nav = useNavigate()
  const { id, detail, error } = useTask(ref)
  useEffect(() => {
    if (detail && ref !== detail.issue.key) nav(`/tasks/${detail.issue.key}`, { replace: true })
  }, [detail, ref, nav])
  useEffect(() => {
    if (detail) document.title = `${detail.issue.key} ${detail.issue.title} · workdesk`
    return () => { document.title = 'workdesk' }
  }, [detail])

  if (error) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-10 md:px-8">
        <h1 className="text-lg font-semibold">Task {ref.toUpperCase()} not found</h1>
        <p className="mt-2 text-sm text-zinc-600">It may have been deleted, or it is on a board you don’t have access to.</p>
        <Link to="/boards" className="btn-ghost mt-4">Back to boards</Link>
      </div>
    )
  }
  if (!detail || !id) return <p className="p-8 text-sm text-zinc-500">Loading…</p>
  return <Task key={id} id={id} d={detail} />
}

function Task({ id, d }: { id: number; d: IssueDetail }) {
  const nav = useNavigate()
  const { readOnly: ro, allows } = useAccess()
  const edit = useTaskEdit(id, () => nav(`/boards/${d.issue.project_id}`))
  const { issue: is, project, parent } = d
  // Time, links and dates: beside the details on a wide screen, after the
  // work on a phone (so the description isn't pushed down).
  const wide = useMedia('(min-width: 1024px)')
  const [copied, copyLink] = useCopyLink(is.key)

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-4 md:px-8 md:py-6">
        <nav aria-label="Breadcrumb" className="mb-3 flex flex-wrap items-center gap-1.5 text-sm text-zinc-500">
          <Link to="/boards" className="hover:underline">Boards</Link>
          <ChevronRight size={13} className="text-zinc-300" />
          <Link to={`/boards/${project.id}`} className="flex items-center gap-1.5 hover:underline">
            <span className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white" style={{ background: project.color }}>{project.key}</span>
            {project.name}
          </Link>
          {is.epic_key && is.type !== 'epic' && (
            <>
              <ChevronRight size={13} className="text-zinc-300" />
              <Link to={`/tasks/${is.epic_key}`} className="flex max-w-[16rem] items-center gap-1 hover:underline" title={`Epic ${is.epic_key} ${is.epic_title}`}>
                <IssueTypeIcon type="epic" size={13} /><span className="truncate">{is.epic_title}</span>
              </Link>
            </>
          )}
          {parent && (
            <>
              <ChevronRight size={13} className="text-zinc-300" />
              <Link to={`/tasks/${parent.key}`} className="flex max-w-[16rem] items-center gap-1 hover:underline" title={`${parent.key} ${parent.title}`}>
                <IssueTypeIcon type={parent.type} size={13} /><span className="font-mono text-xs">{parent.key}</span>
              </Link>
            </>
          )}
          <ChevronRight size={13} className="text-zinc-300" />
          <span className="font-mono text-xs text-zinc-700" aria-current="page">{is.key}</span>
          <span className="ml-auto flex items-center gap-1">
            <button className="btn-ghost px-2 py-1 text-xs" onClick={copyLink} aria-label="Copy link to this task">
              {copied ? <Check size={13} /> : <Link2 size={13} />}{copied ? 'Copied' : 'Copy link'}
            </button>
            {allows('delete_tasks') && (
              <ConfirmButton className="btn-ghost px-2 py-1 text-xs text-red-600" onConfirm={() => edit.remove.mutate()}
                confirmLabel={deleteLabel(d)}>
                <Trash2 size={13} />Delete
              </ConfirmButton>
            )}
          </span>
        </nav>
        <FormError error={edit.remove.error} />

        {/* Title, then details, then the work: on a phone status and assignee
            come right after the title, with the rest folded; on a wide screen
            they all sit on the right. */}
        <div className="grid gap-x-8 gap-y-2 lg:grid-cols-[minmax(0,1fr)_18rem] lg:grid-rows-[auto_1fr]">
          <div className="order-1 min-w-0 lg:col-start-1 lg:row-start-1">
            <TaskTitle d={d} edit={edit} />
          </div>

          <main className="order-3 min-w-0 lg:col-start-1 lg:row-start-2">
            <TaskWork d={d} edit={edit} />
            {!wide && <div className="mt-6"><TaskTickets id={id} /></div>}
            <TaskActivity id={id} comments={d.comments} readOnly={ro} onChange={edit.refresh} />
            {!wide && <div className="mt-8 space-y-4"><TaskExtras d={d} /></div>}
          </main>

          <aside className="order-2 mt-4 space-y-4 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0 lg:sticky lg:top-4 lg:self-start" aria-label="Details">
            <div className="card space-y-3 p-4">
              <div className="flex h-4 items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Details</h2>
                <span className="text-[11px] text-emerald-700" role="status">{edit.state}</span>
              </div>
              <TaskProps d={d} edit={edit} brief={!wide} />
            </div>
            {wide && <TaskTickets id={id} />}
            {wide && <TaskExtras d={d} />}
          </aside>
        </div>
      </div>
    </div>
  )
}
