// Shortcuts are written once as “Ctrl+Enter” and shown the way the person's
// own keyboard has them: ⌘ on a Mac. The handlers accept both keys anyway.
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

const MAC: Record<string, string> = { Ctrl: '⌘', Shift: '⇧', Alt: '⌥' }
const onMac = (k: string) => MAC[k] ?? k

// "Ctrl+Shift+Enter" in a sentence or a tooltip.
export const shortcut = (combo: string) => (isMac ? combo.split('+').map(onMac).join('') : combo)
// The same as separate keys, for <kbd>.
export const keyCaps = (combo: string[]) => (isMac ? combo.map(onMac) : combo)

// A phone or tablet without a keyboard: no point naming shortcuts there.
export const noKeyboard = window.matchMedia('(hover: none) and (pointer: coarse)').matches
