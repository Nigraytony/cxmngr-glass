import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { createPinia, setActivePinia } from 'pinia'
import { PDFDocument } from 'pdf-lib'

vi.mock('../../src/utils/http', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
import http from '../../src/utils/http'
import { useAgentStore, type AgentMessage } from '../../src/stores/agent'
import { chatClipboard, chatEntries } from '../../src/utils/agentTranscript'
import { copyFormatted } from '../../src/utils/clipboard'
import { generateAgentChatPdf } from '../../src/reports/definitions/agentChat'

const step = (tool: string, name: string, over = {}) => ({
  tool, label: tool, kind: 'change' as const, success: true, recordType: 'task', detail: '', name, count: null, error: '',
  targets: [{ id: name, name, link: `/app/tasks/${name}` }], ...over,
})
const msg = (role: 'user' | 'assistant', content: string, over: Partial<AgentMessage> = {}): AgentMessage =>
  ({ id: Math.random().toString(), role, content, createdAt: new Date(2026, 11, 30, 9, 5), ...over })

const REPLY = [
  '## Open tasks', '', 'You have **two** open tasks – see [Kickoff](/app/tasks/1) and `T-102`.', '',
  '1. First step', '   - nested *detail*', '2. Second step', '', '- [x] done', '- [ ] open', '',
  '| Tag | Note |', '|---|---|', '| AHU-1 | Needs **balancing** ✅ |', '| CHWP-2 | <script>x</script> |', '',
  '```', 'code line', '```', '', '> quoted', '', '---', '', 'https://example.com/' + 'long-path/'.repeat(20), '', '🎉 That is all.',
].join('\n')
const CHAT = [
  msg('user', 'What is open?\nBe <brief>. (📎 1 file attached)'),
  msg('assistant', REPLY, {
    toolResults: [step('create_task', 'Kickoff'), step('update_task', 'Startup', { success: false, error: 'Task not found' })],
    plan: [{ title: 'Read', status: 'done' }, { title: 'Write report', status: 'pending' }],
  }),
  msg('assistant', '', { pending: true, status: 'Thinking…' }),
]

describe('copying a chat', () => {
  const { text, html } = chatClipboard(CHAT, { projectName: 'Tower <A>', personName: 'Pat Lee' })

  it('says who wrote what, and what the Agent did', () => {
    expect(text).toMatch(/^# Agent chat - Tower <A>\n\n\*\*Pat Lee\*\* \(.*2026.*\)\n\nWhat is open\?\nBe <brief>\./)
    expect(text).toContain('**Agent** (')
    expect(text).toContain('- Update task failed (Startup): Task not found\n- Created 1 task: Kickoff\n- Not finished: Write report')
    expect(text).not.toContain('Thinking')
  })

  it('keeps tables and formatting, with links that work outside the app', () => {
    expect(html).toContain('<h2>Agent chat - Tower &lt;A&gt;</h2>')
    expect(html).toContain('Be &lt;brief&gt;.')
    expect(html).toMatch(/<table border="1"[^>]*>/)
    expect(html).not.toContain('<script>')
    expect(text).toContain(`](${window.location.origin}/app/tasks/1)`)
    expect(html).toContain(`href="${window.location.origin}/app/tasks/1"`)
  })
})

describe('the clipboard', () => {
  afterEach(() => { vi.unstubAllGlobals(); delete (navigator as any).clipboard })
  const clipboard = (c: any) => Object.defineProperty(navigator, 'clipboard', { value: c, configurable: true })

  it('starts the copy in the click, before the chat has loaded', async () => {
    const write = vi.fn(async ([item]: any[]) => { await Promise.all(Object.values(item.data)) })
    clipboard({ write })
    vi.stubGlobal('ClipboardItem', class { data: any; constructor(data: any) { this.data = data } })
    let done = (_: any) => {}
    const copying = copyFormatted(new Promise((r) => { done = r }))
    expect(write).toHaveBeenCalledTimes(1)
    done({ text: 'a', html: '<p>a</p>' })
    await copying
    expect((await write.mock.calls[0][0][0].data['text/html']).type).toBe('text/html')
    await expect(copyFormatted(Promise.reject(new Error('offline')))).rejects.toThrow('offline')
  })

  it('falls back to plain text', async () => {
    const writeText = vi.fn()
    clipboard({ writeText })
    await copyFormatted(Promise.resolve({ text: 'a', html: '<p>a</p>' }))
    expect(writeText).toHaveBeenCalledWith('a')
  })
})

describe('the whole chat', () => {
  beforeEach(() => { setActivePinia(createPinia()) })
  it('asks the server only when the page shows part of it', async () => {
    const get = http.get as any
    const agent = useAgentStore()
    agent.messages = [msg('user', 'hi')]
    expect(await agent.wholeChat('p1')).toHaveLength(1)
    expect(get).not.toHaveBeenCalled()
    agent.messages = Array.from({ length: 50 }, () => msg('user', 'hi'))
    get.mockResolvedValueOnce({ data: { messages: Array.from({ length: 120 }, (_, i) => ({ _id: `m${i}`, role: 'user', content: 'x' })) } })
    expect(await agent.wholeChat('p1')).toHaveLength(120)
    expect(get).toHaveBeenCalledWith('/api/agent/history', { params: { projectId: 'p1', limit: 300 } })
    expect(agent.messages).toHaveLength(50)
  })
})

describe('the chat PDF', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (!String(url).startsWith('/fonts/')) return new Response('', { status: 404 })
      return new Response(await readFile(`public${url}`))
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('prints every part of a reply, over as many pages as it takes', async () => {
    const bytes = await generateAgentChatPdf(chatEntries(CHAT, 'Pat Lee'), { projectName: 'Tower' })
    if (process.env.PDF_OUT) await writeFile(process.env.PDF_OUT, Buffer.from(bytes))
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1)

    const long = await generateAgentChatPdf(chatEntries(Array.from({ length: 12 }, () => CHAT.slice(0, 2)).flat(), 'Pat Lee'), { projectName: 'Tower' })
    if (process.env.PDF_OUT) await writeFile(`${process.env.PDF_OUT}.long.pdf`, Buffer.from(long))
    expect((await PDFDocument.load(long)).getPageCount()).toBeGreaterThan(4)
  })
})
