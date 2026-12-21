// /kb/:id/public — put an article on the public help centre, update its public
// copy, or take it off. The public sees a copy, so edits stay with the team
// until someone updates it.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, ExternalLink, Globe } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { EditorHeader } from '../../components/EditorPage'
import { useAccess } from '../../lib/access'
import { del, get, put } from '../../lib/api'
import { ago, fmtNum, fullTime } from '../../lib/format'
import type { KBPageDetail, PublicArticle } from '../../lib/types'

export function usePublicArticle(pageId: number) {
  const qc = useQueryClient()
  const done = () => { for (const k of ['kb-page', 'kb-tree', 'kb-articles']) qc.invalidateQueries({ queryKey: [k] }) }
  return {
    publish: useMutation({ mutationFn: (version: number) => put<PublicArticle>(`/api/kb/pages/${pageId}/public`, { version }), onSuccess: done, onError: done }),
    withdraw: useMutation({ mutationFn: () => del(`/api/kb/pages/${pageId}/public`), onSuccess: done, onError: done }),
  }
}

export function PublicPage() {
  const pageId = Number(useParams().id)
  const { isAdmin, allows } = useAccess()
  const canPublish = allows('publish')
  const detail = useQuery({ queryKey: ['kb-page', pageId], queryFn: () => get<KBPageDetail>(`/api/kb/pages/${pageId}`) })
  const site = useQuery({ queryKey: ['settings'], queryFn: () => get<{ help_centre_enabled: boolean }>('/api/settings') })
  const { publish, withdraw } = usePublicArticle(pageId)
  const [copied, setCopied] = useState(false)
  const d = detail.data
  if (detail.isError) return <div className="p-8"><FormError error={detail.error} /></div>
  if (!d || !site.data) return <p className="p-8 text-sm text-zinc-500">{site.isError ? <FormError error={site.error} /> : 'Loading…'}</p>
  const a = d.public
  const on = site.data.help_centre_enabled
  const article = d.space.kind === 'normal'
  const copy = async (url: string) => { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500) }
  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-5 md:px-8 md:py-8">
      <EditorHeader crumbs={[{ label: 'Knowledge base', to: '/kb' }, { label: d.page.title, to: `/kb/${pageId}` }]} current="Public page" icon={<Globe size={22} />} title="Public page" />
      <p className="text-sm text-zinc-500">A public article is on your help centre for anyone to read, find in search engines and link to. No sign-in, and the link does not expire.</p>

      {!on && (
        <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="help-off">
          The public help centre is off{a ? ', so nobody outside can open this article' : ''}. {isAdmin ? <Link className="font-medium underline" to="/settings/help-centre">Turn it on in Settings</Link> : 'An admin can turn it on in Settings.'}
        </p>
      )}

      {a ? (
        <section className="card mt-4 p-5" data-testid="public-card">
          <div className="flex gap-2">
            <input className="input min-w-0 font-mono text-xs" readOnly value={a.url} aria-label="Public address" onFocus={(e) => e.target.select()} />
            <button className="btn-ghost shrink-0 border border-zinc-200" onClick={() => copy(a.url)}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : 'Copy'}</button>
            {on && <a className="btn-ghost shrink-0 border border-zinc-200" href={new URL(a.url).pathname} target="_blank" rel="noopener"><ExternalLink size={14} />Open</a>}
          </div>
          <p className="mt-3 text-sm text-zinc-600">
            Made public <span title={fullTime(a.public_at)}>{ago(a.public_at)}</span> · {fmtNum(a.views)} view{a.views === 1 ? '' : 's'}{a.last_viewed_at && `, last ${ago(a.last_viewed_at)}`}
          </p>
          {a.stale ? (
            <div className="mt-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <p>The article changed since the public page was updated {ago(a.updated_at)}. Readers still see the earlier text.</p>
              <button className="btn-primary mt-2" disabled={!on || !canPublish || publish.isPending} onClick={() => publish.mutate(d.page.version)}>{publish.isPending ? 'Updating…' : 'Update public page'}</button>
            </div>
          ) : <p className="mt-3 flex items-center gap-1.5 text-sm text-emerald-700"><Check size={14} />The public page shows the latest text.</p>}
          {canPublish && <div className="mt-5 border-t border-zinc-100 pt-4">
            <ConfirmButton className="btn-ghost text-red-600" confirmLabel="Take it off the help centre?" onConfirm={() => withdraw.mutate()}>Stop being public</ConfirmButton>
          </div>}
        </section>
      ) : !article ? <p className="mt-4 text-sm text-zinc-600">Only knowledge base articles can be public. Move this page into a category first.</p>
        : !d.page.published_at ? <p className="mt-4 text-sm text-zinc-600">This is a draft. <Link className="text-brand-600 hover:underline" to={`/kb/${pageId}`}>Publish it</Link> first, then make it public.</p>
          : (
            <section className="card mt-4 p-5">
              <h2 className="text-sm font-semibold">What readers will see</h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-zinc-600">
                <li>This article’s title, text and images, under “{d.space.name}” with that category’s description.</li>
                <li>Links to other public articles work. Names of private articles, tickets and tasks show as plain text, so check none of them is a secret.</li>
                <li>Later edits stay with your team until you update the public page.</li>
              </ul>
              <button className="btn-primary mt-4" disabled={!on || !canPublish || publish.isPending} onClick={() => publish.mutate(d.page.version)}><Globe size={14} />{publish.isPending ? 'Making it public…' : 'Make public'}</button>
            </section>
          )}
      <FormError error={publish.error || withdraw.error} />
      {!canPublish && <p className="mt-4 text-sm text-zinc-500">Your role does not include sharing articles outside. Ask an admin if this one should change.</p>}
      {canPublish && <p className="mt-6 text-sm text-zinc-500">Only for one person? Use a <Link className="text-brand-600 hover:underline" to={`/kb/${pageId}/share`}>share link</Link> that expires.</p>}
    </div>
  )
}
