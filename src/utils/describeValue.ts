const ID_RE = /^[0-9a-f]{24}$/i

/** A stored value as short readable text, for comparing two versions of a field. */
export function describeValue(value: any): string {
  if (value === undefined || value === null || value === '') return '(empty)'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) {
    if (!value.length) return '(empty)'
    const items = value.map((v) => (typeof v === 'object' && v ? `• ${nameOf(v)}` : describeValue(v)))
    return items.join(typeof value[0] === 'object' ? '\n' : ', ')
  }
  if (typeof value === 'object') {
    return Object.entries(value)
      .filter(([k, v]) => !/^_|^id$/.test(k) && v !== '' && v !== null && typeof v !== 'object')
      .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${describeValue(v)}`).join('\n') || nameOf(value)
  }
  const text = String(value)
  if (ID_RE.test(text)) return '(a linked record)'
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return text.slice(0, 10)
  if (!/<\/?[a-z][^>]*>/i.test(text)) return text
  // Rich text: keep line breaks, drop the markup.
  const doc = new DOMParser().parseFromString(text.replace(/<(br|\/p|\/li|\/h\d)[^>]*>/gi, '$&\n'), 'text/html')
  return (doc.body.textContent || '').trim() || '(empty)'
}

function nameOf(v: any): string {
  return String(v.title || v.question_text || v.name || v.step || v.key || v.tag || v.text || 'Item')
}
