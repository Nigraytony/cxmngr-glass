import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import AiModelPicker from '../../src/components/ai/AiModelPicker.vue'
import { filterModels, modelDetails } from '../../src/utils/aiModels'

const MODELS = [
  { id: 'x-ai/grok-5', name: 'xAI: Grok 5', contextWindow: 256000, inputPrice: 3, outputPrice: 15 },
  { id: 'openai/gpt-6.2-sol', name: 'OpenAI: GPT-6.2 Sol', contextWindow: 1048576 },
]

describe('filterModels', () => {
  it('matches every word, in any order, and puts the recommended model first', () => {
    expect(filterModels(MODELS, 'sol openai').options.filter((m) => !m.custom).map((m) => m.id)).toEqual(['openai/gpt-6.2-sol'])
    expect(filterModels(MODELS, '', 'openai/gpt-6.2-sol').options[0].id).toBe('openai/gpt-6.2-sol')
  })
  it('offers a typed ID that is not in the list', () => {
    expect(filterModels(MODELS, 'brand-new-1').options).toEqual([{ id: 'brand-new-1', name: 'brand-new-1', custom: true }])
    expect(filterModels(MODELS, 'x-ai/grok-5').options.some((m) => m.custom)).toBe(false)
  })
  it('caps a long list and says how many are hidden', () => {
    const many = Array.from({ length: 130 }, (_, i) => ({ id: `m${i}`, name: `m${i}` }))
    expect(filterModels(many, '').options).toHaveLength(100)
    expect(filterModels(many, '').hidden).toBe(30)
  })
  it('describes context and price', () => {
    expect(modelDetails(MODELS[0])).toBe('x-ai/grok-5 · 256K context · $3 in / $15 out per 1M tokens')
    expect(modelDetails(MODELS[1])).toBe('openai/gpt-6.2-sol · 1M context')
  })
})

describe('AiModelPicker', () => {
  it('can be searched and chosen from with the keyboard', async () => {
    const w = mount(AiModelPicker, { props: { id: 'm', modelValue: '', models: MODELS }, attachTo: document.body })
    await w.find('button').trigger('click')
    const input = w.find('input')
    await input.setValue('grok')
    await input.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('update:modelValue')).toEqual([['x-ai/grok-5']])
    expect(w.find('input').exists()).toBe(false)
    w.unmount()
  })
})
