import type { DeliveryKeyState } from '@localness/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CoverageCache,
  buildLocalTranslations,
  buildTranslations,
  coverageState,
} from '../src/core/coverage'
import { renderHoverMarkdown, type HoverInfo } from '../src/core/hover'

type Entry = DeliveryKeyState['locales'][string]

const entry = (
  draftText: string | null,
  publishedText: string | null,
  state: Entry['state'] = 'published',
): Entry => ({ draftText, publishedText, state })

function keyState(
  locales: Record<string, Entry>,
  name = 'home.title',
): DeliveryKeyState {
  return { id: 1, key: name, releaseIds: [], draft: false, locales }
}

describe('coverageState', () => {
  it('derives the four states', () => {
    expect(coverageState(undefined)).toBe('missing')
    expect(coverageState(entry(null, null, 'unpublished'))).toBe('missing')
    expect(coverageState(entry('', '', 'unpublished'))).toBe('missing')
    expect(coverageState(entry('a', 'a'))).toBe('published')
    expect(coverageState(entry('b', 'a', 'draft'))).toBe('draft')
    expect(coverageState(entry('a', null, 'unpublished'))).toBe('draft')
    expect(coverageState(entry('a', 'a', 'outdated'))).toBe('outdated')
  })
})

describe('translations section', () => {
  const state = keyState({
    en: entry('Hello', 'Hello'),
    ja: entry('こんにちは', null, 'unpublished'),
    fr: entry(null, null, 'unpublished'),
    de: entry('Hallo *x*', 'Hallo *x*', 'outdated'),
  })
  const render = (translations: HoverInfo['translations'], url?: string) =>
    renderHoverMarkdown({
      key: 'home.title',
      locales: [],
      draft: false,
      releases: [],
      url,
      translations,
    })

  it('follows project order and leaves out source and display', () => {
    const translations = buildTranslations(
      state,
      ['en', 'de', 'ja', 'fr', 'zh'],
      ['en', 'ja'],
    )
    expect(translations?.entries.map((item) => item.locale)).toEqual([
      'de',
      'fr',
      'zh',
    ])
    const markdown = render(translations)
    expect(markdown).toContain('**Translations**')
    expect(markdown).toContain(
      '**FR** <span style="color:var(--vscode-descriptionForeground);">&nbsp;Missing&nbsp;</span>',
    )
    expect(markdown).toContain('background-color:#9a6700;')
    expect(markdown).toContain('&nbsp;Outdated&nbsp;')
    expect(markdown).not.toContain('$(circle')
    expect(markdown).toContain('Hallo \\*x\\*')
  })

  it('renders every remote row state as a badge', () => {
    const item = keyState({
      de: entry('a', 'a'),
      fr: entry('b', 'c'),
    })
    const markdown = render(buildTranslations(item, ['de', 'fr'], []))
    expect(markdown).toMatch(
      /\*\*DE\*\* <span[^>]*#1f883d[^>]*>&nbsp;Published&nbsp;/,
    )
    expect(markdown).toMatch(
      /\*\*FR\*\* <span[^>]*#0969da[^>]*>&nbsp;Draft&nbsp;/,
    )
  })

  it('truncates long text and shows a dash for none', () => {
    const long = keyState({ ja: entry('a'.repeat(100), 'a'.repeat(100)) })
    const markdown = render(buildTranslations(long, ['ja', 'fr'], ['fr']))
    expect(markdown).toContain(`${'a'.repeat(39)}…`)
    expect(markdown).not.toContain('a'.repeat(41))
    const none = render(buildTranslations(state, ['fr'], []))
    expect(none).toContain('—')
  })

  it('lists ten locales and links the rest', () => {
    const codes = Array.from({ length: 13 }, (_, i) => `l${i}`)
    const translations = buildTranslations(state, codes, [])
    expect(translations?.entries).toHaveLength(10)
    expect(translations?.more).toBe(3)
    expect(render(translations, 'https://x.test/k/1')).toContain(
      '[… 3 more](https://x.test/k/1',
    )
  })

  it('is absent without other locales', () => {
    expect(buildTranslations(state, ['en', 'ja'], ['en', 'ja'])).toBeUndefined()
    expect(render(undefined)).not.toContain('Translations')
  })

  it('adds a row action per listed locale, not to the folded rest', () => {
    const codes = Array.from({ length: 12 }, (_, i) => `l${i}`)
    const markdown = renderHoverMarkdown(
      {
        key: 'home.title',
        locales: [],
        draft: false,
        releases: [],
        url: 'https://x.test/k/1',
        translations: buildTranslations(state, codes, []),
      },
      { row: (locale) => `[edit:${locale}]` },
    )
    for (const code of codes.slice(0, 10)) {
      expect(markdown).toMatch(new RegExp(`\\[edit:${code}\\](  \\n|$)`, 'm'))
    }
    expect(markdown).not.toContain('[edit:l10]')
    expect(markdown).toContain('… 2 more')
    expect(markdown).not.toMatch(/… 2 more.*edit:/)
  })
})

describe('local translations section', () => {
  const render = (translations: HoverInfo['translations']) =>
    renderHoverMarkdown({
      key: 'app.new',
      locales: [],
      draft: false,
      releases: [],
      translations,
    })

  it('marks In file, Empty and Missing', () => {
    const markdown = render(
      buildLocalTranslations(
        { en: 'New', ja: 'こんにちは', fr: '', de: 'Hallo *x*' },
        ['en', 'de', 'ja', 'fr', 'zh'],
        ['en', 'de', 'ja', 'fr', 'zh'],
        ['en'],
      ),
    )
    expect(markdown).toContain('**Translations (locale files)**')
    expect(markdown).toContain(
      '**JA** <span style="color:#ffffff;background-color:#6e7781;border-radius:4px;">&nbsp;In file&nbsp;</span>&nbsp;&nbsp;こんにちは',
    )
    expect(markdown).toContain('Hallo \\*x\\*')
    expect(markdown).toContain(
      '**FR** <span style="color:#ffffff;background-color:#9a6700;border-radius:4px;">&nbsp;Empty&nbsp;</span>&nbsp;&nbsp;""',
    )
    expect(markdown).toContain(
      '**ZH** <span style="color:var(--vscode-descriptionForeground);">&nbsp;Missing&nbsp;</span>&nbsp;&nbsp;—',
    )
    expect(markdown.indexOf('**DE**')).toBeLessThan(markdown.indexOf('**JA**'))
  })

  it('covers only compared locales, without source and display', () => {
    const translations = buildLocalTranslations(
      { en: 'a', ja: 'b' },
      ['en', 'ja', 'fr', 'de'],
      ['en', 'ja', 'de'],
      ['en', 'ja'],
    )
    expect(translations?.entries.map((item) => item.locale)).toEqual(['de'])
    expect(buildLocalTranslations({}, ['en'], ['en'], ['en'])).toBeUndefined()
    expect(buildLocalTranslations({}, ['en', 'fr'], [], ['en'])).toBeUndefined()
  })

  it('adds the row action to every row, including Missing and Empty', () => {
    const markdown = renderHoverMarkdown(
      {
        key: 'app.new',
        locales: [
          {
            locale: 'en',
            isSource: true,
            text: 'New',
            published: undefined,
            state: 'local',
          },
        ],
        draft: false,
        releases: [],
        translations: buildLocalTranslations(
          { en: 'New', fr: '' },
          ['en', 'fr', 'zh'],
          ['en', 'fr', 'zh'],
          ['en'],
        ),
      },
      { edit: (l) => `[file:${l}]`, row: (l) => `[row:${l}]` },
    )
    const [, source, translations] = markdown.split('\n\n---\n\n')
    expect(source).toContain('[file:en]')
    expect(translations).toMatch(/\*\*FR\*\*.*Empty.*\[row:fr\]/)
    expect(translations).toMatch(/\*\*ZH\*\*.*Missing.*\[row:zh\]/)
    expect(markdown).not.toContain('Edit locales')
  })

  it('folds past ten locales into plain text', () => {
    const codes = Array.from({ length: 13 }, (_, i) => `l${i}`)
    const markdown = render(buildLocalTranslations({}, codes, codes, []))
    expect(markdown).toContain('… 3 more')
    expect(markdown).not.toContain('[… 3 more]')
  })
})

describe('CoverageCache', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const deferred = () => {
    let resolve!: (state: DeliveryKeyState) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<DeliveryKeyState>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  it('dedupes concurrent fetches and serves later calls from cache', async () => {
    const fetchKey = vi.fn(() => Promise.resolve(keyState({})))
    const cache = new CoverageCache(fetchKey)
    await Promise.all([cache.get('a', 1000), cache.get('a', 1000)])
    await cache.get('a', 1000)
    expect(fetchKey).toHaveBeenCalledTimes(1)
    expect(cache.peek('a')).toBeDefined()
  })

  it('invalidates one key or everything', async () => {
    const fetchKey = vi.fn(() => Promise.resolve(keyState({})))
    const cache = new CoverageCache(fetchKey)
    await cache.get('a', 1000)
    await cache.get('b', 1000)
    cache.invalidate('a')
    expect(cache.peek('a')).toBeUndefined()
    expect(cache.peek('b')).toBeDefined()
    cache.clear()
    expect(cache.peek('b')).toBeUndefined()
  })

  it('drops a result that was invalidated while in flight', async () => {
    const pending = deferred()
    const cache = new CoverageCache(() => pending.promise)
    const request = cache.load('a')
    cache.clear()
    pending.resolve(keyState({}))
    await request
    expect(cache.peek('a')).toBeUndefined()
  })

  it('times out, then serves the finished fetch from cache', async () => {
    const pending = deferred()
    const fetchKey = vi.fn(() => pending.promise)
    const cache = new CoverageCache(fetchKey)
    const first = cache.get('a', 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await first).toBeUndefined()
    pending.resolve(keyState({}))
    await vi.advanceTimersByTimeAsync(0)
    expect(await cache.get('a', 1000)).toBeDefined()
    expect(fetchKey).toHaveBeenCalledTimes(1)
  })

  it('resolves undefined on failure and on abort, and retries later', async () => {
    const fetchKey = vi
      .fn<() => Promise<DeliveryKeyState>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(keyState({}))
    const cache = new CoverageCache(fetchKey)
    expect(await cache.get('a', 1000)).toBeUndefined()
    const abort = new AbortController()
    abort.abort()
    expect(await cache.get('a', 1000, abort.signal)).toBeUndefined()
    expect(await cache.get('a', 1000)).toBeDefined()
  })

  it('keeps at most `max` keys, dropping the oldest', async () => {
    const cache = new CoverageCache(() => Promise.resolve(keyState({})), {
      max: 2,
    })
    for (const key of ['a', 'b', 'c']) await cache.get(key, 1000)
    expect(cache.peek('a')).toBeUndefined()
    expect(cache.peek('c')).toBeDefined()
  })
})
