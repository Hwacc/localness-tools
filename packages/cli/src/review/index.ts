import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  buildPlanSection,
  buildResolveRows,
  claimReview,
  formatResolveCommand,
  hasEditor,
  isAlive,
  parseReviewInput,
  prepareReviewDir,
  readJson,
  resolveCommandGroups,
  reviewPaths,
  reviewSize,
  takenNames,
  toAdoptResult,
  toPlanCancelled,
  toResolveResult,
  toResult,
  writeJson,
  type AdoptReviewDoc,
  type AnyReviewResult,
  type PlanReviewDoc,
  type ResolveAction,
  type ResolveReviewDoc,
  type ResolveReviewResult,
  type ReviewClaim,
  type ReviewDoc,
  type ReviewRow,
} from '@localness/sdk/review'
import {
  checkPlan,
  compareLocaleFiles,
  findConfigFile,
  loadConfig,
  loadPlan,
} from '@localness/sdk/sync'
import { adoptCandidates, remoteIsEmpty } from '../local-only'
import { lookupTexts } from '../lookup'
import {
  SHOWN,
  configField,
  cwdPath,
  list,
  loadProject,
  plural,
  printBounded,
  printWarnings,
  requestedKeys,
  type CliIo,
  type CliValues,
} from '../shared'
import { startReviewServer } from './server'

const USAGE =
  'Usage: localness review start <file> [--open auto|browser|editor] | localness review start --kind resolve [--locales <a,b>] [--keys <a,b> | --keys-file <file>] [--open auto|browser|editor] | localness review start --kind plan <id> [<id>…] [--open auto|browser|editor] | localness review start --kind adopt | localness review wait <id> [--timeout <seconds>] [--full]'
const OPEN_MODES = ['auto', 'browser', 'editor']
const START_WAIT_MS = 15_000
// How long an editor gets to pick the review up before the browser does.
const CLAIM_WAIT_MS = 3_000
const DEFAULT_WAIT_S = 90
// Nobody answered by then: the page gave up, so its server should too.
const SERVE_TTL_MS = 2 * 60 * 60 * 1000

async function waitForClaim(path: string, ms: number) {
  for (let waited = 0; waited < ms; waited += 200) {
    await sleep(200)
    const claim = await readJson<ReviewClaim>(path).catch(() => null)
    if (claim) return claim
  }
  return null
}

async function snippetOf(path: string, line: number | undefined) {
  if (!line) return undefined
  const source = await readFile(path, 'utf8').catch(() => null)
  const text = source?.split(/\r?\n/)[line - 1]?.trim()
  return text ? text.slice(0, 200) : undefined
}

function editorOf(env: CliIo['env']): ReviewDoc['editor'] {
  return env.CURSOR_TRACE_ID ||
    env.CURSOR_AGENT ||
    /cursor/i.test(env.VSCODE_GIT_ASKPASS_MAIN ?? '')
    ? 'cursor'
    : 'vscode'
}

function openBrowser(url: string) {
  const [command, args] =
    // explorer.exe opens a folder window for a URL that carries a query
    // string, so the protocol handler opens the default browser instead.
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.on('error', () => {})
  child.unref()
}

async function runStart(io: CliIo, values: CliValues, file: string) {
  const open = values.open ?? 'auto'
  if (!OPEN_MODES.includes(open)) {
    throw new Error('--open takes auto, browser or editor.')
  }
  const input = parseReviewInput(
    JSON.parse(await readFile(resolve(io.cwd, file), 'utf8')),
  )
  const { loaded, meta, matches } = await lookupTexts(
    io,
    values,
    input.map((item) => item.text),
  )
  const now = Date.now()
  await prepareReviewDir(loaded.root, now)
  const inEditor = open !== 'browser' && (await hasEditor(loaded.root))
  if (open === 'editor' && !inEditor) {
    throw new Error(
      'No VS Code or Cursor window with the Localness extension has this project open.',
    )
  }
  const id = randomBytes(4).toString('hex')
  const rows: ReviewRow[] = await Promise.all(
    input.map(async (item, index) => {
      const path = item.file ? resolve(io.cwd, item.file) : undefined
      return {
        index: index + 1,
        text: item.text,
        file: item.file,
        line: item.line,
        path,
        snippet: path ? await snippetOf(path, item.line) : undefined,
        candidates: matches[index]!.keys.map((hit) => ({
          key: hit.key,
          sourceText: hit.sourceText,
          source: hit.source,
          ...(hit.source === 'platform' && hit.draft && { draft: true }),
        })),
        suggestion: item.key?.trim() ?? '',
      }
    }),
  )
  const doc: ReviewDoc = {
    id,
    createdAt: new Date(now).toISOString(),
    project: meta.project?.name ?? String(loaded.config.project ?? ''),
    sourceLocale: meta.sourceLocale ?? '',
    editor: editorOf(io.env),
    convention: meta.keyConvention ?? null,
    namespaces: (meta.namespaces ?? []).map((namespace) => namespace.name),
    rows,
    open: inEditor ? 'editor' : 'browser',
  }
  return present(io, values, loaded.root, doc, open)
}

async function runResolveStart(io: CliIo, values: CliValues) {
  const open = values.open ?? 'auto'
  if (!OPEN_MODES.includes(open)) {
    throw new Error('--open takes auto, browser or editor.')
  }
  const { loaded, client } = await loadProject(io, values)
  const [comparison, meta] = await Promise.all([
    compareLocaleFiles(loaded, client, {
      locales: list(values.locales),
      keys: await requestedKeys(io, values),
    }),
    client.meta(),
  ])
  printWarnings(io, comparison.warnings)
  const built = buildResolveRows(comparison)
  if (built.rows.length === 0) {
    const empty = { id: null, rows: 0, openedIn: null }
    io.stdout(
      values.json
        ? `${JSON.stringify(empty)}\n`
        : 'Nothing needs a decision.\n',
    )
    return 0
  }
  const now = Date.now()
  await prepareReviewDir(loaded.root, now)
  const inEditor =
    open !== 'browser' && (await hasEditor(loaded.root, 'resolve'))
  if (open === 'editor' && !inEditor) {
    throw new Error(
      'No VS Code or Cursor window with the Localness extension has this project open.',
    )
  }
  const doc: ResolveReviewDoc = {
    kind: 'resolve',
    id: randomBytes(4).toString('hex'),
    createdAt: new Date(now).toISOString(),
    project: meta.project?.name ?? String(loaded.config.project ?? ''),
    sourceLocale: comparison.sourceLocale,
    editor: editorOf(io.env),
    open: inEditor ? 'editor' : 'browser',
    config: values.config ? configField(io, loaded) : '',
    hasBase: built.hasBase,
    dirs: built.dirs,
    empties: built.empties,
    rows: built.rows,
  }
  return present(io, values, loaded.root, doc, open)
}

async function present(
  io: CliIo,
  values: CliValues,
  root: string,
  doc: ReviewDoc,
  open: string,
) {
  const files = reviewPaths(root, doc.id)
  await writeJson(files.doc, doc)
  const inEditor = doc.open === 'editor'
  let claim = inEditor
    ? await waitForClaim(
        files.claim,
        open === 'editor' ? START_WAIT_MS : CLAIM_WAIT_MS,
      )
    : null
  if (!claim && open === 'editor') {
    throw new Error('The editor did not open the review; try --open browser.')
  }
  claim ??= await serveInBrowser(io, values, doc.id, files.claim)
  if (!claim?.url && !claim?.editor) {
    throw new Error(
      claim?.error ?? 'The review page did not start; check the review file.',
    )
  }
  if (claim.url) openBrowser(claim.url)
  const openedIn = claim.url ? 'browser' : 'editor'
  const noun = nounOf(doc)
  const rows = reviewSize(doc)
  if (values.json) {
    io.stdout(
      `${JSON.stringify({ id: doc.id, url: claim.url ?? null, rows, openedIn })}\n`,
    )
  } else {
    const where = claim.url
      ? `opened in the browser:\n  ${claim.url}`
      : 'opened in your editor.'
    io.stdout(
      `Review ${doc.id}: ${plural(rows, noun)}, ${where}\n` +
        `Run "localness review wait ${doc.id}" for the decisions.\n`,
    )
  }
  return 0
}

async function runAdoptStart(io: CliIo, values: CliValues) {
  if (values.open === 'editor') {
    throw new Error(
      'The adopt review opens in the browser; drop --open editor.',
    )
  }
  const { loaded, client } = await loadProject(io, values)
  const [comparison, meta] = await Promise.all([
    compareLocaleFiles(loaded, client),
    client.meta(),
  ])
  if (!comparison.localOnly.supported) {
    throw new Error('This Localness server does not support local-only keys.')
  }
  const { groups, keys } = adoptCandidates(comparison.entries)
  if (keys.length === 0) {
    const { adoptedAt, keys: kept } = comparison.localOnly
    if (values.json) {
      io.stdout(
        `${JSON.stringify({ id: null, rows: 0, openedIn: null, adopted: adoptedAt !== null, localOnly: kept.length })}\n`,
      )
    } else {
      io.stdout(
        adoptedAt === null
          ? 'No local key needs a choice; "localness local-only adopt --none --yes" marks the project adopted.\n'
          : `No local key needs a choice: the project chose its local-only keys on ${adoptedAt} and keeps ${plural(kept.length, 'key')} local only.\n`,
      )
    }
    return 0
  }
  const now = Date.now()
  await prepareReviewDir(loaded.root, now)
  const doc: AdoptReviewDoc = {
    kind: 'adopt',
    id: randomBytes(4).toString('hex'),
    createdAt: new Date(now).toISOString(),
    project: meta.project?.name ?? String(loaded.config.project ?? ''),
    sourceLocale: comparison.sourceLocale,
    editor: editorOf(io.env),
    open: 'browser',
    config: values.config ? configField(io, loaded) : '',
    remoteEmpty: remoteIsEmpty(comparison),
    groups,
  }
  return present(io, values, loaded.root, doc, 'browser')
}

async function runPlanStart(io: CliIo, values: CliValues, ids: string[]) {
  const open = values.open ?? 'auto'
  if (!OPEN_MODES.includes(open)) {
    throw new Error('--open takes auto, browser or editor.')
  }
  const { loaded, client } = await loadProject(io, values)
  const meta = await client.meta()
  const plans = []
  let sourceLocale = ''
  for (const id of ids) {
    const plan = await loadPlan(loaded, id)
    sourceLocale ||= plan.sourceLocale
    const check = await checkPlan(client, plan)
    if (check.expired) {
      throw new Error(`Plan ${id} expired; run "localness push" again.`)
    }
    if (plan.keys.length === 0) {
      throw new Error(`Plan ${id} has nothing to push.`)
    }
    plans.push(buildPlanSection(plan, check))
  }
  const now = Date.now()
  await prepareReviewDir(loaded.root, now)
  const inEditor = open !== 'browser' && (await hasEditor(loaded.root, 'plan'))
  if (open === 'editor' && !inEditor) {
    throw new Error(
      'No VS Code or Cursor window with the Localness extension has this project open.',
    )
  }
  const doc: PlanReviewDoc = {
    kind: 'plan',
    id: randomBytes(4).toString('hex'),
    createdAt: new Date(now).toISOString(),
    project: meta.project?.name ?? String(loaded.config.project ?? ''),
    sourceLocale,
    editor: editorOf(io.env),
    open: inEditor ? 'editor' : 'browser',
    config: values.config ? configField(io, loaded) : '',
    plans,
  }
  return present(io, values, loaded.root, doc, open)
}

function nounOf(doc: ReviewDoc) {
  switch (doc.kind) {
    case 'extract':
    case undefined:
      return 'text'
    case 'resolve':
    case 'plan':
    case 'adopt':
      return 'key'
    default: {
      const unhandled: never = doc
      return unhandled
    }
  }
}

function cancelledResult(doc: ReviewDoc) {
  switch (doc.kind) {
    case 'resolve':
      return toResolveResult(doc, 'cancelled', [])
    case 'plan':
      return toPlanCancelled(doc)
    case 'adopt':
      return toAdoptResult(doc, 'cancelled')
    case 'extract':
    case undefined:
      return toResult(doc, 'cancelled', [])
    default: {
      const unhandled: never = doc
      return unhandled
    }
  }
}

function serveInBrowser(
  io: CliIo,
  values: CliValues,
  id: string,
  claimPath: string,
) {
  const args = [process.argv[1]!, 'review', 'serve', id]
  if (values.config) args.push('--config', resolve(io.cwd, values.config))
  const child = spawn(process.execPath, args, {
    cwd: io.cwd,
    env: io.env as NodeJS.ProcessEnv,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
  return waitForClaim(claimPath, START_WAIT_MS)
}

async function runServe(io: CliIo, values: CliValues, id: string) {
  const { loaded, client } = await loadProject(io, values)
  const files = reviewPaths(loaded.root, id)
  try {
    const doc = await readJson<ReviewDoc>(files.doc)
    if (!doc) throw new Error(`No review ${id}.`)
    const review = await startReviewServer({
      doc,
      taken:
        doc.kind === 'extract' || doc.kind === undefined
          ? takenNames(loaded, client, doc.sourceLocale)
          : undefined,
      loaded: doc.kind === 'plan' ? loaded : undefined,
      saveAdoption: (selection) => writeJson(files.selection, selection),
      onDone: (result) => writeJson(files.result, result),
    })
    const close = () => {
      review.server.close()
      review.server.closeAllConnections()
    }
    // An editor picked it up first.
    if (
      !(await claimReview(files.claim, { url: review.url, pid: process.pid }))
    ) {
      close()
      return 0
    }
    const expire = setTimeout(async () => {
      await writeJson(files.result, cancelledResult(doc))
      close()
    }, SERVE_TTL_MS)
    await Promise.race([
      review.done,
      new Promise((done) => review.server.once('close', done)),
    ])
    clearTimeout(expire)
    close()
    return 0
  } catch (error) {
    await claimReview(files.claim, {
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}

/**
 * A resolve result without its items, which go to a file next to the review.
 * A command with more than `SHOWN` keys reads them from a keys file there.
 */
async function resolveSummary(
  io: CliIo,
  values: CliValues,
  root: string,
  result: ResolveReviewResult,
) {
  const files = reviewPaths(root, result.id)
  const counts: Record<ResolveAction, number> = {
    pull: 0,
    push: 0,
    prune: 0,
    skip: 0,
  }
  for (const item of result.items) counts[item.action] += 1
  const doc = await readJson<ReviewDoc>(files.doc)
  // Without the doc the config flag is unknown, so the result's commands stand.
  const commands =
    doc?.kind === 'resolve'
      ? await Promise.all(
          resolveCommandGroups(result.items).map(async (group, index) => {
            if (group.keys.length <= SHOWN) {
              return formatResolveCommand(group, doc.config)
            }
            const path = files.keys(index + 1)
            await writeFile(path, `${group.keys.join('\n')}\n`, 'utf8')
            return formatResolveCommand(group, doc.config, cwdPath(io, path))
          }),
        )
      : result.commands
  const summary = {
    id: result.id,
    kind: result.kind,
    status: result.status,
    counts,
    commands,
  }
  if (values.full) return { ...summary, itemsPath: null, items: result.items }
  if (result.status !== 'approved') return { ...summary, itemsPath: null }
  await writeJson(files.items, result.items)
  return { ...summary, itemsPath: cwdPath(io, files.items) }
}

async function printResult(
  io: CliIo,
  values: CliValues,
  root: string,
  result: AnyReviewResult,
) {
  if ('kind' in result && result.kind === 'resolve') {
    const summary = await resolveSummary(io, values, root, result)
    io.stdout(`${JSON.stringify(summary, null, 2)}\n`)
    return
  }
  if ('kind' in result && result.kind === 'plan') {
    await printBounded(io, values, root, 'review-wait', (cap) => ({
      ...result,
      plans: result.plans.map((plan) => ({
        ...plan,
        left: cap(plan.left),
        leftTotal: plan.left.length,
      })),
    }))
    return
  }
  io.stdout(`${JSON.stringify(result, null, 2)}\n`)
}

async function runWait(io: CliIo, values: CliValues, id: string) {
  const timeout =
    values.timeout === undefined ? DEFAULT_WAIT_S : Number(values.timeout)
  if (!Number.isFinite(timeout) || timeout < 0) {
    throw new Error('--timeout takes a number of seconds.')
  }
  const config = values.config ?? (await findConfigFile(io.cwd))
  if (!config) throw new Error('No localness.config.json here or above.')
  const { root } = await loadConfig(config)
  const files = reviewPaths(root, id)
  const until = Date.now() + timeout * 1000
  for (;;) {
    const result = await readJson<AnyReviewResult>(files.result)
    if (result) {
      await printResult(io, values, root, result)
      return 0
    }
    const info = await readJson<ReviewClaim>(files.claim)
    if (!info) throw new Error(`No review ${id} here.`)
    if (!isAlive(info.pid)) {
      const shown = info.editor ? 'The editor showing' : 'The review page for'
      throw new Error(
        `${shown} ${id} stopped without an answer; start a new review.`,
      )
    }
    if (Date.now() >= until) {
      io.stdout(
        `${JSON.stringify({ id, status: 'pending', url: info.url }, null, 2)}\n`,
      )
      io.stderr(
        `Nothing decided yet; run "localness review wait ${id}" again.\n`,
      )
      return 0
    }
    await sleep(500)
  }
}

function reviewKind(value: string | undefined): EditorKind {
  const kind = value ?? 'extract'
  if (
    kind !== 'extract' &&
    kind !== 'resolve' &&
    kind !== 'plan' &&
    kind !== 'adopt'
  ) {
    throw new Error('--kind takes extract, resolve, plan or adopt.')
  }
  return kind
}

type EditorKind = 'extract' | 'resolve' | 'plan' | 'adopt'

/** An interactive page where the person decides an extraction or a diff. */
export async function runReview(
  io: CliIo,
  values: CliValues,
  [sub, ...rest]: string[],
) {
  if (!sub) throw new Error(USAGE)
  switch (sub) {
    case 'start':
      return startReview(io, values, rest)
    case 'wait':
    case 'serve': {
      const [arg, ...extra] = rest
      if (!arg || extra.length > 0) throw new Error(USAGE)
      return sub === 'wait'
        ? runWait(io, values, arg)
        : runServe(io, values, arg)
    }
    default:
      throw new Error(USAGE)
  }
}

function startReview(io: CliIo, values: CliValues, args: string[]) {
  const kind = reviewKind(values.kind)
  switch (kind) {
    case 'plan':
      return startPlan(io, values, args)
    case 'resolve':
      return startResolve(io, values, args)
    case 'adopt':
      if (args.length > 0) {
        throw new Error('review start --kind adopt takes no file.')
      }
      return runAdoptStart(io, values)
    case 'extract':
      return startExtract(io, values, args)
    default: {
      const unhandled: never = kind
      return unhandled
    }
  }
}

function startPlan(io: CliIo, values: CliValues, args: string[]) {
  if (args.length === 0) {
    throw new Error('review start --kind plan needs a plan id.')
  }
  return runPlanStart(io, values, [...new Set(args)])
}

function startExtract(io: CliIo, values: CliValues, args: string[]) {
  const [file, ...extra] = args
  if (!file || extra.length > 0) throw new Error(USAGE)
  return runStart(io, values, file)
}

function startResolve(io: CliIo, values: CliValues, args: string[]) {
  if (args.length > 0) {
    throw new Error('review start --kind resolve takes no file.')
  }
  return runResolveStart(io, values)
}
