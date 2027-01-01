# Sourced by merge-group-checkout and git-retry. Retries only Git transport
# failures with bounded exponential backoff; exhaustion exits 75 (EX_TEMPFAIL)
# so callers and queue policy see a named infra failure, never a code failure.

GIT_TRANSPORT_EXIT=75
# A stalled connection must not eat the whole budget: curl aborts a transfer
# that stays under 1 KiB/s for 45 s, and each attempt gets at most a third of
# the budget (30-180 s), so a hang still leaves room for more attempts.
export GIT_HTTP_LOW_SPEED_LIMIT=${GIT_HTTP_LOW_SPEED_LIMIT:-1024}
export GIT_HTTP_LOW_SPEED_TIME=${GIT_HTTP_LOW_SPEED_TIME:-45}
git_transport_delays=(5 10 20 40 60 60 60 60 60 60 60)
git_transport_pattern='failed to connect to|could not resolve host|connection (timed out|reset|refused)|operation timed out|operation too slow|timed out after|rpc failed|early eof|protocol error: bad pack header|unexpected disconnect|remote end hung up|returned error: (5[0-9][0-9]|429|408)|http/2 stream [0-9]+ was not closed cleanly|empty reply from server|recv failure|send failure|transfer closed with|ssl_error|ssl connect error|tls connection|gnutls_handshake|could not fetch .* from promisor remote|index-pack failed|internal server error|service unavailable|bad gateway|gateway time-?out|too many requests|remote: .*(unavailable|try again)'

git_transport_auth() {
  export GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never
  local token=${1:-} count=${GIT_CONFIG_COUNT:-0} auth
  [[ -n "$token" ]] || return 0
  auth=$(printf 'x-access-token:%s' "$token" | base64 | tr -d '\n')
  echo "::add-mask::$auth"
  export "GIT_CONFIG_KEY_$count=http.${GITHUB_SERVER_URL}/.extraheader"
  export "GIT_CONFIG_VALUE_$count=AUTHORIZATION: basic $auth"
  export GIT_CONFIG_COUNT=$((count + 1))
}

git_transport_transient() {
  local status=$1 log=$2
  (( status == 124 || status == 137 )) && return 0
  grep -Eiq "$git_transport_pattern" "$log"
}

# retry_git <stage> <stdin-file> <git args...>; uses $budget (seconds) and $SECONDS.
retry_git() {
  local stage=$1 input=$2 attempt=0 status=1 limit delay log cap
  shift 2
  cap=$((budget / 3))
  if (( cap < 30 )); then cap=30; fi
  if (( cap > 180 )); then cap=180; fi
  log=$(mktemp "${RUNNER_TEMP:-/tmp}/git-transport.XXXXXXXX")
  while :; do
    limit=$((budget - SECONDS))
    if (( limit > cap )); then limit=$cap; fi
    (( limit > 0 )) || break
    attempt=$((attempt + 1))
    if timeout --kill-after=5s "${limit}s" git "$@" < "$input" 2> "$log"; then
      cat "$log" >&2
      rm -f -- "$log"
      echo "[git-transport] $stage succeeded on attempt $attempt" >&2
      return 0
    else
      status=$?
    fi
    cat "$log" >&2
    if ! git_transport_transient "$status" "$log"; then
      rm -f -- "$log"
      echo "::error title=Git $stage failed::git exited $status with a non-transport error on attempt $attempt; not retrying." >&2
      return "$status"
    fi
    delay=${git_transport_delays[attempt - 1]:-}
    if [[ -z "$delay" ]] || (( SECONDS + delay + 5 >= budget )); then break; fi
    echo "::warning title=Git transport blip::[git-transport] $stage attempt $attempt exited $status; retrying in ${delay}s." >&2
    sleep "$delay"
  done
  rm -f -- "$log"
  echo "::error title=Infra failure (exit 75): Git transport::[git-transport] $stage still failing after $attempt attempt(s) over ${SECONDS}s (last exit $status). This is a network failure, not a code failure." >&2
  return "$GIT_TRANSPORT_EXIT"
}
