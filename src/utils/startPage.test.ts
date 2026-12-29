import { describe, expect, it } from 'vitest'
import { startLocation } from './startPage'

describe('start page', () => {
  it('is the Dashboard until someone chooses the Agent', () => {
    for (const user of [null, {}, { contact: {} }, { contact: { ui: { startPage: 'dashboard' } } }, { contact: { ui: { startPage: 'other' } } }]) {
      expect(startLocation(user)).toEqual({ name: 'dashboard' })
    }
    expect(startLocation({ contact: { ui: { startPage: 'agent' } } }).name).toBe('agent')
  })
})
