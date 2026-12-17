import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AtSign, Bell, CalendarClock, CheckCheck, Inbox, KanbanSquare, MessageSquareReply, Ticket, Timer, Zap } from 'lucide-react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ClearButton, Empty } from '../components/Empty'
import { Segmented } from '../components/Segmented'
import { get, post } from '../lib/api'
import { ago, fullTime } from '../lib/format'
import type { AppNotification } from '../lib/types'
import { Page } from './Page'

const KIND_ICON: Record<string, typeof Bell> = {
  ticket_assigned: Ticket, issue_assigned: KanbanSquare, ticket_new: Inbox, ticket_reply: MessageSquareReply,
  mention: AtSign, sla_reminder: Timer, sla_breach: Timer, ticket_due: CalendarClock, automation: Zap,
}
const KIND_LABEL: Record<string, string> = {
  ticket_assigned: 'Assigned', issue_assigned: 'Assigned', ticket_new: 'New ticket', ticket_reply: 'Customer replied',
  mention: 'Mentioned', sla_reminder: 'SLA', sla_breach: 'SLA overdue', ticket_due: 'Due date passed', automation: 'Automation',
}

export function useUnreadNotifications() {
  return useQuery({
    queryKey: ['notifications', 'unread'],
    queryFn: () => get<{ count: number }>('/api/notifications/unread').then((r) => r.count),
    refetchInterval: 30_000,
  })
}

// The bell in the top bar: a link to the notifications page with the unread count.
export function NotificationBell() {
  const unread = useUnreadNotifications().data ?? 0
  const here = useLocation().pathname === '/notifications'
  return (
    <Link to="/notifications" aria-current={here ? 'page' : undefined}
      className={`relative rounded-md p-1.5 ${here ? 'bg-brand-50 text-brand-700' : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900'}`}
      aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} title="Notifications">
      <Bell size={18} />
      {unread > 0 && <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-red-500 px-1 text-center text-[10px] font-semibold leading-4 text-white">{unread > 99 ? '99+' : unread}</span>}
    </Link>
  )
}

// Everything that happened for you: newest first, unread highlighted.
export function Notifications() {
  const qc = useQueryClient()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const onlyUnread = params.get('show') === 'unread'
  const list = useQuery({
    queryKey: ['notifications', 'list', onlyUnread],
    queryFn: () => get<{ items: AppNotification[] }>(`/api/notifications${onlyUnread ? '?unread=1' : ''}`),
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['notifications'] })
  const readAll = useMutation({ mutationFn: () => post('/api/notifications/read-all'), onSuccess: refresh })
  const open = async (n: AppNotification) => {
    if (!n.read_at) { await post(`/api/notifications/${n.id}/read`); refresh() }
    if (n.href) nav(n.href)
  }
  const items = list.data?.items ?? []
  const unread = items.filter((n) => !n.read_at).length

  return (
    <Page title="Notifications" actions={
      <div className="flex items-center gap-2">
        <Segmented label="Show" value={onlyUnread ? 'unread' : 'all'} onChange={(v) => setParams(v === 'unread' ? { show: 'unread' } : {}, { replace: true })}
          options={[{ key: 'all', label: 'All' }, { key: 'unread', label: 'Unread' }]} />
        <button className="btn-ghost border border-zinc-200" onClick={() => readAll.mutate()} disabled={readAll.isPending || unread === 0}><CheckCheck size={15} />Mark all read</button>
      </div>
    }>
      <div className="card overflow-hidden">
        {list.isPending && <p className="p-6 text-sm text-zinc-500">Loading…</p>}
        {list.data && items.length === 0 && (
          <Empty card={false} icon={Bell} title={onlyUnread ? 'No unread notifications' : 'No notifications yet'}
            action={onlyUnread ? <ClearButton onClick={() => setParams({}, { replace: true })}>Show all</ClearButton> : undefined}>
            Assignments, customer replies, new tickets for your teams and @mentions show up here. Choose which ones in <Link to="/settings/profile#notifications" className="text-brand-600 hover:underline">your profile</Link>.
          </Empty>
        )}
        <ul>
          {items.map((n) => {
            const Icon = KIND_ICON[n.kind] ?? Bell
            return (
              <li key={n.id} className="border-b border-zinc-100 last:border-0">
                <button onClick={() => open(n)} data-notification={n.id}
                  className={`flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-zinc-50 ${n.read_at ? '' : 'bg-brand-50/40'}`}>
                  <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${n.read_at ? 'bg-zinc-100 text-zinc-500' : 'bg-brand-100 text-brand-700'}`}><Icon size={15} /></span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-sm ${n.read_at ? 'text-zinc-700' : 'font-semibold text-zinc-900'}`}>{n.title}</span>
                    <span className="block text-xs text-zinc-500">{KIND_LABEL[n.kind] && <span className="mr-1.5 font-medium text-zinc-600">{KIND_LABEL[n.kind]}</span>}{n.body}{n.actor ? ` · by ${n.actor}` : ''}</span>
                  </span>
                  <span className="shrink-0 text-xs text-zinc-400" title={fullTime(n.created_at)}>{ago(n.created_at)}</span>
                  {!n.read_at && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand-600" aria-label="Unread" />}
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </Page>
  )
}
