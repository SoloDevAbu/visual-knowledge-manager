#!/usr/bin/env bash
set -euo pipefail
web=false
native=false
package=false

# Compare actual tested trees, including the base branch at validation time.
validated() {
  local tree runs sha
  tree=$(git rev-parse 'HEAD^{tree}') || return 1
  runs=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/validate.yml/runs?event=pull_request&status=success&per_page=10" --jq '.workflow_runs[].display_title') || return 1
  while read -r label sha; do
    [[ $label == Validate && $sha =~ ^[0-9a-f]{40}$ ]] || continue
    if [[ $(gh api "repos/$GITHUB_REPOSITORY/git/commits/$sha" --jq .tree.sha) == "$tree" ]]; then return 0; fi
  done <<< "$runs"
  return 1
}

if [[ $GITHUB_EVENT_NAME == push ]] && validated; then
  echo 'Identical tree passed PR validation'
elif [[ -z ${BASE:-} ]] || ! git cat-file -e "$BASE^{commit}" 2>/dev/null; then
  web=true
  native=true
else
  changes=$(mktemp)
  git diff --no-renames --name-only -z "$BASE" HEAD > "$changes"
  while IFS= read -r -d '' file; do
    case "$file" in
      *.md|docs/*) ;;
      src-tauri/*) native=true; web=true ;;
      src/native/*|src/main.tsx|index.html|vite.config.ts) web=true; native=true ;;
      src/*|tests/*|benchmarks/*|tsconfig.json|eslint.config.js|playwright.config.ts) web=true ;;
      *) web=true; native=true ;;
    esac
  done < "$changes"
  if [[ $GITHUB_EVENT_NAME == pull_request && -f src-tauri/tauri.conf.json ]] && ! git cat-file -e "$BASE:src-tauri/tauri.conf.json" 2>/dev/null; then
    # Retry first-time packaging when its checks are corrected on this PR.
    if [[ $EVENT_ACTION == opened ]]; then
      package=true
    elif [[ -n ${PREVIOUS:-} ]] && git cat-file -e "$PREVIOUS^{commit}" 2>/dev/null; then
      if ! git diff --quiet "$PREVIOUS" HEAD^2 -- scripts/macos.sh scripts/windows.ps1 scripts/webview.mjs src-tauri/tauri.conf.json .github/workflows/desktop.yml; then
        package=true
      fi
    fi
  fi
fi
printf 'web=%s\nnative=%s\npackage=%s\n' "$web" "$native" "$package" >> "$GITHUB_OUTPUT"
