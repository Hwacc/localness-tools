#!/bin/sh
# Print markdown notes for $GITHUB_REF_NAME vs the previous tag of the same kind.
# Tags: vX.Y.Z (all packages), sdk@X.Y.Z, cli@X.Y.Z, vscode@X.Y.Z (that package only).
set -eu

tag="${GITHUB_REF_NAME:-}"
if [ -z "$tag" ]; then
  echo "GITHUB_REF_NAME is empty" >&2
  exit 1
fi

prefix=$(printf '%s' "$tag" | sed 's/[0-9].*//')
path='.'
[ "$prefix" != v ] && path="packages/${prefix%@}"

case "$tag" in
  *-*) only_stable='' ;;
  *) only_stable=1 ;;
esac

prev=$(
  git -c versionsort.suffix=- tag --list "${prefix}[0-9]*" --sort=-version:refname \
    | awk -v cur="$tag" -v stable="$only_stable" '
        stable && index($0, "-") { next }
        found { print; exit }
        $0 == cur { found = 1 }'
)

range="$tag"
[ -n "$prev" ] && range="${prev}..${tag}"

echo "## ${tag}"
echo
if [ -n "$prev" ]; then
  echo "Changes since ${prev}:"
else
  echo "First tagged release."
fi
echo
git log --no-merges --pretty=format:'- %s (%h)' "$range" -- "$path"
echo
echo
echo "Full history: https://github.com/${GITHUB_REPOSITORY}/releases/tag/${tag}"
