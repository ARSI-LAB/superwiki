#!/usr/bin/env bash
set -euo pipefail

sha=$(git rev-parse HEAD)
repo=${GITHUB_REPOSITORY:?}
base=$(gh api "repos/$repo/compare/$sha...master?per_page=1" --jq '.merge_base_commit.sha')
if [[ "$base" != "$sha" ]]; then
  echo "标签提交 $sha 不在远端 master 的历史中。" >&2
  exit 1
fi

endpoint="repos/$repo/actions/workflows/ci.yml/runs?branch=master&head_sha=$sha&per_page=100"
run_id=$(gh api --paginate "$endpoint" | jq -sr --arg repo "$repo" --arg sha "$sha" '
  [.[].workflow_runs[] | select(
    .head_repository.full_name == $repo and .head_branch == "master" and .head_sha == $sha
    and (.event == "push" or .event == "workflow_dispatch")
  )] | max_by(.id) | .id // empty')
if [[ -z "$run_id" ]]; then
  echo "没有对应的 master CI，将在本次发布中验证 ${sha}。"
  echo "ci=fallback" >> "$GITHUB_OUTPUT"
  exit 0
fi

echo "核对 https://github.com/$repo/actions/runs/$run_id ($sha)"
while true; do
  result=$(gh api "repos/$repo/actions/runs/$run_id" --jq 'if .status == "completed" then (.conclusion // "unknown") else "pending" end')
  case "$result" in
    success) echo "ci=verified" >> "$GITHUB_OUTPUT"; exit 0 ;;
    pending) sleep 30 ;;
    *) echo "master CI 结果为 ${result}，停止发布。" >&2; exit 1 ;;
  esac
done
