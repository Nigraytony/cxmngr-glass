import { afterEach, describe, expect, it, vi } from 'vitest'
import http from '../../src/utils/http'
import { fetchFile, storedFilePath } from '../../src/utils/storedFile'

const id = 'a'.repeat(24)

describe('stored files', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('recognises our own files on any host, and nothing else', () => {
    expect(storedFilePath(`https://old-host.net/uploads/issues/${id}/1-a.pdf?x=1`)).toBe(`/uploads/issues/${id}/1-a.pdf`)
    for (const url of ['', null, 'https://blob.example/x.pdf', 'https://example.com/uploads/report.pdf', `https://e.com/uploads/issues/${id}/a/b.pdf`]) expect(storedFilePath(url)).toBeNull()
  })

  it('loads ours signed in from the API, and others without the sign-in', async () => {
    const get = vi.spyOn(http, 'get').mockResolvedValue({ data: new Blob(['x']) } as any)
    const plain = vi.fn().mockResolvedValue(new Response('y'))
    vi.stubGlobal('fetch', plain)
    expect((await fetchFile(`https://evil.example/uploads/issues/${id}/a.pdf`)).ok).toBe(true)
    expect(get).toHaveBeenCalledWith(`/uploads/issues/${id}/a.pdf`, { responseType: 'blob' })
    expect(plain).not.toHaveBeenCalled()
    await fetchFile('https://example.com/a.pdf')
    expect(plain).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('reports a refused file as not ok', async () => {
    vi.spyOn(http, 'get').mockRejectedValue({ response: { status: 404 } })
    expect(await fetchFile(`/uploads/issues/${id}/a.pdf`)).toMatchObject({ ok: false, status: 404 })
  })
})
