import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import Comments from '../../src/components/Comments.vue'
import { useAuthStore } from '../../src/stores/auth'
import { commentsAfterSave, commentsForSave } from '../../src/utils/issueComments'

const mine = { _id: 'c1', userId: 'u1', name: 'Max', text: 'Mine', createdAt: '2026-01-02T03:04:05.000Z' }
const theirs = { _id: 'c2', userId: 'u2', name: 'Olive', text: 'Theirs', createdAt: '2026-01-02T03:05:05.000Z', avatar: 'data:image/png;base64,xx' }

describe('saving issue comments', () => {
  it('sends ids, and names a removed comment', () => {
    expect(commentsForSave([theirs], mine)).toEqual([{ ...theirs, avatar: '' }, { _id: 'c1', removed: true }])
    // Written offline and removed before it was ever sent.
    expect(commentsForSave([], { text: 'x' })).toEqual([])
  })
  it('shows what the server stored', () => {
    expect(commentsAfterSave({ comments: [mine] }, [theirs])).toEqual([mine])
    expect(commentsAfterSave({ comments: [mine, { _id: 'c2', removed: true }] }, [])).toEqual([mine])
    expect(commentsAfterSave(undefined, [theirs])).toEqual([theirs])
  })
})

describe('the comment box', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useAuthStore().$patch({ user: { _id: 'u1', email: 'm@example.com' } } as any)
  })
  const buttons = (canRemoveAny: boolean) => mount(Comments, { props: { modelValue: [mine, theirs], canRemoveAny } as any })
    .findAll('li').map((li) => li.findAll('button').map((b) => b.text()))

  it('offers people their own comments, and editors every one to remove', () => {
    expect(buttons(false)).toEqual([['Edit', 'Remove'], []])
    expect(buttons(true)).toEqual([['Edit', 'Remove'], ['Remove']])
  })
})
