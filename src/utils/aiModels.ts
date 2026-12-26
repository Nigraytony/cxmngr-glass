// Model list for the AI settings picker (from POST /api/projects/:id/ai/models).

export interface AiModel {
  id: string
  name: string
  contextWindow?: number | null
  inputPrice?: number | null
  outputPrice?: number | null
  custom?: boolean
}

export interface AiProvider {
  id: string
  label: string
  defaultModel: string
}

const MAX_SHOWN = 100

/**
 * Models matching every word typed, recommended one first. The list can lag
 * behind a provider's newest release, so any other text is offered as an ID.
 */
export function filterModels(models: AiModel[], query: string, defaultModel = '') {
  const typed = query.trim()
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  const found = models.filter((m) => {
    const text = `${m.id} ${m.name}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
  found.sort((a, b) => Number(b.id === defaultModel) - Number(a.id === defaultModel))
  const options = found.slice(0, MAX_SHOWN)
  if (typed && !/\s/.test(typed) && !models.some((m) => m.id === typed)) {
    options.push({ id: typed, name: typed, custom: true })
  }
  return { options, hidden: found.length - Math.min(found.length, MAX_SHOWN) }
}

function tokens(n: number) {
  return n >= 1_000_000 ? `${Number((n / 1_000_000).toFixed(1))}M` : `${Math.round(n / 1000)}K`
}

/** Second line of a row: ID, context size and price where the provider gives them. */
export function modelDetails(m: AiModel) {
  if (m.custom) return ''
  return [
    m.name !== m.id ? m.id : '',
    m.contextWindow ? `${tokens(m.contextWindow)} context` : '',
    m.inputPrice != null && m.outputPrice != null ? `$${m.inputPrice} in / $${m.outputPrice} out per 1M tokens` : '',
  ].filter(Boolean).join(' · ')
}
