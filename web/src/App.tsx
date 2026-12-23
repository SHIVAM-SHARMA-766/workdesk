import { lazy, Suspense, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { Shell } from './app/Shell'
import { LoginPage } from './auth/LoginPage'
import { MfaPage } from './auth/MfaPage'
import { TotpSetupPage } from './auth/TotpSetupPage'
import { ForgotPage, InvitePage, ResetPage } from './auth/TeamPages'
import { useAccess } from './lib/access'
import type { Module, Permission } from './lib/types'
import { BlockedPage } from './auth/BlockedPage'
import { useMe } from './auth/useMe'
import { BoardsHome, ProjectPage } from './pages/boards/Boards'
import { CompanyPage, ContactPage, NewCompanyPage, NewContactPage } from './pages/crm/Detail'
import { ClientEditor } from './pages/settings/clients/ClientEditor'
import { GroupEditor } from './pages/settings/clients/GroupEditor'
import { BoardSettingsPage } from './pages/boards/ProjectSettings'
import { NewTask } from './pages/tasks/NewTask'
import { TaskPage } from './pages/tasks/TaskPage'
import { CanvasList } from './pages/canvas/CanvasList'
import { CRM } from './pages/crm/CRM'
import { Home } from './pages/Home'
import { CategoryPage, Clip, GoIssue, KBHome, KBLayout, WikiResolve } from './pages/kb/KB'
import { PageView } from './pages/kb/PageView'
import { HistoryPage, MovePage, NewArticle, SharePage } from './pages/kb/KBPages'
import { PublicPage } from './pages/kb/PublicPage'
import { SearchPage } from './app/SearchPage'
import { MergeTickets } from './pages/tickets/MergeTickets'
import { NewTicket } from './pages/tickets/NewTicket'
import { ViewEditor } from './pages/tickets/ViewEditor'
import { TicketPage } from './pages/tickets/TicketPage'
import { Tickets } from './pages/tickets/Tickets'
import { NotFound } from './pages/NotFound'
import { Notifications } from './pages/Notifications'
import { RuleEditor } from './pages/settings/rules/RuleEditor'
import { ScenarioEditor } from './pages/settings/scenarios/ScenarioEditor'
import { AgentEditor } from './pages/settings/team/AgentEditor'
import { FieldEditor } from './pages/settings/fields/FieldEditor'
import { StatusEditor } from './pages/settings/statuses/StatusEditor'
import { MailboxEditor } from './pages/settings/MailboxEditor'
import { SignInApps } from './pages/settings/SignInApps'
import { OAuthCallback } from './pages/settings/OAuthCallback'
import { PolicyEditor } from './pages/settings/sla/PolicyEditor'
import { BusinessHoursEditor } from './pages/settings/sla/BusinessHours'
import { NoticeEditor } from './pages/settings/notices/NoticeEditor'
import { RoleEditor } from './pages/settings/team/RoleEditor'
import { TokenNew } from './pages/settings/tokens/TokenNew'
import { WebhookDetail } from './pages/settings/webhooks/WebhookDetail'
import { WebhookEditor } from './pages/settings/webhooks/WebhookEditor'
import { TeamEditor } from './pages/settings/team/TeamEditor'
import { TemplateEditor } from './pages/settings/TemplateEditor'
import { SettingsHome, SettingsLayout, SettingsPage } from './pages/settings/Settings'

// Excalidraw is large: load it only when a drawing is opened.
const CanvasEditor = lazy(() => import('./pages/canvas/CanvasEditor'))
const Reports = lazy(() => import('./pages/reports/Reports').then((m) => ({ default: m.Reports })))

// Pages reached from an email link work signed in or out.
const PUBLIC: Record<string, () => ReactNode> = { '/invite': () => <InvitePage />, '/reset': () => <ResetPage />, '/forgot': () => <ForgotPage /> }

export function App() {
  const me = useMe()
  const { pathname } = useLocation()
  if (me.data?.state === 'ip_blocked') return <BlockedPage />
  if (PUBLIC[pathname] && (pathname !== '/forgot' || me.data?.state === 'anonymous')) return <>{PUBLIC[pathname]()}</>
  if (me.isPending) return <div className="flex h-full items-center justify-center text-sm text-zinc-500">Loading…</div>
  if (me.isError) return <div className="flex h-full items-center justify-center text-sm text-red-600">Cannot reach the server.</div>

  switch (me.data.state) {
    case 'anonymous': return <LoginPage />
    case 'mfa_required': return <MfaPage />
    case 'mfa_setup_required': return <TotpSetupPage />
  }

  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Home />} />
        <Route path="tickets" element={<Need m="tickets"><Tickets /></Need>} />
        <Route path="tickets/new" element={<Need m="tickets"><NewTicket /></Need>} />
        <Route path="tickets/merge" element={<Need m="tickets" p="merge"><MergeTickets /></Need>} />
        <Route path="tickets/views/:viewId" element={<Need m="tickets"><ViewEditor /></Need>} />
        <Route path="tickets/:id" element={<Need m="tickets"><TicketPage /></Need>} />
        <Route path="reports" element={<Need m="tickets" p="reports"><Suspense fallback={<p className="p-6 text-sm text-zinc-500">Loading reports…</p>}><Reports /></Suspense></Need>} />
        <Route path="search" element={<SearchPage />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="inbox" element={<InboxRedirect />} />
        <Route path="boards" element={<Need m="boards"><BoardsHome /></Need>} />
        <Route path="boards/:id" element={<Need m="boards"><ProjectPage /></Need>} />
        <Route path="boards/:id/new" element={<Need m="boards"><NewTask /></Need>} />
        <Route path="boards/:id/settings" element={<Need m="boards"><BoardSettingsPage /></Need>} />
        <Route path="tasks/:ref" element={<Need m="boards"><TaskPage /></Need>} />
        <Route path="kb/clip" element={<Need m="kb"><Clip /></Need>} />
        <Route path="kb/w/:title" element={<Need m="kb"><WikiResolve /></Need>} />
        <Route path="go/issue/:key" element={<Need m="boards"><GoIssue /></Need>} />
        <Route path="kb" element={<Need m="kb"><KBLayout /></Need>}>
          <Route index element={<KBHome />} />
          <Route path="new" element={<NewArticle />} />
          <Route path="c/:spaceId" element={<CategoryPage />} />
          <Route path=":id" element={<KeyedPage />} />
          <Route path=":id/history" element={<HistoryPage />} />
          <Route path=":id/share" element={<Need m="kb" p="publish"><SharePage /></Need>} />
          <Route path=":id/public" element={<PublicPage />} />
          <Route path=":id/move" element={<MovePage />} />
        </Route>
        <Route path="canvas" element={<Need m="canvas"><CanvasList /></Need>} />
        <Route path="canvas/:id" element={<Need m="canvas"><Suspense fallback={<p className="p-6 text-sm text-zinc-500">Loading canvas…</p>}><CanvasEditor /></Suspense></Need>} />
        <Route path="contacts" element={<Navigate to="/contacts/people" replace />} />
        {/* The recruiting tabs were removed (2026-12-14); old links land on People. */}
        {['pipeline', 'questions', 'offers'].map((t) => <Route key={t} path={`contacts/${t}`} element={<Navigate to="/contacts/people" replace />} />)}
        <Route path="contacts/people/new" element={<Need m="contacts"><NewContactPage /></Need>} />
        <Route path="contacts/people/:id" element={<Need m="contacts"><ContactPage /></Need>} />
        <Route path="contacts/companies/new" element={<Need m="contacts"><NewCompanyPage /></Need>} />
        <Route path="contacts/companies/:id" element={<Need m="contacts"><CompanyPage /></Need>} />
        <Route path="contacts/:tab" element={<Need m="contacts"><CRM /></Need>} />
        <Route path="settings" element={<SettingsLayout />}>
          <Route index element={<SettingsHome />} />
          <Route path="agents/new" element={<AdminOnly><AgentEditor /></AdminOnly>} />
          <Route path="roles/new" element={<AdminOnly><RoleEditor /></AdminOnly>} />
          <Route path="roles/:roleId" element={<AdminOnly><RoleEditor /></AdminOnly>} />
          <Route path="agents/:agentId" element={<AdminOnly><AgentEditor /></AdminOnly>} />
          <Route path="sla-policies/new" element={<AdminOnly or="manage_sla"><PolicyEditor /></AdminOnly>} />
          <Route path="sla-policies/:policyId" element={<AdminOnly or="manage_sla"><PolicyEditor /></AdminOnly>} />
          <Route path="business-hours/new" element={<AdminOnly or="manage_sla"><BusinessHoursEditor /></AdminOnly>} />
          <Route path="business-hours/:calendarId" element={<AdminOnly or="manage_sla"><BusinessHoursEditor /></AdminOnly>} />
          <Route path="teams/:teamId" element={<AdminOnly><TeamEditor /></AdminOnly>} />
          <Route path="projects/new" element={<AdminOnly or="manage_clients"><ClientEditor /></AdminOnly>} />
          <Route path="projects/:clientId" element={<AdminOnly or="manage_clients"><ClientEditor /></AdminOnly>} />
          <Route path="projects/:clientId/groups/:groupId" element={<AdminOnly or="manage_clients"><GroupEditor /></AdminOnly>} />
          <Route path="templates/:templateId" element={<AdminOnly or="manage_templates"><TemplateEditor /></AdminOnly>} />
          <Route path="customer-notifications/:event" element={<AdminOnly or="manage_notices"><NoticeEditor /></AdminOnly>} />
          <Route path="mailboxes/new" element={<AdminOnly><MailboxEditor /></AdminOnly>} />
          <Route path="mailboxes/sign-in-apps" element={<AdminOnly><SignInApps /></AdminOnly>} />
          <Route path="mailboxes/oauth/callback" element={<AdminOnly><OAuthCallback /></AdminOnly>} />
          <Route path="mailboxes/:mailboxId" element={<AdminOnly><MailboxEditor /></AdminOnly>} />
          <Route path="ticket-statuses/new" element={<AdminOnly or="manage_fields"><StatusEditor /></AdminOnly>} />
          <Route path="ticket-statuses/:statusId" element={<AdminOnly or="manage_fields"><StatusEditor /></AdminOnly>} />
          <Route path="ticket-fields/new" element={<AdminOnly or="manage_fields"><FieldEditor /></AdminOnly>} />
          <Route path="ticket-fields/:fieldId" element={<AdminOnly or="manage_fields"><FieldEditor /></AdminOnly>} />
          <Route path="rules/new" element={<AdminOnly or="manage_rules"><RuleEditor /></AdminOnly>} />
          <Route path="rules/:ruleId" element={<AdminOnly or="manage_rules"><RuleEditor /></AdminOnly>} />
          <Route path="scenarios/:scenarioId" element={<Need m="tickets"><ScenarioEditor /></Need>} />
          <Route path="api-tokens/new" element={<TokenNew />} />
          <Route path="webhooks/new" element={<AdminOnly><WebhookEditor /></AdminOnly>} />
          <Route path="webhooks/:hookId" element={<AdminOnly><WebhookDetail /></AdminOnly>} />
          <Route path="webhooks/:hookId/edit" element={<AdminOnly><WebhookEditor /></AdminOnly>} />
          <Route path=":key" element={<SettingsPage />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}

// Remount per page so drafts and autosave timers never leak between pages.
function KeyedPage() {
  const { id } = useParams()
  return <PageView key={id} />
}

// Old /inbox links (bookmarks, notes, activity) still land on the right ticket.
function InboxRedirect() {
  const sp = new URLSearchParams(window.location.search)
  const t = sp.get('t')
  sp.delete('t')
  const rest = sp.toString()
  return <Navigate to={t ? `/tickets/${t}` : `/tickets${rest ? `?${rest}` : ''}`} replace />
}

// A module page for someone without access to it.
function Need({ m, p, children }: { m: Module; p?: Permission; children: ReactNode }) {
  const { can, allows } = useAccess()
  if (can(m) && (!p || allows(p))) return <>{children}</>
  return (
    <div className="mx-auto max-w-md px-6 py-20 text-center">
      <p className="text-base font-semibold">You do not have access to this</p>
      <p className="mt-1 text-sm text-zinc-500">{can(m) ? 'Your role leaves this out. Ask an admin if you need it.' : 'Ask an admin to add this area to your account in Settings → Agents.'}</p>
      <a href="/" className="btn-ghost mt-5 inline-flex border border-zinc-200">Go to Home</a>
    </div>
  )
}

// Admins, and people whose role has the `or` permission.
function AdminOnly({ or, children }: { or?: Permission; children: ReactNode }) {
  const { isAdmin, allows } = useAccess()
  return isAdmin || (or && allows(or)) ? <>{children}</> : <Navigate to="/settings" replace />
}
