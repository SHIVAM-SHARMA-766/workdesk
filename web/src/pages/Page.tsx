import type { ReactNode } from 'react'

// The title row of a section's own page (Home, Reports, Boards, Settings …):
// title, one line of help, actions on the right. Pages reached from inside a
// section (new, edit, merge, history …) use EditorHeader, with a breadcrumb.
export function PageTitle({ title, about, actions, className = 'mb-6' }: { title: ReactNode; about?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <header className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 ${className}`}>
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight md:text-2xl">{title}</h1>
        {about && <p className="mt-1 max-w-xl text-sm text-zinc-500">{about}</p>}
      </div>
      {actions}
    </header>
  )
}

export function Page({ title, about, actions, children }: { title: string; about?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-5xl px-4 py-5 md:px-8 md:py-8">
      <PageTitle title={title} about={about} actions={actions} />
      {children}
    </div>
  )
}
