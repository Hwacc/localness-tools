# Setting up Localness in a repository

Use this when the person asks to set up, configure or initialise Localness, or when a task needs a `localness.config.json` that does not exist. `localness init` finds the locale files and writes the config; do not write the config by hand.

1. Find where configs belong. List the `localness.config.json` files that already exist. In a monorepo, find the packages or apps that own locale files (`src/locales`, `locales`, `messages`, `i18n`, ...) and set up one config per package, from that package's folder. Never write a config at a repository root that only holds other packages.
2. Ask the person for what the repository cannot tell you: the Localness instance URL (`--base-url`, required) and, when their token can see several projects, the project name or id (`--project`). Do not guess either. A `--release` is optional; offer it only if they mention one.
3. Preview: `localness init --base-url <url> [--project <name>] --dry-run --json`. Exit code 2 is an error. Read `config`, `files` and `notes` from the output and show the person the detected `dir`, `pattern` and `format`, plus every note. Notes mean decisions:
   - Several sibling directories: all are synced; new keys go where `match` says, else the first. Confirm that is wanted.
   - No `match` inferred for a directory: ask where its keys belong, then add the `match` (key regex or namespace) to the config yourself after the write.
   - Other candidate directories found: if the detected one is wrong, rerun with `--dir` and `--pattern`.
   - Project locales with no file, or files with no project locale: confirm the `localeMap` or `locales` change with the person.
   - No token: file names were not checked against the project's locales. Continue, and check again after the person sets the token.
4. After they confirm, run the same command without `--dry-run`. Add `--force` only when a config exists and the person asked to replace it. Use `--config <path>` to write somewhere other than the nearest folder.
5. Tell the person to put `LOCALNESS_TOKEN=<token>` in `.env.local` next to the config. Do not ask for the token, read it or write it. Check that `.env.local` and `.localness/` are in `.gitignore`; add them there if missing and tell the person.
6. Verify with `localness diff --json` once the token is set. Exit 0 or 1 means the config works (1 is just differences; do not resolve them as part of setup). `Authentication failed` or a project error: see Problems in SKILL.md. Do not run `pull`, `push` or `apply` as part of setup.
7. Report the config path, what was detected, and any open notes.
