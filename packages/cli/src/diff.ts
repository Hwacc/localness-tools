import { resolveActions } from '@localness/sdk/review'
import {
  DIFF_KINDS,
  compareLocaleFiles,
  type Comparison,
  type DiffEntry,
  type DiffKind,
} from '@localness/sdk/sync'
import { kindsOf, narrow } from './scope'
import {
  EXIT_DIFFERENT,
  configField,
  list,
  loadProject,
  plural,
  printBounded,
  printWarnings,
  requestedKeys,
  type CliIo,
  type CliValues,
} from './shared'

const MAX_TEXT = 60

export function quote(text: string | null) {
  if (text === null) return '(none)'
  const short =
    text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text
  return JSON.stringify(short)
}

function detail(entry: DiffEntry): string {
  const { local, platform, draft, base } = entry
  switch (entry.kind) {
    case 'platform-added':
      return entry.target.by === 'unrouted'
        ? `${quote(platform)} (no directory matches it)`
        : quote(platform)
    case 'platform-changed':
      return `${quote(local)} → ${quote(platform)}`
    case 'platform-deleted':
      return `${quote(local)} (deleted on remote)`
    case 'local-added':
      return `${quote(local)} (${entry.onPlatform ? 'no text' : 'not'} on remote)`
    case 'local-only':
      return `${quote(local)} (kept local only, not pushed)`
    case 'local-changed':
      return `${quote(platform)} → ${quote(local)}`
    case 'local-deleted':
      return `${quote(platform)} (deleted locally)`
    case 'different':
      return `local ${quote(local)}, remote ${quote(platform)}`
    case 'conflict':
      return [
        `local ${quote(local)}`,
        `remote ${quote(platform)}`,
        draft !== null && draft !== platform && `unpublished ${quote(draft)}`,
        `base ${quote(base)}`,
      ]
        .filter(Boolean)
        .join(', ')
    case 'pending-publish':
      return `${quote(local)} (draft waiting for a publish)`
    case 'empty':
      return '"" (empty locally, no text on remote)'
    case 'duplicate':
      return entry.locations.length > 0
        ? `${entry.locations.map((place) => `${place.dir} ${quote(place.value)}`).join(', ')}; remote ${quote(platform)}`
        : `no ${entry.locale} text in ${entry.dirs.join(', ')}; remote ${quote(platform)}`
    default: {
      const unreachable: never = entry.kind
      return unreachable
    }
  }
}

const KIND_WIDTH = Math.max(...DIFF_KINDS.map((kind) => kind.length))

export function describeEntry(entry: DiffEntry) {
  return `  ${entry.kind.padEnd(KIND_WIDTH)}  ${entry.key}: ${detail(entry)}`
}

export function countKinds(entries: readonly DiffEntry[]) {
  const counts = new Map<DiffKind, number>()
  for (const entry of entries) {
    counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1)
  }
  return DIFF_KINDS.filter((kind) => counts.has(kind))
    .map((kind) => `${counts.get(kind)} ${kind}`)
    .join(', ')
}

export function filesByLocale(comparison: Comparison) {
  const files: Record<string, string[]> = {}
  for (const file of comparison.files) {
    ;(files[file.locale] ??= []).push(file.relativePath)
  }
  return files
}

/** A key `pull` left for a person, for JSON output. */
export function attention(entry: DiffEntry) {
  return {
    locale: entry.locale,
    key: entry.key,
    platform: entry.platform,
    dirs: entry.dirs,
    locations: entry.locations.map(({ dir, relativePath, value }) => ({
      dir,
      relativePath,
      value,
    })),
  }
}

const HINTS: [readonly DiffKind[], string][] = [
  [
    ['platform-added', 'platform-changed', 'different'],
    '"localness pull" takes the remote text for platform-added, platform-changed and different.',
  ],
  [
    ['local-added', 'local-changed'],
    '"localness push" plans sending local-added and local-changed.',
  ],
  [
    ['duplicate'],
    'A duplicate key is in several directories: "pull --keys <key>" writes the remote text to every place that has it ("--into <dir>" places a locale it has none in); never pick a directory for it yourself.',
  ],
  [
    ['conflict', 'local-deleted', 'platform-deleted'],
    'Name a key to choose a side: "pull --keys <key>" or "push --keys <key>"; "pull --prune" drops platform-deleted.',
  ],
  [
    ['empty'],
    'An empty value usually renders blank instead of falling back to the source locale; delete the key from the file to fall back, or wait for the translation.',
  ],
]

/** Whether a person decides the entry: the resolve page shows it. */
function needsDecision(entry: DiffEntry) {
  return resolveActions(entry).some((action) => action !== 'skip')
}

/** Entries a person decides first, then by kind, key and locale. */
function byUrgency(entries: readonly DiffEntry[]) {
  const rank = (entry: DiffEntry) => (needsDecision(entry) ? 0 : 1)
  return [...entries].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      DIFF_KINDS.indexOf(a.kind) - DIFF_KINDS.indexOf(b.kind) ||
      a.key.localeCompare(b.key) ||
      a.locale.localeCompare(b.locale),
  )
}

function tally(
  names: readonly string[],
  entries: readonly DiffEntry[],
  field: 'kind' | 'locale',
) {
  const counts: Record<string, number> = {}
  for (const name of names) {
    const count = entries.filter((entry) => entry[field] === name).length
    if (count > 0) counts[name] = count
  }
  return counts
}

export async function runDiff(io: CliIo, values: CliValues) {
  const { client, loaded } = await loadProject(io, values)
  const kinds = kindsOf(values, DIFF_KINDS)
  const compared = await compareLocaleFiles(loaded, client, {
    locales: list(values.locales),
    keys: await requestedKeys(io, values),
  })
  const comparison = narrow(compared, kinds, values.match)
  printWarnings(io, comparison.warnings)
  const files = filesByLocale(comparison)
  const { entries } = comparison
  const open = entries.filter((entry) => entry.kind !== 'local-only')
  const localOnlyKeys = new Set(
    compared.entries
      .filter((entry) => entry.kind === 'local-only')
      .map((entry) => entry.key),
  ).size
  const kept =
    localOnlyKeys > 0
      ? `${plural(localOnlyKeys, 'local-only key')} kept out of pushes; "localness push --keys <key>" sends one.\n`
      : ''
  if (values.json) {
    const listed = byUrgency(
      values['include-local-only'] || kinds?.includes('local-only')
        ? entries
        : open,
    )
    await printBounded(io, values, loaded.root, 'diff', (cap) => ({
      config: configField(io, loaded),
      sourceLocale: comparison.sourceLocale,
      locales: comparison.locales,
      content: comparison.content,
      hasBase: comparison.base !== null,
      localOnly: {
        adopted: comparison.localOnly.adoptedAt !== null,
        supported: comparison.localOnly.supported,
        count: localOnlyKeys,
      },
      files,
      counts: {
        byKind: tally(DIFF_KINDS, listed, 'kind'),
        byLocale: tally(comparison.locales, listed, 'locale'),
      },
      differences: cap(listed),
      differencesTotal: listed.length,
    }))
  } else if (open.length === 0) {
    io.stdout(
      `Up to date: ${comparison.locales.length} locale files match the remote ${comparison.content} text.\n`,
    )
    io.stdout(kept)
  } else {
    for (const locale of comparison.locales) {
      const own = open.filter((entry) => entry.locale === locale)
      if (own.length === 0) continue
      io.stdout(`${files[locale]?.join(', ')} (${locale})\n`)
      for (const entry of own) io.stdout(`${describeEntry(entry)}\n`)
    }
    io.stdout(
      `\n${open.length} differences against the remote ${comparison.content} text: ${countKinds(open)}.\n`,
    )
    if (comparison.base === null) {
      io.stdout(
        'No base yet, so changed text shows as "different"; pull or sync records one.\n',
      )
    }
    for (const [kinds, hint] of HINTS) {
      if (open.some((entry) => kinds.includes(entry.kind))) {
        io.stdout(`${hint}\n`)
      }
    }
    io.stdout(kept)
    if (open.some((entry) => entry.target.by === 'unrouted')) {
      io.stdout(
        'Keys that match no directory stay unwritten until a person picks one: "pull --keys <key> --into <dir>".\n',
      )
    }
  }
  return open.length > 0 ? EXIT_DIFFERENT : 0
}
