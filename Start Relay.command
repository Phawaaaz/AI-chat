#!/bin/zsh
set -eu

cd -- "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v node >/dev/null || ! node -e 'process.exit(+process.versions.node.split(".")[0] < 22)'; then
  printf '%s\n' 'Relay requires Node.js 22 or newer. Install it from https://nodejs.org and open this file again.'
  read -r 'reply?Press Enter to close…'
  exit 1
fi

exec node server.mjs --open
