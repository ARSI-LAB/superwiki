#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  1|2|3) ;;
  *) echo "Expected shard 1, 2 or 3" >&2; exit 2 ;;
esac

# Group by v0.7.0 Windows timings. Newly added files run in group 3.
files=()
for file in tests/e2e/*.test.mjs; do
  case "${file##*/}" in
    projects.test.mjs|motion.test.mjs|tray.test.mjs|review-skill.test.mjs|knowledge-folder.test.mjs) shard=1 ;;
    desktop.test.mjs|personal-manager.test.mjs|windows-assistant.test.mjs) shard=2 ;;
    *) shard=3 ;;
  esac
  if [[ "$shard" == "$1" ]]; then files+=("$file"); fi
done

(( ${#files[@]} > 0 ))
printf '%s\n' "${files[@]}"
exec node --test --test-concurrency=1 "${files[@]}"
