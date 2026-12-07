import { parseArgs } from 'node:util'
import { LocalnessError } from '@localness/sdk'
import { version } from '../package.json'
import { runApply } from './apply'
import { runDiff } from './diff'
import { TOKEN_ENV } from './env'
import { runInit } from './init'
import { runLocalOnly } from './local-only'
import { runMatch } from './lookup'
import { runPull } from './pull'
import { runPush } from './push'
import { runReleases } from './releases'
import { runReview } from './review'
import { EXIT_ERROR, OPTIONS, type CliIo } from './shared'
import { runSkill, warnOutdatedSkill } from './skill'
import { runSuggestName } from './suggest-name'
import { runSync } from './sync'

const SYNC_COMMANDS = new Set(['diff', 'pull', 'push', 'apply', 'sync'])

const HELP = `localness ${version}: sync locale JSON files with a Localness project

Usage: localness <command> [options]

Commands:
  init                 Find the repository's locale files and write localness.config.json
  diff                 Compare the locale files with remote (exit 1 when they differ)
  pull                 Write remote changes into the locale files
  push                 Plan sending local changes to remote; writes nothing
  apply <id>           Write a plan to remote (no id: list plans)
  sync                 pull remote changes, then plan a push of local ones
  match <text...>      Existing keys whose source text equals each text
  suggest-name <text>  Ask Localness AI for a key name; writes nothing
  review start <file>  Open a page to decide, per extracted text, which key it
                       gets (reuse, new or skip): in the editor when the
                       Localness extension has the project open, else the browser
  review start --kind resolve
                       Open a page for the differences a person must decide
                       (conflict, different, duplicate, unrouted, deleted)
  review start --kind plan <id>...
                       Open a page to approve one or more push plans, dropping
                       keys or locales before apply
  review start --kind adopt
                       Open a page to choose which local keys stay local-only
                       (then run the command review wait prints)
  review wait <id>     Print the decisions once approved (JSON; "pending" after
                       --timeout)
  releases [use|create|add|remove]
                       List releases, pick the one new keys get, create one,
                       or label existing keys
  local-only [list|add|remove|adopt]
                       Keys that stay in the locale files and are never pushed;
                       adopt freezes the current local-only keys once
  skill install        Install the Agent Skill that teaches coding agents
                       this workflow, at the repository root (or with
                       --global, in your home folder)

Options:
  --config <path>      Config file (default: nearest localness.config.json)
  --keys <a,b>         Only these keys; for pull and push, take that side even
                       when both changed (local-only adopt: only these)
  --keys-file <file>   --keys from a file: one key per line or a JSON array
  --except <a,b>       local-only adopt: every local key but these
  --groups <ids>       local-only adopt: only these groups (dir:prefix)
  --except-groups <ids>
                       local-only adopt: every group but these
  --except-file <file> local-only adopt: --except from a file
  --from-review <id>   local-only adopt: the selection of an approved adopt review
  --full               --json: print every item, not the first 20 and a
                       fullPath file (local-only list: also print the keys)
  --include-local-only diff --json: also list the local-only entries
  --locales <en,ja>    Only these project locales
  --prune              Also remove keys remote does not have (pull)
  --into <dir>         Configured directory for keys with no place yet (pull, sync)
  --dry-run            Show what would happen (init, pull, push, sync, skill)
  --json               Machine-readable output
  --base-url <url>     Localness instance URL (init)
  --project <name|id>  Project (init; default: the token's only project)
  --dir <path>         Locale directory, skipping detection (init)
  --pattern <pattern>  File pattern under --dir, e.g. {locale}.json (init)
  --format <format>    flat-json or nested-json (init)
  --force              Overwrite an existing config (init) or a hand-edited
                       Skill (skill install)
  --agent <a,b>        Agents the Skill is for: copilot, claude, cursor, codex
                       or all (default: copilot,claude,cursor)
  --agents-md          Also point AGENTS.md at the Skill (skill install; not
                       with --global)
  --root <path>        Folder the agents open, when it is not the git root
                       (skill install; not with --global)
  --global             Install the Skill in your home folder for every
                       repository (skill install)
  --release <name>     Release new keys are labelled with (init)
  --none               No release for new keys (releases use); local-only adopt:
                       adopt without freezing any key
  --use                Also use the release created (releases create)
  --match <glob>       Keys to label, e.g. "checkout.*" (releases add/remove);
                       diff, pull, push: only keys that match
  --timeout <seconds>  How long review wait waits (default 90)
  --kind <kind>        review start: extract (default, needs a file), resolve
                       (no file; the CLI reads the diff), plan (plan ids) or
                       adopt (local keys to keep local-only)
                       diff, pull, push: only these kinds (a,b); pull and push
                       take them the way --keys does
  --open <where>       Where review start shows the page: auto (default),
                       browser or editor
  -y, --yes            Skip the confirmation of --match; write local-only adopt
  -h, --help           Show this help
  -v, --version        Show the version

The token is ${TOKEN_ENV} from .env.local next to the config, else from the
environment. Reading needs a read token; apply, suggest-name and local-only add/remove/adopt need
a read & write token. "release" in the config labels the keys push and apply
create; existing keys keep their labels. pull, sync and apply keep .localness/ next to the config:
the last agreed text and pending plans, never committed.
`

function describe(error: unknown) {
  if (!(error instanceof LocalnessError)) {
    return error instanceof Error ? error.message : String(error)
  }
  const detail = error.serverMessage ? ` (${error.serverMessage})` : ''
  switch (error.code) {
    case 'auth':
      return `Authentication failed; check ${TOKEN_ENV}.`
    case 'forbidden':
      return `The token may not do this${detail}; ${TOKEN_ENV} needs a read & write token.`
    case 'ambiguous-project':
      return 'The project name matches more than one project; set "project" to its id.'
    case 'bad-request':
      return `The server rejected the request${detail}. A token that reaches several projects needs "project" in the config.`
    default:
      return `${error.message}${detail}`
  }
}

export async function run(argv: string[], io: CliIo): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      options: OPTIONS,
      allowPositionals: true,
    })
    const [command, ...rest] = positionals
    if (values.version) {
      io.stdout(`${version}\n`)
      return 0
    }
    if (values.help || !command) {
      io.stdout(HELP)
      return values.help ? 0 : EXIT_ERROR
    }
    if (command === 'suggest-name') {
      return await runSuggestName(io, values, rest.join(' '))
    }
    if (command === 'match') {
      return await runMatch(io, values, rest)
    }
    if (command === 'releases') {
      return await runReleases(io, values, rest)
    }
    if (command === 'local-only') {
      return await runLocalOnly(io, values, rest)
    }
    if (command === 'review') {
      return await runReview(io, values, rest)
    }
    const allowed = command === 'apply' || command === 'skill' ? 1 : 0
    if (rest.length > allowed) {
      throw new Error(`Unexpected argument: ${rest[allowed]}`)
    }
    if (SYNC_COMMANDS.has(command)) {
      await warnOutdatedSkill(io, values).catch(() => {})
    }
    switch (command) {
      case 'init':
        return await runInit(io, values)
      case 'diff':
        return await runDiff(io, values)
      case 'pull':
        return await runPull(io, values)
      case 'push':
        return await runPush(io, values)
      case 'apply':
        return await runApply(io, values, rest[0])
      case 'sync':
        return await runSync(io, values)
      case 'skill':
        return await runSkill(io, values, rest[0])
      default:
        throw new Error(`Unknown command: ${command}. Run "localness --help".`)
    }
  } catch (error) {
    io.stderr(`localness: ${describe(error)}\n`)
    return EXIT_ERROR
  }
}
