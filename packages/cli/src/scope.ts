import type { Comparison, DiffKind } from '@localness/sdk/sync'
import { globToRegExp, list, type CliValues } from './shared'

/** The kinds `--kind` names, each one of `allowed`; undefined without `--kind`. */
export function kindsOf(
  values: CliValues,
  allowed: readonly DiffKind[],
  hint = '',
) {
  const kinds = list(values.kind)
  if (!kinds) return undefined
  const wrong = kinds.filter((kind) => !allowed.includes(kind as DiffKind))
  if (wrong.length > 0) {
    throw new Error(
      `--kind takes ${allowed.join(', ')}${hint}; not ${wrong.join(', ')}.`,
    )
  }
  return [...new Set(kinds)] as DiffKind[]
}

/** The comparison narrowed to the entries of `kinds` whose key fits the `--match` glob. */
export function narrow(
  comparison: Comparison,
  kinds: readonly DiffKind[] | undefined,
  match: string | undefined,
): Comparison {
  if (!kinds && match === undefined) return comparison
  const pattern = match === undefined ? null : globToRegExp(match)
  return {
    ...comparison,
    entries: comparison.entries.filter(
      (entry) =>
        (!kinds || kinds.includes(entry.kind)) &&
        (!pattern || pattern.test(entry.key)),
    ),
  }
}
