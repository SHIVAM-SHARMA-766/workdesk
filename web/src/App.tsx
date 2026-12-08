import { Route, Routes } from 'react-router-dom'
import { Shell } from './app/Shell'
import { LoginPage } from './auth/LoginPage'
import { MfaPage } from './auth/MfaPage'
import { TotpSetupPage } from './auth/TotpSetupPage'
import { useMe } from './auth/useMe'
import { Home } from './pages/Home'
import { Placeholder } from './pages/Placeholder'
import { Settings } from './pages/Settings'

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
        <Route path="inbox/*" element={<Placeholder title="Inbox" phase={1} blurb="Four Gmail inboxes turned into tickets, with threaded replies from here." />} />
        <Route path="boards/*" element={<Placeholder title="Boards" phase={2} blurb="Projects, Kanban, sprints and time tracking." />} />
        <Route path="kb/*" element={<Placeholder title="Knowledge" phase={3} blurb="Wiki pages with backlinks, templates and a daily log." />} />
        <Route path="canvas/*" element={<Placeholder title="Canvas" phase={4} blurb="Excalidraw-based sketches and clean diagrams with draw.io features." />} />
        <Route path="contacts/*" element={<Placeholder title="Contacts" phase={5} blurb="Contacts, interview pipeline, question bank and offers." />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<Placeholder title="Not found" phase={0} blurb="This page does not exist." />} />
      </Route>
    </Routes>
  )
}
