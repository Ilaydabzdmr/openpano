#!/usr/bin/env bash
# Starts a fresh Go server for the browser tests (empty data dir, port 8787).
set -euo pipefail
export PATH="$PATH:$HOME/.local/go/bin"
cd "$(dirname "$0")/../../server"
rm -rf ../web/.e2e-data
exec go run ./cmd/panod -addr 127.0.0.1:8787 -data ../web/.e2e-data -open-registration -limit-logins 0 $([ -z "${PANO_NO_YTEXT:-}" ] && echo -ytext)
