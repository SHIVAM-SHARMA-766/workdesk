import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes, useParams } from 'react-router-dom'
import { Shell } from './app/Shell'
import { LoginPage } from './auth/LoginPage'
import { MfaPage } from './auth/MfaPage'
import { TotpSetupPage } from './auth/TotpSetupPage'
import { useMe } from './auth/useMe'
import { BoardsHome, ProjectPage } from './pages/boards/Boards'
import { CanvasList } from './pages/canvas/CanvasList'
import { CRM } from './pages/crm/CRM'
import { Home } from './pages/Home'
import { Clip, GoIssue, KBHome, KBLayout, WikiResolve } from './pages/kb/KB'
import { PageView } from './pages/kb/PageView'
import { SearchPage } from './app/SearchPage'
import { NewTicket } from './pages/tickets/NewTicket'
import { TicketPage } from './pages/tickets/TicketPage'
import { Tickets } from './pages/tickets/Tickets'
import { NotFound } from './pages/NotFound'
import { RuleEditor } from './pages/settings/rules/RuleEditor'
import { SettingsHome, SettingsLayout, SettingsPage } from './pages/settings/Settings'

// Excalidraw is large: load it only when a drawing is opened.
const CanvasEditor = lazy(() => import('./pages/canvas/CanvasEditor'))

export function App() {
  const me = useMe()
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
        <Route path="tickets" element={<Tickets />} />
        <Route path="tickets/new" element={<NewTicket />} />
        <Route path="tickets/:id" element={<TicketPage />} />
        <Route path="search" element={<SearchPage />} />
        <Route path="inbox" element={<InboxRedirect />} />
        <Route path="boards" element={<BoardsHome />} />
        <Route path="boards/:id" element={<ProjectPage />} />
        <Route path="kb/clip" element={<Clip />} />
        <Route path="kb/w/:title" element={<WikiResolve />} />
        <Route path="go/issue/:key" element={<GoIssue />} />
        <Route path="kb" element={<KBLayout />}>
          <Route index element={<KBHome />} />
          <Route path=":id" element={<KeyedPage />} />
        </Route>
        <Route path="canvas" element={<CanvasList />} />
        <Route path="canvas/:id" element={<Suspense fallback={<p className="p-6 text-sm text-zinc-500">Loading canvas…</p>}><CanvasEditor /></Suspense>} />
        <Route path="contacts" element={<Navigate to="/contacts/pipeline" replace />} />
        <Route path="contacts/:tab" element={<CRM />} />
        <Route path="settings" element={<SettingsLayout />}>
          <Route index element={<SettingsHome />} />
          <Route path="rules/new" element={<RuleEditor />} />
          <Route path="rules/:ruleId" element={<RuleEditor />} />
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
