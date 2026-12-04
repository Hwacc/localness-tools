import { shellArg } from './shell'

/** Local keys the project lacks, grouped by directory and leading key segment. */
export interface AdoptGroup {
  /** `<dir>:<prefix>`; what `--groups` takes. */
  id: string
  dir: string | null
  prefix: string
  keys: string[]
}

export interface AdoptReviewDoc {
  kind: 'adopt'
  id: string
  createdAt: string
  project: string
  sourceLocale: string
  editor: 'vscode' | 'cursor'
  open?: 'browser' | 'editor'
  /** Config file relative to the working directory; empty when the default is used. */
  config: string
  /** The project has no keys: nothing to freeze, usually. */
  remoteEmpty: boolean
  groups: AdoptGroup[]
}

/** A whole group, or the keys at these positions of the group's `keys`. */
export interface AdoptGroupDecision {
  all: boolean
  keys: number[]
}

export interface AdoptDecision {
  /** Mark the project adopted and freeze nothing. */
  none: boolean
  groups: AdoptGroupDecision[]
}

export interface AdoptReviewResult {
  id: string
  kind: 'adopt'
  status: 'approved' | 'cancelled'
  /** Keys the saved selection freezes; the keys themselves stay on disk. */
  count: number
  /** The `localness local-only adopt` command that applies the selection. */
  commands: string[]
}

/** What the page decided, kept next to the review for `adopt --from-review`. */
export interface AdoptSelection {
  id: string
  none: boolean
  keys: string[]
}

export function adoptGroupId(dir: string | null, prefix: string) {
  return `${dir ?? '(none)'}:${prefix}`
}

/** Everything frozen when the project already has keys; nothing when it is empty. */
export function initialAdoptSelection(
  doc: Pick<AdoptReviewDoc, 'groups' | 'remoteEmpty'>,
) {
  return {
    none: doc.remoteEmpty,
    keys: doc.remoteEmpty ? [] : doc.groups.flatMap((group) => group.keys),
  }
}

export function adoptKeysOf(
  doc: Pick<AdoptReviewDoc, 'groups'>,
  decision: AdoptDecision,
): string[] {
  if (decision.none) return []
  if (decision.groups.length !== doc.groups.length) {
    throw new Error('Expected one decision per group.')
  }
  const keys = new Set<string>()
  doc.groups.forEach((group, index) => {
    const chosen = decision.groups[index]!
    if (chosen.all) {
      for (const key of group.keys) keys.add(key)
      return
    }
    for (const position of chosen.keys) {
      const key = group.keys[position]
      if (key === undefined) throw new Error('Unknown key position.')
      keys.add(key)
    }
  })
  return [...keys].sort()
}

export function adoptCommand(id: string, config: string) {
  const args = ['localness', 'local-only', 'adopt', '--from-review', id]
  if (config) args.push('--config', shellArg(config))
  args.push('--yes', '--json')
  return args.join(' ')
}

export function toAdoptResult(
  doc: Pick<AdoptReviewDoc, 'id' | 'config'>,
  status: AdoptReviewResult['status'],
  count = 0,
): AdoptReviewResult {
  return {
    id: doc.id,
    kind: 'adopt',
    status,
    count: status === 'approved' ? count : 0,
    commands: status === 'approved' ? [adoptCommand(doc.id, doc.config)] : [],
  }
}
