#!/usr/bin/env bash
set -euo pipefail

# Check the index, including force-added files. Never print the matching data.
private=$(git ls-files --cached --ignored --exclude-per-directory=.gitignore \
  --exclude='invites/' --exclude='keys/' --exclude='.npmrc' --exclude='id_rsa' --exclude='id_ed25519')
if [[ -n $private ]]; then
  echo 'Tracked private or ignored file. Inspect git ls-files -ci locally.' >&2
  exit 1
fi

if git grep --cached -qE \
  -e '-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----' \
  -e '(gh[pousr]_[[:alnum:]]{36}|github_pat_[[:alnum:]_]{60,}|AKIA[A-Z0-9]{16}|npm_[[:alnum:]]{36})' \
  -e 'Bearer [[:alnum:]_.~+/-]{24,}' --; then
  echo 'Possible secret in tracked content. Inspect privately; do not paste matches into logs.' >&2
  exit 1
else
  status=$?
  # git grep returns 1 for no matches; propagate operational errors.
  [[ $status == 1 ]] || exit "$status"
fi
