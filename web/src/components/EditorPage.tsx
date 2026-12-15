// The one layout for create/edit pages: a breadcrumb, a header (icon, title,
// one line of help, badges) and a save bar that sticks to the bottom of the
// scroll area with the state on the left and the actions on the right.
import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { FormError } from '../auth/AuthLayout'
import { ConfirmButton } from './ConfirmButton'

export interface Crumb { label: string; to: string }

export function Crumbs({ crumbs, current }: { crumbs: Crumb[]; current?: string }) {
  return (
    <nav className="mb-4 flex min-w-0 items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
      {crumbs.map((c, i) => (
        <span key={c.to} className={`items-center gap-1 ${i === crumbs.length - 1 ? 'flex min-w-0' : 'hidden sm:flex'}`}>
          {i > 0 && <ChevronRight size={14} className="hidden shrink-0 text-zinc-300 sm:block" />}
          <Link to={c.to} className="flex min-w-0 items-center gap-0.5 hover:text-zinc-900">
            {i === crumbs.length - 1 && <ChevronLeft size={14} className="shrink-0 sm:hidden" />}<span className="truncate">{c.label}</span>
          </Link>
        </span>
      ))}
      {current && <><ChevronRight size={14} className="hidden shrink-0 text-zinc-300 sm:block" /><span className="hidden min-w-0 truncate text-zinc-700 sm:inline">{current}</span></>}
    </nav>
  )
}

export function EditorHeader({ crumbs, current, icon, iconClass = 'bg-brand-50 text-brand-600', title, subtitle, badges, actions }: {
  crumbs: Crumb[]
  current?: string
  icon?: ReactNode
  iconClass?: string
  title: ReactNode
  subtitle?: ReactNode
  badges?: ReactNode
  actions?: ReactNode
}) {
  return (
    <>
      <Crumbs crumbs={crumbs} current={current} />
      <header className="mb-6 flex items-start gap-4">
        {icon && <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${iconClass}`}>{icon}</span>}
        <div className="min-w-0 flex-1">
          <h1 className="flex flex-wrap items-center gap-2 break-words text-xl font-semibold tracking-tight md:text-2xl">{title}{badges}</h1>
          {subtitle && <p className="mt-1 text-sm text-zinc-500">{subtitle}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
    </>
  )
}

// SaveBar: put it last inside the page's padded container (px-4 md:px-8), so the
// negative margins make it full width. Pass `form` to submit a form by id, or
// `onSave` to run a function. `note` replaces the words on the left, `onDiscard`
// the Cancel of a page that keeps a draft, `action` the main button.
export function SaveBar({ note, onDiscard, action, saveClass = 'btn-primary', saveTitle, form, onSave, label, pending, pendingLabel = 'Saving…', disabled, dirty, isNew, saved, problem, cancelTo, onDelete, deleteLabel = 'Delete', deleteConfirm, deleteAriaLabel, error, extra }: {
  note?: ReactNode
  onDiscard?: () => void
  action?: ReactNode
  saveClass?: string
  saveTitle?: string
  form?: string
  onSave?: () => void
  label: ReactNode
  pending?: boolean
  pendingLabel?: string
  disabled?: boolean
  dirty?: boolean
  isNew?: boolean
  saved?: boolean
  problem?: string | null
  cancelTo: string
  onDelete?: () => void
  deleteLabel?: ReactNode
  deleteConfirm?: string
  deleteAriaLabel?: string
  error?: unknown
  extra?: ReactNode
}) {
  const nav = useNavigate()
  const state = problem
    ? <p className="mr-auto text-sm text-red-600" role="alert">{problem}</p>
    : saved && !dirty
      ? <p className="mr-auto flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />Saved</p>
      : <p className="mr-auto text-xs text-zinc-500" role="status">{note !== undefined ? note : dirty ? 'Unsaved changes' : isNew ? '' : 'No changes'}</p>
  return (
    <div className="sticky bottom-0 z-30 -mx-4 mt-6 border-t border-zinc-200 bg-white/95 backdrop-blur md:-mx-8" role="region" aria-label="Save">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 md:px-8">
        {state}
        {extra}
        {onDelete && <ConfirmButton className="btn-ghost text-red-600" onConfirm={onDelete} ariaLabel={deleteAriaLabel} confirmLabel={deleteConfirm ?? 'Click again to delete'}>{deleteLabel}</ConfirmButton>}
        {onDiscard ? <ConfirmButton className="btn-ghost" onConfirm={onDiscard} confirmLabel="Discard draft?">Discard</ConfirmButton>
          : dirty ? <ConfirmButton className="btn-ghost" onConfirm={() => nav(cancelTo)} confirmLabel="Discard changes?">Cancel</ConfirmButton>
          : <Link to={cancelTo} className="btn-ghost">Cancel</Link>}
        {action ?? <button type={form ? 'submit' : 'button'} form={form} onClick={form ? undefined : onSave} title={saveTitle} className={saveClass} disabled={disabled || pending}>{pending ? pendingLabel : label}</button>}
      </div>
      {!!error && <div className="px-4 pb-2 md:px-8"><FormError error={error} /></div>}
    </div>
  )
}
