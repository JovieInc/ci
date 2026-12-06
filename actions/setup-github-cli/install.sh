#!/usr/bin/env bash
set -euo pipefail

version=2.106.0
destination=${1:?Pass the directory in which to install GitHub CLI}

case "$(uname -s)" in
  Linux) platform=linux; extension=tar.gz; executable=gh ;;
  Darwin) platform=macOS; extension=zip; executable=gh ;;
  MINGW*|MSYS*|CYGWIN*) platform=windows; extension=zip; executable=gh.exe ;;
  *) echo 'Unsupported platform for GitHub CLI' >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64|amd64) architecture=amd64 ;;
  aarch64|arm64) architecture=arm64 ;;
  *) echo 'Unsupported architecture for GitHub CLI' >&2; exit 1 ;;
esac

case "$platform/$architecture" in
  linux/amd64) checksum=a476449fa9625413c54a3734eded62e9e480e49f421ff08e7f3b3879c059a033 ;;
  linux/arm64) checksum=5e8a0c51e1a8345f36bd0b8bb88604b6a5388df16f3ab3e3b9b6d794fa223a67 ;;
  macOS/amd64) checksum=f43a04a5ffe0717e2e39d7591cbc50db24c6c38d09d0ea4998be27cd197758e3 ;;
  macOS/arm64) checksum=22b2b723dfbc69b6022b1b08604ff51c0db5aa8b6774b4ced1a47b8413a995d6 ;;
  windows/amd64) checksum=d406f442ca0baa3d3e9c695e9cded1aa48e67dad3294b8947e5ab84f980b4844 ;;
  windows/arm64) checksum=6099b15d88eb96b7955050e84bd002432f9572857402d7f342c87cfaeaa83082 ;;
esac

verify_cli() {
  local candidate=$1 observed help
  observed=$("$candidate" --version | awk 'NR == 1 { print $3 }') || return 1
  [ "$observed" = "$version" ] || return 1
  help=$("$candidate" api --help) || return 1
  [[ "$help" == *--slurp* ]]
}

mkdir -p "$destination"
target="$destination/$executable"
if [ -x "$target" ] && verify_cli "$target"; then
  printf 'GitHub CLI %s is ready\n' "$version"
  exit 0
fi

scratch=$(mktemp -d "$destination/.github-cli.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
package="gh_${version}_${platform}_${architecture}"
archive="$scratch/$package.$extension"
curl --fail --silent --show-error --location --retry 2 --max-time 120 \
  --output "$archive" "https://github.com/cli/cli/releases/download/v$version/$package.$extension"

if command -v sha256sum >/dev/null; then
  actual=$(sha256sum "$archive")
else
  actual=$(shasum -a 256 "$archive")
fi
if [ "${actual%% *}" != "$checksum" ]; then
  echo 'GitHub CLI release checksum mismatch' >&2
  exit 1
fi

candidate="$scratch/$executable"
if [ "$extension" = tar.gz ]; then
  tar -xOzf "$archive" "$package/bin/$executable" > "$candidate"
else
  entry=$(unzip -Z1 "$archive" | awk -F/ -v binary="$executable" '$NF == binary && (NF == 1 || $(NF - 1) == "bin")')
  if [ -z "$entry" ] || [[ "$entry" == *$'\n'* ]]; then
    echo 'GitHub CLI release archive has an unexpected layout' >&2
    exit 1
  fi
  unzip -p "$archive" "$entry" > "$candidate"
fi
chmod +x "$candidate"
if ! verify_cli "$candidate"; then
  echo 'GitHub CLI release did not report the pinned version and api --slurp support' >&2
  exit 1
fi
mv -f -- "$candidate" "$target"
printf 'GitHub CLI %s is ready\n' "$version"
