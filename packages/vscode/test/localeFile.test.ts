import { describe, expect, it } from 'vitest'
import { chooseLocaleFile, findKey } from '../src/core/localeFile'

describe('chooseLocaleFile', () => {
  const file = (locale: string, path: string, ...keys: string[]) => ({
    locale,
    path,
    content: { entries: Object.fromEntries(keys.map((key) => [key, 'x'])) },
  })
  const files = [
    file('ja', 'ja/a.json', 'k'),
    file('ja', 'ja/b.json', 'other'),
    file('en', 'en/a.json', 'k'),
    file('en', 'en/b.json', 'k'),
    file('fr', 'fr/a.json'),
  ]

  it('opens the single file that has the key for the locale', () => {
    const choice = chooseLocaleFile(files, 'k', ['ja'], false)
    expect(choice).toMatchObject({ kind: 'open', missing: false })
    expect(choice.kind === 'open' && choice.file.path).toBe('ja/a.json')
  })

  it('asks when several files of the locale have it', () => {
    const choice = chooseLocaleFile(files, 'k', ['en'], false)
    expect(choice.kind === 'pick' && choice.files.map((f) => f.path)).toEqual([
      'en/a.json',
      'en/b.json',
    ])
  })

  it('falls back to the locale first file when the key is absent', () => {
    const choice = chooseLocaleFile(files, 'k', ['fr'], false)
    expect(choice.kind === 'open' && choice.file.path).toBe('fr/a.json')
    expect(choice).toMatchObject({ missing: true })
  })

  it('prefers the directory where another locale holds the key', () => {
    const byDir = [
      { ...file('fr', 'a/fr.json'), dir: 'a' },
      { ...file('fr', 'b/fr.json'), dir: 'b' },
      { ...file('en', 'b/en.json', 'k'), dir: 'b' },
    ]
    const choice = chooseLocaleFile(byDir, 'k', ['fr'], false)
    expect(choice.kind === 'open' && choice.file.path).toBe('b/fr.json')
    expect(choice).toMatchObject({ missing: true })
  })

  it('has nothing when the locale has no file', () => {
    expect(chooseLocaleFile(files, 'k', ['de'], false)).toEqual({
      kind: 'none',
    })
  })

  it('without a locale tries each in order, then any file', () => {
    const first = chooseLocaleFile(files, 'k', ['ja', 'en'], true)
    expect(first.kind === 'open' && first.file.path).toBe('ja/a.json')
    const absent = chooseLocaleFile(files, 'nope', ['de'], true)
    expect(absent.kind === 'open' && absent.file.path).toBe('ja/a.json')
    expect(chooseLocaleFile([], 'k', ['de'], true)).toEqual({ kind: 'none' })
  })
})

describe('findKey', () => {
  it('finds a flat key', () => {
    const source = '{\n  "home.title": "Home",\n  "home": "x"\n}'
    expect(findKey(source, 'home.title')).toBe(source.indexOf('"home.title"'))
  })

  it('walks nested segments in order', () => {
    const source =
      '{\n  "title": "Top",\n  "home": {\n    "home": {\n      "title": "Nested"\n    }\n  }\n}'
    expect(findKey(source, 'home.home.title')).toBe(
      source.lastIndexOf('"title"'),
    )
  })

  it('returns undefined for a missing key', () => {
    expect(findKey('{ "a": { "b": "x" } }', 'a.c')).toBeUndefined()
  })
})
