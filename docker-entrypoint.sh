#!/bin/sh
# Fresh volumes and restored libraries belong to root. Hand them to the
# unprivileged "node" user, then run the app as that user.
set -e
if [ "$(id -u)" = "0" ]; then
    find /data ! -user node -exec chown node:node {} +
    exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
