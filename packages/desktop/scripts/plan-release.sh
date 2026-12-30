#!/usr/bin/env bash
# Decides which version to build and whether to publish it.
# Writes version, tag, build, publish and prerelease to $GITHUB_OUTPUT.
set -euo pipefail

cd "$(dirname "$0")/.."
base="$(node -p 'require("./package.json").version')"
version="$base"
build=true
publish=false

release_exists() {
  local out
  if out="$(gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$1" 2>&1)"; then return 0; fi
  # Only "not found" means free; any other error must not lead to a release
  if grep -q "HTTP 404" <<<"$out"; then return 1; fi
  echo "::error::Could not check tag $1: $out" >&2
  exit 1
}

case "$EVENT" in
  push)
    if [ "$GITHUB_REF_TYPE" = tag ]; then
      version="${GITHUB_REF_NAME#desktop-v}"
      if [ "$version" != "$base" ] && [ "${version%%-*}" != "$base" ]; then
        echo "::error::Tag $GITHUB_REF_NAME does not match packages/desktop/package.json version $base"
        exit 1
      fi
      publish=true
    elif release_exists "desktop-v$version"; then
      echo "::notice::desktop-v$version is already released. Raise the version in packages/desktop/package.json to release again."
      build=false
    else
      publish=true
    fi
    ;;
  workflow_dispatch)
    if [ "${PUBLISH_INPUT:-false}" = true ]; then
      publish=true
      if [ "$GITHUB_REF" != refs/heads/main ]; then
        version="$base-beta.$GITHUB_RUN_NUMBER"
      fi
      if release_exists "desktop-v$version"; then
        echo "::error::desktop-v$version is already released. Raise the version in packages/desktop/package.json first."
        exit 1
      fi
    fi
    ;;
esac

if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "::error::Invalid version: $version"
  exit 1
fi

prerelease=false
if [[ "$version" == *-* ]]; then prerelease=true; fi

{
  echo "version=$version"
  echo "tag=desktop-v$version"
  echo "build=$build"
  echo "publish=$publish"
  echo "prerelease=$prerelease"
} | tee -a "$GITHUB_OUTPUT"
