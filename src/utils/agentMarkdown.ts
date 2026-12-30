import { Marked, type Token } from 'marked'
import DOMPurify from 'dompurify'

export function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const marked = new Marked({
  gfm: true,
  breaks: true,
  // The Agent writes markdown, not HTML: show any raw HTML as text.
  renderer: { html: (token) => escapeHtml(token.text) },
})

// No images: replies can quote uploaded files, and a remote image would send a
// request to whoever wrote them.
const ALLOWED_TAGS = [
  'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'hr',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
]

/** An Agent reply as its parts, for drawing it somewhere other than a page. */
export function parseAgentMarkdown(text: string): Token[] {
  return marked.lexer(String(text || ''))
}

/** Render an Agent reply to safe HTML. */
export function renderAgentMarkdown(text: string): string {
  if (!text) return ''
  const html = marked.parse(String(text), { async: false }) as string
  return DOMPurify.sanitize(html, { ALLOWED_TAGS, ALLOWED_ATTR: ['href', 'start', 'align'] })
}
