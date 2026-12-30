// An Agent chat as something to keep: text and formatted text for the
// clipboard, and the entries the PDF prints. Nothing here leaves the browser.
import type { AgentMessage } from '../stores/agent'
import { attemptedStep, stepName, summarizeSteps } from './agentSummary'
import { escapeHtml, renderAgentMarkdown } from './agentMarkdown'

const MAX_RECORDS = 24 // as in the chat

export interface ChatEntry {
  who: string
  when: string
  fromAgent: boolean
  /** Markdown from the Agent; plain text from the person. */
  text: string
  /** What the Agent changed, what failed and what it left unfinished. */
  notes: string[]
}

export interface ChatInfo { projectName: string; personName: string }

function replyNotes(m: AgentMessage): string[] {
  const notes: string[] = []
  const summary = summarizeSteps(m.toolResults)
  for (const s of summary?.failures || []) {
    notes.push(`${attemptedStep(s)} failed${stepName(s) ? ` (${stepName(s)})` : ''}: ${s.error}`)
  }
  if (summary?.headline) {
    const names = summary.records.map((r) => r.name)
    const more = names.length - MAX_RECORDS
    const list = names.slice(0, MAX_RECORDS).join(', ') + (more > 0 ? ` and ${more} more` : '')
    notes.push([summary.headline, summary.detail].filter(Boolean).join(' · ') + (list ? `: ${list}` : ''))
  }
  const open = (m.plan || []).filter((s) => s.status !== 'done').map((s) => s.title)
  if (open.length) notes.push(`Not finished: ${open.join('; ')}`)
  return notes
}

export function chatEntries(messages: AgentMessage[], personName: string): ChatEntry[] {
  return messages.filter((m) => !m.pending).map((m) => ({
    who: m.role === 'assistant' ? 'Agent' : personName || 'You',
    when: m.createdAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    fromAgent: m.role === 'assistant',
    text: m.content.trim(),
    notes: m.role === 'assistant' ? replyNotes(m) : [],
  }))
}

const chatTitle = (projectName: string) => ['Agent chat', projectName].filter(Boolean).join(' - ')

/** Links to app pages have no address of their own outside the app. */
export function appUrl(href: string): string {
  if (!href.startsWith('/')) return href
  const { origin } = window.location
  return (/^https?:/.test(origin) ? origin : 'https://app.cxma.io') + href
}

export function chatClipboard(messages: AgentMessage[], info: ChatInfo): { text: string; html: string } {
  const entries = chatEntries(messages, info.personName)
  const title = chatTitle(info.projectName)

  const text = [
    `# ${title}`,
    ...entries.map((e) => [
      `**${e.who}** (${e.when})`,
      e.fromAgent ? e.text.replace(/\]\((\/[^)\s]*)/g, (_, href) => `](${appUrl(href)}`) : e.text,
      e.notes.map((n) => `- ${n}`).join('\n'),
    ].filter(Boolean).join('\n\n')),
  ].join('\n\n')

  const html = [
    `<h2>${escapeHtml(title)}</h2>`,
    ...entries.map((e) => [
      `<p><strong>${escapeHtml(e.who)}</strong> (${escapeHtml(e.when)})</p>`,
      e.fromAgent
        ? renderAgentMarkdown(e.text)
          .replace(/href="(\/[^"]*)"/g, (_, href) => `href="${appUrl(href)}"`)
          .replace(/<table>/g, '<table border="1" cellspacing="0" cellpadding="4" style="border-collapse:collapse">')
        : `<p>${escapeHtml(e.text).replace(/\n/g, '<br>')}</p>`,
      e.notes.length ? `<ul>${e.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>` : '',
    ].join('')),
  ].join('\n')

  return { text, html }
}
