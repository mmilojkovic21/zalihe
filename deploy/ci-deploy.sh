#!/usr/bin/env bash
# The only thing the GitHub Actions SSH key may run on the server (installed as
# /usr/local/bin/lagerko-ci, see docs/DEPLOY.md, section 15): SSH passes the requested instance here.
set -euo pipefail

# The server hosts other apps too, and two builds at once don't fit in its memory. The workflow's
# concurrency group only covers this repository, so deploys of all apps wait on one shared lock here.
exec 9>/var/lock/server-deploy.lock
if ! flock -n 9; then
  echo "Another deploy is running on the server; waiting (at most 30 min)..."
  flock -w 1800 9
fi

# exec keeps fd 9 open, so the lock is held until the deploy ends.
case "${SSH_ORIGINAL_COMMAND:-}" in
  beta) exec /usr/local/bin/app deploy lagerko ;;
  dev) exec /usr/local/bin/app deploy lagerko-dev ;;
  *) echo "Unknown instance: ${SSH_ORIGINAL_COMMAND:-}" >&2; exit 1 ;;
esac
