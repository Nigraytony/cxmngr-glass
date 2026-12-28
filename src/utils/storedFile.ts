import http from './http'

// Older attachments sit on the API server and need the person's sign-in
// (backend-api/routes/uploads.js); a plain fetch doesn't send it. Only the
// path is used, so the sign-in never goes to another host.
const STORED = /\/uploads\/((?:activities|equipment|issues|spaces|templates)\/[0-9a-f]{24}\/[\w.-]+)$/i

export function storedFilePath(url?: string | null): string | null {
  const match = STORED.exec(String(url || '').split(/[?#]/)[0])
  return match ? `/uploads/${match[1]}` : null
}

/** Load a file by its address, signed in when it is one of ours. */
export async function fetchFile(url: string, init?: RequestInit): Promise<Response> {
  const path = storedFilePath(url)
  if (!path) return fetch(url, init)
  try {
    const { data } = await http.get(path, { responseType: 'blob' })
    return new Response(data)
  } catch (e: any) {
    if (e?.response) return new Response(null, { status: e.response.status })
    throw e
  }
}
