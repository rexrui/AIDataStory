#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob
readonly cache=/var/lib/aidatastory-previews
export LC_ALL=C

# The only root action is starting our fixed template, synchronously. Never
# read user content, follow a job directory symlink or write into a job here.
for marker in "$cache"/*/pending; do
  job="${marker%/pending}"
  digest="${job##*/}"
  [[ "$digest" =~ ^[0-9a-f]{64}$ && -d "$job" && ! -L "$job" && -f "$marker" && ! -L "$marker" ]] || continue
  /usr/bin/systemctl start "ads-preview@$digest.service" >/dev/null 2>&1 || :
done
