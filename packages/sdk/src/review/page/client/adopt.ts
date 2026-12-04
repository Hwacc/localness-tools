import { html, nothing, render as renderHtml } from 'lit-html'
import { repeat } from 'lit-html/directives/repeat.js'
import { initialAdoptSelection } from '../../adopt'
import type { AdoptDecision, AdoptGroup, AdoptReviewDoc } from '../../adopt'
import { apiError, pageHost, reviewRoot } from './host'

const host = pageHost()
const root = reviewRoot()

/** Rows drawn per open group; a search narrows the rest. */
const SHOWN_KEYS = 200

let doc: AdoptReviewDoc | null = null
let selected = new Set<string>()
let freezeNothing = false
let query = ''
const openGroups = new Set<string>()
let held = false
let metaOverride: string | null = null
let done: { title: string; text: string } | null = null

function render() {
  renderHtml(view(), root)
}

function total() {
  return doc?.groups.reduce((sum, group) => sum + group.keys.length, 0) ?? 0
}

function chosen(group: AdoptGroup) {
  return group.keys.filter((key) => selected.has(key)).length
}

function setGroup(group: AdoptGroup, on: boolean) {
  for (const key of group.keys) {
    if (on) selected.add(key)
    else selected.delete(key)
  }
}

function selectAll() {
  selected = new Set(doc?.groups.flatMap((group) => group.keys))
}

function matches(group: AdoptGroup) {
  const needle = query.trim().toLowerCase()
  if (!needle) return group.keys
  const wholeGroup =
    group.id.toLowerCase().includes(needle) &&
    !group.keys.some((key) => key.toLowerCase().includes(needle))
  return wholeGroup
    ? group.keys
    : group.keys.filter((key) => key.toLowerCase().includes(needle))
}

function meta() {
  if (metaOverride !== null) return metaOverride
  if (!doc) return 'Loading…'
  const where = doc.config ? ` · ${doc.config}` : ''
  const remote = doc.remoteEmpty
    ? 'the remote project has no keys'
    : 'the remote project already has keys'
  return `${doc.project} · ${total()} local keys not on remote · ${remote}${where}`
}

function payload(): AdoptDecision {
  return {
    none: freezeNothing,
    groups: (doc?.groups ?? []).map((group) => {
      const count = chosen(group)
      return count === group.keys.length
        ? { all: true, keys: [] }
        : {
            all: false,
            keys: group.keys.flatMap((key, index) =>
              selected.has(key) ? [index] : [],
            ),
          }
    }),
  }
}

function keyRow(group: AdoptGroup, key: string) {
  return html`<label class="key-row">
    <input
      type="checkbox"
      .checked=${selected.has(key)}
      ?disabled=${freezeNothing}
      @change=${(event: Event) => {
        if ((event.target as HTMLInputElement).checked) selected.add(key)
        else selected.delete(key)
        render()
      }}
    />
    <span class="text">${key}</span>
  </label>`
}

function groupView(group: AdoptGroup) {
  const count = chosen(group)
  const open = openGroups.has(group.id)
  const visible = open ? matches(group) : []
  return html`<section class="plan ${freezeNothing ? 'reject' : ''}">
    <div class="plan-head">
      <div class="who">
        <input
          type="checkbox"
          aria-label=${`Freeze every key of ${group.id}`}
          .checked=${count === group.keys.length}
          .indeterminate=${count > 0 && count < group.keys.length}
          ?disabled=${freezeNothing}
          @change=${(event: Event) => {
            setGroup(group, (event.target as HTMLInputElement).checked)
            render()
          }}
        />
        <h2>
          ${group.dir ?? '(no directory)'} · ${group.prefix}* · ${count} of
          ${group.keys.length}
        </h2>
      </div>
      <button
        type="button"
        aria-expanded=${String(open)}
        @click=${() => {
          if (open) openGroups.delete(group.id)
          else openGroups.add(group.id)
          render()
        }}
      >
        ${open ? 'Hide keys' : 'Show keys'}
      </button>
    </div>
    ${visible.slice(0, SHOWN_KEYS).map((key) => keyRow(group, key))}
    ${
      visible.length > SHOWN_KEYS
        ? html`<div class="hint">
            ${visible.length - SHOWN_KEYS} more; search to narrow the list.
          </div>`
        : nothing
    }
  </section>`
}

function toolbar() {
  const count = freezeNothing ? 0 : selected.size
  return html`<div class="bar">
      <span class="counts">
        <span>${count} to keep local</span>
        <span>${total() - count} pushed normally</span>
      </span>
      <span class="spacer"></span>
      <input
        type="text"
        placeholder="Search keys or groups"
        aria-label="Search keys or groups"
        .value=${query}
        @input=${(event: Event) => {
          query = (event.target as HTMLInputElement).value
          render()
        }}
      />
      <button
        type="button"
        ?disabled=${freezeNothing}
        @click=${() => {
          selectAll()
          render()
        }}
      >
        Select all
      </button>
      <button
        type="button"
        ?disabled=${freezeNothing}
        @click=${() => {
          selected = new Set()
          render()
        }}
      >
        Clear all
      </button>
      <button type="button" @click=${cancel}>Cancel</button>
      <button
        type="button"
        class="primary"
        ?disabled=${held || !doc}
        @click=${approve}
      >
        Approve
      </button>
    </div>
    <label class="filter">
      <input
        type="checkbox"
        .checked=${freezeNothing}
        @change=${(event: Event) => {
          freezeNothing = (event.target as HTMLInputElement).checked
          render()
        }}
      />
      Mark adopted, freeze nothing (push these keys normally)
    </label>`
}

function view() {
  return html`<header>
      <h1>Keys that stay in the locale files</h1>
      <div class="meta">${meta()}</div>
      ${done ? nothing : toolbar()}
    </header>
    <main>${mainView()}</main>`
}

function mainView() {
  if (done) {
    return html`<div class="done">
      <h2>${done.title}</h2>
      <p class="hint">${done.text}</p>
    </div>`
  }
  if (!doc) return nothing
  const shown = doc.groups.filter((group) => matches(group).length > 0)
  return html`${repeat(
    shown,
    (group) => group.id,
    (group) => groupView(group),
  )}
  ${
    shown.length === 0
      ? html`<div class="hint">No key matches the search.</div>`
      : nothing
  }`
}

async function cancel() {
  const confirmed = await host.confirm(
    'Cancel? Nothing is frozen and nothing is written to remote.',
  )
  if (!confirmed) return
  await host.api('/api/cancel', {})
  done = {
    title: 'Cancelled',
    text: `You can close this ${host.place} and return to your agent.`,
  }
  render()
}

async function approve() {
  held = true
  render()
  const { status, body } = await host.api('/api/submit', payload())
  if (status === 200) {
    done = {
      title: 'Approved',
      text: `Your agent will apply this choice from the command line. You can close this ${host.place}.`,
    }
    render()
    return
  }
  held = false
  render()
  host.alert(apiError(body))
}

async function boot() {
  render()
  const { status, body } = await host.api('/api/review')
  if (status !== 200) {
    metaOverride = apiError(body)
    render()
    return
  }
  const loaded = body as AdoptReviewDoc & { settled?: boolean }
  if (loaded.settled) {
    metaOverride = ''
    done = { title: 'This review is closed', text: 'Return to your agent.' }
    render()
    return
  }
  doc = loaded
  const initial = initialAdoptSelection(loaded)
  freezeNothing = initial.none
  selected = new Set(initial.keys)
  render()
}

void boot()
