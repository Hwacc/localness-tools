import * as vscode from 'vscode'
import type { DeliveryKeyState, DeliveryLocaleStateName } from '@localness/sdk'
import type { DataController } from './controller'
import type { WorkspaceConfigs } from './configs'
import { STATE_ICONS, stateFor, truncate, textFor } from './core/keys'
import { filterByRelease, type ReleaseFilter } from './core/releases'
import {
  PAGE_SIZE,
  describeRemote,
  groupByState,
  pageOf,
  upToDatePercent,
  splitLargeGroup,
} from './core/remote'
import { projectUrl } from './core/urls'
import { COVERAGE_TIMEOUT_MS, hoverInfoFor, hoverMarkdown } from './hover'
import type { LocalChanges } from './localChanges'

interface KeyItem {
  key: string
  state: DeliveryKeyState
}

/** `group.items` carries the keys, which the release editor reads. */
type Node =
  | {
      type: 'group'
      id: string
      label: string
      icon: string
      expanded: boolean
      /** `state` groups split by namespace when large. */
      level: 'state' | 'namespace'
      state: DeliveryLocaleStateName
      group: { items: KeyItem[] }
    }
  | ({ type: 'key' } & KeyItem)
  | { type: 'more'; parentId: string; count: number }

const GROUP_LABELS: Record<DeliveryLocaleStateName, string> = {
  unpublished: 'Not published',
  outdated: 'Outdated',
  draft: 'Edited',
  published: 'Published',
}

const keyItem = (state: DeliveryKeyState): KeyItem => ({
  key: state.key,
  state,
})

class RemoteTreeProvider implements vscode.TreeDataProvider<Node> {
  readonly #emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeTreeData = this.#emitter.event
  readonly #limits = new Map<string, number>()

  filter: ReleaseFilter

  constructor(
    private readonly controller: DataController,
    private readonly changes: LocalChanges,
  ) {}

  refresh() {
    this.#emitter.fire()
  }

  showMore(parentId: string) {
    this.#limits.set(
      parentId,
      (this.#limits.get(parentId) ?? PAGE_SIZE) + PAGE_SIZE,
    )
    this.refresh()
  }

  /** The keys shown, after the release filter. */
  get keys() {
    const data = this.controller.data
    return data ? filterByRelease(data.keys, this.filter) : []
  }

  #paged<T>(parentId: string, items: readonly T[], make: (item: T) => Node) {
    const { shown, more } = pageOf(
      items,
      this.#limits.get(parentId) ?? PAGE_SIZE,
    )
    const nodes = shown.map(make)
    if (more > 0) nodes.push({ type: 'more', parentId, count: more })
    return nodes
  }

  getChildren(node?: Node): Node[] {
    const data = this.controller.data
    if (!data) return []
    if (!node) {
      return groupByState(this.keys, data.displayLocale).map(
        ({ state, keys }): Node => ({
          type: 'group',
          id: `state:${state}`,
          label:
            state === 'published'
              ? GROUP_LABELS[state]
              : `${GROUP_LABELS[state]} (${data.displayLocale})`,
          icon: STATE_ICONS[state],
          expanded: state !== 'published',
          level: 'state',
          state,
          group: { items: keys.map(keyItem) },
        }),
      )
    }
    if (node.type !== 'group') return []
    const { items } = node.group
    const keyNode = (item: KeyItem): Node => ({ type: 'key', ...item })
    const split =
      node.level === 'state'
        ? splitLargeGroup(items, data.namespaces, data.keyPrefix)
        : undefined
    if (!split) return this.#paged(node.id, items, keyNode)
    return this.#paged(node.id, split, (group): Node => ({
      type: 'group',
      id: `${node.id}:ns:${group.name ?? ''}`,
      label: group.name ?? 'Ungrouped',
      icon: 'symbol-namespace',
      expanded: false,
      level: 'namespace',
      state: node.state,
      group: { items: group.items },
    }))
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.type === 'more') {
      const item = new vscode.TreeItem(`Show ${node.count} more…`)
      item.id = `more:${node.parentId}`
      item.iconPath = new vscode.ThemeIcon('ellipsis')
      item.command = {
        command: 'localness.remote.showMore',
        title: 'Show more',
        arguments: [node.parentId],
      }
      return item
    }
    if (node.type === 'group') {
      const item = new vscode.TreeItem(
        node.label,
        node.expanded
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed,
      )
      item.id = node.id
      item.contextValue = 'group'
      item.description = String(node.group.items.length)
      item.iconPath = new vscode.ThemeIcon(node.icon)
      return item
    }
    const data = this.controller.data
    const { state, key } = node
    const item = new vscode.TreeItem(key)
    item.id = `key:${state.id}`
    item.contextValue = this.changes.pullable.has(key) ? 'key.pull' : 'key'
    item.command = {
      command: 'localness.findUsages',
      title: 'Find usages',
      arguments: [key],
    }
    if (data) {
      const text = textFor(state, data.displayLocale)
      item.description = text === undefined ? undefined : truncate(text, 60)
      item.iconPath = new vscode.ThemeIcon(
        STATE_ICONS[stateFor(state, data.displayLocale)],
      )
      // Left unset until cached, so VS Code asks resolveTreeItem, which fetches it.
      if (this.controller.coverage.peek(key)) {
        item.tooltip = hoverMarkdown(hoverInfoFor(this.controller, data, state))
      }
    }
    return item
  }

  async resolveTreeItem(
    item: vscode.TreeItem,
    node: Node,
    token: vscode.CancellationToken,
  ): Promise<vscode.TreeItem> {
    const data = this.controller.data
    if (node.type !== 'key' || !data) return item
    const abort = new AbortController()
    const cancelled = token.onCancellationRequested(() => abort.abort())
    try {
      const coverage = await this.controller.coverage.get(
        node.key,
        COVERAGE_TIMEOUT_MS,
        abort.signal,
      )
      item.tooltip = hoverMarkdown(
        hoverInfoFor(this.controller, data, node.state, coverage),
      )
    } finally {
      cancelled.dispose()
    }
    return item
  }
}

const FILTER_STATE = 'localness.keysReleaseFilter'

export function registerRemoteView(
  controller: DataController,
  changes: LocalChanges,
  context: vscode.ExtensionContext,
  configs: WorkspaceConfigs,
): vscode.Disposable {
  const provider = new RemoteTreeProvider(controller, changes)
  provider.filter = context.workspaceState.get<ReleaseFilter>(FILTER_STATE)
  const view = vscode.window.createTreeView('localness.keys', {
    treeDataProvider: provider,
    canSelectMany: true,
  })
  let endProgress: (() => void) | undefined
  const syncProgress = (loading: boolean) => {
    if (!loading) {
      endProgress?.()
      endProgress = undefined
      return
    }
    if (endProgress) return
    const done = new Promise<void>((resolve) => {
      endProgress = resolve
    })
    void vscode.window.withProgress(
      { location: { viewId: 'localness.keys' } },
      () => done,
    )
  }
  const sync = () => {
    const { status, data } = controller
    void vscode.commands.executeCommand(
      'setContext',
      'localness.ready',
      data !== undefined,
    )
    void vscode.commands.executeCommand(
      'setContext',
      'localness.status',
      status.kind,
    )
    syncProgress(status.kind === 'loading')
    const keys = provider.keys
    view.message =
      status.kind === 'error' || status.kind === 'unconfigured'
        ? status.message
        : data && keys.length === 0
          ? provider.filter === undefined
            ? 'The project has no keys yet.'
            : 'No keys match the release filter.'
          : undefined
    view.description =
      [
        configs.describe(controller.config?.path),
        data &&
          describeRemote({
            locale: data.displayLocale,
            percent: upToDatePercent(keys, data.displayLocale),
            filter: provider.filter,
            releaseNames: data.releaseNames,
          }),
      ]
        .filter(Boolean)
        .join(' · ') || undefined
    provider.refresh()
  }
  const pickFilter = async () => {
    const data = controller.data
    if (!data) return
    const items: Array<vscode.QuickPickItem & { filter: ReleaseFilter }> = [
      { label: 'All keys', filter: undefined },
      ...data.releases.map((release) => ({
        label: release.name,
        filter: Number(release.id),
      })),
      { label: 'No release', filter: 'unassigned' as const },
    ]
    for (const item of items) {
      if (item.filter === provider.filter) item.description = 'current'
    }
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Show keys of release',
    })
    if (!picked) return
    provider.filter = picked.filter
    await context.workspaceState.update(FILTER_STATE, picked.filter)
    sync()
  }
  sync()
  return vscode.Disposable.from(
    view,
    { dispose: () => syncProgress(false) },
    controller.onDidChange(sync),
    configs.onDidChange(sync),
    changes.onDidChange(() => provider.refresh()),
    vscode.commands.registerCommand(
      'localness.filterKeysByRelease',
      pickFilter,
    ),
    vscode.commands.registerCommand('localness.remote.showMore', (id: string) =>
      provider.showMore(id),
    ),
    vscode.commands.registerCommand('localness.openProject', () => {
      const data = controller.data
      if (!data) return
      void vscode.env.openExternal(
        vscode.Uri.parse(
          projectUrl({
            baseUrl: controller.baseUrl,
            projectId: data.projectId,
          }),
        ),
      )
    }),
  )
}
