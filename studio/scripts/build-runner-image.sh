#!/bin/bash
# Builds the runner image the isolated jobs run in (studio/container/Dockerfile; server/isolation.ts).
# usage: studio/scripts/build-runner-image.sh [tag]
#   tag: REEL_STUDIO_RUNNER_IMAGE's value, reel-studio-runner:latest by default (the motor's default too).
#   CLAUDE_CODE_VERSION=2.1.0 pins Claude Code's version (latest by default); WITH_WHISPER=0 leaves out faster-whisper
#   and yt-dlp (lighter; tools/footage.py won't transcribe in it). Other docker build flags after the tag.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$here/.." && pwd)
tag=${1:-${REEL_STUDIO_RUNNER_IMAGE:-reel-studio-runner:latest}}
shift || true
DOCKER_BUILDKIT=1 docker build \
  -f "$here/container/Dockerfile" \
  --build-arg "CLAUDE_CODE_VERSION=${CLAUDE_CODE_VERSION:-latest}" \
  --build-arg "WITH_WHISPER=${WITH_WHISPER:-1}" \
  -t "$tag" "$@" "$repo"
echo "$tag"
