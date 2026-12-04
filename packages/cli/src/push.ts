import { relative } from 'node:path'
import {
  FORCED_PUSH_KINDS,
  PUSH_KINDS,
  compareLocaleFiles,
  describeBlocked,
  describeViolations,
  planPush,
  prunePlans,
  resolveRelease,
  savePlan,
  type Comparison,
  type DiffKind,
  type LoadedConfig,
  type PushPlan,
} from '@localness/sdk/sync'
import type { LocalnessClient } from '@localness/sdk'
import { countKinds, quote } from './diff'
import { requireAdopted } from './local-only'
import { kindsOf, narrow } from './scope'
import {
  configField,
  list,
  loadProject,
  plural,
  printBounded,
  printWarnings,
  requestedKeys,
  type Cap,
  type CliIo,
  type CliValues,
} from './shared'

/** Never pushed without naming the key: either side may be the newer one. */
const NEEDS_KEYS: readonly DiffKind[] = ['different', 'conflict']

export interface PlannedPush {
  plan: PushPlan
  /** Where it was saved, relative to the working directory; null when empty or a dry run. */
  path: string | null
  leftOut: Comparison['entries']
}

export async function planPushFrom(
  io: CliIo,
  loaded: LoadedConfig,
  client: LocalnessClient,
  comparison: Comparison,
  options: { kinds: readonly DiffKind[]; dryRun: boolean },
): Promise<PlannedPush> {
  const plan = planPush(loaded, comparison, { kinds: options.kinds })
  // Only a plan that creates keys needs the release, so a stale name never blocks updates.
  if (plan.keys.some((item) => item.create)) {
    plan.release = await resolveRelease(loaded, client)
  }
  if (!options.dryRun) await prunePlans(loaded)
  const path =
    plan.keys.length > 0 && !options.dryRun
      ? relative(io.cwd, await savePlan(loaded, plan))
      : null
  const leftOut = comparison.entries.filter(
    (entry) =>
      NEEDS_KEYS.includes(entry.kind) && !options.kinds.includes(entry.kind),
  )
  return { plan, path, leftOut }
}

export function pushJson({ plan, path, leftOut }: PlannedPush, cap: Cap) {
  const keys = [...plan.keys].sort(
    (a, b) =>
      Number(b.create !== null) - Number(a.create !== null) ||
      a.key.localeCompare(b.key),
  )
  return {
    id: path ? plan.id : null,
    path,
    expiresAt: path ? plan.expiresAt : null,
    sourceLocale: plan.sourceLocale,
    release: plan.release?.name ?? null,
    keys: cap(keys),
    keysTotal: keys.length,
    createdTotal: keys.filter((item) => item.create).length,
    blocked: cap(plan.blocked),
    blockedTotal: plan.blocked.length,
    warnings: cap(plan.warnings),
    warningsTotal: plan.warnings.length,
    leftOut: cap(leftOut).map(({ locale, key, kind }) => ({
      locale,
      key,
      kind,
    })),
    leftOutTotal: leftOut.length,
  }
}

export function describePush(io: CliIo, planned: PlannedPush, dryRun: boolean) {
  const { plan, path, leftOut } = planned
  if (plan.keys.length === 0) {
    io.stdout('Nothing to push.\n')
  } else {
    const created = plan.keys.filter((item) => item.create).length
    io.stdout(
      `${dryRun ? 'Would plan' : `Plan ${plan.id}`}: ${plural(plan.keys.length, 'key')}${created > 0 ? ` (${created} new${plan.release ? `, labelled ${plan.release.name}` : ''})` : ''}\n`,
    )
    for (const item of plan.keys) {
      io.stdout(`  ${item.create ? 'create' : 'update'} ${item.key}\n`)
      if (item.create) {
        io.stdout(
          `    ${plan.sourceLocale}: ${quote(item.create.sourceText)} (published)\n`,
        )
      }
      for (const [locale, write] of Object.entries(item.locales)) {
        const from = write.draft ?? write.platform
        io.stdout(
          `    ${locale}: ${from === null ? '' : `${quote(from)} → `}${quote(write.text)} (draft)\n`,
        )
      }
    }
  }
  if (plan.blocked.length > 0) {
    io.stdout('Blocked:\n')
    for (const item of plan.blocked) {
      io.stdout(
        `  ${item.key} (${item.locale}): ${describeBlocked(item, plan.sourceLocale)}\n`,
      )
    }
  }
  if (plan.warnings.length > 0) {
    io.stdout('Created, but off the suggested key style:\n')
    for (const item of plan.warnings) {
      io.stdout(`  ${item.key}: ${describeViolations(item.violations)}\n`)
    }
  }
  if (leftOut.length > 0) {
    io.stdout(
      `Left out ${countKinds(leftOut)}; "push --keys <key>" sends the local text.\n`,
    )
  }
  if (path) {
    io.stdout(
      `Saved ${path}, valid for an hour. "localness apply ${plan.id}" writes it; drafts wait for a publish in the web app.\n`,
    )
  }
}

export async function runPush(io: CliIo, values: CliValues) {
  const { client, loaded } = await loadProject(io, values)
  const keys = await requestedKeys(io, values)
  const only = kindsOf(
    values,
    FORCED_PUSH_KINDS.filter((kind) => kind !== 'local-only'),
    ' (a local-only key is pushed only by naming it with --keys)',
  )
  const compared = await compareLocaleFiles(loaded, client, {
    locales: list(values.locales),
    keys,
  })
  printWarnings(io, compared.warnings)
  if (!keys) requireAdopted(compared)
  const dryRun = values['dry-run'] ?? false
  const planned = await planPushFrom(
    io,
    loaded,
    client,
    narrow(compared, only, values.match),
    {
      kinds: only ?? (keys ? FORCED_PUSH_KINDS : PUSH_KINDS),
      dryRun,
    },
  )
  if (values.json) {
    await printBounded(io, values, loaded.root, 'push', (cap) => ({
      config: configField(io, loaded),
      ...pushJson(planned, cap),
    }))
  } else {
    describePush(io, planned, dryRun)
  }
  return 0
}
