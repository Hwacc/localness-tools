function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface KeyedLocaleFile {
  locale: string
  /** The configured directory; a file of another locale holding the key hints which one. */
  dir?: string
  content: { entries: object }
}

export type LocaleFileChoice<File> =
  | { kind: 'open'; file: File; missing: boolean }
  | { kind: 'pick'; files: File[] }
  | { kind: 'none' }

/**
 * The file to show `key` in: the first of `locales` that has it (several
 * files: pick). Without a holder, the file of `locales` (or of any locale
 * with `anyFallback`) in the directory where another locale holds the key,
 * else the first, flagged `missing`.
 */
export function chooseLocaleFile<File extends KeyedLocaleFile>(
  files: readonly File[],
  key: string,
  locales: readonly string[],
  anyFallback: boolean,
): LocaleFileChoice<File> {
  for (const locale of locales) {
    const holding = files.filter(
      (file) => file.locale === locale && key in file.content.entries,
    )
    if (holding.length === 1) {
      return { kind: 'open', file: holding[0]!, missing: false }
    }
    if (holding.length > 1) return { kind: 'pick', files: holding }
  }
  const candidates = files.filter(
    (one) => anyFallback || locales.includes(one.locale),
  )
  const holderDirs = new Set(
    files.filter((one) => key in one.content.entries).map((one) => one.dir),
  )
  const file =
    candidates.find((one) => holderDirs.has(one.dir)) ?? candidates[0]
  return file ? { kind: 'open', file, missing: true } : { kind: 'none' }
}

/** Where `key` is written in a flat or nested JSON file, best effort. */
export function findKey(source: string, key: string) {
  const property = (name: string, from: number) => {
    const match = new RegExp(`${escapeRegExp(JSON.stringify(name))}\\s*:`, 'g')
    match.lastIndex = from
    return match.exec(source)?.index
  }
  const flat = property(key, 0)
  if (flat !== undefined) return flat
  let offset: number | undefined
  for (const segment of key.split('.')) {
    offset = property(segment, offset === undefined ? 0 : offset + 1)
    if (offset === undefined) return undefined
  }
  return offset
}
