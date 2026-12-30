export interface ClipboardContent { text: string; html: string }

/**
 * Copy as formatted text (Word, email, Teams) and as plain text. Call it
 * directly in the click with the promise of the content: browsers refuse a copy
 * that starts only after waiting.
 */
export async function copyFormatted(content: Promise<ClipboardContent>): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
    await navigator.clipboard.writeText((await content).text)
    return
  }
  const as = (type: string, key: keyof ClipboardContent) => content.then((c) => new Blob([c[key]], { type }))
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': as('text/plain', 'text'), 'text/html': as('text/html', 'html') })])
  } catch (e) {
    await content // if the content is what failed, say so
    throw e
  }
}
