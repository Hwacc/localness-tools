import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { FetchLike } from '@localness/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { groupLocaleFiles, matchLocales } from '../src/init'
import { parseEnvFile } from '../src/env'
import { run } from '../src/run'
import { clientOf } from '../src/shared'
import { GLOBAL_SKILLS, skillDirsFor } from '../src/skill'

const BASE_URL = 'https://localness.example.com'

type Texts = Record<
  string,
  { draftText: string | null; publishedText: string | null }
>

/**
 * The project: `en` and `zh_cn`. Pass published text per key; the returned
 * `keys` is the live state, so tests can edit it and see writes land.
 */
function project(
  initial: Record<string, Record<string, string>> = {},
  meta: Record<string, unknown> = {},
) {
  const keys: Record<string, Texts> = {}
  for (const [key, texts] of Object.entries(initial)) {
    keys[key] = {}
    for (const [locale, text] of Object.entries(texts)) {
      keys[key][locale] = { draftText: text, publishedText: text }
    }
  }
  const writes: { method: string; body: unknown; client?: string }[] = []
  // null answers 404 like a server without the feature
  const server: {
    localOnly: { adoptedAt: string | null; keys: string[] } | null
    localOnlyWrites: { mode: string; keys: string[]; adopt?: boolean }[]
  } = { localOnly: null, localOnlyWrites: [] }
  const releases = [{ id: 3, name: 'v2', sort: 1 }]
  const labels: Record<string, number[]> = {}
  const idOf = (key: string) => Object.keys(keys).indexOf(key) + 1
  const state = (key: string) => ({
    id: idOf(key),
    key,
    releaseIds: labels[key] ?? [],
    draft: false,
    locales: Object.fromEntries(
      Object.entries(keys[key] ?? {}).map(([locale, text]) => [
        locale,
        { ...text, state: 'published' },
      ]),
    ),
  })
  const reply = (body: unknown, status = 200) => ({
    ok: status < 300,
    status,
    json: async () => body,
  })
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(input)
    const method = init?.method ?? 'GET'
    if (url.pathname.endsWith('/local-only')) {
      const state = server.localOnly
      if (!state) return reply({ message: 'not found' }, 404)
      if (method === 'GET') return reply(state)
      const body = JSON.parse(init!.body!) as {
        mode: string
        keys: string[]
        adopt?: boolean
      }
      server.localOnlyWrites.push(body)
      if (body.adopt) state.adoptedAt ??= 'now'
      const before = state.keys.length
      state.keys =
        body.mode === 'add'
          ? [...new Set([...state.keys, ...body.keys])].sort()
          : state.keys.filter((key) => !body.keys.includes(key))
      return reply({
        adoptedAt: state.adoptedAt,
        added: Math.max(state.keys.length - before, 0),
        removed: Math.max(before - state.keys.length, 0),
      })
    }
    if (url.pathname.endsWith('/meta')) {
      return reply({
        project: { id: 1, name: 'Web' },
        locales: ['en', 'zh_cn'],
        sourceLocale: 'en',
        localeFallback: 'en',
        release: null,
        releases,
        coverage: { keys: 0, projectKeys: 0, publishedPerLocale: {} },
        canManageReleases: false,
        generatedAt: 'now',
        ...meta,
      })
    }
    if (url.pathname.endsWith('/match')) {
      const { texts } = JSON.parse(init!.body!) as { texts: string[] }
      return reply({
        matches: texts.map((text) => ({
          text,
          keys: Object.keys(keys)
            .filter((key) => keys[key]!.en?.draftText === text)
            .map((key) => ({
              id: idOf(key),
              key,
              sourceText: text,
              draft: false,
              releaseIds: [],
            })),
        })),
      })
    }
    if (method !== 'GET') {
      const body = JSON.parse(init!.body!) as {
        key: string
        sourceText?: string
        releaseId?: number
        locales?: Record<string, { text: string; expected: string }>
      }
      writes.push({
        method,
        body,
        client: init?.headers?.['x-localness-client'],
      })
      if (url.pathname.endsWith('/releases')) {
        const created = {
          id: 9,
          name: (body as unknown as { name: string }).name,
          sort: 2,
        }
        releases.push(created)
        return reply(created)
      }
      if (url.pathname.endsWith('/release-membership')) {
        const { releaseId, ids, mode } = body as unknown as {
          releaseId: number
          ids: number[]
          mode: string
        }
        for (const key of Object.keys(keys)) {
          if (!ids.includes(idOf(key))) continue
          const own = (labels[key] ?? []).filter((id) => id !== releaseId)
          labels[key] = mode === 'add' ? [...own, releaseId] : own
        }
        return reply({ ok: true, changed: ids.length })
      }
      if (method === 'POST') {
        keys[body.key] = {
          en: { draftText: body.sourceText!, publishedText: body.sourceText! },
        }
        if (body.releaseId) labels[body.key] = [body.releaseId]
      } else {
        for (const [locale, edit] of Object.entries(body.locales!)) {
          const current = keys[body.key]![locale]
          if ((current?.draftText ?? '') !== edit.expected) {
            return reply({ message: 'stale' }, 409)
          }
          keys[body.key]![locale] = {
            draftText: edit.text,
            publishedText: current?.publishedText ?? null,
          }
        }
      }
      return reply({
        sourceLocale: 'en',
        created: method === 'POST',
        key: state(body.key),
      })
    }
    const only = url.searchParams.get('keys')?.split(',')
    const names = Object.keys(keys).filter((key) => !only || only.includes(key))
    return reply({
      sourceLocale: 'en',
      keys: names.map(state),
      total: names.length,
      offset: 0,
      limit: 1000,
      generatedAt: 'now',
    })
  }
  return { fetch, keys, writes, labels, server }
}

function platform(
  keys: Record<string, Record<string, string>>,
  meta: Record<string, unknown> = {},
): FetchLike {
  return project(keys, meta).fetch
}

describe('init detection', () => {
  it('prefers the layout with the most locales', () => {
    const groups = groupLocaleFiles([
      'package.json',
      'src/locales/en.json',
      'src/locales/zh-CN.json',
      'src/locales/ja.json',
      'public/i18n/en/common.json',
      'public/i18n/de/common.json',
      'src/app.json',
    ])
    expect(
      groups.map((group) => [group.dir, group.pattern, group.files.size]),
    ).toEqual([
      ['src/locales', '{locale}.json', 3],
      ['public/i18n', '{locale}/common.json', 2],
    ])
  })

  it('maps file names that differ from the default naming', () => {
    expect(matchLocales(['en', 'zh_cn', 'ja'], ['en', 'zh-cn', 'fr'])).toEqual({
      localeMap: { zh_cn: 'zh-cn' },
      withoutFile: ['ja'],
      unmatched: ['fr'],
    })
  })
})

describe('commands', () => {
  let root: string
  const out: string[] = []
  const err: string[] = []

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'localness-cli-'))
    out.length = 0
    err.length = 0
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  async function put(path: string, text: string) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }

  function cli(args: string[], fetch: FetchLike, token = 'lnk_test') {
    return run(args, {
      cwd: root,
      env: { LOCALNESS_TOKEN: token },
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
      fetch,
      home: join(root, 'home'),
    })
  }

  it('init writes a config matched against the project', async () => {
    await put('src/locales/en.json', '{ "home": { "title": "Home" } }')
    await put('src/locales/zh-cn.json', '{}')
    const code = await cli(['init', '--base-url', BASE_URL], platform({}))
    expect(code).toBe(0)
    expect(
      JSON.parse(await readFile(join(root, 'localness.config.json'), 'utf8')),
    ).toEqual({
      baseUrl: BASE_URL,
      project: 'Web',
      files: {
        dir: 'src/locales',
        pattern: '{locale}.json',
        format: 'nested-json',
      },
      localeMap: { zh_cn: 'zh-cn' },
    })
    expect(await cli(['init', '--base-url', BASE_URL], platform({}))).toBe(2)
    expect(err.join('')).toMatch(/already exists/)
  })

  it('init lists sibling directories and infers where new keys go', async () => {
    for (const dir of ['default', 'boostprime']) {
      await put(`src/locales/${dir}/en.json`, '{}')
      await put(`src/locales/${dir}/zh-cn.json`, '{}')
    }
    await put(
      'src/locales/default/en.json',
      '{ "home_title": "Home", "cart_total": "Total" }',
    )
    await put(
      'src/locales/boostprime/en.json',
      '{ "boostprime_promo": "Promo", "boostprime_banner": "Banner" }',
    )
    const base = {
      dir: 'src/locales/default',
      pattern: '{locale}.json',
      format: 'nested-json',
    }
    const second = { ...base, dir: 'src/locales/boostprime' }
    const read = async () =>
      JSON.parse(await readFile(join(root, 'localness.config.json'), 'utf8'))

    expect(await cli(['init', '--base-url', BASE_URL], platform({}))).toBe(0)
    expect((await read()).files).toEqual([
      base,
      { ...second, match: { key: '^boostprime[_.-]' } },
    ])
    expect((await read()).localeMap).toEqual({ zh_cn: 'zh-cn' })

    const named = platform(
      {},
      { namespaces: [{ id: '1', name: 'boostprime', sort: 1 }] },
    )
    expect(await cli(['init', '--base-url', BASE_URL, '--force'], named)).toBe(
      0,
    )
    expect((await read()).files).toEqual([
      base,
      { ...second, match: { namespace: 'boostprime' } },
    ])
  })

  it('pull and sync exit 1 while keys wait for a person, and --into places them', async () => {
    await put(
      'localness.config.json',
      JSON.stringify({
        baseUrl: BASE_URL,
        files: [
          { dir: 'a', match: { key: '^a_' } },
          { dir: 'b', match: { key: '^b_' } },
        ],
      }),
    )
    await put('a/en.json', '{ "dup": "one", "a_x": "X" }')
    await put('b/en.json', '{ "dup": "two" }')
    const fetch = platform({
      dup: { en: 'one' },
      a_x: { en: 'X' },
      a_new: { en: 'New' },
      stray: { en: 'Stray' },
    })

    expect(await cli(['pull', '--json'], fetch)).toBe(1)
    const pulled = JSON.parse(out.join(''))
    expect(
      pulled.files.map((file: { relativePath: string }) => file.relativePath),
    ).toEqual(['a/en.json'])
    expect(pulled.unrouted).toMatchObject([{ key: 'stray', locale: 'en' }])
    expect(pulled.duplicates).toMatchObject([
      {
        key: 'dup',
        platform: 'one',
        locations: [
          { dir: 'a', value: 'one' },
          { dir: 'b', value: 'two' },
        ],
      },
    ])
    expect(pulled.dirs).toEqual(['a', 'b'])

    out.length = 0
    expect(await cli(['sync'], fetch)).toBe(1)
    expect(out.join('')).toMatch(
      /no directory matches 1 key[\s\S]*duplicate key/,
    )

    expect(
      await cli(['pull', '--keys', 'stray', '--into', 'nowhere'], fetch),
    ).toBe(2)
    expect(err.join('')).toMatch(/not a configured directory/)
    expect(
      await cli(['pull', '--keys', 'stray,dup', '--into', 'b'], fetch),
    ).toBe(0)
    expect(JSON.parse(await readFile(join(root, 'b/en.json'), 'utf8'))).toEqual(
      {
        dup: 'one',
        stray: 'Stray',
      },
    )
    expect(
      JSON.parse(await readFile(join(root, 'a/en.json'), 'utf8')),
    ).toMatchObject({
      dup: 'one',
      a_new: 'New',
    })
  })

  it('diff exits 1 until pull brings the files in line', async () => {
    await put(
      'localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    await put('locales/en.json', '{\n  "title": "Old"\n}\n')
    const fetch = platform({ title: { en: 'Home', zh_cn: '主页' } })

    expect(await cli(['diff', '--json'], fetch)).toBe(1)
    expect(JSON.parse(out.join('')).differences).toEqual([
      {
        locale: 'en',
        key: 'title',
        kind: 'different',
        local: 'Old',
        platform: 'Home',
        draft: 'Home',
        base: null,
        onPlatform: true,
        target: { dir: 'locales', by: 'existing' },
        locations: [
          {
            dir: 'locales',
            relativePath: 'locales/en.json',
            value: 'Old',
            path: ['title'],
          },
        ],
        dirs: ['locales'],
      },
      {
        locale: 'zh_cn',
        key: 'title',
        kind: 'platform-added',
        local: null,
        platform: '主页',
        draft: '主页',
        base: null,
        onPlatform: true,
        target: { dir: 'locales', by: 'existing' },
        locations: [],
        dirs: ['locales'],
      },
    ])

    out.length = 0
    expect(await cli(['pull', '--dry-run'], fetch)).toBe(0)
    expect(out.join('')).toMatch(/Dry run: would write 2 files/)
    expect(await readFile(join(root, 'locales/en.json'), 'utf8')).toBe(
      '{\n  "title": "Old"\n}\n',
    )

    expect(await cli(['pull'], fetch)).toBe(0)
    expect(await readFile(join(root, 'locales/zh-CN.json'), 'utf8')).toBe(
      '{\n  "title": "主页"\n}\n',
    )
    expect(await cli(['diff'], fetch)).toBe(0)
  })

  it('pull --prune keeps array elements and lists them in keptInArray', async () => {
    await put(
      'localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    await put('locales/en.json', '{ "list": ["One", "Two"] }')
    const fetch = platform({ 'list.0': { en: 'First' } })

    expect(await cli(['pull', '--prune', '--json'], fetch)).toBe(0)
    expect(JSON.parse(out.join('')).files).toMatchObject([
      {
        relativePath: 'locales/en.json',
        set: ['list.0'],
        removed: [],
        keptInArray: ['list.1'],
      },
    ])
    expect(
      JSON.parse(await readFile(join(root, 'locales/en.json'), 'utf8')),
    ).toEqual({ list: ['First', 'Two'] })
  })

  it('diff --json names the config it used, relative to the working directory', async () => {
    for (const app of ['web', 'admin']) {
      await put(
        `apps/${app}/localness.config.json`,
        JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
      )
      await put(`apps/${app}/locales/en.json`, '{ "title": "Home" }')
    }
    const fetch = platform({ title: { en: 'Home' } })
    const config = join(root, 'apps', 'web', 'localness.config.json')

    expect(await cli(['diff', '--json', '--config', config], fetch)).toBe(0)
    expect(JSON.parse(out.join('')).config).toBe(
      'apps/web/localness.config.json',
    )
  })

  it('sync pulls the project changes and plans local ones for apply', async () => {
    await put(
      'localness.config.json',
      JSON.stringify({
        baseUrl: BASE_URL,
        files: { dir: 'locales', format: 'flat-json' },
      }),
    )
    await put('locales/en.json', '{ "title": "Home", "cta": "Go" }')
    await put('locales/zh-CN.json', '{ "title": "主页" }')
    const remote = project({
      title: { en: 'Home', zh_cn: '主页' },
      cta: { en: 'Go' },
    })
    expect(await cli(['sync'], remote.fetch), err.join('')).toBe(0)
    expect(
      await readFile(join(root, '.localness', 'base.json'), 'utf8'),
    ).toMatch(/"title": "Home"/)

    remote.keys.cta!.en = { draftText: 'Go now', publishedText: 'Go now' }
    await put(
      'locales/en.json',
      '{ "title": "Start", "cta": "Go", "new": "New" }',
    )
    await put('locales/zh-CN.json', '{ "title": "主页", "new": "新" }')
    out.length = 0
    expect(await cli(['diff', '--json'], remote.fetch)).toBe(1)
    expect(
      JSON.parse(out.join('')).differences.map(
        (entry: { locale: string; key: string; kind: string }) =>
          `${entry.locale} ${entry.key} ${entry.kind}`,
      ),
    ).toEqual([
      'en cta platform-changed',
      'en new local-added',
      'zh_cn new local-added',
      'en title local-changed',
    ])

    out.length = 0
    expect(await cli(['sync', '--json'], remote.fetch)).toBe(0)
    const { push } = JSON.parse(out.join(''))
    expect(
      JSON.parse(await readFile(join(root, 'locales/en.json'), 'utf8')).cta,
    ).toBe('Go now')
    expect(push.keys.map((item: { key: string }) => item.key)).toEqual([
      'new',
      'title',
    ])
    expect(remote.writes).toEqual([])

    expect(await cli(['apply', push.id], remote.fetch), err.join('')).toBe(0)
    expect(remote.writes.map((write) => write.method)).toEqual([
      'POST',
      'PATCH',
      'PATCH',
    ])
    expect(remote.writes[0]!.client).toMatch(/^cli\/\d+\.\d+\.\d+$/)
    expect(remote.keys.title!.en).toEqual({
      draftText: 'Start',
      publishedText: 'Home',
    })
    expect(await cli(['apply', push.id], remote.fetch)).toBe(2)
    expect(err.join('')).toMatch(/No plan/)

    out.length = 0
    expect(await cli(['diff', '--json'], remote.fetch)).toBe(1)
    expect(
      JSON.parse(out.join('')).differences.map(
        (entry: { key: string; kind: string }) => `${entry.key} ${entry.kind}`,
      ),
    ).toEqual(['new pending-publish', 'title pending-publish'])
  })

  it('review start --kind plan needs an id and refuses a missing or expired plan', async () => {
    expect(await cli(['review', 'start', '--kind', 'plan'], platform({}))).toBe(
      2,
    )
    expect(err.join('')).toMatch(/needs a plan id/)

    err.length = 0
    await put(
      'localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    expect(
      await cli(
        ['review', 'start', '--kind', 'plan', 'abcd1234'],
        platform({}),
      ),
    ).toBe(2)
    expect(err.join('')).toMatch(/No plan abcd1234/)

    err.length = 0
    await mkdir(join(root, '.localness', 'plans'), { recursive: true })
    await put(
      '.localness/plans/abcd1234.json',
      JSON.stringify({
        version: 1,
        id: 'abcd1234',
        createdAt: '2020-01-01T00:00:00.000Z',
        expiresAt: '2020-01-01T01:00:00.000Z',
        baseUrl: BASE_URL,
        project: null,
        content: 'published',
        sourceLocale: 'en',
        release: null,
        keys: [
          {
            key: 'title',
            create: null,
            locales: { en: { text: 'Title', platform: 'Old', draft: null } },
          },
        ],
        blocked: [],
        warnings: [],
      }),
    )
    expect(
      await cli(
        ['review', 'start', '--kind', 'plan', 'abcd1234'],
        platform({}),
      ),
      err.join(''),
    ).toBe(2)
    expect(err.join('')).toMatch(/Plan abcd1234 expired/)
  })

  it('review start --kind resolve rejects a file and reports nothing to decide', async () => {
    expect(
      await cli(
        ['review', 'start', '--kind', 'resolve', 'items.json'],
        platform({}),
      ),
    ).toBe(2)
    expect(err.join('')).toMatch(/takes no file/)

    err.length = 0
    await put(
      'localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    await put('locales/en.json', '{ "home": "Home" }')
    out.length = 0
    expect(
      await cli(
        ['review', 'start', '--kind', 'resolve', '--json'],
        platform({ home: { en: 'Home' } }),
      ),
      err.join(''),
    ).toBe(0)
    expect(JSON.parse(out.join(''))).toEqual({
      id: null,
      rows: 0,
      openedIn: null,
    })
  })

  it('diff reports an empty value and exits 1', async () => {
    await put(
      'localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    await put('locales/en.json', '{ "blank": "" }')
    expect(await cli(['diff'], project({}).fetch)).toBe(1)
    const text = out.join('')
    expect(text).toMatch(
      /empty\s+blank: "" \(empty locally, no text on remote\)/,
    )
    expect(text).toContain(
      'An empty value usually renders blank instead of falling back to the source locale; delete the key from the file to fall back, or wait for the translation.',
    )
    expect(text).toMatch(/1 empty/)
  })

  it('apply refuses a plan the project moved past', async () => {
    await put(
      'localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    await put('locales/en.json', '{ "cta": "Go" }')
    const remote = project({ cta: { en: 'Go' } })
    expect(await cli(['sync'], remote.fetch)).toBe(0)
    await put('locales/en.json', '{ "cta": "Go!" }')
    out.length = 0
    expect(await cli(['push', '--json'], remote.fetch)).toBe(0)
    const { id } = JSON.parse(out.join(''))
    remote.keys.cta!.en = { draftText: 'Other', publishedText: 'Go' }
    expect(await cli(['apply', id], remote.fetch)).toBe(2)
    expect(err.join('')).toMatch(
      /changed since plan .* \(cta\); nothing was written/,
    )
    expect(remote.writes).toEqual([])
  })

  describe('local-only keys', () => {
    const files = {
      baseUrl: BASE_URL,
      files: { dir: 'locales', format: 'flat-json' },
    }
    const adopted = (keys: string[] = []) => ({ adoptedAt: 'then', keys })

    async function legacy() {
      await put('localness.config.json', JSON.stringify(files))
      await put(
        'locales/en.json',
        '{ "home": "Home", "legacy_a": "A", "legacy_b": "B", "old_c": "C" }',
      )
      const remote = project({ home: { en: 'Home' } })
      remote.server.localOnly = { adoptedAt: null, keys: [] }
      return remote
    }

    it('push and sync refuse an unadopted project unless --keys names the keys', async () => {
      const remote = await legacy()
      expect(await cli(['push'], remote.fetch)).toBe(2)
      expect(err.join('')).toMatch(/3 keys .* local-only adopt/)
      expect(await cli(['sync'], remote.fetch)).toBe(2)
      expect(
        await cli(['push', '--keys', 'legacy_a', '--json'], remote.fetch),
      ).toBe(0)
      expect(
        JSON.parse(out.at(-1)!).keys.map((item: { key: string }) => item.key),
      ).toEqual(['legacy_a'])
      expect(await cli(['sync', '--keys', 'home'], remote.fetch)).toBe(0)
      out.length = 0
      expect(await cli(['diff', '--json'], remote.fetch)).toBe(1)
      expect(JSON.parse(out.join('')).localOnly).toEqual({
        adopted: false,
        supported: true,
        count: 0,
      })
    })

    it('review start --kind adopt says whether the project already chose', async () => {
      await put('localness.config.json', JSON.stringify(files))
      await put('locales/en.json', '{ "home": "Home", "legacy_a": "A" }')
      const remote = project({ home: { en: 'Home' } })
      remote.server.localOnly = adopted(['legacy_a'])
      expect(
        await cli(['review', 'start', '--kind', 'adopt'], remote.fetch),
      ).toBe(0)
      expect(out.join('')).toMatch(
        /chose its local-only keys .* keeps 1 key local only/,
      )
      expect(out.join('')).not.toMatch(/--none/)
      out.length = 0
      expect(
        await cli(
          ['review', 'start', '--kind', 'adopt', '--json'],
          remote.fetch,
        ),
      ).toBe(0)
      expect(JSON.parse(out.join(''))).toEqual({
        id: null,
        rows: 0,
        openedIn: null,
        adopted: true,
        localOnly: 1,
      })

      remote.server.localOnly = { adoptedAt: null, keys: [] }
      await put('locales/en.json', '{ "home": "Home" }')
      out.length = 0
      expect(
        await cli(['review', 'start', '--kind', 'adopt'], remote.fetch),
      ).toBe(0)
      expect(out.join('')).toMatch(
        /adopt --none --yes" marks the project adopted/,
      )
    })

    it('adopt previews, then writes the chosen keys with --yes', async () => {
      const remote = await legacy()
      out.length = 0
      expect(await cli(['local-only', 'adopt', '--json'], remote.fetch)).toBe(0)
      const preview = JSON.parse(out.join(''))
      expect(preview).toMatchObject({
        config: 'localness.config.json',
        adoptedAt: null,
        written: false,
        count: 3,
        remoteEmpty: false,
        groupsTruncated: 0,
      })
      expect(preview).not.toHaveProperty('wouldAdd')
      expect(preview.groups).toEqual([
        {
          id: 'locales:legacy',
          dir: 'locales',
          prefix: 'legacy',
          count: 2,
          samples: ['legacy_a', 'legacy_b'],
        },
        {
          id: 'locales:old',
          dir: 'locales',
          prefix: 'old',
          count: 1,
          samples: ['old_c'],
        },
      ])
      const listed = JSON.parse(
        await readFile(join(root, preview.listPath), 'utf8'),
      )
      expect(
        listed.groups.flatMap((group: { keys: string[] }) => group.keys),
      ).toEqual(['legacy_a', 'legacy_b', 'old_c'])
      expect(preview.listPath).toMatch(
        /^\.localness\/local-only\/adopt-.*\.json$/,
      )
      expect(
        await cli(['local-only', 'adopt', '--yes', '--dry-run'], remote.fetch),
      ).toBe(0)
      expect(remote.server.localOnlyWrites).toEqual([])

      expect(
        await cli(
          ['local-only', 'adopt', '--except-groups', 'locales:old', '--yes'],
          remote.fetch,
        ),
      ).toBe(0)
      expect(remote.server.localOnlyWrites).toEqual([
        { mode: 'add', keys: ['legacy_a', 'legacy_b'], adopt: true },
      ])
      remote.server.localOnlyWrites.length = 0
      remote.server.localOnly = { adoptedAt: null, keys: [] }
      await put('keys.txt', 'old_c\n\nlegacy_b\n')
      expect(
        await cli(
          [
            'local-only',
            'adopt',
            '--groups',
            'locales:legacy',
            '--except-file',
            'keys.txt',
            '--yes',
          ],
          remote.fetch,
        ),
      ).toBe(0)
      expect(remote.server.localOnlyWrites[0]!.keys).toEqual(['legacy_a'])
      expect(
        await cli(
          [
            'local-only',
            'adopt',
            '--keys-file',
            'keys.txt',
            '--groups',
            'locales:old',
          ],
          remote.fetch,
        ),
      ).toBe(2)
      expect(
        await cli(['local-only', 'adopt', '--groups', 'nope'], remote.fetch),
      ).toBe(2)
      expect(err.join('')).toMatch(/Unknown group: nope/)
      remote.server.localOnly = { adoptedAt: null, keys: [] }
      expect(
        await cli(
          ['local-only', 'adopt', '--except', 'old_c', '--yes'],
          remote.fetch,
        ),
      ).toBe(0)
      expect(remote.server.localOnlyWrites.at(-1)).toEqual({
        mode: 'add',
        keys: ['legacy_a', 'legacy_b'],
        adopt: true,
      })
      expect(
        await cli(['local-only', 'adopt', '--keys', 'home'], remote.fetch),
      ).toBe(2)
      expect(err.join('')).toMatch(/Not only in the locale files: home/)
      expect(
        await cli(
          ['local-only', 'adopt', '--keys', 'old_c', '--none'],
          remote.fetch,
        ),
      ).toBe(2)

      out.length = 0
      expect(await cli(['local-only', '--json'], remote.fetch)).toBe(0)
      const summary = JSON.parse(out.join(''))
      expect(summary).toMatchObject({ adoptedAt: 'now', count: 2 })
      expect(summary).not.toHaveProperty('keys')
      out.length = 0
      expect(await cli(['local-only', '--json', '--full'], remote.fetch)).toBe(
        0,
      )
      expect(JSON.parse(out.join('')).keys).toEqual(['legacy_a', 'legacy_b'])
    })

    it('adopt --none only marks the project, so everything pushes normally', async () => {
      const remote = await legacy()
      expect(
        await cli(['local-only', 'adopt', '--none', '--yes'], remote.fetch),
      ).toBe(0)
      expect(remote.server.localOnlyWrites).toEqual([
        { mode: 'add', keys: [], adopt: true },
      ])
      out.length = 0
      expect(await cli(['push', '--json'], remote.fetch)).toBe(0)
      expect(JSON.parse(out.join('')).keys).toHaveLength(3)
    })

    it('keeps local-only keys out of diff exit codes, push and sync until a person names one', async () => {
      const remote = await legacy()
      remote.server.localOnly = adopted(['legacy_a', 'legacy_b', 'old_c'])
      out.length = 0
      expect(await cli(['diff', '--json'], remote.fetch)).toBe(0)
      const diff = JSON.parse(out.join(''))
      expect(diff.localOnly).toEqual({
        adopted: true,
        supported: true,
        count: 3,
      })
      expect(diff.differences).toEqual([])
      out.length = 0
      expect(
        await cli(['diff', '--json', '--include-local-only'], remote.fetch),
      ).toBe(0)
      expect(
        JSON.parse(out.join('')).differences.map(
          (entry: { kind: string }) => entry.kind,
        ),
      ).toEqual(['local-only', 'local-only', 'local-only'])
      out.length = 0
      expect(await cli(['diff'], remote.fetch)).toBe(0)
      expect(out.join('')).toMatch(/Up to date.*\n3 local-only keys/)

      out.length = 0
      expect(await cli(['push', '--json'], remote.fetch)).toBe(0)
      expect(JSON.parse(out.join('')).keys).toEqual([])
      out.length = 0
      expect(await cli(['sync', '--json'], remote.fetch)).toBe(0)
      expect(JSON.parse(out.join('')).push.keys).toEqual([])

      out.length = 0
      expect(
        await cli(['push', '--keys', 'legacy_a', '--json'], remote.fetch),
      ).toBe(0)
      expect(JSON.parse(out.join('')).keys).toMatchObject([
        { key: 'legacy_a', create: { sourceText: 'A' } },
      ])
    })

    it('adopt --from-review applies an approved selection and skips keys that are no longer candidates', async () => {
      const remote = await legacy()
      expect(
        await cli(
          ['local-only', 'adopt', '--from-review', 'abcd1234', '--yes'],
          remote.fetch,
        ),
      ).toBe(2)
      expect(err.join('')).toMatch(/No approved adoption/)

      await put(
        '.localness/review/abcd1234.selection.json',
        JSON.stringify({
          id: 'abcd1234',
          none: false,
          keys: ['legacy_a', 'legacy_b', 'gone'],
        }),
      )
      remote.keys.legacy_b = {
        en: { draftText: 'B', publishedText: 'B' },
      }
      out.length = 0
      expect(
        await cli(
          [
            'local-only',
            'adopt',
            '--from-review',
            'abcd1234',
            '--yes',
            '--json',
          ],
          remote.fetch,
        ),
      ).toBe(0)
      expect(JSON.parse(out.join(''))).toMatchObject({
        written: true,
        count: 1,
        skipped: 2,
      })
      expect(remote.server.localOnlyWrites).toEqual([
        { mode: 'add', keys: ['legacy_a'], adopt: true },
      ])

      await put(
        '.localness/review/abcd1234.selection.json',
        JSON.stringify({ id: 'abcd1234', none: true, keys: [] }),
      )
      expect(
        await cli(
          ['local-only', 'adopt', '--from-review', 'abcd1234', '--yes'],
          remote.fetch,
        ),
      ).toBe(0)
      expect(remote.server.localOnlyWrites.at(-1)).toEqual({
        mode: 'add',
        keys: [],
        adopt: true,
      })
      expect(
        await cli(
          ['local-only', 'adopt', '--from-review', 'abcd1234', '--none'],
          remote.fetch,
        ),
      ).toBe(2)
    })

    it('adopt summarises at most 20 groups', async () => {
      await put('localness.config.json', JSON.stringify(files))
      const texts = Object.fromEntries(
        Array.from({ length: 25 }, (_, i) => [
          `p${String(i).padStart(2, '0')}_x`,
          'X',
        ]),
      )
      await put('locales/en.json', JSON.stringify(texts))
      const remote = project({})
      remote.server.localOnly = { adoptedAt: null, keys: [] }
      expect(await cli(['local-only', 'adopt', '--json'], remote.fetch)).toBe(0)
      const result = JSON.parse(out.join(''))
      expect(result).toMatchObject({
        count: 25,
        groupsTruncated: 5,
        remoteEmpty: true,
      })
      expect(result.groups).toHaveLength(20)
      const listed = JSON.parse(
        await readFile(join(root, result.listPath), 'utf8'),
      )
      expect(listed.groups).toHaveLength(25)
    })

    it('add and remove edit the list', async () => {
      const remote = await legacy()
      expect(
        await cli(['local-only', 'add', 'legacy_a', 'old_c'], remote.fetch),
      ).toBe(0)
      expect(remote.server.localOnly?.keys).toEqual(['legacy_a', 'old_c'])
      expect(await cli(['local-only', 'remove', 'old_c'], remote.fetch)).toBe(0)
      expect(remote.server.localOnly?.keys).toEqual(['legacy_a'])
      expect(await cli(['local-only', 'add'], remote.fetch)).toBe(2)
    })

    it('treats a server without the feature as unsupported and never gates', async () => {
      const remote = await legacy()
      remote.server.localOnly = null
      expect(await cli(['push', '--json'], remote.fetch)).toBe(0)
      expect(JSON.parse(out.join('')).keys).toHaveLength(3)
      out.length = 0
      expect(await cli(['diff', '--json'], remote.fetch)).toBe(1)
      expect(JSON.parse(out.join('')).localOnly).toMatchObject({
        adopted: false,
        supported: false,
      })
      expect(await cli(['local-only', 'adopt', '--yes'], remote.fetch)).toBe(2)
      expect(err.join('')).toMatch(/does not support local-only/)
    })

    it('init marks a project with nothing to choose as adopted and only notes the rest', async () => {
      await put('src/locales/en.json', '{ "home": "Home" }')
      await put('src/locales/zh-cn.json', '{}')
      const remote = project({ home: { en: 'Home' } })
      remote.server.localOnly = { adoptedAt: null, keys: [] }
      expect(
        await cli(['init', '--base-url', BASE_URL, '--json'], remote.fetch),
      ).toBe(0)
      expect(JSON.parse(out.join('')).localOnly).toEqual({
        adopted: true,
        localAdded: 0,
        remoteEmpty: false,
      })
      expect(remote.server.localOnlyWrites).toEqual([
        { mode: 'add', keys: [], adopt: true },
      ])

      const other = project({})
      other.server.localOnly = { adoptedAt: null, keys: [] }
      out.length = 0
      expect(
        await cli(
          ['init', '--base-url', BASE_URL, '--force', '--json'],
          other.fetch,
        ),
      ).toBe(0)
      const result = JSON.parse(out.join(''))
      expect(result.localOnly).toEqual({
        adopted: false,
        localAdded: 1,
        remoteEmpty: true,
      })
      expect(result.notes.join('\n')).toMatch(/local-only adopt --none/)
      expect(other.server.localOnlyWrites).toEqual([])

      expect(
        await cli(
          ['init', '--base-url', BASE_URL, '--force', '--dry-run'],
          remote.fetch,
        ),
      ).toBe(0)
      expect(remote.server.localOnlyWrites).toHaveLength(1)
    })
  })

  describe('bounded JSON', () => {
    const flat = {
      baseUrl: BASE_URL,
      files: { dir: 'locales', format: 'flat-json' },
    }
    const names = (count: number, prefix: string) =>
      Array.from(
        { length: count },
        (_, i) => `${prefix}${String(i).padStart(2, '0')}`,
      )

    it('diff --json shows 20 differences, ask kinds first, and writes the rest to fullPath', async () => {
      await put('localness.config.json', JSON.stringify(flat))
      await put('locales/en.json', '{ "z1": "L1", "z2": "L2" }')
      const remote = project({
        z1: { en: 'R1' },
        z2: { en: 'R2' },
        ...Object.fromEntries(names(25, 'a').map((key) => [key, { en: 'A' }])),
      })

      expect(await cli(['diff', '--json', '--full'], remote.fetch)).toBe(1)
      const whole = JSON.parse(out.join(''))
      expect(whole.differences).toHaveLength(27)
      expect(whole.fullPath).toBeNull()
      await expect(
        readdir(join(root, '.localness', 'output')),
      ).rejects.toThrow()

      out.length = 0
      expect(await cli(['diff', '--json'], remote.fetch)).toBe(1)
      const shown = JSON.parse(out.join(''))
      expect(shown.differences).toHaveLength(20)
      expect(shown.differencesTotal).toBe(27)
      expect(shown.counts).toEqual({
        byKind: { 'platform-added': 25, different: 2 },
        byLocale: { en: 27 },
      })
      expect(
        shown.differences
          .slice(0, 3)
          .map((entry: { key: string; kind: string }) => entry.key),
      ).toEqual(['z1', 'z2', 'a00'])
      expect(shown.fullPath).toMatch(/^\.localness\/output\/diff-.*\.json$/)
      const saved = JSON.parse(
        await readFile(join(root, shown.fullPath), 'utf8'),
      )
      expect(saved.differences).toHaveLength(27)
      expect(saved.differencesTotal).toBe(27)

      out.length = 0
      expect(
        await cli(
          ['diff', '--json', '--kind', 'platform-added', '--match', 'a0*'],
          remote.fetch,
        ),
      ).toBe(1)
      expect(JSON.parse(out.join(''))).toMatchObject({
        differencesTotal: 10,
        fullPath: null,
      })

      out.length = 0
      expect(await cli(['pull', '--json'], remote.fetch)).toBe(0)
      const pulled = JSON.parse(out.join(''))
      expect(pulled.files[0]).toMatchObject({ setTotal: 27, skippedTotal: 0 })
      expect(pulled.files[0].set).toHaveLength(20)
      expect(pulled.fullPath).toMatch(/^\.localness\/output\/pull-/)
    })

    it('push and apply --json cap keys and written, new keys first', async () => {
      await put('localness.config.json', JSON.stringify(flat))
      await put('locales/en.json', '{ "old": "Old" }')
      const remote = project({ old: { en: 'Old' } })
      expect(await cli(['pull'], remote.fetch)).toBe(0)
      const local = Object.fromEntries(
        names(25, 'n').map((key) => [key, 'New']),
      )
      await put('locales/en.json', JSON.stringify({ ...local, old: 'Edited' }))

      out.length = 0
      expect(await cli(['push', '--json'], remote.fetch), err.join('')).toBe(0)
      const pushed = JSON.parse(out.join(''))
      expect(pushed).toMatchObject({ keysTotal: 26, createdTotal: 25 })
      expect(pushed.keys).toHaveLength(20)
      expect(
        pushed.keys.every((item: { create: unknown }) => item.create),
      ).toBe(true)
      expect(pushed.fullPath).toMatch(/^\.localness\/output\/push-/)

      out.length = 0
      expect(await cli(['apply', pushed.id, '--json'], remote.fetch)).toBe(0)
      const applied = JSON.parse(out.join(''))
      expect(applied.written).toHaveLength(20)
      expect(applied.writtenTotal).toBe(26)
      expect(applied.fullPath).toMatch(/^\.localness\/output\/apply-/)
    })

    it('pull --kind takes one kind in the named locales; --match narrows', async () => {
      await put('localness.config.json', JSON.stringify(flat))
      await put('locales/en.json', '{ "d1": "L", "c1": "C" }')
      await put('locales/zh-CN.json', '{ "d1": "L2" }')
      const remote = project({
        d1: { en: 'R', zh_cn: 'R2' },
        c1: { en: 'C' },
        c2: { en: 'C2' },
        x1: { en: 'X' },
      })
      const read = async (file: string) =>
        JSON.parse(await readFile(join(root, 'locales', file), 'utf8'))

      expect(
        await cli(
          ['pull', '--kind', 'different', '--locales', 'en'],
          remote.fetch,
        ),
        err.join(''),
      ).toBe(0)
      expect(await read('en.json')).toEqual({ d1: 'R', c1: 'C' })
      expect(await read('zh-CN.json')).toEqual({ d1: 'L2' })

      expect(await cli(['pull', '--kind', 'empty'], remote.fetch)).toBe(2)
      expect(err.join('')).toMatch(/--kind takes .*; not empty/)
      expect(
        await cli(['pull', '--kind', 'platform-deleted'], remote.fetch),
      ).toBe(2)
      expect(err.join('')).toMatch(/only with --prune/)
      expect(await cli(['push', '--kind', 'local-only'], remote.fetch)).toBe(2)
      expect(err.join('')).toMatch(/naming it with --keys/)

      expect(await cli(['pull', '--match', 'c*'], remote.fetch)).toBe(0)
      expect(await read('en.json')).toEqual({ d1: 'R', c1: 'C', c2: 'C2' })
      expect(await read('zh-CN.json')).toEqual({ d1: 'L2' })
    })

    it('--keys-file works like --keys and cannot be combined with it', async () => {
      await put('localness.config.json', JSON.stringify(flat))
      await put('locales/en.json', '{ "a": "A", "b": "B", "c": "C" }')
      await put('keys.txt', 'a\nb\n')
      await put('keys.json', '["c"]')
      const remote = project({ a: { en: 'RA' }, b: { en: 'RB' } })

      expect(
        await cli(['diff', '--json', '--keys-file', 'keys.txt'], remote.fetch),
      ).toBe(1)
      expect(JSON.parse(out.join('')).differencesTotal).toBe(2)
      out.length = 0
      expect(
        await cli(['push', '--json', '--keys-file', 'keys.json'], remote.fetch),
      ).toBe(0)
      expect(
        JSON.parse(out.join('')).keys.map((item: { key: string }) => item.key),
      ).toEqual(['c'])
      expect(await cli(['pull', '--keys-file', 'keys.txt'], remote.fetch)).toBe(
        0,
      )
      expect(
        JSON.parse(await readFile(join(root, 'locales/en.json'), 'utf8')),
      ).toEqual({ a: 'RA', b: 'RB', c: 'C' })
      expect(
        await cli(
          ['pull', '--keys', 'a', '--keys-file', 'keys.txt'],
          remote.fetch,
        ),
      ).toBe(2)
      expect(err.join('')).toMatch(/--keys or --keys-file, not both/)
    })

    it('review wait summarises a resolve result and moves long key lists to files', async () => {
      await put('localness.config.json', JSON.stringify(flat))
      const id = 'abcd1234'
      const pulled = names(25, 'k')
      const items = [
        ...pulled.map((key) => ({
          key,
          locale: 'en',
          kind: 'different',
          action: 'pull',
        })),
        { key: 'b', locale: 'en', kind: 'conflict', action: 'push' },
        { key: 'c', locale: 'en', kind: 'conflict', action: 'skip' },
      ]
      await put(
        `.localness/review/${id}.json`,
        JSON.stringify({ kind: 'resolve', id, config: '', rows: [] }),
      )
      await put(
        `.localness/review/${id}.result.json`,
        JSON.stringify({
          id,
          kind: 'resolve',
          status: 'approved',
          items,
          commands: [],
        }),
      )

      expect(await cli(['review', 'wait', id], platform({}))).toBe(0)
      const result = JSON.parse(out.join(''))
      expect(result).toEqual({
        id,
        kind: 'resolve',
        status: 'approved',
        counts: { pull: 25, push: 1, prune: 0, skip: 1 },
        commands: [
          `localness pull --keys-file .localness/review/${id}.keys-1.txt --locales en`,
          'localness push --keys b --locales en --json',
        ],
        itemsPath: `.localness/review/${id}.items.json`,
      })
      expect(
        (
          await readFile(
            join(root, `.localness/review/${id}.keys-1.txt`),
            'utf8',
          )
        ).split('\n'),
      ).toEqual([...pulled, ''])
      expect(
        JSON.parse(await readFile(join(root, result.itemsPath), 'utf8')),
      ).toEqual(items)

      out.length = 0
      expect(await cli(['review', 'wait', id, '--full'], platform({}))).toBe(0)
      expect(JSON.parse(out.join(''))).toMatchObject({ itemsPath: null, items })
    })
  })

  it('releases picks the label for new keys and relabels existing ones', async () => {
    await put(
      'localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    await put('locales/en.json', '{ "cart": { "buy": "Buy", "pay": "Pay" } }')
    const remote = project({
      'cart.buy': { en: 'Buy' },
      'cart.pay': { en: 'Pay' },
      home: { en: 'Home' },
    })
    const config = async () =>
      JSON.parse(await readFile(join(root, 'localness.config.json'), 'utf8'))

    expect(await cli(['releases', 'use', 'V9'], remote.fetch)).toBe(2)
    expect(err.join('')).toMatch(/no release "V9"; it has v2/)
    expect(await cli(['releases', 'use'], remote.fetch)).toBe(2)
    expect(await cli(['releases', 'use', 'V2'], remote.fetch)).toBe(0)
    expect((await config()).release).toBe('v2')
    out.length = 0
    expect(await cli(['releases'], remote.fetch)).toBe(0)
    expect(out.join('')).toBe('* v2\n')

    expect(await cli(['releases', 'create', 'v3', '--use'], remote.fetch)).toBe(
      0,
    )
    expect((await config()).release).toBe('v3')
    expect(await cli(['releases', 'use', '--none'], remote.fetch)).toBe(0)
    expect((await config()).release).toBeUndefined()

    out.length = 0
    expect(
      await cli(['releases', 'add', 'v2', '--match', 'cart.*'], remote.fetch),
    ).toBe(0)
    expect(out.join('')).toMatch(/cart\.buy\n  cart\.pay\n.*pass --yes/s)
    expect(remote.labels).toEqual({})
    expect(
      await cli(
        ['releases', 'add', 'v2', '--match', 'cart.*', '--yes'],
        remote.fetch,
      ),
    ).toBe(0)
    expect(remote.labels).toEqual({ 'cart.buy': [3], 'cart.pay': [3] })
    expect(
      await cli(['releases', 'remove', 'v2', 'cart.pay'], remote.fetch),
    ).toBe(0)
    expect(remote.labels['cart.pay']).toEqual([])
    expect(await cli(['releases', 'add', 'v2', 'nope'], remote.fetch)).toBe(2)
    expect(err.join('')).toMatch(/no key nope/)

    await cli(['sync'], remote.fetch)
    await cli(['releases', 'use', 'v2'], remote.fetch)
    await put(
      'locales/en.json',
      '{ "cart": { "buy": "Buy", "pay": "Pay", "new": "New" } }',
    )
    out.length = 0
    expect(await cli(['push'], remote.fetch), err.join('')).toBe(0)
    expect(out.join('')).toMatch(/1 key \(1 new, labelled v2\)/)
    const id = /Plan (\S+):/.exec(out.join(''))![1]!
    expect(await cli(['apply', id], remote.fetch), err.join('')).toBe(0)
    expect(remote.labels['cart.new']).toEqual([3])
  })

  it('match lists every key a text has; --json adds the naming rules', async () => {
    await put(
      'localness.config.json',
      JSON.stringify({
        baseUrl: BASE_URL,
        files: { dir: 'locales', pattern: '{locale}.json' },
      }),
    )
    const keyConvention = {
      prefix: 'web',
      separator: '_',
      style: 'snake_case',
      maxDepth: 3,
      guidance: null,
    }
    const base = platform({
      save: { en: 'Save' },
      ok: { en: 'OK' },
      dialog_ok: { en: 'OK' },
    })
    await put(
      'locales/en.json',
      JSON.stringify({
        save: 'Save',
        ok: 'OK',
        draft_ok: ' OK\n',
        hello: 'Hi',
      }),
    )
    const fetch: FetchLike = async (input, init) => {
      const response = await base(input, init)
      if (!new URL(input).pathname.endsWith('/meta')) return response
      const meta = (await response.json()) as object
      const body = {
        ...meta,
        keyConvention,
        namespaces: [{ id: 1, name: 'cart', sort: 0 }],
      }
      return { ...response, json: async () => body }
    }
    expect(await cli(['match', 'Save', 'OK', 'Hello'], fetch)).toBe(0)
    expect(out.join('')).toBe(
      '"Save" -> save\n"OK" -> 3 keys, pick one: ok, dialog_ok, draft_ok (local)\n"Hello" -> no key\n',
    )
    out.length = 0
    expect(await cli(['match', '--json', 'Save'], fetch)).toBe(0)
    expect(JSON.parse(out.join(''))).toMatchObject({
      matches: [{ text: 'Save', keys: [{ key: 'save', source: 'platform' }] }],
      convention: keyConvention,
      namespaces: ['cart'],
    })
    expect(await cli(['match'], fetch)).toBe(2)
  })

  it('fails without a token', async () => {
    await put('localness.config.json', JSON.stringify({ baseUrl: BASE_URL }))
    expect(await cli(['diff'], platform({}), '')).toBe(2)
    expect(err.join('')).toMatch(/LOCALNESS_TOKEN/)
  })

  it('prefers the token in .env.local next to the config', async () => {
    await put(
      'localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    await put('.env.local', '# local\nexport LOCALNESS_TOKEN="lnk_file"\n')
    const seen: string[] = []
    const fetch: FetchLike = (input, init) => {
      seen.push(new Headers(init?.headers).get('authorization') ?? '')
      return platform({})(input, init)
    }
    expect(await cli(['diff'], fetch, 'lnk_env'), err.join('')).toBe(0)
    expect(seen).not.toHaveLength(0)
    expect(seen.every((value) => value === 'Bearer lnk_file')).toBe(true)
  })

  it('skill install writes one Skill, keeps hand edits and flags old copies', async () => {
    await mkdir(join(root, '.git'))
    await put(
      'app/localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    const skill = join(root, '.claude/skills/localness/SKILL.md')
    const install = (...args: string[]) =>
      run(['skill', 'install', ...args], {
        cwd: join(root, 'app'),
        env: {},
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        home: join(root, 'home'),
      })

    expect(await install(), err.join('')).toBe(0)
    const text = await readFile(skill, 'utf8')
    expect(text).toMatch(/^name: localness$/m)
    expect(text).not.toMatch(/\{\{version\}\}|localness-hash: ''/)
    out.length = 0
    expect(await install()).toBe(0)
    expect(out.join('')).toMatch(/unchanged/)

    await writeFile(skill, `${text}\nExtra rule.\n`)
    expect(await install()).toBe(2)
    expect(await readFile(skill, 'utf8')).toMatch(/Extra rule/)
    expect(await install('--force')).toBe(0)
    expect(await readFile(skill, 'utf8')).toBe(text)

    const reference = join(dirname(skill), 'references', 'extract.md')
    const referenceText = await readFile(reference, 'utf8')
    await writeFile(reference, `${referenceText}\nExtra step.\n`)
    expect(await install()).toBe(2)
    expect(await install('--force')).toBe(0)
    expect(await readFile(reference, 'utf8')).toBe(referenceText)

    // A single-file install from an older CLI is replaced, not kept as edited.
    await rm(dirname(reference), { recursive: true })
    const single = text.replace(/localness-hash: '[^']*'/, "localness-hash: ''")
    const hash = createHash('sha256').update(single).digest('hex').slice(0, 16)
    await writeFile(
      skill,
      single.replace("localness-hash: ''", `localness-hash: '${hash}'`),
    )
    expect(await install()).toBe(0)
    expect(await readFile(reference, 'utf8')).toBe(referenceText)

    await writeFile(
      skill,
      text.replace(/localness-cli: '[^']*'/, "localness-cli: '0.0.1'"),
    )
    await cli(['diff'], platform({}))
    expect(err.join('')).toMatch(/is for CLI 0\.0\.1/)
  })

  it('skill install --agents-md adds or replaces its block', async () => {
    await mkdir(join(root, '.git'))
    await put('AGENTS.md', '# Repo\n\nBuild with pnpm.\n')
    const install = () =>
      cli(['skill', 'install', '--agent', 'codex', '--agents-md'], platform({}))

    expect(await install(), err.join('')).toBe(0)
    expect(await install()).toBe(0)
    const agents = await readFile(join(root, 'AGENTS.md'), 'utf8')
    expect(agents).toMatch(
      /^# Repo\n\nBuild with pnpm\.\n\n<!-- localness:start -->/,
    )
    expect(agents.match(/localness:start/g)).toHaveLength(1)
    expect(agents).toContain('.agents/skills/localness/SKILL.md')
  })

  it('skill install --root puts it in a subfolder and diff still checks it', async () => {
    await mkdir(join(root, '.git'))
    await put(
      'app/localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    expect(await cli(['skill', 'install', '--root', 'app'], platform({}))).toBe(
      0,
    )
    const skill = join(root, 'app/.claude/skills/localness/SKILL.md')
    const text = await readFile(skill, 'utf8')
    await writeFile(
      skill,
      text.replace(/localness-cli: '[^']*'/, "localness-cli: '0.0.1'"),
    )
    await cli(['diff', '--config', 'app/localness.config.json'], platform({}))
    expect(err.join('')).toMatch(/is for CLI 0\.0\.1.*--root app/)
  })

  it('skill install --global writes into the home folder', async () => {
    await mkdir(join(root, '.git'))
    await put(
      'localness.config.json',
      JSON.stringify({ baseUrl: BASE_URL, files: { dir: 'locales' } }),
    )
    const skill = join(root, 'home/.cursor/skills/localness/SKILL.md')
    expect(
      await cli(
        ['skill', 'install', '--global', '--agent', 'cursor'],
        platform({}),
      ),
      err.join(''),
    ).toBe(0)
    expect(out.join('')).toContain(
      join('~', '.cursor/skills/localness/SKILL.md'),
    )
    const text = await readFile(skill, 'utf8')
    expect(text).toMatch(/^name: localness$/m)
    await expect(
      readFile(join(root, '.claude/skills/localness/SKILL.md')),
    ).rejects.toThrow()

    await writeFile(
      skill,
      text.replace(/localness-cli: '[^']*'/, "localness-cli: '0.0.1'"),
    )
    await cli(['diff'], platform({}))
    expect(err.join('')).toMatch(/is for CLI 0\.0\.1.*install --global/)
  })

  it('skill install --global refuses --root and --agents-md', async () => {
    for (const flag of ['--root', '--agents-md']) {
      const args = flag === '--root' ? [flag, 'app'] : [flag]
      err.length = 0
      expect(
        await cli(['skill', 'install', '--global', ...args], platform({})),
      ).toBe(2)
      expect(err.join('')).toContain(`--global cannot be combined with ${flag}`)
    }
  })
})

describe('skillDirsFor', () => {
  it('picks the fewest home folders the agents read', () => {
    expect(skillDirsFor(['cursor'], GLOBAL_SKILLS)).toEqual(['.cursor/skills'])
    expect(
      skillDirsFor(['copilot', 'claude', 'cursor'], GLOBAL_SKILLS),
    ).toEqual(['.claude/skills', '.copilot/skills'])
    expect(skillDirsFor(['codex'], GLOBAL_SKILLS)).toEqual(['.agents/skills'])
  })

  it('picks the fewest folders the agents read', () => {
    expect(skillDirsFor(['copilot', 'claude', 'cursor'])).toEqual([
      '.claude/skills',
    ])
    expect(skillDirsFor(['copilot'])).toEqual(['.github/skills'])
    expect(skillDirsFor(['copilot', 'cursor'])).toEqual(['.agents/skills'])
    expect(skillDirsFor(['claude', 'codex']).sort()).toEqual([
      '.agents/skills',
      '.claude/skills',
    ])
  })
})

describe('clientOf', () => {
  it('marks runs inside a coding agent, unless LOCALNESS_AGENT says otherwise', () => {
    expect(clientOf({})).toMatch(/^cli\/[\d.]+$/)
    expect(clientOf({ CLAUDECODE: '1' })).toMatch(/; agent$/)
    expect(clientOf({ CLAUDECODE: '1', LOCALNESS_AGENT: '0' })).not.toMatch(
      /agent/,
    )
    expect(clientOf({ LOCALNESS_AGENT: '1' })).toMatch(/; agent$/)
  })
})

describe('parseEnvFile', () => {
  it('reads quoted, exported and commented values', () => {
    expect(
      parseEnvFile(
        '# c\nexport A=1\nB = \'two words\'\nC=x # note\nD="#hash"\nbad line\n',
      ),
    ).toEqual({ A: '1', B: 'two words', C: 'x', D: '#hash' })
  })
})
