#!/bin/sh
# Print markdown notes for $GITHUB_REF_NAME. Cursor writes the grouped summary;
# any failure (no key, API error, empty output) falls back to the plain commit list.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
repo=$(pwd)

if [ -n "${CURSOR_API_KEY:-}" ]; then
  work=$(mktemp -d)
  cp "$here/changelog-ai.mjs" "$work/"
  if (cd "$work" && npm init -y >/dev/null && npm install --silent @cursor/sdk) >&2 \
    && (cd "$work" && REPO_DIR="$repo" OUT_FILE="$work/body.md" node changelog-ai.mjs >&2) \
    && [ -s "$work/body.md" ]; then
    echo "## ${GITHUB_REF_NAME}"
    echo
    cat "$work/body.md"
    echo
    echo "Full history: https://github.com/${GITHUB_REPOSITORY}/releases/tag/${GITHUB_REF_NAME}"
    exit 0
  fi
  echo "AI notes failed, using commit list" >&2
fi

sh "$here/release-notes.sh"
