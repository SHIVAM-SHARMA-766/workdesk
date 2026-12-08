export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

// All API calls go through here: JSON in/out, the CSRF header the server
// requires on writes, and typed errors.
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Workdesk': '1' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (res.status === 204) return undefined as T
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const e = data?.error ?? {}
    throw new ApiError(res.status, e.code ?? 'error', e.message ?? `Request failed (${res.status})`)
  }
  return data as T
}

export const get = <T,>(p: string) => api<T>('GET', p)
export const post = <T,>(p: string, b?: unknown) => api<T>('POST', p, b)
export const patch = <T,>(p: string, b?: unknown) => api<T>('PATCH', p, b)
export const del = <T,>(p: string) => api<T>('DELETE', p)
export const put = <T,>(p: string, b?: unknown) => api<T>('PUT', p, b)

// Multipart upload (the only non-JSON write the server accepts).
export async function upload<T>(path: string, file: File): Promise<T> {
  const fd = new FormData()
  fd.append('file', file)
  const res = await fetch(path, { method: 'POST', body: fd, headers: { 'X-Workdesk': '1' }, credentials: 'same-origin' })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? 'Upload failed')
  return data as T
}

// Raw binary upload (images): the body is the file itself, typed by Content-Type.
export async function uploadRaw<T>(path: string, blob: Blob, filename = ''): Promise<T> {
  const headers: Record<string, string> = { 'X-Workdesk': '1', 'Content-Type': blob.type }
  if (filename) headers['X-Filename'] = encodeURIComponent(filename)
  const res = await fetch(path, { method: 'POST', body: blob, headers, credentials: 'same-origin' })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? `Upload failed (${res.status})`)
  return data as T
}
