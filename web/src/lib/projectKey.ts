// Suggests a project key from its name ("Job Hunt 2027" -> "JH2"), skipping
// keys already in use by adding a number (JH2 -> JH22 -> JH23…).
export function suggestKey(name: string, taken: Iterable<string> = []): string {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, '').split(/\s+/).filter(Boolean)
  let base = words.length > 1 ? words.map((w) => w[0]).join('') : (words[0] ?? '').slice(0, 4)
  base = base.replace(/^[0-9]+/, '').slice(0, 8)
  if (!base) return ''
  if (base.length < 2) base += 'X'
  const used = new Set([...taken].map((k) => k.toUpperCase()))
  if (!used.has(base)) return base
  for (let i = 2; i < 1000; i++) if (!used.has(base + i)) return (base + i).slice(0, 10)
  return base
}
