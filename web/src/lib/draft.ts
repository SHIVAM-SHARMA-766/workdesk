import { useState } from 'react'

// Text being written that survives its box going away (switching task,
// closing the side panel) until it is saved or the app is reloaded.
// null means nothing is being written.
const drafts = new Map<string, string>()

export function useDraft(key: string): [string | null, (v: string | null) => void] {
  const [v, setV] = useState<string | null>(() => drafts.get(key) ?? null)
  return [v, (next) => {
    if (next == null) drafts.delete(key)
    else drafts.set(key, next)
    setV(next)
  }]
}
