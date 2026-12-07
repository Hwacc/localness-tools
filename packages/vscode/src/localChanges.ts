import { join } from 'node:path'
import * as vscode from 'vscode'
import { sameTexts } from './core/keys'

export interface DuplicateMark {
  /** Absolute path of the file holding a copy. */
  path: string
  key: string
  message: string
}

/** How the locale files differ from the project, as the Local Files view last saw it. */
export class LocalChanges implements vscode.Disposable {
  readonly #emitter = new vscode.EventEmitter<void>()
  readonly onDidChange = this.#emitter.event
  /** Differences other than texts waiting for a publish. */
  count = 0
  /** Those a push can send. */
  pushable = 0
  /** Texts by locale of the keys only the locale files have. */
  localOnly: ReadonlyMap<string, Readonly<Record<string, string>>> = new Map()
  /** Those of them the project keeps out of pushes. */
  keptLocal: ReadonlySet<string> = new Set()
  /** The locales the comparison covers. */
  comparedLocales: readonly string[] = []

  /** Remote keys the Local Files view can pull into the locale files. */
  pullable: ReadonlySet<string> = new Set()

  /** Locale-file keys whose texts differ between directories. */
  duplicates: readonly DuplicateMark[] = []

  set(
    count: number,
    pushable: number,
    localOnly: ReadonlyMap<string, Readonly<Record<string, string>>>,
    keptLocal: ReadonlySet<string>,
    comparedLocales: readonly string[] = [],
  ) {
    if (
      count === this.count &&
      pushable === this.pushable &&
      sameTexts(localOnly, this.localOnly) &&
      comparedLocales.length === this.comparedLocales.length &&
      comparedLocales.every(
        (locale, i) => locale === this.comparedLocales[i],
      ) &&
      keptLocal.size === this.keptLocal.size &&
      [...keptLocal].every((key) => this.keptLocal.has(key))
    )
      return
    this.count = count
    this.pushable = pushable
    this.localOnly = localOnly
    this.keptLocal = keptLocal
    this.comparedLocales = comparedLocales
    this.#emitter.fire()
  }

  setPullable(keys: ReadonlySet<string>) {
    if (
      keys.size === this.pullable.size &&
      [...keys].every((key) => this.pullable.has(key))
    )
      return
    this.pullable = keys
    this.#emitter.fire()
  }

  setDuplicates(
    marks: readonly { relativePath: string; key: string; message: string }[],
    root: string | undefined,
  ) {
    const next = root
      ? marks.map(({ relativePath, key, message }) => ({
          path: join(root, ...relativePath.split('/')),
          key,
          message,
        }))
      : []
    if (JSON.stringify(next) === JSON.stringify(this.duplicates)) return
    this.duplicates = next
    this.#emitter.fire()
  }

  dispose() {
    this.#emitter.dispose()
  }
}
