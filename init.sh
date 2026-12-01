#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

echo "==> Working directory: $PWD"
echo "==> Checking Node.js runtime"
node -v

if [ ! -d "node_modules" ]; then
  echo "==> Installing dependencies"
  npm install
fi

echo "==> Running typecheck"
npm run typecheck

echo "==> Running full test suite (mock mode, zero network calls)"
npm test

if [ -f "dsh-plugin/package.json" ]; then
  echo "==> Running DeepSeek Harness plugin (dsh-plugin) checks"
  npm --prefix dsh-plugin test
fi

echo "==> Running environment & fixture doctor"
npm run doctor

echo "==> Startup commands:"
echo "    CLI:        npm run cli -- --help"
echo "    Web Studio: npm run web"

if [ "${RUN_START_COMMAND:-0}" = "1" ]; then
  echo "==> Launching Local Web Studio"
  exec npm run web
fi

echo "Set RUN_START_COMMAND=1 to launch Local Web Studio automatically."
