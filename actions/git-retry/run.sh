#!/usr/bin/env bash
set -euo pipefail
# shellcheck source=../merge-group-checkout/git-transport.sh
source "$(dirname "${BASH_SOURCE[0]}")/../merge-group-checkout/git-transport.sh"

budget=$GIT_RETRY_BUDGET
[[ "$budget" =~ ^[1-9][0-9]{1,2}$ ]]
(( budget >= 15 && budget <= 900 ))
[[ "$GIT_RETRY_STAGE" =~ ^[A-Za-z0-9_.:-]+$ ]]
mapfile -t args < <(printf '%s\n' "$GIT_RETRY_ARGS" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d')
(( ${#args[@]} > 0 ))
if ! git config --get-regexp '^http\..*\.extraheader$' > /dev/null 2>&1; then
  git_transport_auth "${GIT_RETRY_TOKEN:-}"
fi
unset GIT_RETRY_TOKEN
SECONDS=0
retry_git "$GIT_RETRY_STAGE" /dev/null "${args[@]}"
