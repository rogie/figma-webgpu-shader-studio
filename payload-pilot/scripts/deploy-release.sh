#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  printf 'Usage: bash payload-pilot/scripts/deploy-release.sh <git-ref> <infra>/<project-id>/<environment> [--build-only|--with-schema]\n' >&2
  exit 1
fi

git_ref=$1
target=$2
mode=${3-}
if [[ ! $target =~ ^(staging|production)/([a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})/([a-zA-Z0-9_-]+)$ ]]; then
  printf 'Invalid Figma Cloud target: %s\n' "$target" >&2
  exit 1
fi
export FIGMA_INFRA_ENV=${BASH_REMATCH[1]}
export FIGMA_PROJECT_ID=${BASH_REMATCH[2]}
export FIGMA_ENVIRONMENT_NAME=${BASH_REMATCH[3]}

case "$mode" in
  "" | --build-only | --with-schema) ;;
  *) printf 'Unknown option: %s\n' "$mode" >&2; exit 1 ;;
esac

repository=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
commit=$(git -C "$repository" rev-parse --verify --end-of-options "${git_ref}^{commit}")
release=$(mktemp -d "${TMPDIR:-/tmp}/shader-studio-release.XXXXXX")
git -C "$repository" archive "$commit" | tar -xf - -C "$release"
printf 'Building %s for %s in %s\n' "$commit" "$target" "$release"

cd "$release"
npm --prefix app ci --no-audit --no-fund
npm --prefix payload-pilot ci --no-audit --no-fund
npm --prefix app run build:figma-cloud
node app/scripts/build-payload-pilot-renderer.mjs payload-pilot/public/pilot-renderer

cd payload-pilot
FIGMA_EXTRACT_SCHEDULES=true npm run build
if [[ $mode == --build-only ]]; then
  exit 0
fi

cli=./node_modules/.bin/payloadcms-figma
options=(--id "$FIGMA_PROJECT_ID" --env "$FIGMA_ENVIRONMENT_NAME" --infra-env "$FIGMA_INFRA_ENV")
if [[ $mode == --with-schema ]]; then
  "$cli" upload-schema "${options[@]}"
fi
"$cli" deploy --yes --skip-build --adapter nextjs --output .next "${options[@]}"
