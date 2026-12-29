#!/bin/bash
# Stops what must never be in this public repository: keys, room recordings, built apps, very large files.
set -euo pipefail
bad=$(git ls-files | grep -iE '(^|/)(data|dist|android/app)/|\.(jks|keystore|ks|p8|p12|pem|key|apk|aab|nv21|mobileprovision)$|(^|/)\.env($|\.)|password\.txt$|release\.env$' | grep -vE '^src/|^tools/fixtures/' || true)
secret=$(git grep -lIE -e '-----BEGIN [A-Z ]*PRIVATE KEY-----' -e 'gh[pousr]_[A-Za-z0-9]{36}' -e 'github_pat_[A-Za-z0-9_]{60}' -e 'AKIA[0-9A-Z]{16}' -e 'AIza[0-9A-Za-z_-]{35}' || true)
large=$(git ls-files -z | xargs -0 -r stat -c '%s %n' | awk '$1 > 10000000' || true)
[ -z "$bad" ] || printf 'Must not be in the repository:\n%s\n' "$bad"
[ -z "$secret" ] || printf 'Looks like a secret (file names only):\n%s\n' "$secret"
[ -z "$large" ] || printf 'Larger than 10 MB:\n%s\n' "$large"
[ -z "$bad$secret$large" ] && echo "Nothing private, nothing too large."
