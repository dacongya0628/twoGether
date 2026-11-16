#!/bin/sh
set -eu
cd -- "$(dirname -- "$0")/.."
test -f apps/say/index.html
test -f apps/say/admin/index.html

# Private extraction must not prevent Nginx from traversing the public web root.
mkdir -p apps/say/downloads
chmod a+x -- . apps
chmod a+rx -- apps/say
# Preserve protected files and character resources served through the authenticated API.
find apps/say -mindepth 1 \( -name '.*' -o -path apps/say/downloads/content \) -prune -o -type d -exec chmod a+rx -- {} +
find apps/say -mindepth 1 \( -name '.*' -o -path apps/say/downloads/content \) -prune -o -type f -exec chmod a+r -- {} +
