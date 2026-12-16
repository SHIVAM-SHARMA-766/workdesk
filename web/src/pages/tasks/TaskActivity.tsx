import { useInfiniteQuery, useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { shortcut, noKeyboard } from '../../lib/keys'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { MarkdownView } from '../../components/MarkdownView'
import { MentionText } from '../../components/Mentions'
import { useAccess } from '../../lib/access'
import { del, get, patch, post } from '../../lib/api'
import { useDraft } from '../../lib/draft'
import { ago, fullTime, initials } from '../../lib/format'
import type { ActivityEvent, IssueComment, TaskThread } from '../../lib/types'
import { MarkdownField } from './MarkdownField'
import { useTaskThread } from './TaskParts'

type Tab = 'comments' | 'history' | 'thread'

// Comments, the change history and the linked tickets' emails, as tabs.
// `panel` fills a side panel: the tabs stay on top, the comment box at the
// bottom, and the list scrolls between them.
export function TaskActivity({ id, comments, readOnly, onChange, panel }: { id: number; comments: IssueComment[]; readOnly: boolean; onChange: () => void; panel?: boolean }) {
  const [tab, setTab] = useState<Tab>('comments')
  const thread = useTaskThread(id)
  const tabs: [Tab, string][] = [
    ['comments', `Comments · ${comments.length}`],
    ['history', 'History'],
    ['thread', `Ticket thread${thread.data ? ` · ${thread.data.items.length}` : ''}`],
  ]
  return (
    <section className={panel ? 'flex h-full min-h-0 flex-col' : 'mt-10'} aria-label="Activity">
      <div className={`flex border-b border-zinc-200 ${panel ? 'shrink-0 bg-white px-2 pt-1.5' : 'mb-4 gap-1'}`} role="tablist" aria-label="Activity">
        {tabs.map(([k, label]) => (
          <button key={k} role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls={`panel-${k}`} onClick={() => setTab(k)}
            className={`-mb-px whitespace-nowrap border-b-2 ${panel ? 'px-2' : 'px-3'} py-1.5 text-sm ${tab === k ? 'border-brand-600 font-medium text-brand-700' : 'border-transparent text-zinc-500 hover:text-zinc-800'}`}>{label}</button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}
        className={!panel ? undefined : tab === 'comments' ? 'flex min-h-0 flex-1 flex-col' : 'min-h-0 flex-1 overflow-y-auto p-4'}>
        {tab === 'comments' && <Comments id={id} items={comments} readOnly={readOnly} linked={(thread.data?.tickets.length ?? 0) > 0} onChange={onChange} panel={panel} />}
        {tab === 'history' && <History id={id} />}
        {tab === 'thread' && <TicketThread data={thread.data} loading={thread.isPending} />}
      </div>
    </section>
  )
}

function Comments({ id, items, readOnly, linked, onChange, panel }: { id: number; items: IssueComment[]; readOnly: boolean; linked: boolean; onChange: () => void; panel?: boolean }) {
  const { user: me, isAdmin: admin } = useAccess()
  const [draft, setDraft] = useDraft(`comment:${id}`)
  const body = draft ?? ''
  const setBody = (v: string) => setDraft(v || null)
  const [editing, setEditing] = useState<{ id: number; body: string } | null>(null)
  const add = useMutation({ mutationFn: () => post(`/api/issues/${id}/comments`, { body }), onSuccess: () => { setBody(''); onChange() } })
  const save = useMutation({ mutationFn: (c: { id: number; body: string }) => patch(`/api/comments/${c.id}`, { body: c.body }), onSuccess: () => { setEditing(null); onChange() } })
  const remove = useMutation({ mutationFn: (cid: number) => del(`/api/comments/${cid}`), onSuccess: onChange })
  // A panel opens at the newest comment and follows new ones.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { if (panel && list.current) list.current.scrollTop = list.current.scrollHeight }, [panel, items.length])
  return (
    <div className={panel ? 'flex min-h-0 flex-1 flex-col' : undefined}>
      <div ref={list} className={panel ? 'min-h-0 flex-1 overflow-y-auto p-4' : undefined}>
        {items.length === 0 && <p className="mb-3 text-sm text-zinc-500">No comments yet.</p>}
        <ol className="space-y-3">
          {items.map((c) => {
            const mine = c.author_id != null && c.author_id === me?.id
            // Both stamps are equal on insert; any edit moves updated_at on.
            const edited = new Date(c.updated_at).getTime() > new Date(c.created_at).getTime()
            return (
              <li key={c.id} className="flex gap-3">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[10px] font-semibold text-zinc-600" aria-hidden>
                  {initials(c.author_name || '?', '')}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="mb-1 flex flex-wrap items-center gap-x-1.5 text-xs text-zinc-500">
                    <span className="font-medium text-zinc-800">{c.author_name || 'Someone'}</span>
                    <span title={fullTime(c.created_at)}>{ago(c.created_at)}</span>
                    {edited && <span title={`Edited ${fullTime(c.updated_at)}`}>· edited</span>}
                    {!readOnly && editing?.id !== c.id && (
                      <span className="ml-auto flex items-center gap-1">
                        {mine && <button className="rounded px-1.5 py-0.5 hover:bg-zinc-100 hover:text-zinc-800" onClick={() => setEditing({ id: c.id, body: c.body })}>Edit</button>}
                        {(mine || admin) && (
                          <ConfirmButton className="rounded px-1.5 py-0.5 hover:bg-zinc-100 hover:text-red-600" confirmLabel="Delete comment?" onConfirm={() => remove.mutate(c.id)}>Delete</ConfirmButton>
                        )}
                      </span>
                    )}
                  </p>
                  {editing?.id === c.id ? (
                    <div>
                      <MarkdownField label="Edit comment" value={editing.body} onChange={(v) => setEditing({ id: c.id, body: v })} issueId={id} onAttached={onChange} autoFocus minRows={3}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (editing.body.trim()) save.mutate(editing) }
                          if (e.key === 'Escape') { e.preventDefault(); setEditing(null) }
                        }} />
                      <div className="mt-2 flex items-center gap-2">
                        <button className="btn-primary py-1" disabled={!editing.body.trim() || save.isPending} onClick={() => save.mutate(editing)}>Save</button>
                        <button className="btn-ghost py-1" onClick={() => setEditing(null)}>Cancel</button>
                        {linked && <span className="text-[11px] text-zinc-500">The copy on the linked ticket keeps the original text.</span>}
                      </div>
                      <FormError error={save.error} />
                    </div>
                  ) : (
                    <div className="rounded-lg border border-zinc-200 bg-white px-3 py-2"><MarkdownView source={c.body} className="text-sm leading-6" /></div>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
        <FormError error={remove.error} />
      </div>
      {!readOnly && (
        <div className={panel ? 'shrink-0 border-t border-zinc-200 bg-white p-3' : 'mt-4'}>
          <MarkdownField label="Write a comment" value={body} onChange={setBody} issueId={id} onAttached={onChange} minRows={panel ? 2 : 3}
            placeholder={panel ? 'Write a comment, @ to mention' : 'Write a comment. Type @ to mention someone; paste images or files.'}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && body.trim()) { e.preventDefault(); add.mutate() } }} />
          <div className="mt-2 flex items-center gap-2">
            <button className="btn-primary py-1" disabled={!body.trim() || add.isPending} onClick={() => add.mutate()}>{add.isPending ? 'Posting…' : 'Comment'}</button>
            {!noKeyboard && <span className="text-[11px] text-zinc-400">{shortcut('Ctrl+Enter')}</span>}
            {linked && <span className="text-[11px] text-zinc-500">Also added to the linked ticket as a private note.</span>}
          </div>
          <FormError error={add.error} />
        </div>
      )}
    </div>
  )
}

// ---- History ----

const FIELD: Record<string, string> = {
  title: 'title', type: 'type', priority: 'priority', assignee: 'assignee', reporter: 'reporter', story_points: 'story points',
  estimate: 'estimate (h)', due: 'due date', sprint: 'sprint', epic: 'epic', parent: 'parent',
}
const ORDER = Object.keys(FIELD)
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// One readable line per change: "changed priority from normal to high".
export function historyLines(ev: ActivityEvent): string[] {
  const d = ev.data ?? {}
  const q = (v: unknown) => `“${String(v ?? '')}”`
  switch (ev.action) {
    case 'created': return ['created the task']
    case 'updated': {
      const out: string[] = []
      const ch = (d.changes ?? {}) as Record<string, [string, string] | boolean>
      for (const f of ORDER) {
        const v = ch[f]
        if (!Array.isArray(v)) continue
        const [from, to] = v
        const val = (x: string) => (f === 'title' ? q(x) : x)
        if (!from) out.push(`set the ${FIELD[f]} to ${val(to)}`)
        else if (!to) out.push(`cleared the ${FIELD[f]} (was ${val(from)})`)
        else out.push(`changed the ${FIELD[f]} from ${val(from)} to ${val(to)}`)
      }
      if (ch.description) out.push('edited the description')
      // Rows from before field-by-field history.
      if ('assignee' in d && !d.changes) out.push(d.assignee ? `assigned it to ${String(d.assignee)}` : 'unassigned it')
      return out
    }
    case 'moved': return [d.from ? `moved it from ${String(d.from)} to ${String(d.to)}` : `moved it to ${String(d.to ?? '')}`]
    case 'commented': return ['commented']
    case 'comment_edited': return ['edited a comment']
    case 'comment_deleted': return ['deleted a comment']
    case 'checklist_added': return [`added ${q(d.text)} to the checklist`]
    case 'checklist_done': return [`ticked ${q(d.text)}`]
    case 'checklist_undone': return [`unticked ${q(d.text)}`]
    case 'checklist_removed': return [`removed ${q(d.text)} from the checklist`]
    case 'attached': return [`attached ${q(d.name)}`]
    case 'attachment_removed': return [`removed the file ${q(d.name)}`]
    case 'subtask_added': return [`added subtask ${String(d.key ?? '')}`]
    case 'subtask_deleted': return [`deleted subtask ${String(d.key ?? '')} ${q(d.title)}`]
    case 'tag_added': return [`tagged it ${q(d.tag)}`]
    case 'tag_removed': return [`removed the tag ${q(d.tag)}`]
    default: return []
  }
}

function History({ id }: { id: number }) {
  const PAGE = 100
  const q = useInfiniteQuery({
    queryKey: ['task-history', id],
    queryFn: ({ pageParam }) => get<{ items: ActivityEvent[] }>(`/api/activity?entity_type=issue&entity_id=${id}&limit=${PAGE}${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.items.length === PAGE ? last.items[last.items.length - 1].id : undefined),
  })
  if (q.isPending) return <p className="text-sm text-zinc-500">Loading…</p>
  if (q.isError) return <FormError error={q.error} />
  const events = q.data.pages.flatMap((p) => p.items).map((ev) => ({ ev, lines: historyLines(ev) })).filter((x) => x.lines.length > 0)
  if (events.length === 0) return <p className="text-sm text-zinc-500">No changes yet.</p>
  return (
    <div>
      <ol className="relative space-y-3 border-l border-zinc-200 pl-4">
        {events.map(({ ev, lines }) => (
          <li key={ev.id} className="relative text-sm">
            <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-zinc-300" aria-hidden />
            <p className="text-zinc-700">
              {ev.actor_name ? <span className="font-medium text-zinc-900">{ev.actor_name}</span> : null}
              {ev.actor_name ? ' ' : ''}
              {ev.actor_name ? lines[0] : cap(lines[0])}
              <span className="ml-2 text-xs text-zinc-400" title={fullTime(ev.at)}>{ago(ev.at)}</span>
            </p>
            {lines.slice(1).map((l, i) => <p key={i} className="text-zinc-600">and {l}</p>)}
          </li>
        ))}
      </ol>
      {q.hasNextPage && (
        <button className="btn-ghost mt-3 py-1 text-xs" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
          {q.isFetchingNextPage ? 'Loading…' : 'Show older changes'}
        </button>
      )}
      <p className="mt-4 text-[11px] text-zinc-400">Changes made before this history was added show without a name.</p>
    </div>
  )
}

// ---- Ticket thread ----

// The emails of the tickets linked to this task, oldest first (task
// comments copied onto the ticket are left out: they are in Comments).
function TicketThread({ data, loading }: { data?: TaskThread; loading: boolean }) {
  const [open, setOpen] = useState<Set<number>>(new Set())
  if (loading) return <p className="text-sm text-zinc-500">Loading…</p>
  if (!data || data.tickets.length === 0) {
    return <p className="rounded-lg border border-dashed border-zinc-300 px-3 py-3 text-sm text-zinc-500">No linked ticket you can see. Make this task from a ticket, or link one under Linked.</p>
  }
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {data.tickets.map((t) => (
          <Link key={t.id} to={`/tickets/${t.id}`} className="inline-flex max-w-full items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-700 hover:bg-zinc-200">
            <span className="font-mono text-zinc-500">#{t.id}</span><span className="truncate">{t.subject || '(no subject)'}</span>
          </Link>
        ))}
      </div>
      {data.items.length === 0 && <p className="text-sm text-zinc-500">No emails yet.</p>}
      <ol className="space-y-2">
        {data.items.map((m) => {
          const long = m.text.length > 400
          const shown = long && !open.has(m.id) ? m.text.slice(0, 400).replace(/\[\[user:[^\]]*$/, '') + '…' : m.text
          const tone = m.direction === 'in' ? 'border-zinc-200 bg-white' : m.direction === 'out' ? 'border-zinc-200 bg-zinc-50' : 'border-amber-200 bg-amber-50'
          const who = m.direction === 'note' ? `Note${m.author_name ? ` by ${m.author_name}` : ''}` : m.direction === 'out' ? `${m.from_name || m.from_email} replied${m.author_name ? ` (${m.author_name})` : ''}` : `${m.from_name || m.from_email} wrote`
          return (
            <li key={m.id} className={`rounded-lg border px-3 py-2 text-sm ${tone}`} data-thread-item={m.id}>
              <p className="mb-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-zinc-500">
                <span className="font-medium text-zinc-700">{who}</span>
                <span>· {fullTime(m.sent_at)}</span>
                {data.tickets.length > 1 && <span className="font-mono">· #{m.ticket_id}</span>}
              </p>
              <p className="whitespace-pre-wrap break-words">{shown ? <MentionText text={shown} /> : <span className="italic text-zinc-400">(no text)</span>}</p>
              {long && <button className="mt-1 text-xs text-brand-600 hover:underline" onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n })}>{open.has(m.id) ? 'Show less' : 'Show all'}</button>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
