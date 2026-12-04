#!/usr/bin/env bash
# Apply a patch series sent from chat. Usage:
#   scripts/apply-patches.sh ~/Downloads/reploy-patches-0002.zip
#   scripts/apply-patches.sh ~/Downloads/some-folder-of-patches
# Patches are applied with `git am`, so each one becomes a normal commit you can review or `git revert`.
set -euo pipefail

src="${1:-}"
if [[ -z "$src" ]]; then
  echo "usage: $0 <patches.zip | folder with .patch files>" >&2
  exit 2
fi

cd "$(git rev-parse --show-toplevel)"

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "You have uncommitted changes. Commit or stash them first (git stash), then run this again." >&2
  exit 1
fi

dir="$src"
if [[ -f "$src" && "$src" == *.zip ]]; then
  dir="$(mktemp -d)"
  unzip -q -o "$src" -d "$dir"
fi

mapfile -t patches < <(find "$dir" -name '*.patch' | sort)
if [[ ${#patches[@]} -eq 0 ]]; then
  echo "No .patch files found in $src" >&2
  exit 1
fi

echo "Applying ${#patches[@]} patch(es) on top of $(git rev-parse --short HEAD)"
if git am --3way "${patches[@]}"; then
  echo
  git log --oneline -n "${#patches[@]}"
  echo
  echo "Done. Run:  bun install && bun test"
else
  echo >&2
  echo "A patch did not apply cleanly. Nothing is lost:" >&2
  echo "  git am --abort      # puts everything back as it was" >&2
  echo "Then send me the output of:  git log --oneline -8  and  git status --short" >&2
  exit 1
fi
