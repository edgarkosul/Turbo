#!/usr/bin/env bash
set -Eeuo pipefail

REMOTE="${1:-turbo-prod}"
BRANCH="${2:-main}"
CURRENT_BRANCH="$(git branch --show-current)"

if [ -z "$CURRENT_BRANCH" ]; then
    echo "Cannot deploy from detached HEAD"
    exit 1
fi

npm test
npm run regress
git --no-pager diff --check
git push "$REMOTE" "HEAD:$BRANCH"
