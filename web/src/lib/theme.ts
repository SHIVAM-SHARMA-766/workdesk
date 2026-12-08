import { useSyncExternalStore } from 'react'

// One theme store for the whole app, so the sidebar toggle and the Appearance
// settings page always agree. "system" follows the OS and is the default;
// theme-init.ts applies the same rule before React renders.
export type ThemeMode = 'light' | 'dark' | 'system'

const media = matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

function readMode(): ThemeMode {
  const v = localStorage.getItem('theme')
  return v === 'light' || v === 'dark' ? v : 'system'
}
function apply() {
  const mode = readMode()
  const dark = mode === 'dark' || (mode === 'system' && media.matches)
  document.documentElement.classList.toggle('dark', dark)
  listeners.forEach((l) => l())
}
media.addEventListener('change', () => { if (readMode() === 'system') apply() })

export function setThemeMode(mode: ThemeMode) {
  if (mode === 'system') localStorage.removeItem('theme')
  else localStorage.setItem('theme', mode)
  apply()
}

function subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l) } }
const snapshot = () => `${readMode()}|${document.documentElement.classList.contains('dark')}`

export function useTheme() {
  const [mode, darkStr] = useSyncExternalStore(subscribe, snapshot).split('|')
  const dark = darkStr === 'true'
  return {
    mode: mode as ThemeMode,
    dark,
    setMode: setThemeMode,
    toggle: () => setThemeMode(dark ? 'light' : 'dark'),
  }
}
