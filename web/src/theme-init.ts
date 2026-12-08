// Runs before React renders so there is no light/dark flash. Kept as a module
// file (not inline) because the CSP forbids inline scripts.
const saved = localStorage.getItem('theme')
const dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
document.documentElement.classList.toggle('dark', dark)
