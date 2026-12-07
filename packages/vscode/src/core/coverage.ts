import type { DeliveryKeyState } from '@localness/sdk'

export type CoverageState = 'published' | 'draft' | 'outdated' | 'missing'

/** Locale-file states, for keys the platform does not have. */
export type RowState = CoverageState | 'in-file' | 'empty'

export const COVERAGE_LABELS: Record<RowState, string> = {
  published: 'Published',
  draft: 'Draft',
  outdated: 'Outdated',
  missing: 'Missing',
  'in-file': 'In file',
  empty: 'Empty',
}

export interface CoverageEntry {
  locale: string
  state: RowState
  text: string | undefined
}

export const COVERAGE_LIST_LIMIT = 10

export interface Translations {
  entries: CoverageEntry[]
  /** Locales past the limit, not listed. */
  more: number
  /** Built from the locale files, not from the platform. */
  files?: boolean
}

/** Mirrors the web app's `localeCoverageState`, from the delivery fields. */
export function coverageState(
  entry: DeliveryKeyState['locales'][string] | undefined,
): CoverageState {
  const draft = entry?.draftText ?? ''
  const published = entry?.publishedText ?? ''
  if (!draft && !published) return 'missing'
  if (entry?.state === 'outdated') return 'outdated'
  return draft === published ? 'published' : 'draft'
}

/** Undefined when there is no locale besides `exclude`. */
export function buildTranslations(
  state: DeliveryKeyState,
  locales: readonly string[],
  exclude: readonly string[],
  limit = COVERAGE_LIST_LIMIT,
): Translations | undefined {
  const others = locales.filter((locale) => !exclude.includes(locale))
  if (others.length === 0) return undefined
  return {
    entries: others.slice(0, limit).map((locale) => {
      const entry = state.locales[locale]
      return {
        locale,
        state: coverageState(entry),
        text: entry?.draftText || entry?.publishedText || undefined,
      }
    }),
    more: Math.max(0, others.length - limit),
  }
}

/** For a key only the locale files have; `compared` are the locales they cover. */
export function buildLocalTranslations(
  texts: Readonly<Record<string, string>>,
  locales: readonly string[],
  compared: readonly string[],
  exclude: readonly string[],
  limit = COVERAGE_LIST_LIMIT,
): Translations | undefined {
  const others = locales.filter(
    (locale) => compared.includes(locale) && !exclude.includes(locale),
  )
  if (others.length === 0) return undefined
  return {
    entries: others.slice(0, limit).map((locale) => {
      const text: string | undefined = texts[locale]
      const state: RowState =
        text === undefined ? 'missing' : text === '' ? 'empty' : 'in-file'
      return { locale, state, text }
    }),
    more: Math.max(0, others.length - limit),
    files: true,
  }
}

export interface CoverageCacheOptions {
  max?: number
}

/** Per-key states of every project locale, fetched on demand. */
export class CoverageCache {
  readonly #states = new Map<string, DeliveryKeyState>()
  readonly #pending = new Map<string, Promise<DeliveryKeyState | undefined>>()
  readonly #max: number

  constructor(
    private readonly fetchKey: (key: string) => Promise<DeliveryKeyState>,
    options: CoverageCacheOptions = {},
  ) {
    this.#max = options.max ?? 500
  }

  peek(key: string) {
    return this.#states.get(key)
  }

  /** Starts one fetch per key at a time; resolves undefined when it fails. */
  load(key: string): Promise<DeliveryKeyState | undefined> {
    const cached = this.#states.get(key)
    if (cached) return Promise.resolve(cached)
    const running = this.#pending.get(key)
    if (running) return running
    // An invalidated request is no longer pending, so its result is dropped.
    const request: Promise<DeliveryKeyState | undefined> = this.fetchKey(
      key,
    ).then(
      (state) => {
        if (this.#pending.get(key) === request) this.#store(key, state)
        return state
      },
      () => undefined,
    )
    this.#pending.set(key, request)
    void request.then(() => {
      if (this.#pending.get(key) === request) this.#pending.delete(key)
    })
    return request
  }

  /** Waits up to `timeoutMs`; the fetch goes on into the cache after that. */
  async get(
    key: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<DeliveryKeyState | undefined> {
    const cached = this.#states.get(key)
    if (cached) return cached
    if (signal?.aborted) return undefined
    const request = this.load(key)
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    const giveUp = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs)
      onAbort = () => resolve(undefined)
      signal?.addEventListener('abort', onAbort)
    })
    try {
      return await Promise.race([request, giveUp])
    } finally {
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
    }
  }

  invalidate(key: string) {
    this.#states.delete(key)
    this.#pending.delete(key)
  }

  clear() {
    this.#states.clear()
    this.#pending.clear()
  }

  #store(key: string, state: DeliveryKeyState) {
    this.#states.delete(key)
    this.#states.set(key, state)
    while (this.#states.size > this.#max) {
      const oldest = this.#states.keys().next().value
      if (oldest === undefined) break
      this.#states.delete(oldest)
    }
  }
}
