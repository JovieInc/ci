#!/usr/bin/env bash
set -euo pipefail

sha_pattern='^[a-f0-9]{40}$'
main=refs/remotes/origin/main
ref=$CHECKOUT_REF
head=${CHECKOUT_HEAD:-$ref}
base=${CHECKOUT_BASE:-}
depth=$CHECKOUT_DEPTH
budget=$CHECKOUT_BUDGET
[[ "$ref" == main || "$ref" =~ $sha_pattern ]]
[[ "$head" =~ $sha_pattern && ( "$ref" == main || "$head" == "$ref" ) ]]
[[ -z "$base" || "$base" =~ $sha_pattern ]]
[[ "$depth" =~ ^(0|[1-9][0-9]?)$ ]]
[[ "$budget" =~ ^[1-9][0-9]$ ]] && (( budget >= 15 && budget <= 90 ))
[[ "$GITHUB_REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]
case "$CHECKOUT_LOCATION" in
  workspace)
    cd "$GITHUB_WORKSPACE"
    if [[ -n "$(find . -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
      echo "::error::Bounded checkout requires an empty workspace."
      exit 1
    fi
    ;;
  temp)
    scratch=$(mktemp -d "$RUNNER_TEMP/merge-group-checkout.XXXXXXXX")
    cd "$scratch"
    ;;
  *) exit 1 ;;
esac

export GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never GIT_LFS_SKIP_SMUDGE=1
export GIT_TRACE_CURL=0 GIT_CURL_VERBOSE=0 GIT_NO_REPLACE_OBJECTS=1
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null
if [[ -n "${CHECKOUT_TOKEN:-}" ]]; then
  auth=$(printf 'x-access-token:%s' "$CHECKOUT_TOKEN" | base64 | tr -d '\n')
  echo "::add-mask::$auth"
  export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_1="http.${GITHUB_SERVER_URL}/.extraheader"
  export GIT_CONFIG_VALUE_1="AUTHORIZATION: basic $auth"
fi
unset CHECKOUT_TOKEN auth

git init --quiet
git remote add origin "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY.git"
git config remote.origin.promisor true
git config remote.origin.partialclonefilter blob:none
git config gc.auto 0
git config maintenance.auto false

SECONDS=0
retry_git() {
  local stage=$1 input=$2 delay remaining limit status=1 attempt=0
  shift 2
  for delay in 0 5 12 18; do
    remaining=$((budget - SECONDS - 2))
    (( remaining > delay )) || break
    if (( delay )); then sleep "$delay"; fi
    limit=$((budget - SECONDS - 2))
    (( limit > 0 )) || break
    if (( limit > budget / 2 )); then limit=$((budget / 2)); fi
    attempt=$((attempt + 1))
    if timeout --kill-after=1s "${limit}s" git "$@" < "$input"; then
      echo "[queue-checkout] $stage succeeded on attempt $attempt" >&2
      return 0
    else
      status=$?
      echo "::warning::[queue-checkout] $stage attempt $attempt exited $status." >&2
    fi
  done
  echo "::error::[queue-checkout] $stage failed after $attempt attempt(s); refusing to validate incomplete inputs." >&2
  return "$status"
}

refs=()
refs+=("$head")
if [[ -n "$base" && "$base" != "$head" ]]; then refs+=("$base"); fi
if [[ "$ref" == main || "$CHECKOUT_MAIN" == true ]]; then
  refs+=("+refs/heads/main:$main")
fi
fetch_depth=()
if (( depth )); then fetch_depth=("--depth=$depth"); fi
export GIT_NO_LAZY_FETCH=0
retry_git metadata /dev/null -c protocol.version=2 fetch \
  --atomic --no-tags --no-recurse-submodules --filter=blob:none "${fetch_depth[@]}" origin "${refs[@]}"

if [[ "$ref" == main ]]; then ref=$(git rev-parse --verify "$main^{commit}"); fi
history=()
if [[ -n "$base" ]]; then history+=("$base"); fi
if [[ "${CHECKOUT_HYDRATE_MERGE_BASE:-false}" == true ]]; then
  merge_base=$(GIT_NO_LAZY_FETCH=1 git merge-base "$head" "$main")
  history+=("$merge_base")
fi
mapfile -t revisions < <(printf '%s\n' "$ref" "$head" "${history[@]}" | sort -u)
export GIT_NO_LAZY_FETCH=1
for revision in "${revisions[@]}"; do
  [[ "$revision" =~ $sha_pattern ]]
  [[ "$(git rev-parse --verify "$revision^{commit}")" == "$revision" ]]
  git cat-file -e "$revision^{tree}"
done

list_blobs() {
  git ls-tree -r --format='%(objecttype) %(objectname)' "$@" |
    awk '$1 == "blob" { print $2 }'
}

collect_objects() {
  local revision
  if [[ -z "${CHECKOUT_SPARSE:-}" ]]; then
    list_blobs "$ref" || return
  fi
  if [[ -n "${CHECKOUT_HYDRATE:-}" ]]; then
    mapfile -t paths <<< "$CHECKOUT_HYDRATE"
    for revision in "${revisions[@]}"; do
      list_blobs "$revision" -- "${paths[@]}" || return
    done
  fi
  if [[ "${CHECKOUT_HYDRATE_DIFF:-false}" == true ]]; then
    for revision in "${history[@]}"; do
      git diff-tree --no-commit-id -r --raw --no-abbrev --no-renames "$revision" "$head" |
        awk '$1 ~ /^:(100|120)/ { print $3 }' || return
    done
  fi
}

inputs=$(mktemp -d "$RUNNER_TEMP/queue-objects.XXXXXXXX")
trap 'rm -rf -- "$inputs"' EXIT
collect_objects | sort -u > "$inputs/objects"
git cat-file --batch-check < "$inputs/objects" |
  awk '$2 == "missing" { print $1 }' > "$inputs/missing"
if [[ -s "$inputs/missing" ]]; then
  GIT_NO_LAZY_FETCH=0 retry_git selected-blobs "$inputs/missing" -c protocol.version=2 \
    -c fetch.negotiationAlgorithm=noop fetch \
    --no-tags --no-recurse-submodules --no-write-fetch-head --filter=blob:none --stdin origin
  git cat-file --batch-check < "$inputs/missing" |
    awk '$2 != "blob" { bad=1 } END { exit bad }'
fi

if [[ -n "${CHECKOUT_SPARSE:-}" ]]; then
  sparse_file=$(git rev-parse --git-path info/sparse-checkout)
  printf '%s\n' "$CHECKOUT_SPARSE" > "$sparse_file"
  git config core.sparseCheckout true
  git config core.sparseCheckoutCone false
  GIT_NO_LAZY_FETCH=0 retry_git worktree /dev/null checkout --force --detach "$ref"
else
  git checkout --force --detach "$ref"
fi
[[ "$(git rev-parse HEAD)" == "$ref" ]]
printf 'sha=%s\npath=%s\n' "$ref" "$PWD" >> "$GITHUB_OUTPUT"
