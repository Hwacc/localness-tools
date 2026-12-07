import * as vscode from 'vscode'
import type { DataController } from './controller'
import type { ProjectData } from './core/data'
import { buildLocalTranslations, buildTranslations } from './core/coverage'
import {
  buildHoverInfo,
  buildLocalHoverInfo,
  buildPrefixHoverInfo,
  renderHoverMarkdown,
  renderPrefixHoverMarkdown,
  type HoverInfo,
} from './core/hover'
import { keyUrl } from './core/urls'
import type { DeliveryKeyState } from '@localness/sdk'
import type { LocalChanges } from './localChanges'
import type { KeyMatcher } from './matcher'
import { readSettings } from './settings'

export const COVERAGE_TIMEOUT_MS = 1000

/** Cached coverage when present, else the key's hover info without it. */
export function hoverInfoFor(
  controller: DataController,
  data: ProjectData,
  state: DeliveryKeyState,
  coverage: DeliveryKeyState | undefined = controller.coverage.peek(state.key),
): HoverInfo {
  const info = buildHoverInfo(state, {
    sourceLocale: data.sourceLocale,
    displayLocale: data.displayLocale,
    releaseNames: data.releaseNames,
    url: keyUrl({
      baseUrl: controller.baseUrl,
      projectId: data.projectId,
      keyId: state.id,
    }),
  })
  if (coverage) {
    info.translations = buildTranslations(coverage, data.locales, [
      data.sourceLocale,
      data.displayLocale,
    ])
  }
  return info
}

function commandLink(
  label: string,
  command: string,
  arg: unknown,
  title: string,
) {
  const args = encodeURIComponent(JSON.stringify([arg]))
  return `[${label}](command:${command}?${args} "${title}")`
}

const editLink = (key: string, locale: string) =>
  commandLink(
    '$(edit)',
    'localness.editTranslation',
    { key, locale },
    `Edit ${locale}`,
  )

const fileLink = (key: string, locale: string) =>
  commandLink(
    '$(go-to-file)',
    'localness.openLocalFile',
    { key, locale },
    `Open in the ${locale} locale file`,
  )

const LOCAL_LINKS = (key: string) => ({
  edit: (locale: string) => fileLink(key, locale),
  row: (locale: string) => fileLink(key, locale),
  title: [commandLink('$(copy)', 'localness.copyKey', { key }, 'Copy key')],
  footer: [
    commandLink(
      '$(cloud-upload) Push to remote',
      'localness.sync.pushKey',
      key,
      'Create the key on remote from the locale files',
    ),
  ],
})

export function hoverMarkdown(info: HoverInfo) {
  const { key } = info
  const markdown = new vscode.MarkdownString(
    renderHoverMarkdown(
      info,
      info.url === undefined
        ? LOCAL_LINKS(key)
        : {
            edit: (locale) => editLink(key, locale),
            row: (locale) => editLink(key, locale),
            title: [
              commandLink('$(copy)', 'localness.copyKey', { key }, 'Copy key'),
            ],
            footer: [
              commandLink(
                '$(globe) Edit locales…',
                'localness.editTranslation',
                { key },
                'Edit any locale of this key',
              ),
              commandLink(
                '$(tag) Releases…',
                'localness.editReleases',
                { key },
                'Edit the releases this key is labelled with',
              ),
            ],
          },
    ),
  )
  markdown.supportThemeIcons = true
  markdown.supportHtml = true
  markdown.isTrusted = {
    enabledCommands: [
      'localness.editTranslation',
      'localness.copyKey',
      'localness.editReleases',
      'localness.sync.pushKey',
      'localness.openLocalFile',
    ],
  }
  return markdown
}

export function registerHover(
  controller: DataController,
  matcher: KeyMatcher,
  changes: LocalChanges,
): vscode.Disposable {
  const provider: vscode.HoverProvider = {
    async provideHover(document, position, token) {
      const data = controller.data
      if (!data) return undefined
      const hit = matcher
        .keysIn(document)
        .find((match) => match.range.contains(position))
      if (!hit) return undefined
      const state = data.index.get(hit.key)
      if (!state) {
        const local = changes.localOnly.get(hit.key)
        if (local) {
          const info = buildLocalHoverInfo(
            hit.key,
            local,
            data,
            changes.keptLocal.has(hit.key),
          )
          info.translations = buildLocalTranslations(
            local,
            data.locales,
            changes.comparedLocales,
            [data.sourceLocale, data.displayLocale],
          )
          return new vscode.Hover(hoverMarkdown(info), hit.range)
        }
        const prefix = buildPrefixHoverInfo(
          hit.key,
          data.index,
          changes.localOnly,
          data.displayLocale,
        )
        if (!prefix) return undefined
        const markdown = new vscode.MarkdownString(
          renderPrefixHoverMarkdown(prefix),
        )
        markdown.supportThemeIcons = true
        markdown.supportHtml = true
        return new vscode.Hover(markdown, hit.range)
      }
      const abort = new AbortController()
      const cancelled = token.onCancellationRequested(() => abort.abort())
      try {
        const coverage = await controller.coverage.get(
          hit.key,
          COVERAGE_TIMEOUT_MS,
          abort.signal,
        )
        return new vscode.Hover(
          hoverMarkdown(hoverInfoFor(controller, data, state, coverage)),
          hit.range,
        )
      } finally {
        cancelled.dispose()
      }
    },
  }

  let registration: vscode.Disposable | undefined
  const register = () => {
    registration?.dispose()
    registration = vscode.languages.registerHoverProvider(
      readSettings().languages.map((language) => ({ language })),
      provider,
    )
  }
  register()
  return vscode.Disposable.from(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('localness.languages')) register()
    }),
    { dispose: () => registration?.dispose() },
  )
}
