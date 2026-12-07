import { describe, expect, it, vi } from 'vitest'

vi.mock('vscode', () => ({
  EventEmitter: class {
    #listeners: (() => void)[] = []
    event = (listener: () => void) => {
      this.#listeners.push(listener)
      return { dispose() {} }
    }
    fire() {
      for (const listener of this.#listeners) listener()
    }
    dispose() {}
  },
}))

const { LocalChanges } = await import('../src/localChanges')

describe('LocalChanges.set', () => {
  it('fires again when only the compared locales change', () => {
    const changes = new LocalChanges()
    const listener = vi.fn()
    changes.onDidChange(listener)
    const texts = new Map([['app.new', { en: 'New' }]])
    changes.set(0, 0, texts, new Set(), ['en', 'ja'])
    changes.set(0, 0, texts, new Set(), ['en', 'ja'])
    expect(listener).toHaveBeenCalledTimes(1)
    changes.set(0, 0, texts, new Set(), ['en', 'ja', 'fr'])
    expect(listener).toHaveBeenCalledTimes(2)
    expect(changes.comparedLocales).toEqual(['en', 'ja', 'fr'])
  })
})
