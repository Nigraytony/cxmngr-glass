import { describe, it, expect } from 'vitest'
import { summarizeSteps, type AgentStep } from '../../src/utils/agentSummary'
import { renderAgentMarkdown } from '../../src/utils/agentMarkdown'

function step(tool: string, tags: string[] = [], over: Partial<AgentStep> = {}): AgentStep {
  return {
    tool, label: tool, kind: /^(get|list)_/.test(tool) ? 'read' : 'change', success: true,
    recordType: 'equipment', detail: '', name: tags[0] || '', count: null, error: '',
    targets: tags.map((t) => ({ id: t, name: t, link: `/app/equipment/${t}` })),
    ...over,
  }
}
const AHUS = ['AHU-1', 'AHU-2', 'AHU-10', 'AHU-3']

describe('summarizeSteps', () => {
  it('collapses many steps into one line with one link per record', () => {
    const s = summarizeSteps([
      step('list_equipment'),
      ...AHUS.map((t) => step('get_checklist_section', [t])),
      ...AHUS.flatMap((t) => [step('update_checklist_section', [t]), step('update_checklist_section', [t]), step('add_checklist_section', [t])]),
    ])!
    expect(s.headline).toBe('Updated 4 equipment items')
    expect(s.detail).toBe('8 checklist section edits · 4 checklist sections added')
    expect(s.records.map((r) => r.name)).toEqual(['AHU-1', 'AHU-2', 'AHU-3', 'AHU-10'])
    expect(s.steps).toHaveLength(17)
  })

  it('counts a record created and then filled in as created', () => {
    const s = summarizeSteps([
      step('create_template', ['T'], { recordType: 'template' }),
      step('add_functional_test', ['T'], { recordType: 'template' }),
    ])!
    expect(s.headline).toBe('Created 1 template')
  })

  it('counts a deleted record as deleted and drops its link', () => {
    const s = summarizeSteps([
      step('update_equipment', ['A']),
      step('delete_equipment', ['A'], { targets: [{ id: 'A', name: 'A', link: null }] }),
    ])!
    expect(s.headline).toBe('Deleted 1 equipment item')
    expect(s.records[0].link).toBeNull()
  })

  it('reports failures separately and never counts them as changes', () => {
    const s = summarizeSteps([step('update_equipment', ['A'], { success: false, error: 'nope' })])!
    expect(s.headline).toBe('')
    expect(s.failures).toHaveLength(1)
  })

  it('claims no change when the agent only looked things up', () => {
    expect(summarizeSteps([step('get_equipment', ['A'])])!.headline).toBe('')
    expect(summarizeSteps([])).toBeNull()
  })
})

describe('renderAgentMarkdown', () => {
  it('renders headings, tables and lists', () => {
    const html = renderAgentMarkdown('## Units\n\n| Tag | Type |\n|---|---|\n| AHU-1 | AHU |\n\n1. One\n\n2. Two')
    expect(html).toContain('<h2>Units</h2>')
    expect(html).toContain('<td>AHU-1</td>')
    expect(html.match(/<ol>/g)).toHaveLength(1)
  })

  it('shows raw HTML as text and blocks scripts, images and unsafe links', () => {
    const html = renderAgentMarkdown('<img src=x onerror=alert(1)> <b>hi</b>\n\n![x](https://evil.test/a.png)\n\n[go](javascript:alert(1))\n\n<script>alert(1)</script>')
    const el = document.createElement('div')
    el.innerHTML = html
    expect(el.querySelector('img, script, b')).toBeNull()
    expect(el.querySelector('a')?.getAttribute('href') ?? null).toBeNull()
    expect(el.textContent).toContain('<b>hi</b>')
  })
})
