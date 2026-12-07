import type { DeliveryKeyState, DeliveryLocaleStateName } from '@localness/sdk'
import { stateFor } from './keys'
import { groupByNamespace, type KeyGroup } from './namespaces'
import type { ReleaseFilter } from './releases'

/** Actionable states first; published keys need nothing. */
export const STATE_ORDER: readonly DeliveryLocaleStateName[] = [
  'unpublished',
  'outdated',
  'draft',
  'published',
]

/** Keys in a state group above which it is split by namespace. */
export const NAMESPACE_THRESHOLD = 50
/** Children one tree node shows before a "Show more" item. */
export const PAGE_SIZE = 200

export interface StateGroup {
  state: DeliveryLocaleStateName
  keys: DeliveryKeyState[]
}

const byKey = (a: { key: string }, b: { key: string }) =>
  a.key.localeCompare(b.key, 'en', { numeric: true })

/** Keys by their `locale` state, in `STATE_ORDER`, empty groups left out. */
export function groupByState(
  keys: readonly DeliveryKeyState[],
  locale: string,
): StateGroup[] {
  const groups = new Map<DeliveryLocaleStateName, DeliveryKeyState[]>()
  for (const key of keys) {
    const state = stateFor(key, locale)
    const list = groups.get(state)
    if (list) list.push(key)
    else groups.set(state, [key])
  }
  return STATE_ORDER.flatMap((state) => {
    const list = groups.get(state)
    return list ? [{ state, keys: list.sort(byKey) }] : []
  })
}

/** Namespace groups for a large group; undefined while its keys can be listed directly. */
export function splitLargeGroup<T extends { key: string }>(
  items: readonly T[],
  names: readonly string[],
  keyPrefix: string,
): KeyGroup<T>[] | undefined {
  if (items.length <= NAMESPACE_THRESHOLD) return undefined
  return groupByNamespace(items, names, keyPrefix).map((group) => ({
    ...group,
    items: group.items.sort(byKey),
  }))
}

/** Keys whose published text is current (Published or Edited), as whole percent; undefined without keys. */
export function upToDatePercent(
  keys: readonly DeliveryKeyState[],
  locale: string,
): number | undefined {
  if (keys.length === 0) return undefined
  const published = keys.filter((key) => {
    const state = stateFor(key, locale)
    return state === 'published' || state === 'draft'
  }).length
  return Math.floor((published * 100) / keys.length)
}

export interface Page<T> {
  shown: T[]
  /** Items past the limit. */
  more: number
}

export function pageOf<T>(items: readonly T[], limit: number): Page<T> {
  return {
    shown: items.slice(0, limit),
    more: Math.max(0, items.length - limit),
  }
}

export function describeRemote(input: {
  locale: string
  percent: number | undefined
  filter: ReleaseFilter
  releaseNames: ReadonlyMap<number, string>
}): string {
  const { filter } = input
  const release =
    filter === undefined
      ? undefined
      : filter === 'unassigned'
        ? 'no release'
        : `release ${input.releaseNames.get(filter) ?? filter}`
  return [
    input.locale,
    input.percent === undefined ? undefined : `${input.percent}% up to date`,
    release,
  ]
    .filter(Boolean)
    .join(' · ')
}
