// Print grouped, user-facing release notes for $GITHUB_REF_NAME into $OUT_FILE.
// Exits non-zero on any failure so the caller can fall back to release-notes.sh.
// Output goes to a file because the SDK logs to stdout.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { Agent } from '@cursor/sdk'

const repoDir = process.env.REPO_DIR ?? process.cwd()
const tag = process.env.GITHUB_REF_NAME
const apiKey = process.env.CURSOR_API_KEY
const outFile = process.env.OUT_FILE
if (!tag || !apiKey || !outFile) {
  console.error('GITHUB_REF_NAME, CURSOR_API_KEY and OUT_FILE are required')
  process.exit(1)
}

const git = (...args) =>
  execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' }).trim()

// versionsort.suffix makes v1.0.0 sort above v1.0.0-rc.N. The base is the tag just
// below the current one; a stable release skips pre-releases so it covers the whole cycle.
const stable = !tag.includes('-')
// Tags are vX.Y.Z (all packages) or <pkg>@X.Y.Z (only packages/<pkg>).
const prefix = tag.replace(/\d.*$/, '')
const scope = prefix === 'v' ? '.' : `packages/${prefix.replace(/@$/, '')}`
const tags = git(
  '-c',
  'versionsort.suffix=-',
  'tag',
  '--list',
  `${prefix}[0-9]*`,
  '--sort=-version:refname',
)
  .split('\n')
  .filter((t) => t && !(stable && t.includes('-')))
const prev = tags[tags.indexOf(tag) + 1]
const range = prev ? `${prev}..${tag}` : tag
const commits = git(
  'log',
  '--no-merges',
  '--pretty=format:%s',
  range,
  '--',
  scope,
)
  .split('\n')
  .filter((s) => s && !s.startsWith('chore(release)'))

if (commits.length === 0) {
  writeFileSync(outFile, 'No user-facing changes.\n')
  process.exit(0)
}

const prompt = `You write release notes for "${tag}" of Localness Tools, the developer tooling for Localness: a TypeScript SDK, a CLI, and a VS Code extension that sync locale JSON files with a Localness translation project.

Rewrite these commit subjects as concise, user-facing release notes in English.

Rules:
- Skip internal changes (chore, refactor, docs, ci, test, style, tooling) unless they change what users or API clients see.
- If nothing is user-visible, output exactly: No user-facing changes.
- Group by theme using "### " headings. Prefer these when they apply: SDK, CLI, VS Code Extension, Locale Sync, Review. Add or drop groups as the commits require.
- One short bullet per user-visible change. Merge related commits into one bullet. Drop internal refactors and wording that only makes sense to developers.
- Fixes go under the group they belong to, phrased as what now works.
- No commit hashes, no scopes, no preamble, no closing remarks.
- Output only markdown.

Commits:
${commits.map((c) => `- ${c}`).join('\n')}`

let result
try {
  result = await Agent.prompt(prompt, {
    apiKey,
    model: { id: 'auto' },
    local: { cwd: repoDir },
  })
} catch (err) {
  console.error(
    `agent failed: ${err?.name}: ${err?.message} (status=${err?.status}, code=${err?.code}, endpoint=${err?.endpoint})`,
  )
  process.exit(1)
}

if (result.status !== 'finished' || !result.result?.trim()) {
  console.error(`agent run ended with status ${result.status}`)
  process.exit(1)
}

writeFileSync(outFile, `${result.result.trim()}\n`)
// The SDK may keep handles open; exit explicitly once the file is written.
process.exit(0)
