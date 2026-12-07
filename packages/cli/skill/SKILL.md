---
name: localness
description: Sync this repository's locale JSON files with its Localness translation project through the `localness` CLI. Use when adding, changing, renaming or removing translatable strings or locale keys, when extracting hardcoded text into locale keys, when touching files under the locale directory named in localness.config.json, when the locale files and remote disagree, or when setting up, configuring or initialising Localness in a repository that has no localness.config.json.
metadata:
  localness-cli: '{{version}}'
  localness-hash: ''
---

# Localness

The locale JSON files in this repository are synced with a Localness project. The `localness` CLI is the only way to move text between them; if it is not on PATH, run `npx @localness/cli` instead. Each command uses the nearest `localness.config.json` above the working directory, so run it from the package that owns the config. That file names the locale directories (`files` is one directory or a list), their layout and the project. "Remote" means that project's texts on the Localness instance, "local" the locale files; in JSON output `platform` (as in `platform-added` or `onPlatform`) means remote.

## Several configs

A repository may have several `localness.config.json` files (one per package or app). Use the one nearest the files you change: run the CLI from its folder, or pass `--config <path>`. If unsure, list the config files first. Each config has its own token (`.env.local`), `.localness/` (base, plans, review input) and project. For a task across packages, run `diff`, `pull` and `push` per config and show each plan separately; `apply <id>` must use the config that made the plan. Every `--json` output names its `config`: check it.

## Rules

- Write to remote only with `localness apply <id>`, and only after a person approved that plan, in this conversation or on its plan page (`localness review start --kind plan`). Never write through the HTTP API, an MCP server or the web app.
- Never copy text between the locale files and remote by hand: `pull` brings the remote text in, `push` plans sending yours.
- Never decide a `conflict`, `different` or `duplicate` key yourself. Show each side's text and let a person choose.
- Never choose the folder of a key yourself: the CLI routes new keys by the config's `match` rules, and a key it cannot route (`unrouted`) waits for a person to name the directory.
- Never add or remove local-only keys, or adopt (`localness local-only add|remove|adopt`), without a person deciding. Present the adoption choice with the counts and groups (the page, or the summary groups the CLI prints) and the recommendation: freeze the local keys when the remote already has keys, `adopt --none` when the remote is empty. Prefer `localness review start --kind adopt`; never print or read the full key list (`listPath`, `--full`) unless the person asks about specific keys. A key of kind `local-only` is never pushed unless a person names it; then `push --keys <key>`.
- Arrays in `--json` output show at most 20 items; `<field>Total` and `counts` hold the full numbers, so decide and report from those. Never read a `fullPath` or `itemsPath` file into the conversation or pass `--full` unless a person asks about specific keys; then search the file for those keys instead of printing it.
- Never pass `--prune` unless a person asked to delete those keys from the files.
- Arrays in locale files are read by index (`land.how_list.0.title`) and only updated in place. Never add or remove array elements unless a person asked; report `skipped` and `keptInArray` keys to them.
- Edit locale files only for what the task asks for. New or changed product text goes in the source-locale file; other locales are translated in Localness unless the task supplies the translations.
- Never read, print, ask for or write `LOCALNESS_TOKEN`. Never edit or commit `.localness/`.
- `apply` writes drafts. Publishing happens in the Localness web app, so never say the text is live.

## Tasks

Read the reference for the task before running anything:

| Task                                                                     | Read                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------ |
| Setting up Localness: creating `localness.config.json`                   | [references/init.md](references/init.md)               |
| Locale files and remote disagree; adding or changing keys and their text | [references/sync.md](references/sync.md)               |
| Moving hardcoded user-facing text in code into locale keys               | [references/extract.md](references/extract.md)         |
| Release labels on keys, or the release new keys get                      | [references/releases.md](references/releases.md)       |
| Reading a command's `--json` output                                      | [references/json-shapes.md](references/json-shapes.md) |

## Problems

- `Authentication failed`: the token is missing or invalid. Tell the person; they set `LOCALNESS_TOKEN` in `.env.local` next to the config.
- `The token may not do this`: the token is read only. Tell the person; never look for another token.
- No `localness.config.json`: ask the person before running `localness init`, then follow [references/init.md](references/init.md).
