import {
  PUSH_KINDS,
  SYNC_PULL_KINDS,
  compareLocaleFiles,
} from '@localness/sdk/sync'
import { requireAdopted } from './local-only'
import { describePull, needsPerson, pullInto, pullJson } from './pull'
import { describePush, planPushFrom, pushJson } from './push'
import {
  EXIT_DIFFERENT,
  configField,
  list,
  loadProject,
  printBounded,
  printWarnings,
  requestedKeys,
  type CliIo,
  type CliValues,
} from './shared'

/** Pulls the project's changes and plans pushing local ones; `apply` stays separate. */
export async function runSync(io: CliIo, values: CliValues) {
  if (values.kind !== undefined || values.match !== undefined) {
    throw new Error(
      '--kind and --match work with diff, pull and push, not sync.',
    )
  }
  const { client, loaded } = await loadProject(io, values)
  const keys = await requestedKeys(io, values)
  const comparison = await compareLocaleFiles(loaded, client, {
    locales: list(values.locales),
    keys,
  })
  printWarnings(io, comparison.warnings)
  if (!keys) requireAdopted(comparison)
  const dryRun = values['dry-run'] ?? false
  const pulled = await pullInto(loaded, comparison, {
    kinds: SYNC_PULL_KINDS,
    prune: false,
    dryRun,
    into: values.into,
  })
  const pushed = await planPushFrom(io, loaded, client, comparison, {
    kinds: PUSH_KINDS,
    dryRun,
  })
  if (values.json) {
    await printBounded(io, values, loaded.root, 'sync', (cap) => ({
      config: configField(io, loaded),
      pull: pullJson(pulled, dryRun, cap),
      push: pushJson(pushed, cap),
    }))
  } else {
    describePull(io, pulled, dryRun)
    describePush(io, pushed, dryRun)
  }
  return needsPerson(pulled) ? EXIT_DIFFERENT : 0
}
