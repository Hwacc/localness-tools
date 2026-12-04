import type { LoadedConfig } from '../sync/config'
import {
  adoptKeysOf,
  toAdoptResult,
  type AdoptDecision,
  type AdoptReviewResult,
  type AdoptSelection,
} from './adopt'
import {
  checkDecisions,
  decisionWarnings,
  toResult,
  type ReviewDecision,
  type ReviewDoc,
  type ReviewResult,
} from './model'
import {
  checkPlanDecisions,
  settlePlans,
  toPlanCancelled,
  type PlanDecision,
  type PlanReviewResult,
} from './plan'
import {
  checkResolveDecisions,
  toResolveResult,
  type ResolveDecision,
  type ResolveReviewDoc,
  type ResolveReviewResult,
} from './resolve'

export type AnyReviewResult =
  ReviewResult | ResolveReviewResult | PlanReviewResult | AdoptReviewResult

export interface ReviewSessionOptions {
  doc: ReviewDoc
  /** New names that already exist on the project or in the local file. Extract only. */
  taken?(names: string[]): Promise<Set<string>>
  /** The config whose plans a plan review reads and replaces. */
  loaded?: LoadedConfig
  /** Keeps what an adopt review chose, before the result is written. Adopt only. */
  saveAdoption?(selection: AdoptSelection): Promise<void> | void
  /** Called once, after the page approves or cancels. */
  onDone(result: AnyReviewResult): Promise<void> | void
}

export interface ReviewResponse {
  status: number
  body: unknown
}

export interface ReviewSession {
  /** Answers one page request, whether it came over HTTP or a webview. */
  request(method: string, path: string, body?: unknown): Promise<ReviewResponse>
  /** Settles with what the page decided. */
  done: Promise<AnyReviewResult>
  readonly settled: boolean
}

function adoptDecisionOf(body: unknown): AdoptDecision {
  const decision = body as { none?: unknown; groups?: unknown } | null
  if (!Array.isArray(decision?.groups)) throw new Error('Expected "groups".')
  return {
    none: decision.none === true,
    groups: decision.groups.map((value: unknown) => {
      const group = value as { all?: unknown; keys?: unknown } | null
      return {
        all: group?.all === true,
        keys: Array.isArray(group?.keys)
          ? group.keys.filter((key): key is number => Number.isInteger(key))
          : [],
      }
    }),
  }
}

function planDecisionsOf(body: unknown): PlanDecision[] {
  const decisions = (body as { decisions?: unknown } | null)?.decisions
  if (!Array.isArray(decisions)) throw new Error('Expected "decisions".')
  return decisions.map((value: unknown) => {
    const decision = value as {
      approve?: unknown
      keys?: unknown
    } | null
    const keys = Array.isArray(decision?.keys) ? decision.keys : []
    return {
      approve: decision?.approve === true,
      keys: keys.map((key: unknown) => {
        const row = key as { include?: unknown; locales?: unknown } | null
        const locales = Array.isArray(row?.locales) ? row.locales : []
        return {
          include: row?.include === true,
          locales: locales.map((locale) => locale === true),
        }
      }),
    }
  })
}

function resolveDecisionsOf(
  body: unknown,
  doc: ResolveReviewDoc,
): ResolveDecision[][] {
  const decisions = (body as { decisions?: unknown } | null)?.decisions
  if (!Array.isArray(decisions)) throw new Error('Expected "decisions".')
  if (decisions.length !== doc.rows.length) {
    throw new Error('Expected one decision per row.')
  }
  return decisions.map((row: unknown, index) => {
    if (!Array.isArray(row) || row.length !== doc.rows[index]!.cells.length) {
      throw new Error(
        `Expected one decision per locale of ${doc.rows[index]!.key}.`,
      )
    }
    return row.map((value: unknown) => {
      const decision = value as Partial<ResolveDecision> | null
      return {
        action: decision?.action ?? 'skip',
        into: typeof decision?.into === 'string' ? decision.into : undefined,
      }
    })
  })
}

function decisionsOf(body: unknown): ReviewDecision[] {
  const decisions = (body as { decisions?: unknown } | null)?.decisions
  if (!Array.isArray(decisions)) throw new Error('Expected "decisions".')
  return decisions.map((value: unknown) => {
    const decision = value as Partial<ReviewDecision> | null
    return {
      action: decision?.action ?? 'skip',
      key: typeof decision?.key === 'string' ? decision.key : '',
    } as ReviewDecision
  })
}

export function createReviewSession(
  options: ReviewSessionOptions,
): ReviewSession {
  const { doc } = options
  let finish!: (result: AnyReviewResult) => void
  const done = new Promise<AnyReviewResult>((resolve) => (finish = resolve))
  let settled = false

  const settle = async (result: AnyReviewResult) => {
    settled = true
    await options.onDone(result)
    finish(result)
    return { status: 200, body: { ok: true } }
  }

  const answer = async (
    method: string,
    path: string,
    body: unknown,
  ): Promise<ReviewResponse> => {
    if (method === 'GET' && path === '/api/review') {
      return { status: 200, body: { ...doc, settled } }
    }
    if (method !== 'POST') return { status: 404, body: { error: 'Not found.' } }
    if (settled)
      return { status: 409, body: { error: 'This review is closed.' } }
    if (doc.kind === 'resolve') {
      switch (path) {
        case '/api/check':
          return {
            status: 200,
            body: {
              errors: checkResolveDecisions(doc, resolveDecisionsOf(body, doc)),
            },
          }
        case '/api/submit': {
          const decisions = resolveDecisionsOf(body, doc)
          const errors = checkResolveDecisions(doc, decisions)
          if (errors.some((row) => row.some(Boolean))) {
            return { status: 422, body: { errors } }
          }
          return settle(toResolveResult(doc, 'approved', decisions))
        }
        case '/api/cancel':
          return settle(toResolveResult(doc, 'cancelled', []))
        default:
          return { status: 404, body: { error: 'Not found.' } }
      }
    }
    if (doc.kind === 'adopt') {
      const save = options.saveAdoption
      if (!save) throw new Error('Adopt review needs saveAdoption.')
      switch (path) {
        case '/api/submit': {
          const decision = adoptDecisionOf(body)
          const keys = adoptKeysOf(doc, decision)
          await save({ id: doc.id, none: decision.none, keys })
          return settle(toAdoptResult(doc, 'approved', keys.length))
        }
        case '/api/cancel':
          return settle(toAdoptResult(doc, 'cancelled'))
        default:
          return { status: 404, body: { error: 'Not found.' } }
      }
    }
    if (doc.kind === 'plan') {
      if (!options.loaded) {
        throw new Error('Plan review needs the loaded config.')
      }
      const loaded = options.loaded
      switch (path) {
        case '/api/check':
          return {
            status: 200,
            body: { errors: checkPlanDecisions(doc, planDecisionsOf(body)) },
          }
        case '/api/submit': {
          const decisions = planDecisionsOf(body)
          const errors = checkPlanDecisions(doc, decisions)
          if (errors.some(Boolean)) return { status: 422, body: { errors } }
          let result: PlanReviewResult
          try {
            result = await settlePlans(loaded, doc, decisions)
          } catch (error) {
            return {
              status: 409,
              body: {
                error: error instanceof Error ? error.message : String(error),
              },
            }
          }
          return settle(result)
        }
        case '/api/cancel':
          return settle(toPlanCancelled(doc))
        default:
          return { status: 404, body: { error: 'Not found.' } }
      }
    }
    if (!options.taken) {
      throw new Error('Extract review needs a taken check.')
    }
    const taken = options.taken
    switch (path) {
      case '/api/check': {
        const decisions = decisionsOf(body)
        const errors = await checkDecisions(doc, decisions, taken)
        return {
          status: 200,
          body: { errors, warnings: decisionWarnings(doc, decisions) },
        }
      }
      case '/api/submit': {
        const decisions = decisionsOf(body)
        const errors = await checkDecisions(doc, decisions, taken)
        if (errors.some(Boolean)) return { status: 422, body: { errors } }
        return settle(toResult(doc, 'approved', decisions))
      }
      case '/api/cancel':
        return settle(toResult(doc, 'cancelled', []))
      default:
        return { status: 404, body: { error: 'Not found.' } }
    }
  }

  return {
    async request(method, path, body) {
      try {
        return await answer(method, path, body)
      } catch (error) {
        return {
          status: 400,
          body: {
            error: error instanceof Error ? error.message : String(error),
          },
        }
      }
    },
    done,
    get settled() {
      return settled
    },
  }
}
