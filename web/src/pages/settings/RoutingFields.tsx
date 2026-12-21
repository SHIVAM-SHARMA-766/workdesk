import { useQuery } from '@tanstack/react-query'
import { get } from '../../lib/api'
import { personName, useTeam, useTeams } from '../../lib/team'
import type { Mailbox, Routing, Tag, TicketGroup } from '../../lib/types'
import { PRIORITIES, PRIORITY_LABEL, useGroups } from '../tickets/shared'
import { TagPicker } from '../tickets/TagPicker'

export const NO_ROUTING: Routing = { group_id: null, priority: '', assign: '', tag_ids: [] }
export const sameRouting = (a: Routing, b: Routing) =>
  a.group_id === b.group_id && a.priority === b.priority && a.assign === b.assign && a.tag_ids.join() === b.tag_ids.join()
export const hasRouting = (r: Routing) => !sameRouting(r, NO_ROUTING)

const useTags = () => useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') }).data?.items ?? []

// Where new tickets of one address go besides its client. On an alias
// (`inherit`) an empty value follows the mailbox.
export function RoutingFields({ id, value: r, onChange, clientId, inherit, sameClient = true }: {
  id: string; value: Routing; onChange: (r: Routing) => void
  clientId: number // 0 = a client made with the mailbox: no groups yet
  inherit?: boolean; sameClient?: boolean
}) {
  const groups = (useGroups().data?.items ?? []).filter((g) => g.project_id === clientId)
  const { people } = useTeam()
  const teams = useTeams().data ?? []
  const tags = useTags()
  const put = (p: Partial<Routing>) => onChange({ ...r, ...p })
  const target = Number(r.assign.slice(1))
  const known = !r.assign || r.assign === 'none' || (r.assign[0] === 't' ? teams.some((t) => t.id === target) : people.some((p) => p.id === target))
  const person = r.assign[0] === 'u' ? people.find((p) => p.id === target) : undefined
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div>
        <label className="label" htmlFor={`${id}-group`}>Group</label>
        <select id={`${id}-group`} className="input" value={r.group_id ?? ''} disabled={groups.length === 0 && r.group_id == null} onChange={(e) => put({ group_id: Number(e.target.value) || null })}>
          <option value="">{inherit && sameClient ? 'Same as the mailbox' : groups.length === 0 ? 'This client has no groups' : 'Ungrouped'}</option>
          {r.group_id != null && !groups.some((g) => g.id === r.group_id) && <option value={r.group_id}>A group of another client, or deleted</option>}
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </div>
      <div>
        <label className="label" htmlFor={`${id}-priority`}>Priority</label>
        <select id={`${id}-priority`} className="input" value={r.priority} onChange={(e) => put({ priority: e.target.value as Routing['priority'] })}>
          <option value="">{inherit ? 'Same as the mailbox' : 'Normal'}</option>
          {PRIORITIES.filter((p) => inherit || p !== 'normal').map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
        </select>
      </div>
      <div>
        <label className="label" htmlFor={`${id}-assign`}>Give to</label>
        <select id={`${id}-assign`} className="input" value={r.assign} onChange={(e) => put({ assign: e.target.value })}>
          <option value="">{inherit ? 'Same as the mailbox' : 'Nobody in particular'}</option>
          {inherit && <option value="none">Nobody in particular</option>}
          {!known && <option value={r.assign}>Someone no longer here</option>}
          {teams.length > 0 && <optgroup label="A team, in turn">{teams.map((t) => <option key={t.id} value={`t${t.id}`}>{t.name}</option>)}</optgroup>}
          <optgroup label="One person">{people.map((p) => <option key={p.id} value={`u${p.id}`}>{personName(p)}</option>)}</optgroup>
        </select>
        {person?.away && <p className="mt-1 text-xs text-amber-700">{personName(person)} is away: until then new tickets stay unassigned.</p>}
      </div>
      <div>
        <p className="label">Tags</p>
        <div className="flex min-h-9 flex-wrap items-center gap-1.5">
          {tags.filter((g) => r.tag_ids.includes(g.id)).map((g) => (
            <span key={g.id} className="inline-flex items-center gap-1 rounded-full py-0.5 pl-2 pr-1 text-xs text-white" style={{ background: g.color }}>
              {g.name}<button type="button" className="rounded-full px-1 hover:bg-black/20" onClick={() => put({ tag_ids: r.tag_ids.filter((x) => x !== g.id) })} aria-label={`Remove tag ${g.name}`}>×</button>
            </span>
          ))}
          <TagPicker all={tags} picked={r.tag_ids} onChange={(tag_ids) => put({ tag_ids })} />
        </div>
        {inherit && <p className="mt-1 text-xs text-zinc-500">Added to the mailbox’s own tags.</p>}
      </div>
    </div>
  )
}

// A routing in a few words: "Billing, High, Support team in turn, 2 tags".
export function useRoutingText(): (r: Routing) => string {
  const groups = useGroups().data?.items ?? []
  const { people } = useTeam()
  const teams = useTeams().data ?? []
  return (r) => {
    const target = Number(r.assign.slice(1))
    const who = people.find((p) => p.id === target)
    return [
      groups.find((g) => g.id === r.group_id)?.name,
      r.priority && `${PRIORITY_LABEL[r.priority]} priority`,
      r.assign === 'none' ? 'nobody in particular' : r.assign[0] === 't' ? teams.find((t) => t.id === target) && `${teams.find((t) => t.id === target)!.name} in turn` : r.assign && who && `to ${personName(who)}`,
      r.tag_ids.length > 0 && `${r.tag_ids.length} tag${r.tag_ids.length === 1 ? '' : 's'}`,
    ].filter(Boolean).join(', ')
  }
}

// The group a new ticket lands in when the agent does not choose a place.
export function defaultGroup(box: Mailbox | undefined, from: string, groups: TicketGroup[]): TicketGroup | undefined {
  if (!box) return undefined
  const alias = box.aliases.find((a) => a.email === from)
  const client = alias?.project_id ?? box.project_id
  const id = alias?.routing.group_id ?? (client === box.project_id ? box.routing.group_id : null)
  return groups.find((g) => g.id === id && g.project_id === client)
}
