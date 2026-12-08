// Prepares an image for upload: keeps small PNG/JPEG/GIF/WebP files as they
// are, shrinks large photos to a sensible size, and converts formats the
// server does not store (HEIC, BMP, AVIF…) when the browser can decode them.
const KEEP = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const MAX_SIDE = 2400
const SMALL = 1.5 * 1024 * 1024

export interface Prepared { blob: Blob; name: string }

function withExt(name: string, type: string) {
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[type] ?? 'img'
  return (name.replace(/\.[^.]+$/, '') || 'image') + '.' + ext
}

function encode(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((res) => canvas.toBlob(res, type, quality))
}

export async function prepareImage(file: File): Promise<Prepared> {
  const d = new Date(), p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`
  const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${stamp}.png`
  // GIFs may be animated; re-encoding would freeze them.
  if (file.type === 'image/gif') return { blob: file, name }
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(file)
  } catch {
    if (KEEP.has(file.type)) return { blob: file, name }
    throw new Error(`${file.name || 'This file'} is not an image the browser can read`)
  }
  const big = Math.max(bmp.width, bmp.height) > MAX_SIDE
  if (KEEP.has(file.type) && !big && file.size <= SMALL) { bmp.close(); return { blob: file, name } }

  const scale = big ? MAX_SIDE / Math.max(bmp.width, bmp.height) : 1
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bmp.width * scale)
  canvas.height = Math.round(bmp.height * scale)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  bmp.close()
  // Screenshots (PNG) keep crisp text as PNG unless that is still huge; photos become JPEG.
  let blob = file.type === 'image/png' ? await encode(canvas, 'image/png') : null
  if (!blob || blob.size > 4 * 1024 * 1024) {
    const webp = await encode(canvas, 'image/webp', 0.9)
    blob = webp && webp.type === 'image/webp' ? webp : await encode(canvas, 'image/jpeg', 0.86)
  }
  if (!blob) throw new Error('Could not process the image')
  return blob.size < file.size || !KEEP.has(file.type) ? { blob, name: withExt(name, blob.type) } : { blob: file, name }
}

export const isImageFile = (f: File) => f.type.startsWith('image/') || /\.(heic|heif|avif|bmp)$/i.test(f.name)
