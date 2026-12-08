// Runs before React renders so there is no light/dark flash. Kept as a module
// file (not inline) because the CSP forbids inline scripts.
const saved = localStorage.getItem('theme')
const dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
document.documentElement.classList.toggle('dark', dark)

// Excalidraw loads its fonts from EXCALIDRAW_ASSET_PATH; serve them ourselves
// (copied to /fonts at build) instead of a CDN the CSP would block.
;(window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = '/'

// Excalidraw always appends a CDN fallback (esm.sh) to each font's src list.
// Fonts are self-hosted, and the CSP would block the CDN anyway, so keep only
// same-origin / data: sources. Nothing leaves the origin and nothing is logged
// as a CSP violation.
{
  const Native = window.FontFace
  const sameOrigin = (part: string) => {
    const m = /url\(\s*['"]?([^'")]+)/.exec(part)
    if (!m) return true // local(...) and similar
    const u = m[1]
    return u.startsWith('data:') || u.startsWith('/') || u.startsWith('./') || u.startsWith(window.location.origin)
  }
  class SelfHostedFontFace extends Native {
    constructor(family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
      if (typeof source === 'string' && source.includes('url(')) {
        const kept = source.split(/,\s*(?=(?:url|local)\()/).filter(sameOrigin)
        if (kept.length) source = kept.join(', ')
      }
      super(family, source, descriptors)
    }
  }
  window.FontFace = SelfHostedFontFace
}
