#!/usr/bin/env bash
# Exercise the release gate without creating tags or dispatching GitHub Actions.
set -euo pipefail

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export GITHUB_REPOSITORY=example/superwiki GITHUB_OUTPUT="$tmp/output"
sha=$(git rev-parse HEAD)
base=$sha
runs='[]'
export tmp sha base runs

gh() {
  case "$2" in
    "repos/$GITHUB_REPOSITORY/compare/$sha...master?per_page=1")
      echo "$base" ;;
    --paginate)
      [[ "$3" == "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?branch=master&head_sha=$sha&per_page=100" ]] || return 1
      jq -n --argjson runs "$runs" '{workflow_runs:$runs}' ;;
    "repos/$GITHUB_REPOSITORY/actions/runs/2")
      local state
      state=$(head -1 "$tmp/states")
      tail -n +2 "$tmp/states" > "$tmp/next" && mv "$tmp/next" "$tmp/states"
      echo "$state" ;;
    *) return 1 ;;
  esac
}
sleep() { [[ "$1" == 30 && -s "$tmp/states" ]]; }
export -f gh sleep

check() {
  local expected=$1 actual
  shift
  printf '%s\n' "$@" > "$tmp/states"
  : > "$GITHUB_OUTPUT"
  if bash scripts/release-master-ci.sh > "$tmp/log" 2>&1; then
    actual=$(cat "$GITHUB_OUTPUT")
  else
    actual=blocked
  fi
  if [[ "$actual" != "$expected" ]]; then
    cat "$tmp/log" >&2
    echo "Expected $expected, got $actual" >&2
    exit 1
  fi
}

check ci=fallback
valid=$(jq -n --arg sha "$sha" --arg repo "$GITHUB_REPOSITORY" \
  '{id:2, head_repository:{full_name:$repo}, head_branch:"master", head_sha:$sha, event:"push"}')
runs=$(jq -n --argjson r "$valid" '[$r + {event:"pull_request"}, $r + {head_sha:"other"},
  $r + {head_repository:{full_name:"other/fork"}}, $r + {head_branch:"feature"}]')
check ci=fallback
runs=$(jq -n --argjson r "$valid" '[$r + {id:1}, $r]')
check ci=verified success
check ci=verified pending success
for result in failure cancelled timed_out skipped neutral; do check blocked "$result"; done
runs=$(jq -n --argjson r "$valid" '[$r + {event:"workflow_dispatch"}]')
check ci=verified success
base=unmerged
check blocked success
base=$sha
runs=invalid-json
check blocked
echo "master CI 复用、等待、补跑及阻断检查通过。"
