import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ImageUp, Lock, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { useRefreshMe } from '../../../auth/useMe'
import { ApiError, del, get, patch, post } from '../../../lib/api'
import { RoleDiff } from './RolesList'
import { MODULES, roleLabel, useAccess } from '../../../lib/access'
import type { Mailbox, NotifyEvent, NotifyPrefs } from '../../../lib/types'
import { AvailabilityPanel } from '../../../components/Availability'
import { browserZone, LOCALES } from '../../../lib/format'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { logoURL } from '../../../components/Brand'
import { MailFrame } from '../../tickets/Conversation'

interface AppSettings { org_name: string; system_mailbox_id: number; journal_enabled: boolean; canvas_enabled: boolean; clipper_enabled: boolean; load_remote_images: boolean; locale: string; timezone: string; system_from_name: string; logo: string }
type ModuleKey = 'canvas_enabled' | 'journal_enabled' | 'clipper_enabled'
type ModuleSwitches = Record<ModuleKey, boolean>
const OPTIONAL: { key: ModuleKey; label: string; text: string }[] = [
  { key: 'canvas_enabled', label: 'Canvas', text: 'Drawings and architecture diagrams, with shapes, auto-layout and draw.io import.' },
  { key: 'journal_enabled', label: 'Journal', text: 'A private daily log in Knowledge, for people given the Journal module in Agents.' },
  { key: 'clipper_enabled', label: 'Web clipper', text: 'A bookmark that saves a web page, or the text you selected, into Knowledge.' },
]
const switchesOf = (d: AppSettings): ModuleSwitches => ({ canvas_enabled: d.canvas_enabled, journal_enabled: d.journal_enabled, clipper_enabled: d.clipper_enabled })

function Saved({ show }: { show: boolean }) {
  return show ? <span className="flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />Saved</span> : null
}

// Every IANA zone the browser knows, labelled with its current UTC offset.
const ZONES: [string, string][] = (() => {
  const all: string[] = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? ['UTC', 'Asia/Kolkata', 'Europe/London', 'America/New_York']
  const now = new Date()
  return all.map((z) => {
    let off = ''
    try { off = new Intl.DateTimeFormat('en', { timeZone: z, timeZoneName: 'shortOffset' }).formatToParts(now).find((p) => p.type === 'timeZoneName')?.value ?? '' } catch { /* old browser */ }
    return [z, `${z.replace(/_/g, ' ')}${off ? ` (${off})` : ''}`] as [string, string]
  })
})()

// The company logo: saved as soon as it is picked (no Save button), shown in
// the sidebar, the phone header and on the sign-in page.
function LogoCard({ current, orgName }: { current: string; orgName: string }) {
  const qc = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [problem, setProblem] = useState('')
  const done = (d: AppSettings) => { qc.setQueryData(['settings'], d); qc.invalidateQueries({ queryKey: ['branding'] }); setProblem('') }
  const upload = useMutation({
    mutationFn: async (f: File) => {
      const r = await fetch('/api/settings/logo', { method: 'PUT', body: f, credentials: 'same-origin', headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-Workdesk': '1' } })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new ApiError(r.status, body?.error?.code ?? 'error', body?.error?.message ?? 'Upload failed.')
      return body as AppSettings
    },
    onSuccess: done,
  })
  const remove = useMutation({ mutationFn: () => del<AppSettings>('/api/settings/logo'), onSuccess: done })
  const pick = (f?: File) => {
    if (!f) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(f.type)) { setProblem('Use a PNG, JPEG or WebP image.'); return }
    if (f.size > 512 * 1024) { setProblem('The logo must be at most 512 KB.'); return }
    upload.mutate(f)
  }
  return (
    <section className="card p-5" aria-labelledby="logo-h">
      <h3 id="logo-h" className="text-sm font-semibold">Logo</h3>
      <p className="mt-0.5 text-xs text-zinc-500">Shown in the sidebar, the phone header and on the sign-in page. A square PNG, JPEG or WebP works best (at most 512 KB).</p>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2.5 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2" aria-label="Preview">
          <img src={current ? logoURL(current) : '/favicon.svg'} alt={current ? 'Current logo' : 'No logo yet'} className="h-7 w-7 rounded object-contain" />
          <span className="max-w-48 truncate text-[15px] font-semibold tracking-tight">{orgName}</span>
        </div>
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label="Logo file" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} />
        <button type="button" className="btn-ghost border border-zinc-200" disabled={upload.isPending} onClick={() => input.current?.click()}>
          <ImageUp size={14} />{upload.isPending ? 'Uploading…' : current ? 'Replace logo' : 'Upload logo'}
        </button>
        {current && (
          <ConfirmButton className="btn-ghost text-red-600" disabled={remove.isPending} onConfirm={() => remove.mutate()} confirmLabel="Remove the logo?"><Trash2 size={14} />Remove</ConfirmButton>
        )}
      </div>
      {problem && <p className="mt-2 text-sm text-red-600" role="alert">{problem}</p>}
      <FormError error={upload.error ?? remove.error} />
    </section>
  )
}

let lastOrgSave = 0

// Settings → Organisation: company name, the mailbox that sends workspace
// mail, and workspace-wide switches.
export function OrganisationSection() {
  const qc = useQueryClient()
  const st = useQuery({ queryKey: ['settings'], queryFn: () => get<AppSettings>('/api/settings') })
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const [name, setName] = useState('')
  const [mailbox, setMailbox] = useState(0)
  const [locale, setLoc] = useState('')
  const [zone, setZone] = useState('')
  const [fromName, setFromName] = useState('')
  const [mods, setMods] = useState<ModuleSwitches>({ canvas_enabled: false, journal_enabled: false, clipper_enabled: false })
  const refreshMe = useRefreshMe()
  // A new date format or time zone redraws the page; the "Saved" note survives it.
  const [saved, setSaved] = useState(() => Date.now() - lastOrgSave < 2500)
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(false), 2500 - Math.max(0, Date.now() - lastOrgSave)); return () => clearTimeout(t) }, [saved])
  // Fill the fields once, when the settings first arrive. A later refetch
  // (window focus, another tab saving) must not wipe what is being typed;
  // after a save the fields already match what was saved.
  const filled = useRef(false)
  useEffect(() => {
    if (!st.data || filled.current) return
    filled.current = true
    setName(st.data.org_name); setMailbox(st.data.system_mailbox_id); setLoc(st.data.locale ?? ''); setZone(st.data.timezone ?? ''); setFromName(st.data.system_from_name ?? ''); setMods(switchesOf(st.data))
  }, [st.data])
  const save = useMutation({
    mutationFn: () => patch<AppSettings>('/api/settings', { org_name: name.trim(), system_mailbox_id: mailbox, locale, timezone: zone, system_from_name: fromName.trim(), ...mods }),
    // Switching a module changes what everyone can open: reload access and nav.
    onSuccess: (d) => { qc.setQueryData(['settings'], d); qc.invalidateQueries({ queryKey: ['branding'] }); refreshMe(); lastOrgSave = Date.now(); setSaved(true) },
  })
  const dirty = !!st.data && (name.trim() !== st.data.org_name || mailbox !== st.data.system_mailbox_id || locale !== (st.data.locale ?? '') || zone !== (st.data.timezone ?? '') || fromName.trim() !== (st.data.system_from_name ?? '') || OPTIONAL.some((m) => mods[m.key] !== st.data[m.key]))
  const list = mbs.data?.items ?? []
  const effective = list.find((m) => m.id === mailbox) ?? list[0]

  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <fieldset disabled={!st.data} className="min-w-0 space-y-5">
      <section className="card space-y-4 p-5">
        <div>
          <label className="label" htmlFor="org-name">Company name</label>
          <input id="org-name" className="input max-w-md" maxLength={80} placeholder="e.g. dev2ops" value={name} onChange={(e) => setName(e.target.value)} />
          <p className="mt-1 text-xs text-zinc-500">Shown at the top of the sidebar and in invitation and password emails.</p>
        </div>
        <div>
          <label className="label" htmlFor="org-mailbox">Primary mailbox</label>
          <select id="org-mailbox" className="input max-w-md" value={mailbox} onChange={(e) => setMailbox(Number(e.target.value))} disabled={!list.length}>
            <option value={0}>{list[0] ? `First connected (${list[0].email})` : 'No mailbox connected'}</option>
            {list.map((m) => <option key={m.id} value={m.id}>{m.display_name ? `${m.display_name} <${m.email}>` : m.email}</option>)}
          </select>
          <p className="mt-1 text-xs text-zinc-500">
            {effective ? <>Invitations and password resets are sent from <span className="font-medium text-zinc-700">{effective.email}</span>. They are not saved as tickets.</> : <>Connect a mailbox in <Link to="/settings/mailboxes" className="text-brand-600 hover:underline">Mailboxes</Link> so workdesk can send invitations.</>}
          </p>
        </div>
        <div>
          <label className="label" htmlFor="org-from">Sender name for workspace mail</label>
          <input id="org-from" className="input max-w-md" maxLength={80} placeholder={name.trim() || effective?.display_name || 'e.g. dev2ops'} value={fromName}
            onChange={(e) => setFromName(e.target.value.replace(/["<>\r\n]/g, ''))} />
          <p className="mt-1 text-xs text-zinc-500">
            {effective ? <>Invitations, password resets and notification emails arrive as <span className="font-medium text-zinc-700">{fromName.trim() || name.trim() || effective.display_name || effective.email} &lt;{effective.email}&gt;</span>. Empty uses the company name. Replies to customers keep each mailbox's own name.</> : 'Shown as the sender of invitations, password resets and notification emails.'}
          </p>
        </div>
        <div>
          <label className="label" htmlFor="org-zone">Time zone</label>
          <div className="flex max-w-md flex-wrap items-center gap-2">
            <select id="org-zone" className="input min-w-0 flex-1" value={zone} onChange={(e) => setZone(e.target.value)}>
              <option value="">Not set (each browser's own)</option>
              {ZONES.map(([z, label]) => <option key={z} value={z}>{label}</option>)}
            </select>
            {zone !== browserZone() && <button type="button" className="btn-ghost shrink-0 border border-zinc-200 text-xs" onClick={() => setZone(browserZone())}>Use mine ({browserZone().replace(/_/g, ' ')})</button>}
          </div>
          <p className="mt-1 text-xs text-zinc-500">Where a day starts and ends for everyone: report days, created-date filters, the audit log, dates in workspace mail and new business hours. Times still show in each person's own zone.</p>
        </div>
        <div>
          <label className="label" htmlFor="org-locale">Date format</label>
          <select id="org-locale" className="input max-w-md" value={locale} onChange={(e) => setLoc(e.target.value)}>
            {LOCALES.map(([v, l]) => <option key={v} value={v}>{l}{v ? ` · ${new Date(2026, 11, 14, 15, 30).toLocaleString(v, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}</option>)}
          </select>
          <p className="mt-1 text-xs text-zinc-500">How dates, times and numbers look for everyone, e.g. {new Date(2026, 11, 14, 15, 30).toLocaleString(locale || undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })} and {(1234567.5).toLocaleString(locale || undefined)}. Browser default lets each person's browser decide.</p>
        </div>
      </section>

      <LogoCard current={st.data?.logo ?? ''} orgName={name.trim() || 'workdesk'} />

      <section className="card p-5">
        <h3 className="text-sm font-semibold">Modules</h3>
        <p className="mt-0.5 text-xs text-zinc-500">Tickets, Contacts, Knowledge base, Reports and Boards are always on. These are extras; switching one off hides it from everyone and keeps what was made in it.</p>
        <div className="mt-3 divide-y divide-zinc-100">
          {OPTIONAL.map((m) => (
            <label key={m.key} className="flex cursor-pointer items-start justify-between gap-4 py-2.5">
              <span>
                <span className="block text-sm">{m.label}</span>
                <span className="block text-xs text-zinc-500">{m.text}</span>
              </span>
              <input type="checkbox" role="switch" className="peer sr-only" checked={mods[m.key]} onChange={(e) => setMods({ ...mods, [m.key]: e.target.checked })} aria-label={m.label} />
              <span className="relative mt-0.5 h-5 w-9 shrink-0 rounded-full bg-zinc-300 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-brand-600 peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/40" />
            </label>
          ))}
        </div>
      </section>

      <FormError error={save.error ?? st.error} />
      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={!dirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save changes'}</button>
        <Saved show={saved} />
      </div>
      </fieldset>
    </form>
  )
}

// Settings → Profile: your own name, role and what you can open.
export function ProfileSection() {
  const { user } = useAccess()
  const refresh = useRefreshMe()
  const [name, setName] = useState(user?.name ?? '')
  const [saved, setSaved] = useState(false)
  useEffect(() => { setName(user?.name ?? '') }, [user?.name])
  const save = useMutation({
    mutationFn: () => patch('/api/auth/profile', { name: name.trim() }),
    onSuccess: () => { refresh(); setSaved(true); setTimeout(() => setSaved(false), 2500) },
  })
  if (!user) return null
  return (
    <div className="space-y-5">
      <form className="card space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="pf-name">Your name</label>
            <input id="pf-name" className="input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="pf-email">Email</label>
            <input id="pf-email" className="input bg-zinc-50 text-zinc-600" readOnly value={user.email} />
          </div>
        </div>
        <FormError error={save.error} />
        <div className="flex items-center gap-3">
          <button className="btn-primary" disabled={save.isPending || !name.trim() || name.trim() === user.name}>{save.isPending ? 'Saving…' : 'Save'}</button>
          <Saved show={saved} />
        </div>
      </form>
      {user.modules.includes('tickets') && user.role !== 'viewer' && <SignatureCard />}
      <section className="card p-5" aria-label="Availability">
        <h3 className="mb-3 text-sm font-semibold">Availability</h3>
        <AvailabilityPanel away={user.away} until={user.away_until} note={user.away_note} />
      </section>
      <NotifySwitch />
      <NotifyPrefsCard />
      <section className="card p-5 text-sm">
        <h3 className="font-semibold">Role and access</h3>
        <p className="mt-2"><span className="text-zinc-500">Role:</span> {roleLabel(user)}</p>
        {user.role_id !== null && <div className="mt-1.5 space-y-0.5"><RoleDiff role={{ base: user.role === 'viewer' ? 'viewer' : 'agent', permissions: user.permissions }} /></div>}
        <p className="mt-1 text-zinc-500">You can open:</p>
        <ul className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2" aria-label="What you can open">
          {MODULES.filter((m) => user.modules.includes(m.key)).map((m) => (
            <li key={m.key} className="flex items-start gap-2"><Check size={15} className="mt-0.5 shrink-0 text-emerald-600" /><span>{m.label}<span className="block text-xs text-zinc-500">{m.hint}</span></span></li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-zinc-500">Only an admin can change your role or access. Password and two-factor live in <Link to="/settings/security" className="text-brand-600 hover:underline">Security</Link>.</p>
      </section>
    </div>
  )
}

// Your own email signature, with the end of an email as a customer sees it
// from the mailbox picked.
function SignatureCard() {
  const { user } = useAccess()
  const refresh = useRefreshMe()
  const qc = useQueryClient()
  const [sig, setSig] = useState(user?.signature ?? '')
  const [saved, setSaved] = useState(false)
  const [mailboxId, setMailboxId] = useState(0)
  useEffect(() => { setSig(user?.signature ?? '') }, [user?.signature])
  const boxes = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const list = boxes.data?.items ?? []
  const box = list.find((m) => m.id === mailboxId) ?? list[0]
  // Preview what is typed, a moment after typing stops.
  const [shown, setShown] = useState(sig)
  useEffect(() => { const t = setTimeout(() => setShown(sig), 400); return () => clearTimeout(t) }, [sig])
  const preview = useQuery({
    queryKey: ['signature-preview', shown, box?.id ?? 0],
    queryFn: () => post<{ html: string }>('/api/tickets/mail-preview', { body: 'Thanks for waiting, your refund is on its way.', mailbox_id: box?.id ?? 0, own_signature: shown }),
    placeholderData: (prev) => prev,
  })
  const save = useMutation({
    mutationFn: () => patch('/api/auth/profile', { signature: sig }),
    onSuccess: () => { refresh(); qc.invalidateQueries({ queryKey: ['mail-preview'] }); setSaved(true); setTimeout(() => setSaved(false), 2500) },
  })
  if (!user) return null
  const dirty = sig.trim() !== (user.signature ?? '').trim()
  return (
    <form className="card space-y-4 p-5" aria-label="Email signature" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <div>
        <h3 className="text-sm font-semibold">Email signature</h3>
        <p className="mt-0.5 text-xs text-zinc-500">Goes under the replies, new emails and forwards you send, above the mailbox signature. Automatic emails leave it out.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <label className="label" htmlFor="pf-sig">Your signature</label>
          <textarea id="pf-sig" className="input min-h-32" maxLength={2000} value={sig} onChange={(e) => { setSaved(false); setSig(e.target.value) }}
            placeholder={`${user.name || 'Your name'}\nCustomer success · +91 98765 43210`} />
          <p className="mt-1 text-xs text-zinc-500">Plain text. {sig.length > 1800 ? `${2000 - sig.length} characters left.` : 'Leave it empty to send the mailbox signature only.'}</p>
        </div>
        <div className="min-w-0">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="label mb-0">Preview</span>
            {list.length > 1 && (
              <select className="input h-8 w-auto max-w-[60%] py-0 text-xs" aria-label="Preview from mailbox" value={box?.id ?? 0} onChange={(e) => setMailboxId(Number(e.target.value))}>
                {list.map((m) => <option key={m.id} value={m.id}>{m.display_name || m.email}</option>)}
              </select>
            )}
          </div>
          <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white" data-testid="signature-preview">
            {preview.data ? <MailFrame html={preview.data.html} /> : <p className="px-3 py-6 text-sm text-zinc-500">{preview.isError ? 'Could not load the preview.' : 'Loading preview…'}</p>}
          </div>
          {box && !box.agent_signatures && <p className="mt-1 text-xs text-amber-700">{box.display_name || box.email} sends its own signature only; an admin turned personal signatures off there.</p>}
        </div>
      </div>
      <FormError error={save.error} />
      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={save.isPending || !dirty}>{save.isPending ? 'Saving…' : 'Save signature'}</button>
        <Saved show={saved} />
      </div>
    </form>
  )
}

// Your own email notifications switch (saved at once).
function NotifySwitch() {
  const { user } = useAccess()
  const refresh = useRefreshMe()
  const save = useMutation({ mutationFn: (on: boolean) => patch('/api/auth/profile', { notify_email: on }), onSuccess: () => refresh() })
  if (!user) return null
  const on = save.isPending ? !!save.variables : user.notify_email
  return (
    <section className="card p-5">
      <label className="flex cursor-pointer items-start justify-between gap-4">
        <span>
          <span className="block text-sm font-semibold">Email notifications</span>
          <span className="mt-0.5 block text-xs text-zinc-500">The main switch for email to {user.email}. Pick which events email you below; the bell shows the in-app ones.</span>
        </span>
        <input type="checkbox" role="switch" className="peer sr-only" checked={on} onChange={(e) => save.mutate(e.target.checked)} aria-label="Email notifications" />
        <span className="relative mt-0.5 h-5 w-9 shrink-0 rounded-full bg-zinc-300 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-brand-600 peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/40" />
      </label>
      <FormError error={save.error} />
    </section>
  )
}

// Per event: in-app and email (saved at once).
function NotifyPrefsCard() {
  const { user } = useAccess()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['notify-events'], queryFn: () => get<{ items: NotifyEvent[]; prefs: NotifyPrefs }>('/api/notifications/events') })
  const save = useMutation({
    mutationFn: (change: Record<string, Partial<Record<'app' | 'email', boolean>>>) => patch('/api/auth/profile', { notify_prefs: change }),
    onMutate: (change) => { qc.setQueryData(['notify-events'], (old: { items: NotifyEvent[]; prefs: NotifyPrefs } | undefined) => old && { ...old, prefs: Object.fromEntries(Object.entries(old.prefs).map(([k, v]) => [k, { ...v, ...change[k] }])) }) },
    onSettled: () => qc.invalidateQueries({ queryKey: ['notify-events'] }),
  })
  // /settings/profile#notifications (linked from the Notifications page)
  // scrolls here once the table has loaded.
  const loaded = !!q.data
  useEffect(() => { if (loaded && window.location.hash === '#notifications') document.getElementById('notifications')?.scrollIntoView({ block: 'start' }) }, [loaded])
  if (!user || !q.data) return null
  const prefs = q.data.prefs
  const flip = (key: string, ch: 'app' | 'email') => save.mutate({ [key]: { [ch]: !prefs[key][ch] } })
  // The rows where this person chose otherwise than the workspace default.
  const own = q.data.items.filter((e) => prefs[e.key].app !== e.app || prefs[e.key].email !== e.email)
  const locked = q.data.items.some((e) => e.app_locked || e.email_locked)
  const follow = () => save.mutate(Object.fromEntries(own.map((e) => [e.key, { app: e.app, email: e.email }])))
  const box = (e: NotifyEvent, ch: 'app' | 'email') => {
    const lock = e[`${ch}_locked`], name = `${e.label}: ${ch === 'app' ? 'in-app' : 'email'}`
    return (
      <span className="relative inline-flex" title={lock ? 'Set for everyone by an admin' : undefined}>
        <input type="checkbox" checked={prefs[e.key][ch]} disabled={lock || (ch === 'email' && !user.notify_email)} onChange={() => flip(e.key, ch)} aria-label={lock ? `${name}, set for everyone by an admin` : name} />
        {lock && <Lock size={11} className="absolute -right-4 top-1/2 -translate-y-1/2 text-zinc-400" />}
      </span>
    )
  }
  return (
    <section id="notifications" className="card scroll-mt-4 overflow-hidden" aria-label="Notification preferences">
      <div className="p-5 pb-3">
        <h3 className="text-sm font-semibold">What to tell me about</h3>
        <p className="mt-0.5 text-xs text-zinc-500">Turn both off to hear nothing about an event.{!user.notify_email && ' Email is off above, so no event emails you.'}</p>
      </div>
      <table className="w-full text-sm">
        <thead className="bg-zinc-50 text-[11px] uppercase tracking-wide text-zinc-500">
          <tr><th className="px-5 py-2 text-left font-semibold">Event</th><th className="w-20 px-2 text-center font-semibold">In-app</th><th className="w-20 px-2 text-center font-semibold">Email</th></tr>
        </thead>
        <tbody>
          {q.data.items.map((e) => (
            <tr key={e.key} className="border-t border-zinc-100" data-event={e.key}>
              <td className="px-5 py-2.5"><span className="block font-medium text-zinc-800">{e.label}</span><span className="block text-xs text-zinc-500">{e.hint}</span></td>
              <td className="text-center">{box(e, 'app')}</td>
              <td className="text-center">{box(e, 'email')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {(locked || own.length > 0) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500">
          {locked && <span className="inline-flex items-center gap-1.5"><Lock size={11} />Set for everyone by an admin.</span>}
          {own.length > 0 && <button type="button" className="ml-auto font-medium text-brand-700 hover:underline" disabled={save.isPending} onClick={follow}>Go back to the workspace defaults</button>}
        </div>
      )}
      {save.error && <div className="px-5 pb-4"><FormError error={save.error} /></div>}
    </section>
  )
}
