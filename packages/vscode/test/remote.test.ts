import type { DeliveryKeyState, DeliveryLocaleStateName } from '@localness/sdk'
import { describe, expect, it } from 'vitest'
import {
  PAGE_SIZE,
  describeRemote,
  groupByState,
  pageOf,
  publishedPercent,
  splitLargeGroup,
} from '../src/core/remote'
import { filterByRelease } from '../src/core/releases'

function key(
  id: number,
  name: string,
  ja: DeliveryLocaleStateName,
  releaseIds: number[] = [],
): DeliveryKeyState {
  return {
    id,
    key: name,
    releaseIds,
    draft: false,
    locales: {
      ja: { draftText: null, publishedText: null, state: ja },
    },
  }
}

describe('groupByState', () => {
  it('orders actionable groups first and omits empty ones', () => {
    const keys = [
      key(1, 'a.pub', 'published'),
      key(2, 'a.draft', 'draft'),
      key(3, 'a.new', 'unpublished'),
      key(4, 'a.draft2', 'draft'),
    ]
    const groups = groupByState(keys, 'ja')
    expect(groups.map((group) => group.state)).toEqual([
      'unpublished',
      'draft',
      'published',
    ])
    expect(groups[1]?.keys.map((one) => one.key)).toEqual([
      'a.draft',
      'a.draft2',
    ])
  })

  it('counts a key without the locale as not published and sorts numerically', () => {
    const keys = [key(1, 'list.10', 'published'), key(2, 'list.9', 'published')]
    keys.push({ ...key(3, 'list.2', 'published'), locales: {} })
    const groups = groupByState(keys, 'ja')
    expect(groups.map((group) => group.state)).toEqual([
      'unpublished',
      'published',
    ])
    expect(groups[1]?.keys.map((one) => one.key)).toEqual(['list.9', 'list.10'])
  })
})

describe('splitLargeGroup', () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      key: `${index % 2 ? 'cart' : 'home'}.k${index}`,
    }))

  it('splits by namespace only above 50 keys', () => {
    expect(splitLargeGroup(many(50), [], '')).toBeUndefined()
    const groups = splitLargeGroup(many(51), [], '')
    expect(groups?.map((group) => group.name)).toEqual(['cart', 'home'])
    expect(groups?.[0]?.items[0]?.key).toBe('cart.k1')
  })
})

describe('pageOf', () => {
  const items = Array.from({ length: 450 }, (_, index) => index)

  it('shows one page and counts the rest', () => {
    expect(pageOf(items, PAGE_SIZE)).toMatchObject({ more: 250 })
    expect(pageOf(items, PAGE_SIZE).shown).toHaveLength(200)
  })

  it('reveals more as the limit grows', () => {
    expect(pageOf(items, PAGE_SIZE * 2)).toMatchObject({ more: 50 })
    expect(pageOf(items, PAGE_SIZE * 3)).toMatchObject({ more: 0 })
    expect(pageOf(items, PAGE_SIZE * 3).shown).toHaveLength(450)
  })
})

describe('publishedPercent', () => {
  const keys = [
    key(1, 'a', 'published', [1]),
    key(2, 'b', 'draft', [1]),
    key(3, 'c', 'unpublished', [1, 2]),
    key(4, 'd', 'outdated'),
    key(5, 'e', 'unpublished'),
    key(6, 'f', 'unpublished'),
  ]

  it('counts published and edited keys, rounded down', () => {
    expect(publishedPercent(keys, 'ja')).toBe(33)
  })

  it('follows the release filter, including no release', () => {
    expect(publishedPercent(filterByRelease(keys, 1), 'ja')).toBe(66)
    expect(publishedPercent(filterByRelease(keys, 2), 'ja')).toBe(0)
    expect(publishedPercent(filterByRelease(keys, 'unassigned'), 'ja')).toBe(0)
    expect(publishedPercent(filterByRelease(keys, 99), 'ja')).toBeUndefined()
  })
})

describe('describeRemote', () => {
  const releaseNames = new Map([[1, 'play-1']])

  it('adds the release only while a filter is active', () => {
    const base = { locale: 'ja', percent: 92, releaseNames }
    expect(describeRemote({ ...base, filter: undefined })).toBe(
      'ja · 92% published',
    )
    expect(describeRemote({ ...base, filter: 1 })).toBe(
      'ja · 92% published · release play-1',
    )
    expect(describeRemote({ ...base, filter: 'unassigned' })).toBe(
      'ja · 92% published · no release',
    )
  })
})
