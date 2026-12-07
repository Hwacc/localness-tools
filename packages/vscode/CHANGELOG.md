# Changelog

## Unreleased

- Keys that exist only in the locale files, including keys kept local only, now show a **Translations (locale files)** list in the hover: `In file`, `Empty` or `Missing` for each locale the Local Files comparison covers, read from the files with no request.
- Hover states are now coloured badges instead of a dot or icon plus text, in the **Translations** lists and the per-locale headers.
- New `Empty` state for locale files: a key present with an empty string, which renders blank instead of falling back.
- Remote key hover: the footer link **Other locales…** is now **Edit locales…**, and each **Translations** row has an edit button for its locale.
- Local-only key hover: the source and display headers and every **Translations (locale files)** row get an open-in-locale-file button. `localness.openLocalFile` accepts an optional locale and opens that locale's file, noting when the key is not in it yet.

## 0.4.0

- The **Keys** view is now **Remote**: the remote keys grouped by their display-locale state (Not published, Outdated, Edited, Published), with the share of keys whose published text is up to date and the active release filter in the view description.
- Keys only in the locale files, and keys kept local only, moved out of that view; they stay in Local Files, hovers, hints and diagnostics.
- New **Pull to locale files** action on a key whose remote text differs from the locale files, and **Open project in Localness** in the view's title bar.
- Large groups split by namespace above 50 keys and show 200 children at a time, with **Show N more…**.
- The key hover and the Remote tooltip get a **Translations** section: the key's other project locales as Published, Draft, Outdated or Missing, fetched for the hovered key on demand and cached.

## 0.3.3

- Keys kept local only show their locale-file text on hover again, and no longer get "Key not found on remote".
- Their hover, and their tooltip in the Keys view, say **Kept local only** instead of "Only in the locale files".

## 0.3.2

- The Local Files view has a **Kept local only** group: keys the project lists as local-only (`localness local-only`). They are never pushed unless named, and do not count in the badge.
- Matches the new `localness` CLI: local-only keys, and the adoption review page, which opens in the browser and is left alone by the editor tab handler.

## 0.3.0

- Push plans can be approved in an editor tab. When an agent runs `localness review start --kind plan <id…>`, the page lists every key and locale each plan would write (remote text → locale file text). Untick keys or single locales, or reject a whole plan, then Approve; a narrowed plan is saved under a new id for `localness apply`. Cancel leaves the plans untouched.
- Differences that need a person (`localness review start --kind resolve`) open as an editor tab too: choose remote, local, delete locally or skip per key, and per locale when needed.
- Review pages show each locale with its flag.
- The Local Files view has an **Empty locally** group: keys the locale file writes as `""` while remote has no text. They are never pulled or pushed.

## 0.2.0

- Array texts in locale files are read by index (`land.how_list.0.title`). A key the code reads whole, such as `t('land.how_list')`, no longer gets "Key not found on remote" when keys exist below it; its hover lists those keys with their display-locale text (up to 10). Pulling a remote deletion never removes an array element: the key is kept and a warning names it.
- Locale files in several directories (`files` as a list): new keys go where the config's `match` rules say, extraction offers the suggested directory, keys in several directories show up as `duplicate` in the Local Files view and in Problems, and unplaceable keys ask for a directory.
- The texts on Localness are now called "remote" throughout ("New on remote", "Compare with remote", "Push to remote", hover "Remote:"); "project" now only means the Localness project. Command ids and context values are unchanged.
- Several `localness.config.json` in one workspace: the extension keeps the active config when focus moves to a settings page, output panel, untitled file or a file with no config above it, instead of jumping to the first workspace folder. Editing another package's config no longer reloads the current one. Diagnostics ("Key not found on remote") only cover files under the active config's folder; hover works everywhere.
- The status bar tooltip shows the active config file (click to open it). With more than one config, the Keys and Local Files views show its folder, and the new **Localness: Switch config** command (also in the status bar tooltip and menu) picks one; opening a file under another config still switches automatically.

## 0.1.0

- Initial release: hover, inline hints, diagnostics, key tree, search, status bar, translation editing, text extraction and locale file sync.
