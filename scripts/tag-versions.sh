#!/usr/bin/env bash
# Create (if missing) and push the version tags listed in DEPLOYING.md's version table:
#   | vX.Y.Z | `<main sha>` | `<deploy sha>` |
# Run from a full clone:  ./scripts/tag-versions.sh
# Existing tags are left alone (tags are never moved).
set -euo pipefail
cd "$(dirname "$0")/.."
git fetch --quiet origin main deploy --tags
grep -E '^\| v[0-9]+\.[0-9]+\.[0-9]+ \|' DEPLOYING.md | while IFS='|' read -r _ ver src dep _; do
  ver=$(echo "$ver" | tr -d ' '); src=$(echo "$src" | tr -d ' `'); dep=$(echo "$dep" | tr -d ' `')
  for pair in "$ver:$src" "deploy-$ver:$dep"; do
    tag=${pair%%:*}; sha=${pair#*:}
    if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
      echo "exists  $tag"
    else
      git tag -a "$tag" "$sha" -m "$tag"
      echo "created $tag -> $sha"
    fi
  done
done
git push origin --tags
